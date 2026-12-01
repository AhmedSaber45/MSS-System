import { supabase } from '../lib/supabase.ts';
import { generateUUID } from '../lib/utils.ts';
import { validateDateRange, getTodayLocalDateString } from '../lib/dateValidation.ts';
import { roundMoney } from '../lib/accounting.ts';
import { mssInventoryService } from './mssInventoryService.ts';
import { mssCatalogService } from './mssCatalogService.ts';
import { mssSyncService, isMissingNotesColumnError } from './mssSyncService.ts';
import { backupService } from './backupService.ts';
import { mssOperationalService } from './mssOperationalService.ts';
import {
  isSerializedDevice,
  getUnitQuantity,
  selectUnitsForQuantity,
  computeAllocatedUnitsCost,
  isMissingUnitSchemaError,
  type UnitAllocationPick,
} from '../lib/mssUnitInventory.ts';
import type { MSSDevice } from '../types/mssInventory.ts';
import type {
  MSSInvoice,
  MSSInvoiceItem,
  NewMSSSaleInput,
  NewMSSSaleItemInput,
  MSSReservation,
  MSSReservationItem,
  NewMSSReservationInput,
  NewMSSReservationItemInput,
  UpdateMSSReservationInput,
  MSSReturn,
  NewMSSReturnInput,
  MSSStockLocation,
  MSSPayment,
  MSSInstallmentScheduleItem,
  NewMSSPaymentInput,
  MSSInstallmentPlanInput,
  MSSPaymentType,
  MSSPaymentStatus,
} from '../types/mssCommerce.ts';

const MSS_INVOICES_CACHE_KEY = 'shop_mss_invoices_cache_v1';
const MSS_RESERVATIONS_CACHE_KEY = 'shop_mss_reservations_cache_v1';
const MSS_RETURNS_CACHE_KEY = 'shop_mss_returns_cache_v1';
const MSS_PAYMENTS_CACHE_KEY = 'shop_mss_payments_cache_v1';
const MSS_SCHEDULES_CACHE_KEY = 'shop_mss_installment_schedules_cache_v1';

// Initial empty seed arrays
const INITIAL_SEED_INVOICES: MSSInvoice[] = [];
const INITIAL_SEED_RESERVATIONS: MSSReservation[] = [];
const INITIAL_SEED_RETURNS: MSSReturn[] = [];
const INITIAL_SEED_PAYMENTS: MSSPayment[] = [];

function normalizeInvoiceItems(inv: MSSInvoice): MSSInvoice {
  if (Array.isArray(inv.items) && inv.items.length > 0) {
    const totalSub = inv.subtotal ?? inv.items.reduce((s, it) => s + (it.list_price_snapshot || it.actual_sale_price), 0);
    const totalCount = inv.items_count ?? inv.items.reduce((s, it) => s + (it.quantity || 1), 0);
    return {
      ...inv,
      subtotal: totalSub,
      items_count: totalCount,
    };
  }
  const item: MSSInvoiceItem = {
    id: 'item-' + inv.id + '-1',
    invoice_id: inv.id,
    device_id: inv.device_id,
    model_id: inv.model_id,
    serial_number: inv.serial_number,
    is_serialized: Boolean(inv.serial_number),
    quantity: 1,
    list_price_snapshot: inv.list_price_snapshot,
    unit_price: inv.list_price_snapshot,
    discount_amount: inv.discount_amount || 0,
    actual_sale_price: inv.actual_sale_price,
    cost_snapshot: inv.cost_snapshot,
    gross_profit: inv.gross_profit,
    source_branch: inv.source_branch,
    notes: null,
    brand: inv.brand,
    model_name: inv.model_name,
    category: inv.category,
    processor: inv.processor,
    gpu: inv.gpu,
    ram: inv.ram,
    storage: inv.storage,
    screen_size: inv.screen_size,
  };
  return {
    ...inv,
    items: [item],
    items_count: 1,
    subtotal: inv.list_price_snapshot,
  };
}

function normalizeReservationItems(res: MSSReservation): MSSReservation {
  if (Array.isArray(res.items) && res.items.length > 0) {
    const totalCount = res.items_count ?? res.items.reduce((s, it) => s + (it.quantity || 1), 0);
    return {
      ...res,
      items_count: totalCount,
    };
  }
  const item: MSSReservationItem = {
    id: 'item-' + res.id + '-1',
    reservation_id: res.id,
    device_id: res.device_id,
    model_id: '',
    serial_number: res.serial_number,
    is_serialized: Boolean(res.serial_number),
    quantity: 1,
    agreed_price: res.agreed_price,
    deposit_amount: res.deposit_amount,
    source_branch: res.branch,
    brand: res.brand,
    model_name: res.model_name,
  };
  return {
    ...res,
    items: [item],
    items_count: 1,
  };
}

const isTestEnv =
  typeof process !== 'undefined' &&
  Boolean(
    process.env?.NODE_ENV === 'test' ||
    process.env?.npm_lifecycle_event === 'test' ||
    (Array.isArray(process.argv) && process.argv.some(a => a.includes('test')))
  );

function getCachedInvoices(): MSSInvoice[] {
  try {
    const raw = localStorage.getItem(MSS_INVOICES_CACHE_KEY);
    if (!raw) {
      localStorage.setItem(MSS_INVOICES_CACHE_KEY, JSON.stringify([]));
      return [];
    }
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [];
    return list.map(normalizeInvoiceItems);
  } catch {
    return [];
  }
}

function saveCachedInvoices(invoices: MSSInvoice[]): void {
  localStorage.setItem(MSS_INVOICES_CACHE_KEY, JSON.stringify(invoices));
}

function getCachedReservations(): MSSReservation[] {
  try {
    const raw = localStorage.getItem(MSS_RESERVATIONS_CACHE_KEY);
    if (!raw) {
      localStorage.setItem(MSS_RESERVATIONS_CACHE_KEY, JSON.stringify([]));
      return [];
    }
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [];
    return list.map(normalizeReservationItems);
  } catch {
    return [];
  }
}

function saveCachedReservations(reservations: MSSReservation[]): void {
  localStorage.setItem(MSS_RESERVATIONS_CACHE_KEY, JSON.stringify(reservations));
}

function getCachedReturns(): MSSReturn[] {
  try {
    const raw = localStorage.getItem(MSS_RETURNS_CACHE_KEY);
    if (!raw) {
      localStorage.setItem(MSS_RETURNS_CACHE_KEY, JSON.stringify([]));
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCachedReturns(returns: MSSReturn[]): void {
  localStorage.setItem(MSS_RETURNS_CACHE_KEY, JSON.stringify(returns));
}

function getCachedPayments(): MSSPayment[] {
  try {
    const raw = localStorage.getItem(MSS_PAYMENTS_CACHE_KEY);
    if (!raw) {
      localStorage.setItem(MSS_PAYMENTS_CACHE_KEY, JSON.stringify([]));
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCachedPayments(payments: MSSPayment[]): void {
  localStorage.setItem(MSS_PAYMENTS_CACHE_KEY, JSON.stringify(payments));
}

function getCachedSchedules(): MSSInstallmentScheduleItem[] {
  try {
    const raw = localStorage.getItem(MSS_SCHEDULES_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCachedSchedules(schedules: MSSInstallmentScheduleItem[]): void {
  localStorage.setItem(MSS_SCHEDULES_CACHE_KEY, JSON.stringify(schedules));
}

/**
 * Authoritative financial calculation for MSS invoices
 */
export function computeMSSInvoicePaymentStatus(
  totalAmount: number,
  payments: MSSPayment[],
  dueDate?: string | null,
  schedule: MSSInstallmentScheduleItem[] = []
): { paidAmount: number; remainingBalance: number; paymentStatus: MSSPaymentStatus } {
  const netPaid = roundMoney(
    payments.reduce((sum, p) => sum + (p.amount || 0), 0)
  );
  const remainingBalance = Math.max(0, roundMoney(totalAmount - netPaid));

  let paymentStatus: MSSPaymentStatus;
  const today = getTodayLocalDateString();

  if (remainingBalance <= 0.001) {
    paymentStatus = 'PAID';
  } else {
    let isOverdue = false;
    if (dueDate && dueDate < today) {
      isOverdue = true;
    }
    if (!isOverdue && schedule.length > 0) {
      const sorted = [...schedule].sort(
        (a, b) => a.installment_number - b.installment_number || a.due_date.localeCompare(b.due_date)
      );
      let cumExpected = 0;
      for (const item of sorted) {
        cumExpected += item.expected_amount;
        if (item.due_date < today && roundMoney(netPaid) < roundMoney(cumExpected)) {
          isOverdue = true;
          break;
        }
      }
    }

    if (isOverdue) {
      paymentStatus = 'OVERDUE';
    } else if (netPaid > 0) {
      paymentStatus = 'PARTIALLY_PAID';
    } else {
      paymentStatus = 'UNPAID';
    }
  }

  return {
    paidAmount: netPaid,
    remainingBalance,
    paymentStatus,
  };
}

export const mssCommerceService = {
  /**
   * Fetch all MSS invoices with model metadata and offline caching
   */
  async getInvoices(filters?: {
    query?: string;
    sellingBranch?: string;
    sourceBranch?: string;
    isReturned?: boolean;
    startDate?: string;
    endDate?: string;
    paymentStatus?: string;
  }): Promise<MSSInvoice[]> {
    let invoices: MSSInvoice[] = [];
    let isCloudFetched = false;

    // Load models to enrich
    const models = await mssCatalogService.getModels();
    const modelMap = new Map(models.map(m => [m.id, m]));

    try {
      let { data, error } = await supabase
        .from('mss_invoices')
        .select('*, items:mss_invoice_items(*, allocated_units:mss_invoice_item_units(device_id, unit_cost, unit_list_price, is_active))')
        .order('sale_date', { ascending: false });

      if (error && isMissingUnitSchemaError(error)) {
        const retry = await supabase
          .from('mss_invoices')
          .select('*, items:mss_invoice_items(*)')
          .order('sale_date', { ascending: false });
        data = retry.data;
        error = retry.error;
      }

      if (!error && Array.isArray(data)) {
        const localCached = getCachedInvoices();
        const localCachedMap = new Map<string, MSSInvoice>();
        for (const li of localCached) {
          if (li.id) localCachedMap.set(li.id, li);
          if (li.invoice_number) localCachedMap.set(li.invoice_number, li);
        }

        const cloudInvoices: MSSInvoice[] = data.map((row: any) => {
          let mappedItems: MSSInvoiceItem[] | undefined = undefined;
          const localMatch = localCachedMap.get(row.id) || localCachedMap.get(row.invoice_number);
          if (Array.isArray(row.items) && row.items.length > 0) {
            mappedItems = row.items.map((it: any) => {
              const itemModel = modelMap.get(it.model_id);
              const localItemMatch = localMatch?.items?.find(
                (li) =>
                  li.id === it.id ||
                  (it.device_id &&
                    li.device_id === it.device_id &&
                    (li.serial_number || null) === (it.serial_number || null))
              );
              const resolvedNotes =
                it.notes !== undefined
                  ? (typeof it.notes === 'string' && it.notes.trim() ? it.notes : null)
                  : (localItemMatch?.notes ?? null);

              const cloudAllocatedUnits = Array.isArray(it.allocated_units)
                ? it.allocated_units
                    .filter((au: any) => au && au.device_id)
                    .map((au: any) => ({
                      device_id: String(au.device_id),
                      unit_cost: Number(au.unit_cost) || 0,
                      unit_list_price: Number(au.unit_list_price) || 0,
                    }))
                : undefined;

              const resolvedAllocatedIds =
                cloudAllocatedUnits && cloudAllocatedUnits.length > 0
                  ? cloudAllocatedUnits.map((u: any) => u.device_id)
                  : localItemMatch?.allocated_unit_ids;

              return {
                id: it.id,
                invoice_id: it.invoice_id,
                device_id: it.device_id,
                allocated_unit_ids: resolvedAllocatedIds,
                allocated_units: cloudAllocatedUnits || localItemMatch?.allocated_units,
                model_id: it.model_id,
                serial_number: it.serial_number,
                is_serialized: it.is_serialized ?? Boolean(it.serial_number),
                quantity: Number(it.quantity) || 1,
                unit_price: Number(it.unit_price) || 0,
                list_price_snapshot: Number(it.list_price_snapshot) || 0,
                discount_amount: Number(it.discount_amount) || 0,
                actual_sale_price: Number(it.actual_sale_price) || 0,
                cost_snapshot: Number(it.cost_snapshot) || 0,
                gross_profit: Number(it.gross_profit) || 0,
                source_branch: it.source_branch,
                notes: resolvedNotes,
                brand: itemModel?.brand || '',
                model_name: itemModel?.model_name || '',
                category: itemModel?.category,
                processor: itemModel?.processor,
                gpu: itemModel?.gpu,
                ram: itemModel?.ram,
                storage: itemModel?.storage,
                screen_size: itemModel?.screen_size,
              };
            });
          } else {
            // Check if local cache has preserved multi-device items for this invoice
            if (localMatch && Array.isArray(localMatch.items) && localMatch.items.length > 0) {
              mappedItems = localMatch.items;
            }
          }

          const totalUnits = mappedItems && mappedItems.length > 0
            ? mappedItems.reduce((s, it) => s + (it.quantity || 1), 0)
            : Number(row.items_count) || 1;

          const totalSub = mappedItems && mappedItems.length > 0
            ? mappedItems.reduce((s, it) => s + (it.list_price_snapshot || it.actual_sale_price), 0)
            : Number(row.subtotal) || Number(row.actual_sale_price) || 0;

          return {
            id: row.id,
            invoice_number: row.invoice_number,
            device_id: row.device_id,
            serial_number: row.serial_number,
            model_id: row.model_id,
            selling_branch: row.selling_branch as MSSStockLocation,
            source_branch: row.source_branch as MSSStockLocation,
            list_price_snapshot: Number(row.list_price_snapshot) || 0,
            discount_amount: Number(row.discount_amount) || 0,
            actual_sale_price: Number(row.actual_sale_price) || 0,
            cost_snapshot: Number(row.cost_snapshot) || 0,
            gross_profit: Number(row.gross_profit) || 0,
            customer_name: row.customer_name || null,
            customer_phone: row.customer_phone || null,
            warranty_period: row.warranty_period || 'ضمان شهر كامل',
            notes: row.notes || null,
            sale_date: row.sale_date,
            is_returned: Boolean(row.is_returned),
            created_at: row.created_at,
            updated_at: row.updated_at,
            payment_type: (row.payment_type as MSSPaymentType) || 'FULL',
            payment_status: (row.payment_status as MSSPaymentStatus) || 'PAID',
            paid_amount: Number(row.paid_amount) || Number(row.actual_sale_price) || 0,
            remaining_balance: Number(row.remaining_balance) || 0,
            due_date: row.due_date || null,
            installments_count: Number(row.installments_count) || 0,
            subtotal: totalSub,
            items_count: totalUnits,
            items: mappedItems,
          };
        });

        // Retrieve pending outbox operations to preserve legitimate unsynced offline sales
        let pendingLocalInvoices: MSSInvoice[] = [];
        try {
          const outbox = await mssSyncService.getOutbox();
          const pendingSaleOps = outbox.filter(
            op => op.type === 'SALE_CREATE' && (op.status === 'PENDING' || op.status === 'FAILED')
          );
          const pendingInvoiceNumbers = new Set(
            pendingSaleOps.map(op => op.payload?.invoice_number).filter(Boolean)
          );
          const pendingInvoiceIds = new Set(
            pendingSaleOps.map(op => op.payload?.id).filter(Boolean)
          );

          const localCached = getCachedInvoices();
          pendingLocalInvoices = localCached.filter(
            li => pendingInvoiceNumbers.has(li.invoice_number) || pendingInvoiceIds.has(li.id)
          );
        } catch (syncErr) {
          console.warn('Failed to inspect pending outbox for invoices:', syncErr);
        }

        const cloudInvoiceNumbers = new Set(cloudInvoices.map(ci => ci.invoice_number));
        const cloudInvoiceIds = new Set(cloudInvoices.map(ci => ci.id));

        const mergedMap = new Map<string, MSSInvoice>();
        // 1. Authoritative cloud invoices take precedence
        for (const ci of cloudInvoices) {
          mergedMap.set(ci.invoice_number, ci);
        }
        // 2. Add legitimate unsynced offline invoices not yet in cloud
        for (const pi of pendingLocalInvoices) {
          if (!cloudInvoiceNumbers.has(pi.invoice_number) && !cloudInvoiceIds.has(pi.id)) {
            mergedMap.set(pi.invoice_number, pi);
          }
        }

        invoices = Array.from(mergedMap.values());
        saveCachedInvoices(invoices);
        isCloudFetched = true;
      }
    } catch (err) {
      console.warn('Supabase fetch invoices failed, using local cache:', err);
    }

    if (!isCloudFetched) {
      invoices = getCachedInvoices();
    }

    const allPayments = getCachedPayments();
    const allSchedules = getCachedSchedules();

    // Attach enriched metadata & dynamically recompute payment statuses
    invoices = invoices.map(inv => {
      const m = modelMap.get(inv.model_id);
      const invPayments = allPayments.filter(p => p.invoice_id === inv.id || p.invoice_id === inv.invoice_number);
      const invSchedules = allSchedules.filter(s => s.invoice_id === inv.id || s.invoice_id === inv.invoice_number);

      const metrics = computeMSSInvoicePaymentStatus(
        inv.actual_sale_price,
        invPayments,
        inv.due_date,
        invSchedules
      );

      return {
        ...inv,
        brand: m?.brand || '',
        model_name: m?.model_name || 'جهاز لابتوب / شاشة',
        category: m?.category || 'أخرى',
        processor: m?.processor || null,
        gpu: m?.gpu || null,
        ram: m?.ram || null,
        storage: m?.storage || null,
        screen_size: m?.screen_size || null,
        payment_type: inv.payment_type || 'FULL',
        payment_status: metrics.paymentStatus,
        paid_amount: metrics.paidAmount,
        remaining_balance: metrics.remainingBalance,
        installments_count: invSchedules.length > 0 ? invSchedules.length : inv.installments_count || 0,
        payments: invPayments,
        installment_schedule: invSchedules,
      };
    });

    // Apply filters
    if (filters?.sellingBranch && filters.sellingBranch !== 'ALL') {
      invoices = invoices.filter(inv => inv.selling_branch === filters.sellingBranch);
    }

    if (filters?.sourceBranch && filters.sourceBranch !== 'ALL') {
      invoices = invoices.filter(inv => inv.source_branch === filters.sourceBranch);
    }

    if (filters?.isReturned !== undefined) {
      invoices = invoices.filter(inv => inv.is_returned === filters.isReturned);
    }

    if (filters?.paymentStatus && filters.paymentStatus !== 'ALL') {
      invoices = invoices.filter(inv => inv.payment_status === filters.paymentStatus);
    }

    if (filters?.startDate || filters?.endDate) {
      const validation = validateDateRange(filters.startDate, filters.endDate);
      const safeStart = validation.sanitizedStart;
      const safeEnd = validation.sanitizedEnd;
      if (safeStart) {
        invoices = invoices.filter(inv => inv.sale_date && inv.sale_date.substring(0, 10) >= safeStart);
      }
      if (safeEnd) {
        invoices = invoices.filter(inv => inv.sale_date && inv.sale_date.substring(0, 10) <= safeEnd);
      }
    }

    if (filters?.query && filters.query.trim()) {
      const q = filters.query.trim().toLowerCase();
      invoices = invoices.filter(
        inv =>
          inv.invoice_number.toLowerCase().includes(q) ||
          (inv.serial_number && inv.serial_number.toLowerCase().includes(q)) ||
          inv.model_name?.toLowerCase().includes(q) ||
          inv.brand?.toLowerCase().includes(q) ||
          (inv.customer_name && inv.customer_name.toLowerCase().includes(q)) ||
          (inv.customer_phone && inv.customer_phone.includes(q))
      );
    }

    return invoices;
  },

  /**
   * Get single invoice by ID
   */
  async getInvoiceById(id: string): Promise<MSSInvoice | null> {
    const list = await this.getInvoices();
    return list.find(inv => inv.id === id) || null;
  },

  /**
   * Get single invoice by Invoice Number
   */
  async getInvoiceByNumber(invoiceNumber: string): Promise<MSSInvoice | null> {
    const q = invoiceNumber.trim().toUpperCase();
    const list = await this.getInvoices();
    return list.find(inv => inv.invoice_number.toUpperCase() === q) || null;
  },

  /**
   * Generate next sequential invoice number (e.g. MSS-INV-102)
   */
  async getNextInvoiceNumber(): Promise<string> {
    const invoices = await this.getInvoices();
    if (invoices.length === 0) return 'MSS-INV-101';

    let maxNum = 100;
    invoices.forEach(inv => {
      const match = inv.invoice_number.match(/MSS-INV-(\d+)/i);
      if (match) {
        const n = parseInt(match[1], 10);
        if (!isNaN(n) && n > maxNum) maxNum = n;
      }
    });

    return `MSS-INV-${maxNum + 1}`;
  },

  /**
   * Confirm and finalize an MSS device sale (Supports single or multi-device invoices)
   * Accurately enforces:
   * - Selling Branch vs Stock-Source Branch (Rule 9 & Section 16)
   * - Price Snapshots: list price, cost, discount, actual price, gross profit (Rule 8 & Section 17)
   * - Multi-Device Line Items: preserves unique serial, model, cost & price per device
   * - Non-serialized bulk stock support (model & quantity)
   * - Duplicate serialized device prevention
   * - Atomic inventory status/quantity deductions
   */
  async confirmSale(input: NewMSSSaleInput): Promise<MSSInvoice> {
    const activeLocations = await mssOperationalService.getActiveLocationNames();
    if (!activeLocations.includes(input.selling_branch)) {
      throw new Error(`فرع البيع غير صالح (${input.selling_branch}). الفروع المتاحة: ${activeLocations.join('، ')}`);
    }

    // 1. Normalize line items: single-device vs multi-device
    let rawItems: NewMSSSaleItemInput[] = [];
    if (Array.isArray(input.items) && input.items.length > 0) {
      rawItems = input.items;
    } else if (input.device_id) {
      rawItems = [
        {
          device_id: input.device_id,
          quantity: input.quantity,
          actual_sale_price: Number(input.actual_sale_price) || 0,
          discount_amount: input.discount_amount,
        },
      ];
    } else {
      throw new Error('يجب تحديد جهاز واحد على الأقل لإتمام البيع');
    }

    // 2. Prevent duplicate selection of serialized devices
    const seenDeviceIds = new Set<string>();
    const seenSerials = new Set<string>();
    for (const it of rawItems) {
      if (it.device_id) {
        if (seenDeviceIds.has(it.device_id)) {
          throw new Error('يمنع تكرار اختيار نفس الجهاز المسلسل في الفاتورة');
        }
        seenDeviceIds.add(it.device_id);
      }
      if (it.serial_number && it.serial_number.trim()) {
        const cleanSN = it.serial_number.trim().toUpperCase();
        if (seenSerials.has(cleanSN)) {
          throw new Error(`يمنع تكرار الجهاز بالسيريال (${cleanSN}) في نفس الفاتورة`);
        }
        seenSerials.add(cleanSN);
      }
    }

    // 3. Validate stock availability and allocate exact internal units
    interface ProcessedSaleItem {
      device: any;
      isSerialized: boolean;
      availableQty: number;
      quantity: number;
      unitPrice: number;
      listPriceSnapshot: number;
      actualSalePrice: number;
      discountAmount: number;
      costSnapshot: number;
      grossProfit: number;
      sourceBranch: MSSStockLocation;
      notes: string | null;
      allocations: UnitAllocationPick[];
      allocatedUnitIds: string[];
      allocatedUnits: Array<{ device_id: string; unit_cost: number; unit_list_price: number }>;
      activeReservation?: MSSReservation;
      alreadyDeductedByReservation?: boolean;
    }

    const processedItems: ProcessedSaleItem[] = [];
    const allDevices = await mssInventoryService.getDevices();
    const deviceLookup = new Map(allDevices.map(d => [d.id, d]));
    const claimedUnitIdsInThisSale = new Set<string>();
    const reservations = await this.getReservations();
    const explicitReservation = input.reservation_id
      ? reservations.find(r => r.id === input.reservation_id && r.status === 'ACTIVE')
      : undefined;

    for (const item of rawItems) {
      if (!item.device_id) {
        throw new Error('يجب تحديد الجهاز أو دفعة المخزون لإتمام البيع');
      }

      const device = deviceLookup.get(item.device_id) || (await mssInventoryService.getDeviceById(item.device_id));
      if (!device) {
        throw new Error('أحد الأجهزة المحددة غير موجود في المخزون');
      }

      if (device.status === 'SOLD') {
        const serialDisplay = device.serial_number ? `بالسيريال (${device.serial_number})` : '';
        throw new Error(`الجهاز ${serialDisplay} مباع مسبقاً ولا يمكن بيعه مجدداً.`);
      }

      let activeRes: MSSReservation | undefined = explicitReservation;
      let alreadyDeductedByReservation = false;

      if (device.status === 'RESERVED') {
        if (!activeRes) {
          activeRes = reservations.find(
            r =>
              (r.device_id === device.id ||
                (Boolean(device.serial_number) && r.serial_number === device.serial_number) ||
                (Array.isArray(r.items) &&
                  r.items.some(
                    ri =>
                      ri.device_id === device.id ||
                      (Array.isArray(ri.allocated_unit_ids) && ri.allocated_unit_ids.includes(device.id))
                  ))) &&
              r.status === 'ACTIVE'
          );
        }
        if (activeRes) {
          const saleCustomer = input.customer_name?.trim() || '';
          if (!saleCustomer || !activeRes.customer_name.includes(saleCustomer)) {
            throw new Error(
              `الجهاز محجوز حالياً للعميل (${activeRes.customer_name}) بحجز رقم ${activeRes.reservation_number}. يجب إتمام البيع عبر الحجز أو إلغاء الحجز أولاً.`
            );
          }
        } else {
          throw new Error('الجهاز محجوز حالياً ولا يمكن بيعه مباشرة');
        }
      }

      const isSerializedUnit = isSerializedDevice(device);
      const isBulk = !isSerializedUnit || Boolean(device.quantity && device.quantity > 1);
      let reqQuantity = 1;
      if (isBulk) {
        if (item.quantity === undefined || item.quantity === null) {
          reqQuantity = 1;
        } else {
          const rawQ = typeof item.quantity === 'string' && (item.quantity as string).trim() === '' ? NaN : Number(item.quantity);
          if (isNaN(rawQ) || rawQ <= 0 || !Number.isInteger(rawQ)) {
            throw new Error(
              `كمية الموديل (${device.model_name || ''}) غير صالحة (${item.quantity}). يجب إدخال عدد صحيح موجب أكبر من الصفر وبدون كسور.`
            );
          }
          reqQuantity = rawQ;
        }
      } else {
        if (item.quantity !== undefined && item.quantity !== null && Number(item.quantity) !== 1) {
          throw new Error('الأجهزة المسلسلة تباع كوحدة واحدة فقط لكل سيريال.');
        }
        reqQuantity = 1;
      }

      const sourceBranch = item.source_branch || device.stock_location;
      const targetAllocStatus =
        activeRes && device.status === 'RESERVED' ? 'RESERVED' : 'AVAILABLE';

      let allocations: UnitAllocationPick[] = [];
      let availableQty = 0;

      if (isSerializedUnit) {
        if (claimedUnitIdsInThisSale.has(device.id)) {
          throw new Error(`يمنع تكرار الجهاز بالسيريال (${device.serial_number}) في نفس الفاتورة`);
        }
        availableQty = 1;
        allocations = [{ device, takeQty: 1, isLegacyBulkRow: false }];
        claimedUnitIdsInThisSale.add(device.id);
      } else if (explicitReservation && device.status === 'AVAILABLE') {
        // Check if reservation has unit-level allocated_unit_ids first
        const resItem = explicitReservation.items?.find(
          ri =>
            ri.device_id === device.id ||
            (ri.model_id === device.model_id && ri.source_branch === sourceBranch)
        );
        const reservedUnitIds = resItem?.allocated_unit_ids || [];
        if (reservedUnitIds.length > 0) {
          const matchedResUnits = reservedUnitIds
            .map(uid => deviceLookup.get(uid))
            .filter(
              (u): u is MSSDevice =>
                Boolean(u && u.status === 'RESERVED' && !claimedUnitIdsInThisSale.has(u.id))
            );
          if (matchedResUnits.length >= reqQuantity) {
            allocations = matchedResUnits.slice(0, reqQuantity).map(u => {
              claimedUnitIdsInThisSale.add(u.id);
              return { device: u, takeQty: 1, isLegacyBulkRow: false };
            });
            availableQty = matchedResUnits.length;
          }
        }
        if (allocations.length === 0) {
          // Legacy partial bulk reservation already decremented `device.quantity` at reservation creation
          alreadyDeductedByReservation = true;
          availableQty = reqQuantity;
        }
      }

      if (!isSerializedUnit && !alreadyDeductedByReservation && allocations.length === 0) {
        const unclaimedDevices = allDevices.filter(d => !claimedUnitIdsInThisSale.has(d.id));
        const matchingPool = unclaimedDevices.filter(
          d =>
            d.model_id === (item.model_id || device.model_id) &&
            d.stock_location === sourceBranch &&
            d.status === targetAllocStatus &&
            !isSerializedDevice(d)
        );
        availableQty = matchingPool.reduce((sum, d) => sum + getUnitQuantity(d), 0);

        if (reqQuantity > availableQty) {
          throw new Error(
            `الكمية المطلوبة (${reqQuantity}) أكبر من المخزون المتاح (${availableQty}) للموديل (${device.model_name || ''})`
          );
        }

        allocations = selectUnitsForQuantity({
          devices: unclaimedDevices,
          modelId: item.model_id || device.model_id,
          branch: sourceBranch,
          status: targetAllocStatus,
          requestedQty: reqQuantity,
          preferredDeviceIds: [device.id],
        });

        const totalAllocated = allocations.reduce((s, a) => s + a.takeQty, 0);
        if (totalAllocated < reqQuantity) {
          throw new Error(
            `الكمية المطلوبة (${reqQuantity}) أكبر من المخزون المتاح (${totalAllocated}) للموديل (${device.model_name || ''})`
          );
        }

        for (const a of allocations) {
          if (!a.isLegacyBulkRow) {
            claimedUnitIdsInThisSale.add(a.device.id);
          }
        }
      }

      const unitPrice =
        item.unit_price !== undefined
          ? Number(item.unit_price)
          : item.actual_sale_price !== undefined
          ? Number(item.actual_sale_price) / reqQuantity
          : device.list_price;

      const listPriceSnapshot =
        (item.list_price !== undefined ? Number(item.list_price) : device.list_price) * reqQuantity;

      const actualSalePrice =
        item.actual_sale_price !== undefined ? Number(item.actual_sale_price) : unitPrice * reqQuantity;

      if (actualSalePrice < 0) {
        throw new Error('سعر البيع الفعلي لا يمكن أن يكون سالباً');
      }

      const discountAmount =
        item.discount_amount !== undefined
          ? Number(item.discount_amount)
          : Math.max(0, listPriceSnapshot - actualSalePrice);

      const costSnapshot =
        allocations.length > 0
          ? computeAllocatedUnitsCost(allocations)
          : device.purchase_cost * reqQuantity;
      const grossProfit = actualSalePrice - costSnapshot;
      const itemNotes =
        typeof item.notes === 'string' && item.notes.trim() ? item.notes.trim() : null;

      const unitPicksOnly = allocations.filter(a => !a.isLegacyBulkRow);
      const allocatedUnitIds = unitPicksOnly.map(a => a.device.id);
      const allocatedUnits = unitPicksOnly.map(a => ({
        device_id: a.device.id,
        unit_cost: Number(a.device.purchase_cost) || 0,
        unit_list_price: Number(a.device.list_price) || 0,
      }));

      processedItems.push({
        device,
        isSerialized: isSerializedUnit,
        availableQty,
        quantity: reqQuantity,
        unitPrice,
        listPriceSnapshot,
        actualSalePrice,
        discountAmount,
        costSnapshot,
        grossProfit,
        sourceBranch,
        notes: itemNotes,
        allocations,
        allocatedUnitIds,
        allocatedUnits,
        activeReservation: activeRes,
        alreadyDeductedByReservation,
      });
    }

    // 4. Compute totals across all line items
    const totalListPrice = processedItems.reduce((s, it) => s + it.listPriceSnapshot, 0);
    const totalActualSalePrice = processedItems.reduce((s, it) => s + it.actualSalePrice, 0);
    const totalCostSnapshot = processedItems.reduce((s, it) => s + it.costSnapshot, 0);
    const totalDiscountAmount =
      processedItems.reduce((s, it) => s + it.discountAmount, 0) +
      (input.discount_amount && input.items ? Number(input.discount_amount) : 0);
    const totalGrossProfit = totalActualSalePrice - totalCostSnapshot;
    const totalUnitsCount = processedItems.reduce((s, it) => s + it.quantity, 0);

    const invoiceNumber = await this.getNextInvoiceNumber();
    const now = new Date().toISOString();
    const newId = generateUUID();

    // 5. Construct line items (1 row per invoice item; unit mappings stored separately)
    const constructedItems: MSSInvoiceItem[] = processedItems.map((p, idx) => ({
      id: generateUUID(),
      invoice_id: newId,
      device_id: p.allocatedUnitIds[0] || p.device.id,
      allocated_unit_ids: p.allocatedUnitIds,
      allocated_units: p.allocatedUnits,
      model_id: p.device.model_id,
      serial_number: p.device.serial_number || null,
      is_serialized: p.device.is_serialized ?? Boolean(p.device.serial_number),
      quantity: p.quantity,
      list_price_snapshot: p.listPriceSnapshot,
      unit_price: p.unitPrice,
      discount_amount: p.discountAmount,
      actual_sale_price: p.actualSalePrice,
      cost_snapshot: p.costSnapshot,
      gross_profit: p.grossProfit,
      source_branch: p.sourceBranch,
      notes: p.notes,
      brand: p.device.brand,
      model_name: p.device.model_name,
      category: p.device.category,
      processor: p.device.model?.processor,
      gpu: p.device.model?.gpu,
      ram: p.device.model?.ram,
      storage: p.device.model?.storage,
      screen_size: p.device.model?.screen_size,
    }));

    // 6. Deferred & Installment Calculation
    const paymentType: MSSPaymentType = input.payment_type || 'FULL';
    let paidAmount = 0;
    let remainingBalance = 0;
    let paymentStatus: MSSPaymentStatus = 'PAID';
    const initialPaymentsToStore: MSSPayment[] = [];
    const schedulesToStore: MSSInstallmentScheduleItem[] = [];

    if (paymentType === 'DEFERRED') {
      const initialPayment = input.initial_payment !== undefined ? Number(input.initial_payment) : 0;
      if (isNaN(initialPayment) || initialPayment < 0) {
        throw new Error('الدفعة المقدمة لا يمكن أن تكون سالبة');
      }
      if (roundMoney(initialPayment) > totalActualSalePrice) {
        throw new Error('الدفعة المقدمة لا يمكن أن تتجاوز إجمالي سعر البيع الفعلي');
      }

      paidAmount = roundMoney(initialPayment);
      remainingBalance = roundMoney(totalActualSalePrice - paidAmount);

      if (input.installments && input.installments.length > 0) {
        for (const inst of input.installments) {
          if (!inst.due_date) throw new Error('تاريخ استحقاق القسط مطلوب');
          if (inst.expected_amount <= 0) throw new Error('مبلغ القسط المتوقع يجب أن يكون أكبر من صفر');
          schedulesToStore.push({
            id: 'sch-mss-' + Math.random().toString(36).substring(2, 9),
            invoice_id: newId,
            installment_number: inst.installment_number,
            due_date: inst.due_date,
            expected_amount: roundMoney(inst.expected_amount),
            notes: inst.notes || null,
            created_at: now,
          });
        }
      }

      if (paidAmount > 0) {
        initialPaymentsToStore.push({
          id: 'pay-mss-' + Math.random().toString(36).substring(2, 9) + '-' + Date.now().toString(36),
          invoice_id: newId,
          amount: paidAmount,
          payment_date: now.substring(0, 10),
          payment_method: input.payment_method?.trim() || 'نقدي',
          notes: 'دفعة أولى عند البيع بالتقسيط / الأجل',
          recorded_by: null,
          is_reversal: false,
          created_at: now,
        });
      }

      const nextDue = input.due_date || (schedulesToStore[0]?.due_date ?? null);
      const metrics = computeMSSInvoicePaymentStatus(totalActualSalePrice, initialPaymentsToStore, nextDue, schedulesToStore);
      paymentStatus = metrics.paymentStatus;
    } else {
      paidAmount = totalActualSalePrice;
      remainingBalance = 0;
      paymentStatus = 'PAID';

      if (totalActualSalePrice > 0) {
        initialPaymentsToStore.push({
          id: 'pay-mss-' + Math.random().toString(36).substring(2, 9) + '-' + Date.now().toString(36),
          invoice_id: newId,
          amount: totalActualSalePrice,
          payment_date: now.substring(0, 10),
          payment_method: input.payment_method?.trim() || 'نقدي',
          notes: 'سداد كامل عند تأكيد البيع',
          recorded_by: null,
          is_reversal: false,
          created_at: now,
        });
      }
    }

    const nextDueDate = input.due_date || (schedulesToStore[0]?.due_date ?? null);
    const firstDev = processedItems[0].device;
    const device = firstDev;

    const newInvoice: MSSInvoice = {
      id: newId,
      invoice_number: invoiceNumber,
      device_id: device.id,
      serial_number: processedItems.length === 1 ? device.serial_number : null,
      model_id: device.model_id,
      selling_branch: input.selling_branch,
      source_branch: processedItems[0].sourceBranch,
      list_price_snapshot: processedItems.length === 1 ? processedItems[0].listPriceSnapshot : totalListPrice,
      discount_amount: totalDiscountAmount,
      actual_sale_price: totalActualSalePrice,
      cost_snapshot: totalCostSnapshot,
      gross_profit: totalGrossProfit,
      subtotal: input.subtotal !== undefined ? Number(input.subtotal) : totalListPrice,
      items_count: totalUnitsCount,
      items: constructedItems,
      customer_name: input.customer_name?.trim() || null,
      customer_phone: input.customer_phone?.trim() || null,
      warranty_period: input.warranty_period?.trim() || 'ضمان شهر كامل',
      notes: input.notes?.trim() || null,
      sale_date: now,
      is_returned: false,
      created_at: now,
      updated_at: now,
      brand: device.brand,
      model_name: device.model_name,
      category: device.category,
      processor: device.model?.processor,
      gpu: device.model?.gpu,
      ram: device.model?.ram,
      storage: device.model?.storage,
      screen_size: device.model?.screen_size,
      payment_type: paymentType,
      payment_status: paymentStatus,
      paid_amount: paidAmount,
      remaining_balance: remainingBalance,
      due_date: nextDueDate,
      installments_count: schedulesToStore.length,
      payments: initialPaymentsToStore,
      installment_schedule: schedulesToStore,
    };

    // 7. Remote insert to Supabase
    try {
      const { data, error } = await supabase
        .from('mss_invoices')
        .insert({
          invoice_number: newInvoice.invoice_number,
          device_id: newInvoice.device_id,
          serial_number: newInvoice.serial_number,
          model_id: newInvoice.model_id,
          selling_branch: newInvoice.selling_branch,
          source_branch: newInvoice.source_branch,
          list_price_snapshot: newInvoice.list_price_snapshot,
          discount_amount: newInvoice.discount_amount,
          actual_sale_price: newInvoice.actual_sale_price,
          cost_snapshot: newInvoice.cost_snapshot,
          gross_profit: newInvoice.gross_profit,
          customer_name: newInvoice.customer_name,
          customer_phone: newInvoice.customer_phone,
          warranty_period: newInvoice.warranty_period,
          notes: newInvoice.notes,
          sale_date: newInvoice.sale_date,
          is_returned: false,
          payment_type: newInvoice.payment_type,
          payment_status: newInvoice.payment_status,
          paid_amount: newInvoice.paid_amount,
          remaining_balance: newInvoice.remaining_balance,
          due_date: newInvoice.due_date,
          installments_count: newInvoice.installments_count,
          subtotal: newInvoice.subtotal,
          items_count: newInvoice.items_count,
        })
        .select()
        .single();

      if (!error && data) {
        newInvoice.id = data.id;
        newInvoice.created_at = data.created_at;
        newInvoice.updated_at = data.updated_at;
        initialPaymentsToStore.forEach(p => (p.invoice_id = data.id));
        schedulesToStore.forEach(s => (s.invoice_id = data.id));
        constructedItems.forEach(it => (it.invoice_id = data.id));

        const itemRowsWithNotes = constructedItems.map(it => ({
          id: it.id,
          invoice_id: data.id,
          device_id: it.device_id || null,
          model_id: it.model_id,
          serial_number: it.serial_number || null,
          quantity: it.quantity,
          list_price_snapshot: it.list_price_snapshot,
          unit_price: it.unit_price,
          discount_amount: it.discount_amount,
          actual_sale_price: it.actual_sale_price,
          cost_snapshot: it.cost_snapshot,
          gross_profit: it.gross_profit,
          source_branch: it.source_branch,
          notes: it.notes || null,
        }));

        const { error: itemsError } = await supabase.from('mss_invoice_items').insert(itemRowsWithNotes);
        let finalItemsError = itemsError;

        if (finalItemsError && isMissingNotesColumnError(finalItemsError)) {
          console.warn('mss_invoice_items.notes column missing remotely; retrying insert without notes column and keeping notes locally');
          const fallbackRows = itemRowsWithNotes.map(({ notes: _n, ...rest }) => rest);
          const retryRes = await supabase.from('mss_invoice_items').insert(fallbackRows);
          finalItemsError = retryRes.error;
        }

        if (finalItemsError) {
          console.error('CRITICAL: Supabase mss_invoice_items insert failed:', finalItemsError);
        }
      }
    } catch (err) {
      console.warn('Supabase insert invoice failed, cached locally:', err);
    }

    // 8. Atomically allocate & deduct units, link mss_invoice_item_units, and fulfill reservations
    const deductedRemoteMap: Record<string, boolean> = {};
    const appliedSnapshots: Array<{ id: string; status: any; quantity?: number }> = [];
    const remoteUnitLinkRows: Array<{
      invoice_item_id: string;
      invoice_id: string;
      device_id: string;
      model_id: string;
      unit_cost: number;
      unit_list_price: number;
      is_active: boolean;
    }> = [];

    try {
      for (let itemIdx = 0; itemIdx < processedItems.length; itemIdx++) {
        const p = processedItems[itemIdx];
        const lineItem = constructedItems[itemIdx];

        if (p.alreadyDeductedByReservation) {
          deductedRemoteMap[p.device.id] = true;
        } else {
          for (const alloc of p.allocations) {
            appliedSnapshots.push({
              id: alloc.device.id,
              status: alloc.device.status,
              quantity: alloc.device.quantity,
            });

            if (!alloc.isLegacyBulkRow) {
              const updatedDev = await mssInventoryService.updateDevice(alloc.device.id, {
                status: 'SOLD',
                quantity: 1,
              });
              deductedRemoteMap[alloc.device.id] = Boolean(updatedDev._synced);
              remoteUnitLinkRows.push({
                invoice_item_id: lineItem.id,
                invoice_id: newInvoice.id,
                device_id: alloc.device.id,
                model_id: p.device.model_id,
                unit_cost: Number(alloc.device.purchase_cost) || 0,
                unit_list_price: Number(alloc.device.list_price) || 0,
                is_active: true,
              });
            } else {
              // Legacy multi-quantity lot partial or full deduction
              const rowAvail = getUnitQuantity(alloc.device);
              const remainingQty = rowAvail - alloc.takeQty;
              let updatedDev: MSSDevice;
              if (remainingQty > 0) {
                updatedDev = await mssInventoryService.updateDevice(alloc.device.id, {
                  quantity: remainingQty,
                  status: 'AVAILABLE',
                });
              } else {
                updatedDev = await mssInventoryService.updateDevice(alloc.device.id, {
                  status: 'SOLD',
                  quantity: Math.max(1, rowAvail),
                });
              }
              deductedRemoteMap[alloc.device.id] = Boolean(updatedDev._synced);
            }
          }
        }

        if (p.activeReservation) {
          try {
            await supabase
              .from('mss_reservation_item_units')
              .update({ is_active: false })
              .eq('reservation_id', p.activeReservation.id);
          } catch {
            // Schema-safe ignore before migration
          }
          await this.updateReservationStatus(p.activeReservation.id, 'FULFILLED');
        }
      }

      // Persist unit-to-invoice-item link rows in Supabase when linking table exists
      if (remoteUnitLinkRows.length > 0) {
        try {
          const { error: linkErr } = await supabase
            .from('mss_invoice_item_units')
            .upsert(remoteUnitLinkRows, { onConflict: 'invoice_item_id,device_id' });
          if (linkErr && !isMissingUnitSchemaError(linkErr)) {
            console.warn('mss_invoice_item_units insert warning:', linkErr.message);
          }
        } catch {
          // Schema-safe fallback: outbox & local cache retain allocated_unit_ids
        }
      }
    } catch (deductErr) {
      // Rollback any earlier device updates in this sale so inventory stays consistent on failure
      for (const snap of appliedSnapshots.reverse()) {
        try {
          await mssInventoryService.updateDevice(snap.id, {
            status: snap.status,
            quantity: snap.quantity,
          });
        } catch (rbErr) {
          console.error('CRITICAL: Failed to rollback device after sale failure:', snap.id, rbErr);
        }
      }
      throw deductErr;
    }

    // 9. Update local caches
    const cached = getCachedInvoices();
    cached.unshift(newInvoice);
    saveCachedInvoices(cached);

    if (initialPaymentsToStore.length > 0) {
      saveCachedPayments([...getCachedPayments(), ...initialPaymentsToStore]);
    }

    if (schedulesToStore.length > 0) {
      saveCachedSchedules([...getCachedSchedules(), ...schedulesToStore]);
    }

    // 10. Queue in Outbox with explicit per-device remote deduction status to guarantee idempotency
    const outboxPayload = {
      ...newInvoice,
      items: constructedItems.map(it => ({ ...it })),
      _inventory_deducted_remote: Object.values(deductedRemoteMap).every(Boolean),
      _deducted_remote_map: deductedRemoteMap,
    };

    mssSyncService
      .queueOperation(
        'SALE_CREATE',
        outboxPayload,
        constructedItems.length > 1
          ? `بيع فاتورة متعددة (${constructedItems.length} أجهزة) برقم ${newInvoice.invoice_number}`
          : newInvoice.serial_number
          ? `بيع جهاز ${newInvoice.brand || ''} ${newInvoice.model_name || ''} بالسيريال (${newInvoice.serial_number}) بفاتورة رقم ${newInvoice.invoice_number}`
          : `بيع جهاز بدون سيريال ${newInvoice.brand || ''} ${newInvoice.model_name || ''} بفاتورة رقم ${newInvoice.invoice_number}`,
        newInvoice.selling_branch
      )
      .catch(console.warn);

    backupService.notifyDataChanged(`بيع أجهزة MSS: ${newInvoice.invoice_number}`);

    return newInvoice;
  },

  /**
   * Record a new customer payment for an existing MSS deferred invoice
   */
  async recordPayment(
    invoiceId: string,
    input: NewMSSPaymentInput
  ): Promise<{ invoice: MSSInvoice; payment: MSSPayment }> {
    const amount = roundMoney(Number(input.amount));
    if (isNaN(amount) || amount <= 0) {
      throw new Error('قيمة الدفعة المحصلة يجب أن تكون أكبر من صفر');
    }

    const allInvoices = getCachedInvoices();
    const invIndex = allInvoices.findIndex(inv => inv.id === invoiceId || inv.invoice_number === invoiceId);
    if (invIndex < 0) {
      throw new Error('الفاتورة غير موجودة');
    }

    const invoice = allInvoices[invIndex];
    const existingPayments = await this.getPayments(invoice.id);
    const existingSchedules = await this.getInstallmentSchedule(invoice.id);

    const currentMetrics = computeMSSInvoicePaymentStatus(
      invoice.actual_sale_price,
      existingPayments,
      invoice.due_date,
      existingSchedules
    );

    if (amount > roundMoney(currentMetrics.remainingBalance)) {
      throw new Error(
        `قيمة الدفعة (${amount} EGP) لا يمكن أن تتجاوز الرصيد المتبقي على الفاتورة (${currentMetrics.remainingBalance} EGP)`
      );
    }

    const now = new Date().toISOString();
    const newPayment: MSSPayment = {
      id: 'pay-mss-' + Math.random().toString(36).substring(2, 9) + '-' + Date.now().toString(36),
      invoice_id: invoice.id,
      amount,
      payment_date: input.payment_date || getTodayLocalDateString(),
      payment_method: input.payment_method || 'نقدي',
      notes: input.notes?.trim() || null,
      recorded_by: input.recorded_by || null,
      is_reversal: false,
      created_at: now,
    };

    // Try remote insert to Supabase
    try {
      const { data, error } = await supabase
        .from('mss_payments')
        .insert({
          invoice_id: newPayment.invoice_id,
          amount: newPayment.amount,
          payment_date: newPayment.payment_date,
          payment_method: newPayment.payment_method,
          notes: newPayment.notes,
          recorded_by: newPayment.recorded_by,
          is_reversal: false,
        })
        .select()
        .single();
      if (!error && data?.id) {
        newPayment.id = data.id;
      }
    } catch (err) {
      console.warn('Supabase insert payment failed, cached locally:', err);
    }

    // Save payment locally
    const allPayments = getCachedPayments();
    allPayments.push(newPayment);
    saveCachedPayments(allPayments);

    // Recompute invoice metrics
    const updatedPayments = [...existingPayments, newPayment];
    const newMetrics = computeMSSInvoicePaymentStatus(
      invoice.actual_sale_price,
      updatedPayments,
      invoice.due_date,
      existingSchedules
    );

    let nextDueDate = invoice.due_date;
    if (newMetrics.remainingBalance <= 0) {
      nextDueDate = null;
    } else if (existingSchedules.length > 0) {
      const sorted = [...existingSchedules].sort(
        (a, b) => a.installment_number - b.installment_number || a.due_date.localeCompare(b.due_date)
      );
      let cum = 0;
      for (const item of sorted) {
        cum += item.expected_amount;
        if (roundMoney(newMetrics.paidAmount) < roundMoney(cum)) {
          nextDueDate = item.due_date;
          break;
        }
      }
    }

    const updatedInvoice: MSSInvoice = {
      ...invoice,
      paid_amount: newMetrics.paidAmount,
      remaining_balance: newMetrics.remainingBalance,
      payment_status: newMetrics.paymentStatus,
      due_date: nextDueDate,
      payments: updatedPayments,
      installment_schedule: existingSchedules,
      updated_at: now,
    };

    // Try remote update in Supabase mss_invoices
    try {
      await supabase
        .from('mss_invoices')
        .update({
          paid_amount: updatedInvoice.paid_amount,
          remaining_balance: updatedInvoice.remaining_balance,
          payment_status: updatedInvoice.payment_status,
          due_date: updatedInvoice.due_date,
          updated_at: now,
        })
        .eq('id', invoice.id);
    } catch (err) {
      console.warn('Supabase update invoice balance failed, cached locally:', err);
    }

    allInvoices[invIndex] = updatedInvoice;
    saveCachedInvoices(allInvoices);

    // Queue in Outbox
    try {
      await mssSyncService.queueOperation(
        'PAYMENT_RECORD',
        { payment: newPayment, invoice_id: invoice.id, balances: newMetrics },
        `تحصيل دفعة بقيمة ${amount} EGP لفاتورة MSS رقم (${invoice.invoice_number})`,
        invoice.selling_branch
      );
    } catch (err) {
      console.warn('Queue PAYMENT_RECORD failed:', err);
    }

    backupService.notifyDataChanged(`تحصيل دفعة MSS: ${invoice.invoice_number}`);

    return { invoice: updatedInvoice, payment: newPayment };
  },

  /**
   * Safely reverse a payment transaction for an MSS invoice
   */
  async reversePayment(
    paymentId: string,
    reason: string,
    recorded_by?: string
  ): Promise<{ invoice: MSSInvoice; reversalPayment: MSSPayment }> {
    const safeReason = (reason || '').trim();
    if (!safeReason) {
      throw new Error('سبب إلغاء/عكس الدفعة إلزامي لضمان النزاهة المالية.');
    }

    const allPayments = getCachedPayments();
    const payment = allPayments.find(p => p.id === paymentId);
    if (!payment) {
      throw new Error('الدفعة المطلوب إلغاؤها غير موجودة.');
    }

    if (payment.is_reversal) {
      throw new Error('لا يمكن إلغاء دفعة عكسية مسجلة مسبقاً.');
    }

    const alreadyReversed = allPayments.some(p => p.reversal_of_id === paymentId);
    if (alreadyReversed) {
      throw new Error('تم إلغاء وعكس هذه الدفعة مسبقاً.');
    }

    const allInvoices = getCachedInvoices();
    const invIndex = allInvoices.findIndex(inv => inv.id === payment.invoice_id || inv.invoice_number === payment.invoice_id);
    if (invIndex < 0) {
      throw new Error('الفاتورة المرتبطة بالدفعة غير موجودة.');
    }

    const invoice = allInvoices[invIndex];
    const now = new Date().toISOString();

    const reversalPayment: MSSPayment = {
      id: 'pay-mss-rev-' + Math.random().toString(36).substring(2, 9) + '-' + Date.now().toString(36),
      invoice_id: payment.invoice_id,
      amount: -payment.amount,
      payment_date: getTodayLocalDateString(),
      payment_method: payment.payment_method,
      notes: `إلغاء دفعة: ${safeReason}`,
      recorded_by: recorded_by || null,
      is_reversal: true,
      reversal_of_id: payment.id,
      reversal_reason: safeReason,
      created_at: now,
    };

    try {
      const { data, error } = await supabase
        .from('mss_payments')
        .insert({
          invoice_id: reversalPayment.invoice_id,
          amount: reversalPayment.amount,
          payment_date: reversalPayment.payment_date,
          payment_method: reversalPayment.payment_method,
          notes: reversalPayment.notes,
          recorded_by: reversalPayment.recorded_by,
          is_reversal: true,
          reversal_of_id: reversalPayment.reversal_of_id,
          reversal_reason: reversalPayment.reversal_reason,
        })
        .select()
        .single();
      if (!error && data?.id) {
        reversalPayment.id = data.id;
      }
    } catch (err) {
      console.warn('Supabase insert reversal payment failed, cached locally:', err);
    }

    allPayments.push(reversalPayment);
    saveCachedPayments(allPayments);

    const invPayments = allPayments.filter(p => p.invoice_id === invoice.id);
    const invSchedules = await this.getInstallmentSchedule(invoice.id);
    const newMetrics = computeMSSInvoicePaymentStatus(
      invoice.actual_sale_price,
      invPayments,
      invoice.due_date,
      invSchedules
    );

    const updatedInvoice: MSSInvoice = {
      ...invoice,
      paid_amount: newMetrics.paidAmount,
      remaining_balance: newMetrics.remainingBalance,
      payment_status: newMetrics.paymentStatus,
      payments: invPayments,
      installment_schedule: invSchedules,
      updated_at: now,
    };

    try {
      await supabase
        .from('mss_invoices')
        .update({
          paid_amount: updatedInvoice.paid_amount,
          remaining_balance: updatedInvoice.remaining_balance,
          payment_status: updatedInvoice.payment_status,
          updated_at: now,
        })
        .eq('id', invoice.id);
    } catch (err) {
      console.warn('Supabase update invoice balance failed:', err);
    }

    allInvoices[invIndex] = updatedInvoice;
    saveCachedInvoices(allInvoices);

    try {
      await mssSyncService.queueOperation(
        'PAYMENT_REVERSE',
        { reversal: reversalPayment, invoice_id: invoice.id, balances: newMetrics },
        `عكس دفعة لفاتورة MSS رقم (${invoice.invoice_number}): ${safeReason}`,
        invoice.selling_branch
      );
    } catch (err) {
      console.warn('Queue PAYMENT_REVERSE failed:', err);
    }

    backupService.notifyDataChanged(`عكس دفعة MSS: ${invoice.invoice_number}`);

    return { invoice: updatedInvoice, reversalPayment };
  },

  /**
   * Get payments recorded for an MSS invoice
   */
  async getPayments(invoiceId: string): Promise<MSSPayment[]> {
    const all = getCachedPayments();
    return all
      .filter(p => p.invoice_id === invoiceId)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  },

  /**
   * Get installment schedule for an MSS invoice
   */
  async getInstallmentSchedule(invoiceId: string): Promise<MSSInstallmentScheduleItem[]> {
    const all = getCachedSchedules();
    return all
      .filter(s => s.invoice_id === invoiceId)
      .sort((a, b) => a.installment_number - b.installment_number || a.due_date.localeCompare(b.due_date));
  },

  /**
   * Update the future installment schedule for an MSS invoice
   */
  async updateInstallmentSchedule(
    invoiceId: string,
    installments: MSSInstallmentPlanInput[]
  ): Promise<MSSInstallmentScheduleItem[]> {
    if (!installments || installments.length === 0) {
      throw new Error('يجب تحديد قسط واحد على الأقل في الجدول.');
    }

    for (const inst of installments) {
      if (!inst.due_date) throw new Error('تاريخ استحقاق القسط مطلوب');
      if (inst.expected_amount <= 0) throw new Error('مبلغ القسط المتوقع يجب أن يكون أكبر من صفر');
    }

    const allInvoices = getCachedInvoices();
    const invIndex = allInvoices.findIndex(inv => inv.id === invoiceId || inv.invoice_number === invoiceId);
    if (invIndex < 0) {
      throw new Error('الفاتورة غير موجودة');
    }

    const invoice = allInvoices[invIndex];
    const now = new Date().toISOString();

    const newSchedules: MSSInstallmentScheduleItem[] = installments.map(inst => ({
      id: 'sch-mss-' + Math.random().toString(36).substring(2, 9),
      invoice_id: invoice.id,
      installment_number: inst.installment_number,
      due_date: inst.due_date,
      expected_amount: roundMoney(inst.expected_amount),
      notes: inst.notes || null,
      created_at: now,
    }));

    // Update local cache
    const allSchedules = getCachedSchedules().filter(s => s.invoice_id !== invoice.id);
    saveCachedSchedules([...allSchedules, ...newSchedules]);

    // Recalculate next due date
    const invPayments = await this.getPayments(invoice.id);
    const sorted = [...newSchedules].sort(
      (a, b) => a.installment_number - b.installment_number || a.due_date.localeCompare(b.due_date)
    );
    let nextDueDate: string | null = null;
    const paid = roundMoney(invPayments.reduce((s, p) => s + p.amount, 0));
    let cum = 0;
    for (const item of sorted) {
      cum += item.expected_amount;
      if (paid < roundMoney(cum)) {
        nextDueDate = item.due_date;
        break;
      }
    }
    if (!nextDueDate && sorted.length > 0) {
      nextDueDate = sorted[sorted.length - 1].due_date;
    }

    const metrics = computeMSSInvoicePaymentStatus(
      invoice.actual_sale_price,
      invPayments,
      nextDueDate,
      newSchedules
    );

    const updatedInvoice: MSSInvoice = {
      ...invoice,
      due_date: nextDueDate,
      installments_count: newSchedules.length,
      payment_status: metrics.paymentStatus,
      paid_amount: metrics.paidAmount,
      remaining_balance: metrics.remainingBalance,
      installment_schedule: newSchedules,
      payments: invPayments,
      updated_at: now,
    };

    allInvoices[invIndex] = updatedInvoice;
    saveCachedInvoices(allInvoices);

    // Queue in Outbox
    try {
      await mssSyncService.queueOperation(
        'INSTALLMENT_SCHEDULE_UPDATE',
        { invoice_id: invoice.id, schedules: newSchedules, due_date: nextDueDate, installments_count: newSchedules.length },
        `تحديث جدول أقساط فاتورة MSS رقم (${invoice.invoice_number})`,
        invoice.selling_branch
      );
    } catch (err) {
      console.warn('Queue INSTALLMENT_SCHEDULE_UPDATE failed:', err);
    }

    backupService.notifyDataChanged(`تحديث جدول أقساط MSS: ${invoice.invoice_number}`);

    return newSchedules;
  },

  /**
   * Fetch all reservations
   */
  async getReservations(filters?: {
    query?: string;
    branch?: string;
    status?: string;
  }): Promise<MSSReservation[]> {
    let reservations: MSSReservation[] = [];
    let isCloudFetched = false;

    const devices = await mssInventoryService.getDevices();
    const devMap = new Map(devices.map(d => [d.id, d]));

    try {
      let { data, error } = await supabase
        .from('mss_reservations')
        .select('*, items:mss_reservation_items(*, allocated_units:mss_reservation_item_units(device_id, is_active))')
        .order('created_at', { ascending: false });

      if (error && isMissingUnitSchemaError(error)) {
        const retry = await supabase
          .from('mss_reservations')
          .select('*')
          .order('created_at', { ascending: false });
        data = retry.data;
        error = retry.error;
      }

      if (!error && Array.isArray(data)) {
        const localCachedRes = getCachedReservations();
        const localResMap = new Map(localCachedRes.map(lr => [lr.id, lr]));
        const cloudReservations = data.map((row: any) => {
          const localRes = localResMap.get(row.id);
          const mappedItems: MSSReservationItem[] | undefined = Array.isArray(row.items) && row.items.length > 0
            ? row.items.map((it: any) => {
                const dev = devMap.get(it.device_id);
                const localIt = localRes?.items?.find(li => li.id === it.id || li.device_id === it.device_id);
                const cloudAllocIds = Array.isArray(it.allocated_units)
                  ? it.allocated_units.filter((au: any) => au && au.device_id).map((au: any) => String(au.device_id))
                  : undefined;
                return {
                  id: it.id,
                  reservation_id: it.reservation_id,
                  device_id: it.device_id,
                  allocated_unit_ids:
                    cloudAllocIds && cloudAllocIds.length > 0 ? cloudAllocIds : localIt?.allocated_unit_ids,
                  model_id: it.model_id,
                  serial_number: it.serial_number || null,
                  is_serialized: it.is_serialized ?? Boolean(it.serial_number),
                  quantity: Number(it.quantity) || 1,
                  agreed_price: Number(it.agreed_price) || 0,
                  deposit_amount: Number(it.deposit_amount) || 0,
                  source_branch: it.source_branch,
                  brand: dev?.brand || localIt?.brand,
                  model_name: dev?.model_name || localIt?.model_name,
                };
              })
            : localRes?.items;

          return {
            id: row.id,
            reservation_number: row.reservation_number,
            device_id: row.device_id,
            serial_number: row.serial_number,
            branch: row.branch as MSSStockLocation,
            customer_name: row.customer_name,
            customer_phone: row.customer_phone,
            deposit_amount: Number(row.deposit_amount) || 0,
            agreed_price: Number(row.agreed_price) || 0,
            expiry_date: row.expiry_date,
            status: row.status,
            notes: row.notes || null,
            items: mappedItems,
            items_count: mappedItems
              ? mappedItems.reduce((s, it) => s + (Number(it.quantity) || 1), 0)
              : Number(row.items_count) || 1,
            created_at: row.created_at,
            updated_at: row.updated_at,
          };
        });

        let pendingLocalReservations: MSSReservation[] = [];
        try {
          const outbox = await mssSyncService.getOutbox();
          const pendingResOps = outbox.filter(
            op => op.type === 'RESERVATION_CREATE' && (op.status === 'PENDING' || op.status === 'FAILED')
          );
          const pendingResNumbers = new Set(
            pendingResOps.map(op => op.payload?.reservation_number).filter(Boolean)
          );
          const pendingResIds = new Set(
            pendingResOps.map(op => op.payload?.id).filter(Boolean)
          );

          const localCached = getCachedReservations();
          pendingLocalReservations = localCached.filter(
            lr => pendingResNumbers.has(lr.reservation_number) || pendingResIds.has(lr.id)
          );
        } catch (syncErr) {
          console.warn('Failed to inspect pending outbox for reservations:', syncErr);
        }

        const cloudReservationNumbers = new Set(cloudReservations.map(cr => cr.reservation_number));
        const cloudReservationIds = new Set(cloudReservations.map(cr => cr.id));

        const mergedMap = new Map<string, MSSReservation>();
        for (const cr of cloudReservations) {
          mergedMap.set(cr.id, cr);
        }
        for (const pr of pendingLocalReservations) {
          if (!cloudReservationNumbers.has(pr.reservation_number) && !cloudReservationIds.has(pr.id)) {
            mergedMap.set(pr.id, pr);
          }
        }

        reservations = Array.from(mergedMap.values());
        saveCachedReservations(reservations);
        isCloudFetched = true;
      }
    } catch (err) {
      console.warn('Supabase fetch reservations failed, using cache:', err);
    }

    if (!isCloudFetched) {
      reservations = getCachedReservations();
    }

    // Attach device metadata
    reservations = reservations.map(r => {
      const d = devMap.get(r.device_id);
      return {
        ...r,
        brand: d?.brand || '',
        model_name: d?.model_name || '',
      };
    });

    // Filters
    if (filters?.branch && filters.branch !== 'ALL') {
      reservations = reservations.filter(r => r.branch === filters.branch);
    }

    if (filters?.status && filters.status !== 'ALL') {
      reservations = reservations.filter(r => r.status === filters.status);
    }

    if (filters?.query && filters.query.trim()) {
      const q = filters.query.trim().toLowerCase();
      reservations = reservations.filter(
        r =>
          r.reservation_number.toLowerCase().includes(q) ||
          (r.serial_number && r.serial_number.toLowerCase().includes(q)) ||
          r.customer_name.toLowerCase().includes(q) ||
          r.customer_phone.includes(q) ||
          (r.model_name && r.model_name.toLowerCase().includes(q))
      );
    }

    return reservations;
  },

  /**
   * Generate next sequential reservation number (e.g. MSS-RES-02)
   */
  async getNextReservationNumber(): Promise<string> {
    const list = await this.getReservations();
    if (list.length === 0) return 'MSS-RES-01';

    let maxNum = 0;
    list.forEach(r => {
      const match = r.reservation_number.match(/MSS-RES-(\d+)/i);
      if (match) {
        const n = parseInt(match[1], 10);
        if (!isNaN(n) && n > maxNum) maxNum = n;
      }
    });

    const next = maxNum + 1;
    return `MSS-RES-${next < 10 ? '0' + next : next}`;
  },

  /**
   * Create device reservation visible to both shops (Supports single or multi-device reservations)
   */
  async createReservation(input: NewMSSReservationInput): Promise<MSSReservation> {
    if (!input.customer_name?.trim()) throw new Error('اسم العميل مطلوب لتوثيق الحجز');
    if (!input.customer_phone?.trim()) throw new Error('رقم هاتف العميل مطلوب');
    if (input.deposit_amount < 0) throw new Error('مبلغ العربون لا يمكن أن يكون سالباً');

    // 1. Normalize line items
    let rawItems: NewMSSReservationItemInput[] = [];
    if (Array.isArray(input.items) && input.items.length > 0) {
      rawItems = input.items;
    } else if (input.device_id) {
      rawItems = [
        {
          device_id: input.device_id,
          agreed_price: Number(input.agreed_price) || 0,
          deposit_amount: Number(input.deposit_amount) || 0,
        },
      ];
    } else {
      throw new Error('يجب اختيار جهاز واحد على الأقل للحجز');
    }

    const today = getTodayLocalDateString();
    if (input.expiry_date && input.expiry_date.trim() < today) {
      throw new Error(`تاريخ انتهاء الحجز (${input.expiry_date}) لا يمكن أن يكون في الماضي. يجب أن يكون اليوم أو تاريخاً مستقبلياً.`);
    }

    // 2. Prevent duplicate serialized device reservations
    const seenDevIds = new Set<string>();
    const seenSerials = new Set<string>();
    for (const it of rawItems) {
      if (it.device_id) {
        if (seenDevIds.has(it.device_id)) {
          throw new Error('يمنع تكرار حجز نفس الجهاز المسلسل أكثر من مرة');
        }
        seenDevIds.add(it.device_id);
      }
      if (it.serial_number && it.serial_number.trim()) {
        const s = it.serial_number.trim().toUpperCase();
        if (seenSerials.has(s)) {
          throw new Error(`يمنع تكرار حجز الجهاز بالسيريال (${s}) أكثر من مرة`);
        }
        seenSerials.add(s);
      }
    }

    // 3. Validate stock availability and allocate exact internal units
    interface ProcessedResItem {
      device: any;
      quantity: number;
      agreedPrice: number;
      depositAmount: number;
      sourceBranch: MSSStockLocation;
      allocations: UnitAllocationPick[];
      allocatedUnitIds: string[];
    }

    const processedItems: ProcessedResItem[] = [];
    const claimedResUnitIds = new Set<string>();
    const allDevicesForRes = await mssInventoryService.getDevices();

    for (const item of rawItems) {
      if (!item.device_id) throw new Error('يجب اختيار الجهاز المراد حجزه');
      const device =
        allDevicesForRes.find(d => d.id === item.device_id) ||
        (await mssInventoryService.getDeviceById(item.device_id));
      if (!device) throw new Error('الجهاز غير موجود في المخزون');

      if (device.status === 'SOLD') {
        const sDesc = device.serial_number ? `(${device.serial_number})` : '';
        throw new Error(`لا يمكن حجز جهاز مباع بالفعل ${sDesc}`);
      }

      if (device.status === 'RESERVED') {
        const sDesc = device.serial_number ? `(${device.serial_number})` : '';
        throw new Error(`الجهاز ${sDesc} محجوز مسبقاً لعميل آخر.`);
      }

      const isSer = isSerializedDevice(device);
      const isBulk = !isSer || Boolean(device.quantity && device.quantity > 1);
      let reqQty = 1;
      if (isBulk) {
        if (item.quantity === undefined || item.quantity === null) {
          reqQty = 1;
        } else {
          const rawQ = typeof item.quantity === 'string' && (item.quantity as string).trim() === '' ? NaN : Number(item.quantity);
          if (isNaN(rawQ) || rawQ <= 0 || !Number.isInteger(rawQ)) {
            throw new Error(
              `الكمية المطلوب حجزها للموديل (${device.model_name || ''}) غير صالحة (${item.quantity}). يجب إدخال عدد صحيح موجب أكبر من الصفر وبدون كسور.`
            );
          }
          reqQty = rawQ;
        }
      } else {
        if (item.quantity !== undefined && item.quantity !== null && Number(item.quantity) !== 1) {
          throw new Error('الأجهزة المسلسلة تحجز كوحدة واحدة فقط لكل سيريال.');
        }
        reqQty = 1;
      }

      const sourceBranch = item.source_branch || device.stock_location;
      let allocations: UnitAllocationPick[] = [];
      let availQty = 0;

      if (isSer) {
        availQty = 1;
        allocations = [{ device, takeQty: 1, isLegacyBulkRow: false }];
        claimedResUnitIds.add(device.id);
      } else {
        const unclaimed = allDevicesForRes.filter(d => !claimedResUnitIds.has(d.id));
        const pool = unclaimed.filter(
          d =>
            d.model_id === (item.model_id || device.model_id) &&
            d.stock_location === sourceBranch &&
            d.status === 'AVAILABLE' &&
            !isSerializedDevice(d)
        );
        availQty = pool.reduce((s, d) => s + getUnitQuantity(d), 0);
        if (reqQty > availQty) {
          throw new Error(
            `الكمية المطلوب حجزها (${reqQty}) أكبر من المخزون المتاح (${availQty}) للموديل (${device.model_name || ''})`
          );
        }
        allocations = selectUnitsForQuantity({
          devices: unclaimed,
          modelId: item.model_id || device.model_id,
          branch: sourceBranch,
          status: 'AVAILABLE',
          requestedQty: reqQty,
          preferredDeviceIds: [device.id],
        });
        for (const a of allocations) {
          if (!a.isLegacyBulkRow) claimedResUnitIds.add(a.device.id);
        }
      }

      const itemAgreedPrice = item.agreed_price !== undefined ? Number(item.agreed_price) : device.list_price;
      if (itemAgreedPrice < 0) {
        throw new Error('السعر المتفق عليه لا يمكن أن يكون سالباً');
      }

      processedItems.push({
        device,
        quantity: reqQty,
        agreedPrice: itemAgreedPrice * reqQty,
        depositAmount: Number(item.deposit_amount) || 0,
        sourceBranch,
        allocations,
        allocatedUnitIds: allocations.filter(a => !a.isLegacyBulkRow).map(a => a.device.id),
      });
    }

    const totalAgreedPrice =
      input.agreed_price !== undefined && input.device_id && !input.items
        ? Number(input.agreed_price)
        : processedItems.reduce((s, it) => s + it.agreedPrice, 0);

    const totalDeposit = Number(input.deposit_amount) || 0;
    const resNumber = await this.getNextReservationNumber();
    const now = new Date().toISOString();
    const newId = generateUUID();

    const constructedItems: MSSReservationItem[] = processedItems.map((p, idx) => ({
      id: generateUUID(),
      reservation_id: newId,
      device_id: p.allocatedUnitIds[0] || p.device.id,
      allocated_unit_ids: p.allocatedUnitIds,
      model_id: p.device.model_id,
      serial_number: p.device.serial_number || null,
      is_serialized: p.device.is_serialized ?? Boolean(p.device.serial_number),
      quantity: p.quantity,
      agreed_price: p.agreedPrice,
      deposit_amount: p.depositAmount,
      source_branch: p.sourceBranch,
      brand: p.device.brand,
      model_name: p.device.model_name,
      processor: p.device.model?.processor,
      gpu: p.device.model?.gpu,
      ram: p.device.model?.ram,
      storage: p.device.model?.storage,
    }));

    const firstDev = processedItems[0].device;
    const newReservation: MSSReservation = {
      id: newId,
      reservation_number: resNumber,
      device_id: firstDev.id,
      serial_number: processedItems.length === 1 ? firstDev.serial_number : null,
      branch: input.branch,
      customer_name: input.customer_name.trim(),
      customer_phone: input.customer_phone.trim(),
      deposit_amount: totalDeposit,
      agreed_price: totalAgreedPrice,
      expiry_date: input.expiry_date || new Date(Date.now() + 3 * 86400000).toISOString().split('T')[0],
      status: 'ACTIVE',
      notes: input.notes?.trim() || null,
      items: constructedItems,
      items_count: processedItems.reduce((s, it) => s + it.quantity, 0),
      created_at: now,
      updated_at: now,
      brand: firstDev.brand,
      model_name: firstDev.model_name,
    };

    // Try remote insert
    try {
      const { data, error } = await supabase
        .from('mss_reservations')
        .insert({
          reservation_number: newReservation.reservation_number,
          device_id: newReservation.device_id,
          serial_number: newReservation.serial_number,
          branch: newReservation.branch,
          customer_name: newReservation.customer_name,
          customer_phone: newReservation.customer_phone,
          deposit_amount: newReservation.deposit_amount,
          agreed_price: newReservation.agreed_price,
          expiry_date: newReservation.expiry_date,
          status: newReservation.status,
          notes: newReservation.notes,
        })
        .select()
        .single();

      if (!error && data) {
        newReservation.id = data.id;
        constructedItems.forEach(it => (it.reservation_id = data.id));

        try {
          const { data: insertedResItems } = await supabase
            .from('mss_reservation_items')
            .insert(
              constructedItems.map(it => ({
                reservation_id: data.id,
                device_id: it.device_id || null,
                model_id: it.model_id,
                serial_number: it.serial_number || null,
                quantity: it.quantity,
                agreed_price: it.agreed_price,
                deposit_amount: it.deposit_amount || 0,
                source_branch: it.source_branch,
              }))
            )
            .select('id');

          if (Array.isArray(insertedResItems)) {
            const resUnitLinks: any[] = [];
            for (let i = 0; i < Math.min(constructedItems.length, insertedResItems.length); i++) {
              if (insertedResItems[i]?.id) constructedItems[i].id = insertedResItems[i].id;
              for (const uid of constructedItems[i].allocated_unit_ids || []) {
                resUnitLinks.push({
                  reservation_item_id: constructedItems[i].id,
                  reservation_id: data.id,
                  device_id: uid,
                  model_id: constructedItems[i].model_id,
                  is_active: true,
                });
              }
            }
            if (resUnitLinks.length > 0) {
              await supabase
                .from('mss_reservation_item_units')
                .upsert(resUnitLinks, { onConflict: 'reservation_item_id,device_id' });
            }
          }
        } catch {
          // Schema-safe fallback handled
        }
      }
    } catch (err) {
      console.warn('Supabase insert reservation failed, cached locally:', err);
    }

    // Atomically mark allocated units RESERVED or decrement legacy bulk quantity
    for (const p of processedItems) {
      for (const alloc of p.allocations) {
        if (!alloc.isLegacyBulkRow) {
          await mssInventoryService.updateDevice(alloc.device.id, {
            status: 'RESERVED',
            quantity: 1,
          });
        } else {
          const left = getUnitQuantity(alloc.device) - alloc.takeQty;
          if (left > 0) {
            await mssInventoryService.updateDevice(alloc.device.id, { quantity: left });
          } else {
            await mssInventoryService.updateDevice(alloc.device.id, { status: 'RESERVED' });
          }
        }
      }
    }

    const cached = getCachedReservations();
    cached.unshift(newReservation);
    saveCachedReservations(cached);

    // Queue in Outbox
    mssSyncService
      .queueOperation(
        'RESERVATION_CREATE',
        newReservation,
        constructedItems.length > 1
          ? `حجز متعدد (${constructedItems.length} أجهزة) للعميل (${newReservation.customer_name}) بحجز رقم ${newReservation.reservation_number}`
          : newReservation.serial_number
          ? `حجز جهاز بالسيريال (${newReservation.serial_number}) للعميل (${newReservation.customer_name}) بحجز رقم ${newReservation.reservation_number}`
          : `حجز جهاز بدون سيريال للعميل (${newReservation.customer_name}) بحجز رقم ${newReservation.reservation_number}`,
        newReservation.branch
      )
      .catch(console.warn);

    backupService.notifyDataChanged(`حجز جهاز MSS: ${newReservation.reservation_number}`);

    return newReservation;
  },

  /**
   * Update an existing active reservation (details, customer, notes, deposit, expiry date)
   */
  async updateReservation(
    id: string,
    input: UpdateMSSReservationInput
  ): Promise<MSSReservation> {
    const cached = getCachedReservations();
    const index = cached.findIndex(r => r.id === id);
    if (index < 0) throw new Error('سجل الحجز غير موجود');

    const res = cached[index];
    if (res.status !== 'ACTIVE') {
      throw new Error(`لا يمكن تعديل حجز بحالة (${res.status})`);
    }

    const now = new Date().toISOString();

    if (input.customer_name !== undefined) res.customer_name = input.customer_name.trim();
    if (input.customer_phone !== undefined) res.customer_phone = input.customer_phone.trim();
    if (input.deposit_amount !== undefined) res.deposit_amount = Number(input.deposit_amount);
    if (input.expiry_date !== undefined) res.expiry_date = input.expiry_date;
    if (input.notes !== undefined) res.notes = input.notes.trim() || null;
    if (input.branch !== undefined) res.branch = input.branch;

    if (input.items && input.items.length > 0) {
      const processedItems: {
        device: MSSDevice;
        quantity: number;
        agreedPrice: number;
        depositAmount: number;
        sourceBranch: MSSStockLocation;
      }[] = [];

      for (const it of input.items) {
        if (!it.device_id) throw new Error('معرف الجهاز مطلوب لكل عنصر');
        const dev = await mssInventoryService.getDeviceById(it.device_id);
        if (!dev) throw new Error(`الجهاز المعرف بـ ${it.device_id} غير موجود بالمخزون`);
        const isBulk = !dev.is_serialized || Boolean(dev.quantity && dev.quantity > 1);
        let validQty = 1;
        if (isBulk) {
          if (it.quantity === undefined || it.quantity === null) {
            validQty = 1;
          } else {
            const rawQ = typeof it.quantity === 'string' && (it.quantity as string).trim() === '' ? NaN : Number(it.quantity);
            if (isNaN(rawQ) || rawQ <= 0 || !Number.isInteger(rawQ)) {
              throw new Error(`كمية الحجز للموديل (${dev.model_name || ''}) غير صالحة. يجب إدخال عدد صحيح موجب.`);
            }
            validQty = rawQ;
          }
        } else {
          validQty = 1;
        }
        processedItems.push({
          device: dev,
          quantity: validQty,
          agreedPrice: it.agreed_price,
          depositAmount: it.deposit_amount || 0,
          sourceBranch: it.source_branch || dev.stock_location,
        });
      }

      res.items = processedItems.map((p, idx) => ({
        id: `res-item-${res.id}-${idx + 1}`,
        reservation_id: res.id,
        device_id: p.device.id,
        model_id: p.device.model_id,
        serial_number: p.device.serial_number || null,
        is_serialized: p.device.is_serialized ?? Boolean(p.device.serial_number),
        quantity: p.quantity,
        agreed_price: p.agreedPrice,
        deposit_amount: p.depositAmount,
        source_branch: p.sourceBranch,
        brand: p.device.brand,
        model_name: p.device.model_name,
        processor: p.device.model?.processor,
        gpu: p.device.model?.gpu,
        ram: p.device.model?.ram,
        storage: p.device.model?.storage,
      }));
      res.items_count = processedItems.reduce((s, it) => s + it.quantity, 0);
      res.agreed_price = processedItems.reduce((s, it) => s + it.agreedPrice, 0);
      res.device_id = processedItems[0].device.id;
      res.serial_number = processedItems.length === 1 ? processedItems[0].device.serial_number : null;
      res.brand = processedItems[0].device.brand;
      res.model_name = processedItems[0].device.model_name;
    } else if (input.agreed_price !== undefined) {
      res.agreed_price = Number(input.agreed_price);
    }

    res.updated_at = now;
    cached[index] = res;
    saveCachedReservations(cached);

    try {
      await supabase
        .from('mss_reservations')
        .update({
          customer_name: res.customer_name,
          customer_phone: res.customer_phone,
          deposit_amount: res.deposit_amount,
          agreed_price: res.agreed_price,
          expiry_date: res.expiry_date,
          notes: res.notes,
          branch: res.branch,
          updated_at: now,
        })
        .eq('id', id);
    } catch (err) {
      console.warn('Supabase update reservation failed:', err);
    }

    mssSyncService
      .queueOperation(
        'RESERVATION_CREATE',
        res,
        `تعديل بيانات حجز رقم ${res.reservation_number}`,
        res.branch
      )
      .catch(console.warn);

    backupService.notifyDataChanged(`تعديل حجز جهاز MSS: ${res.reservation_number}`);
    return res;
  },

  /**
   * Cancel an active reservation and restore device to AVAILABLE
   */
  async cancelReservation(id: string, reason?: string): Promise<void> {
    const cached = getCachedReservations();
    const index = cached.findIndex(r => r.id === id);
    if (index < 0) throw new Error('سجل الحجز غير موجود');

    const res = cached[index];
    if (res.status !== 'ACTIVE') {
      throw new Error(`لا يمكن إلغاء حجز بحالة (${res.status})`);
    }

    const now = new Date().toISOString();
    res.status = 'CANCELLED';
    res.notes = reason ? `${res.notes || ''} [سبب الإلغاء: ${reason}]` : res.notes;
    res.updated_at = now;

    try {
      await supabase
        .from('mss_reservations')
        .update({ status: 'CANCELLED', notes: res.notes, updated_at: now })
        .eq('id', id);
    } catch (err) {
      console.warn('Supabase cancel reservation failed:', err);
    }

    cached[index] = res;
    saveCachedReservations(cached);

    // Release devices back to AVAILABLE
    try {
      await supabase
        .from('mss_reservation_item_units')
        .update({ is_active: false })
        .eq('reservation_id', res.id);
    } catch {
      // Schema-safe ignore before migration
    }

    if (Array.isArray(res.items) && res.items.length > 0) {
      for (const it of res.items) {
        if (Array.isArray(it.allocated_unit_ids) && it.allocated_unit_ids.length > 0) {
          for (const uid of it.allocated_unit_ids) {
            await mssInventoryService.updateDevice(uid, { status: 'AVAILABLE', quantity: 1 });
          }
        } else if (it.device_id) {
          const dev = await mssInventoryService.getDeviceById(it.device_id);
          if (dev) {
            if (!dev.is_serialized && dev.quantity !== undefined) {
              const activeRemaining = dev.status === 'AVAILABLE' ? Math.max(0, Number(dev.quantity) || 0) : 0;
              await mssInventoryService.updateDevice(dev.id, {
                status: 'AVAILABLE',
                quantity: activeRemaining + (it.quantity || 1),
              });
            } else {
              await mssInventoryService.updateDevice(dev.id, {
                status: 'AVAILABLE',
              });
            }
          }
        }
      }
    } else if (res.device_id) {
      await mssInventoryService.updateDevice(res.device_id, {
        status: 'AVAILABLE',
      });
    }

    // Queue in Outbox
    mssSyncService
      .queueOperation(
        'RESERVATION_CANCEL',
        { reservation_id: res.id, serial_number: res.serial_number, reason },
        `إلغاء حجز رقم ${res.reservation_number}`,
        res.branch
      )
      .catch(console.warn);

    backupService.notifyDataChanged(`إلغاء حجز جهاز MSS: ${res.reservation_number}`);
  },

  /**
   * Internal helper to update reservation status
   */
  async updateReservationStatus(id: string, status: MSSReservation['status']): Promise<void> {
    const cached = getCachedReservations();
    const index = cached.findIndex(r => r.id === id);
    if (index >= 0) {
      cached[index].status = status;
      cached[index].updated_at = new Date().toISOString();
      saveCachedReservations(cached);
    }

    try {
      await supabase
        .from('mss_reservations')
        .update({ status, updated_at: new Date().toISOString() })
        .eq('id', id);
    } catch (err) {
      console.warn('Supabase update reservation status failed:', err);
    }
  },

  /**
   * Fetch all returns
   */
  async getReturns(filters?: { query?: string; startDate?: string; endDate?: string }): Promise<MSSReturn[]> {
    let returns: MSSReturn[] = [];
    let isCloudFetched = false;

    try {
      const { data, error } = await supabase
        .from('mss_returns')
        .select('*')
        .order('return_date', { ascending: false });

      if (!error && Array.isArray(data)) {
        const cloudReturns = data.map((row: any) => ({
          id: row.id,
          return_number: row.return_number,
          invoice_id: row.invoice_id,
          invoice_number: row.invoice_number,
          device_id: row.device_id,
          serial_number: row.serial_number,
          refund_amount: Number(row.refund_amount) || 0,
          return_reason: row.return_reason,
          restock_location: row.restock_location as MSSStockLocation,
          new_condition: row.new_condition || 'فرز أول ممتاز',
          new_status: row.new_status,
          return_date: row.return_date,
          notes: row.notes || null,
          created_at: row.created_at,
        }));

        let pendingLocalReturns: MSSReturn[] = [];
        try {
          const outbox = await mssSyncService.getOutbox();
          const pendingReturnOps = outbox.filter(
            op => op.type === 'RETURN_PROCESS' && (op.status === 'PENDING' || op.status === 'FAILED')
          );
          const pendingReturnNumbers = new Set(
            pendingReturnOps.map(op => op.payload?.return_number).filter(Boolean)
          );
          const pendingReturnIds = new Set(
            pendingReturnOps.map(op => op.payload?.id).filter(Boolean)
          );

          const localCached = getCachedReturns();
          pendingLocalReturns = localCached.filter(
            lr => pendingReturnNumbers.has(lr.return_number) || pendingReturnIds.has(lr.id)
          );
        } catch (syncErr) {
          console.warn('Failed to inspect pending outbox for returns:', syncErr);
        }

        const cloudReturnNumbers = new Set(cloudReturns.map(cr => cr.return_number));
        const cloudReturnIds = new Set(cloudReturns.map(cr => cr.id));

        const mergedMap = new Map<string, MSSReturn>();
        for (const cr of cloudReturns) {
          mergedMap.set(cr.return_number || cr.id, cr);
        }
        for (const pr of pendingLocalReturns) {
          const key = pr.return_number || pr.id;
          if (!cloudReturnNumbers.has(pr.return_number) && !cloudReturnIds.has(pr.id)) {
            mergedMap.set(key, pr);
          }
        }

        returns = Array.from(mergedMap.values());
        saveCachedReturns(returns);
        isCloudFetched = true;
      }
    } catch (err) {
      console.warn('Supabase fetch returns failed, using cache:', err);
    }

    if (!isCloudFetched) {
      returns = getCachedReturns();
    }

    const devices = await mssInventoryService.getDevices();
    const devMap = new Map(devices.map(d => [d.id, d]));

    returns = returns.map(ret => {
      const d = devMap.get(ret.device_id);
      return {
        ...ret,
        brand: d?.brand || '',
        model_name: d?.model_name || '',
      };
    });

    if (filters?.startDate || filters?.endDate) {
      const validation = validateDateRange(filters.startDate, filters.endDate);
      const safeStart = validation.sanitizedStart;
      const safeEnd = validation.sanitizedEnd;
      if (safeStart) {
        returns = returns.filter(r => r.return_date && r.return_date.substring(0, 10) >= safeStart);
      }
      if (safeEnd) {
        returns = returns.filter(r => r.return_date && r.return_date.substring(0, 10) <= safeEnd);
      }
    }

    if (filters?.query && filters.query.trim()) {
      const q = filters.query.trim().toLowerCase();
      returns = returns.filter(
        r =>
          r.return_number.toLowerCase().includes(q) ||
          r.invoice_number.toLowerCase().includes(q) ||
          (r.serial_number && r.serial_number.toLowerCase().includes(q)) ||
          (r.model_name && r.model_name.toLowerCase().includes(q)) ||
          r.return_reason.toLowerCase().includes(q)
      );
    }

    return returns;
  },

  /**
   * Generate next sequential return number (e.g. MSS-RET-01)
   */
  async getNextReturnNumber(): Promise<string> {
    const list = await this.getReturns();
    if (list.length === 0) return 'MSS-RET-01';

    let maxNum = 0;
    list.forEach(r => {
      const match = r.return_number.match(/MSS-RET-(\d+)/i);
      if (match) {
        const n = parseInt(match[1], 10);
        if (!isNaN(n) && n > maxNum) maxNum = n;
      }
    });

    const next = maxNum + 1;
    return `MSS-RET-${next < 10 ? '0' + next : next}`;
  },

  /**
   * Process and finalize a sales return / reversal
   * Accurately enforces:
   * - Reversing the sale and marking invoice is_returned = true (Rule 8 & 9)
   * - Safely restocks device to specified location with specified status
   * - Prevents duplicate return of the same invoice
   */
  async processReturn(input: NewMSSReturnInput): Promise<MSSReturn> {
    if (!input.invoice_id) throw new Error('معرف الفاتورة الأصلية مطلوب');
    if (!input.return_reason?.trim()) throw new Error('سبب الإرجاع مطلوب لتوثيق العملية');
    if (input.refund_amount < 0) throw new Error('المبلغ المسترد لا يمكن أن يكون سالباً');
    const activeLocations = await mssOperationalService.getActiveLocationNames();
    if (!activeLocations.includes(input.restock_location)) {
      throw new Error(`موقع استلام الجهاز المرتجع غير صالح (${input.restock_location}). المواقع المتاحة: ${activeLocations.join('، ')}`);
    }

    const invoice = await this.getInvoiceById(input.invoice_id);
    if (!invoice) throw new Error('الفاتورة الأصلية غير موجودة');

    if (invoice.is_returned) {
      throw new Error(`تم إرجاع الفاتورة (${invoice.invoice_number}) مسبقاً. يمنع تكرار الإرجاع لنفس الفاتورة.`);
    }

    const returnNumber = await this.getNextReturnNumber();
    const now = new Date().toISOString();
    const newId = generateUUID();

    const newReturn: MSSReturn = {
      id: newId,
      return_number: returnNumber,
      invoice_id: invoice.id,
      invoice_number: invoice.invoice_number,
      device_id: invoice.device_id,
      serial_number: invoice.serial_number,
      refund_amount: input.refund_amount,
      return_reason: input.return_reason.trim(),
      restock_location: input.restock_location,
      new_condition: input.new_condition?.trim() || 'فرز أول ممتاز',
      new_status: input.new_status || 'AVAILABLE',
      return_date: now,
      notes: input.notes?.trim() || null,
      created_at: now,
      brand: invoice.brand,
      model_name: invoice.model_name,
    };

    // 1. Try remote insert into mss_returns
    try {
      const { data, error } = await supabase
        .from('mss_returns')
        .insert({
          return_number: newReturn.return_number,
          invoice_id: newReturn.invoice_id,
          invoice_number: newReturn.invoice_number,
          device_id: newReturn.device_id,
          serial_number: newReturn.serial_number,
          refund_amount: newReturn.refund_amount,
          return_reason: newReturn.return_reason,
          restock_location: newReturn.restock_location,
          new_condition: newReturn.new_condition,
          new_status: newReturn.new_status,
          return_date: newReturn.return_date,
          notes: newReturn.notes,
        })
        .select()
        .single();

      if (!error && data) {
        newReturn.id = data.id;
      }
    } catch (err) {
      console.warn('Supabase insert return failed, cached locally:', err);
    }

    // 2. Mark invoice as returned
    try {
      await supabase
        .from('mss_invoices')
        .update({ is_returned: true, updated_at: now })
        .eq('id', invoice.id);
    } catch (err) {
      console.warn('Supabase update invoice returned failed:', err);
    }

    const invoices = getCachedInvoices();
    const invIndex = invoices.findIndex(i => i.id === invoice.id);
    if (invIndex >= 0) {
      invoices[invIndex].is_returned = true;
      invoices[invIndex].updated_at = now;
      saveCachedInvoices(invoices);
    }

    // 3. Restock device(s): restore exact allocated units cleanly without double-restocking
    let linkUnitIdsByItemId = new Map<string, string[]>();
    try {
      const { data: activeLinks } = await supabase
        .from('mss_invoice_item_units')
        .select('invoice_item_id, device_id')
        .eq('invoice_id', invoice.id)
        .eq('is_active', true);
      for (const lnk of activeLinks || []) {
        const key = String(lnk.invoice_item_id);
        const list = linkUnitIdsByItemId.get(key) || [];
        list.push(String(lnk.device_id));
        linkUnitIdsByItemId.set(key, list);
      }
    } catch {
      // Schema-safe fallback to cached allocated_unit_ids
    }

    const restoredUnitIds = new Set<string>();
    if (Array.isArray(invoice.items) && invoice.items.length > 0) {
      for (const it of invoice.items) {
        const explicitIds =
          Array.isArray(it.allocated_unit_ids) && it.allocated_unit_ids.length > 0
            ? it.allocated_unit_ids
            : linkUnitIdsByItemId.get(it.id) || [];

        if (explicitIds.length > 0) {
          for (const uid of explicitIds) {
            if (restoredUnitIds.has(uid)) continue;
            restoredUnitIds.add(uid);
            await mssInventoryService.updateDevice(uid, {
              status: input.new_status || 'AVAILABLE',
              stock_location: input.restock_location,
              physical_condition: input.new_condition?.trim() || 'فرز أول ممتاز',
              quantity: 1,
            });
          }
        } else if (it.device_id) {
          const dev = await mssInventoryService.getDeviceById(it.device_id);
          if (dev) {
            if (!dev.is_serialized && dev.quantity !== undefined && getUnitQuantity(dev) > 1) {
              const activeRemaining = dev.status === 'AVAILABLE' ? Math.max(0, Number(dev.quantity) || 0) : 0;
              await mssInventoryService.updateDevice(dev.id, {
                status: input.new_status || 'AVAILABLE',
                stock_location: input.restock_location,
                physical_condition: input.new_condition?.trim() || 'فرز أول ممتاز',
                quantity: activeRemaining + (it.quantity || 1),
              });
            } else {
              await mssInventoryService.updateDevice(dev.id, {
                status: input.new_status || 'AVAILABLE',
                stock_location: input.restock_location,
                physical_condition: input.new_condition?.trim() || 'فرز أول ممتاز',
              });
            }
          }
        }
      }
    } else if (invoice.device_id) {
      await mssInventoryService.updateDevice(invoice.device_id, {
        status: input.new_status || 'AVAILABLE',
        stock_location: input.restock_location,
        physical_condition: input.new_condition?.trim() || 'فرز أول ممتاز',
      });
    }

    // Mark active invoice-item-unit links inactive to preserve history while unlocking units for future resale
    try {
      await supabase
        .from('mss_invoice_item_units')
        .update({ is_active: false })
        .eq('invoice_id', invoice.id);
    } catch {
      // Schema-safe ignore
    }

    // 4. Save return to local cache
    const cachedReturns = getCachedReturns();
    cachedReturns.unshift(newReturn);
    saveCachedReturns(cachedReturns);

    // 5. Queue in Outbox
    mssSyncService
      .queueOperation(
        'RETURN_PROCESS',
        newReturn,
        `إرجاع جهاز بالسيريال (${newReturn.serial_number}) لفاتورة رقم ${newReturn.invoice_number} بمستند ${newReturn.return_number}`,
        newReturn.restock_location
      )
      .catch(console.warn);

    backupService.notifyDataChanged(`مرتجع جهاز MSS: ${newReturn.return_number}`);

    return newReturn;
  },
};
