import { roundMoney } from './accounting.ts';
import type { MSSDevice, MSSDeviceStatus } from '../types/mssInventory.ts';
import type { MSSInvoice } from '../types/mssCommerce.ts';

export interface GroupedSelectableDevice extends MSSDevice {
  /** Internal unit IDs backing this aggregated option (never displayed to users). */
  _unitIds?: string[];
  /** Unit-weighted average purchase cost across grouped non-serialized units. */
  _averageUnitCost?: number;
}

export interface InventoryDisplayRow extends MSSDevice {
  /** Internal unit IDs backing an aggregated group row (never shown in UI). */
  _unitIds?: string[];
  /** Present on SOLD rows grouped from invoice items per Section 7. */
  _invoiceId?: string;
  _invoiceNumber?: string;
  _saleDate?: string;
  _isInvoiceSoldRow?: boolean;
}

export interface UnitAllocationPick {
  device: MSSDevice;
  /** Quantity taken from this row (always 1 for unit rows, <= row.quantity for legacy bulk rows). */
  takeQty: number;
  isLegacyBulkRow: boolean;
}

/**
 * Returns true strictly when a physical device has a genuine non-empty serial number
 * and is marked serialized.
 */
export function isSerializedDevice(
  device: Pick<MSSDevice, 'serial_number' | 'is_serialized'>
): boolean {
  return Boolean(
    device.serial_number &&
      device.serial_number.trim().length > 0 &&
      device.is_serialized !== false
  );
}

/**
 * Returns normalized integer unit quantity (1 for individual unit rows; N >= 1 for legacy unsplit bulk rows).
 */
export function getUnitQuantity(device: Pick<MSSDevice, 'quantity'>): number {
  const q = Number(device.quantity);
  return Number.isFinite(q) && q > 0 ? Math.floor(q) : 1;
}

/**
 * Collapses available non-serialized units of the same (model_id, stock_location)
 * into ONE aggregated selectable option for Sales & Reservations dropdowns,
 * while preserving every serialized device individually.
 */
export function buildGroupedSelectableDevices(
  devices: MSSDevice[],
  statusFilter: MSSDeviceStatus = 'AVAILABLE'
): GroupedSelectableDevice[] {
  const result: GroupedSelectableDevice[] = [];
  const bulkGroupMap = new Map<
    string,
    {
      units: MSSDevice[];
      totalQty: number;
      totalCost: number;
      latestUpdated: string;
      representativeListPrice: number;
    }
  >();

  // Sort deterministically FIFO by created_at so representative unit is predictable
  const sorted = [...devices].sort((a, b) =>
    (a.created_at || '').localeCompare(b.created_at || '') || a.id.localeCompare(b.id)
  );

  for (const d of sorted) {
    if (d.is_legacy_converted === true) continue;
    if (d.status !== statusFilter) continue;
    const qty = getUnitQuantity(d);
    if (qty <= 0) continue;

    if (isSerializedDevice(d)) {
      result.push({
        ...d,
        is_serialized: true,
        quantity: 1,
        _unitIds: [d.id],
      });
      continue;
    }

    const key = `${d.model_id}:::${d.stock_location || ''}`;
    const unitCost = Number(d.purchase_cost) || 0;
    const listPrice = Number(d.list_price) || 0;
    const existing = bulkGroupMap.get(key);

    if (!existing) {
      bulkGroupMap.set(key, {
        units: [d],
        totalQty: qty,
        totalCost: unitCost * qty,
        latestUpdated: d.updated_at || d.created_at || '',
        representativeListPrice: listPrice,
      });
    } else {
      existing.units.push(d);
      existing.totalQty += qty;
      existing.totalCost += unitCost * qty;
      if ((d.updated_at || '') >= existing.latestUpdated) {
        existing.latestUpdated = d.updated_at || existing.latestUpdated;
        if (listPrice > 0) existing.representativeListPrice = listPrice;
      }
      if (existing.representativeListPrice === 0 && listPrice > 0) {
        existing.representativeListPrice = listPrice;
      }
    }
  }

  for (const grp of bulkGroupMap.values()) {
    const rep = grp.units[0];
    const avgCost = roundMoney(grp.totalCost / Math.max(1, grp.totalQty));
    result.push({
      ...rep,
      serial_number: null,
      is_serialized: false,
      quantity: grp.totalQty,
      purchase_cost: avgCost,
      list_price: grp.representativeListPrice || rep.list_price,
      updated_at: grp.latestUpdated || rep.updated_at,
      _unitIds: grp.units.map(u => u.id),
      _averageUnitCost: avgCost,
    });
  }

  return result;
}

/**
 * Selects exact FIFO unit picks matching `requestedQty` for `(modelId, branch, status)`.
 * Works seamlessly with individual `quantity = 1` unit rows, legacy `quantity > 1` rows, or mixed stock.
 */
export function selectUnitsForQuantity(params: {
  devices: MSSDevice[];
  modelId: string;
  branch: string;
  status?: MSSDeviceStatus;
  requestedQty: number;
  preferredDeviceIds?: string[];
}): UnitAllocationPick[] {
  const targetStatus = params.status || 'AVAILABLE';
  const preferredSet = new Set((params.preferredDeviceIds || []).filter(Boolean));
  const candidates = params.devices
    .filter(
      d =>
        d.is_legacy_converted !== true &&
        d.model_id === params.modelId &&
        d.stock_location === params.branch &&
        d.status === targetStatus &&
        !isSerializedDevice(d) &&
        getUnitQuantity(d) > 0
    )
    .sort((a, b) => {
      const aSingle = getUnitQuantity(a) === 1 ? 0 : 1;
      const bSingle = getUnitQuantity(b) === 1 ? 0 : 1;
      if (aSingle !== bSingle) return aSingle - bSingle;
      const aPref = preferredSet.has(a.id) ? 0 : 1;
      const bPref = preferredSet.has(b.id) ? 0 : 1;
      if (aPref !== bPref) return aPref - bPref;
      return (a.created_at || '').localeCompare(b.created_at || '') || a.id.localeCompare(b.id);
    });

  let remaining = Math.max(0, Math.floor(params.requestedQty));
  const picks: UnitAllocationPick[] = [];

  for (const dev of candidates) {
    if (remaining <= 0) break;
    const avail = getUnitQuantity(dev);
    const takeQty = Math.min(remaining, avail);
    picks.push({
      device: dev,
      takeQty,
      isLegacyBulkRow: avail > 1,
    });
    remaining -= takeQty;
  }

  return picks;
}

/**
 * Sums exact acquisition cost across allocated unit picks.
 */
export function computeAllocatedUnitsCost(picks: UnitAllocationPick[]): number {
  return roundMoney(
    picks.reduce((sum, p) => sum + (Number(p.device.purchase_cost) || 0) * p.takeQty, 0)
  );
}

/**
 * Builds Inventory display rows combining:
 *  - Serialized units individually (all statuses)
 *  - Non-serialized non-sold units grouped per (model_id, stock_location, status)
 *  - Sold items grouped by actual invoice item (one row per transaction item with sold quantity,
 *    invoice number, sale date, and zero double-counting of unit records + invoice items)
 *  - Unlinked legacy orphan SOLD device rows for backward compatibility
 */
export function buildInventoryDisplayRows(
  rawDevices: MSSDevice[],
  invoices: MSSInvoice[] = []
): InventoryDisplayRow[] {
  const activeDevices = rawDevices.filter(d => d && d.is_legacy_converted !== true);
  const deviceMap = new Map<string, MSSDevice>();
  for (const d of activeDevices) {
    if (d && d.id) deviceMap.set(d.id, d);
  }

  const nonSoldRows: InventoryDisplayRow[] = [];
  const activeGroupMap = new Map<
    string,
    {
      units: MSSDevice[];
      totalQty: number;
      totalCost: number;
      latestUpdated: string;
      representativeListPrice: number;
    }
  >();

  // 1. Process non-SOLD rows (AVAILABLE, RESERVED, MAINTENANCE, RETURNED)
  for (const d of activeDevices) {
    if (!d || d.status === 'SOLD') continue;
    const qty = getUnitQuantity(d);

    if (isSerializedDevice(d)) {
      nonSoldRows.push({
        ...d,
        is_serialized: true,
        quantity: 1,
        _unitIds: [d.id],
      });
      continue;
    }

    const key = `${d.model_id}:::${d.stock_location || ''}:::${d.status}`;
    const unitCost = Number(d.purchase_cost) || 0;
    const listPrice = Number(d.list_price) || 0;
    const existing = activeGroupMap.get(key);
    if (!existing) {
      activeGroupMap.set(key, {
        units: [d],
        totalQty: qty,
        totalCost: unitCost * qty,
        latestUpdated: d.updated_at || d.created_at || '',
        representativeListPrice: listPrice,
      });
    } else {
      existing.units.push(d);
      existing.totalQty += qty;
      existing.totalCost += unitCost * qty;
      if ((d.updated_at || '') >= existing.latestUpdated) {
        existing.latestUpdated = d.updated_at || existing.latestUpdated;
        if (listPrice > 0) existing.representativeListPrice = listPrice;
      }
      if (existing.representativeListPrice === 0 && listPrice > 0) {
        existing.representativeListPrice = listPrice;
      }
    }
  }

  for (const grp of activeGroupMap.values()) {
    const rep = grp.units[0];
    nonSoldRows.push({
      ...rep,
      serial_number: null,
      is_serialized: false,
      quantity: grp.totalQty,
      purchase_cost: roundMoney(grp.totalCost / Math.max(1, grp.totalQty)),
      list_price: grp.representativeListPrice || rep.list_price,
      updated_at: grp.latestUpdated || rep.updated_at,
      _unitIds: grp.units.map(u => u.id),
    });
  }

  // 2. Process SOLD rows from active non-returned invoices (one row per invoice item)
  const soldRows: InventoryDisplayRow[] = [];
  const coveredSoldDeviceIds = new Set<string>();
  const coveredLegacySourceIds = new Set<string>();

  const activeInvoices = invoices
    .filter(inv => !inv.is_returned)
    .sort((a, b) => (b.sale_date || b.created_at || '').localeCompare(a.sale_date || a.created_at || ''));

  for (const inv of activeInvoices) {
    const lineItems =
      Array.isArray(inv.items) && inv.items.length > 0
        ? inv.items
        : [
            {
              id: `${inv.id}-header`,
              invoice_id: inv.id,
              device_id: inv.device_id,
              model_id: inv.model_id,
              serial_number: inv.serial_number,
              is_serialized: Boolean(inv.serial_number),
              quantity: Math.max(1, Number(inv.items_count) || 1),
              list_price_snapshot: inv.list_price_snapshot,
              unit_price: inv.actual_sale_price,
              discount_amount: inv.discount_amount,
              actual_sale_price: inv.actual_sale_price,
              cost_snapshot: inv.cost_snapshot,
              gross_profit: inv.gross_profit,
              source_branch: inv.source_branch || inv.selling_branch,
              notes: inv.notes || null,
              brand: inv.brand,
              model_name: inv.model_name,
              category: inv.category,
              processor: inv.processor,
              gpu: inv.gpu,
              ram: inv.ram,
              storage: inv.storage,
              screen_size: inv.screen_size,
            },
          ];

    for (let idx = 0; idx < lineItems.length; idx++) {
      const it = lineItems[idx];
      const linkedIds = Array.isArray(it.allocated_unit_ids) ? [...it.allocated_unit_ids] : [];
      if (it.device_id && !linkedIds.includes(it.device_id)) {
        // Also remember legacy source IDs so converted orphan SOLD children aren't emitted separately
        coveredLegacySourceIds.add(it.device_id);
        // Only treat it.device_id as covered SOLD row if that device is serialized OR actually SOLD
        const linkedDev = deviceMap.get(it.device_id);
        if (!linkedDev || linkedDev.status === 'SOLD' || isSerializedDevice(linkedDev)) {
          linkedIds.push(it.device_id);
        }
      }
      for (const uid of linkedIds) {
        const linkedDev = deviceMap.get(uid);
        if (!linkedDev || linkedDev.status === 'SOLD') {
          coveredSoldDeviceIds.add(uid);
        }
      }

      const primaryDev = (it.device_id && deviceMap.get(it.device_id)) ||
        (linkedIds[0] ? deviceMap.get(linkedIds[0]) : undefined);
      const isSer = Boolean(it.serial_number && it.serial_number.trim());
      const qty = Math.max(1, Math.floor(Number(it.quantity) || 1));
      const unitCost = roundMoney((Number(it.cost_snapshot) || 0) / qty);
      const unitDisplayPrice = roundMoney(
        ((Number(it.actual_sale_price) || Number(it.list_price_snapshot) || 0) / qty) ||
          Number(it.unit_price) ||
          0
      );

      soldRows.push({
        id: isSer && primaryDev ? primaryDev.id : `sold-item-${inv.id}-${it.id || idx}`,
        serial_number: isSer ? it.serial_number : null,
        is_serialized: isSer,
        quantity: qty,
        model_id: it.model_id || inv.model_id,
        purchase_cost: primaryDev && isSer ? primaryDev.purchase_cost : unitCost,
        list_price: primaryDev && isSer ? primaryDev.list_price : unitDisplayPrice,
        purchase_date: primaryDev?.purchase_date || (inv.sale_date || '').slice(0, 10),
        physical_condition: primaryDev?.physical_condition || 'فرز أول ممتاز',
        stock_location: it.source_branch || inv.source_branch || inv.selling_branch || '',
        status: 'SOLD',
        notes: it.notes ?? primaryDev?.notes ?? inv.notes ?? null,
        created_at: inv.sale_date || inv.created_at,
        updated_at: inv.updated_at || inv.created_at,
        _synced: primaryDev?._synced ?? true,
        model: primaryDev?.model || (it.processor !== undefined || it.ram !== undefined
          ? {
              id: it.model_id || inv.model_id,
              brand: it.brand || inv.brand || '',
              model_name: it.model_name || inv.model_name || '',
              category: (it.category || inv.category || 'لابتوب') as any,
              processor: it.processor,
              gpu: it.gpu,
              ram: it.ram,
              storage: it.storage,
              screen_size: it.screen_size,
              default_list_price: 0,
              created_at: '',
              updated_at: '',
            }
          : undefined),
        model_name: it.model_name || primaryDev?.model_name || inv.model_name,
        brand: it.brand || primaryDev?.brand || inv.brand,
        category: (it.category || primaryDev?.category || inv.category) as any,
        _unitIds: linkedIds.length > 0 ? linkedIds : undefined,
        _invoiceId: inv.id,
        _invoiceNumber: inv.invoice_number,
        _saleDate: inv.sale_date,
        _isInvoiceSoldRow: true,
      });
    }
  }

  // 3. Fallback: Include any legacy SOLD device rows NOT already represented by an active invoice item
  for (const d of activeDevices) {
    if (!d || d.status !== 'SOLD') continue;
    if (coveredSoldDeviceIds.has(d.id)) continue;
    if (d.legacy_source_device_id && coveredLegacySourceIds.has(d.legacy_source_device_id)) continue;
    soldRows.push({
      ...d,
      quantity: getUnitQuantity(d),
      _unitIds: [d.id],
    });
  }

  return [...nonSoldRows, ...soldRows];
}

/**
 * Detects missing schema extensions (`batch_id`, `is_legacy_converted`,
 * `mss_invoice_item_units`, `mss_reservation_item_units`, `allocate_mss_sale_units`) before migration is run.
 */
export function isMissingUnitSchemaError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    code === 'PGRST204' ||
    code === 'PGRST205' ||
    code === 'PGRST202' ||
    code === '42P01' ||
    code === '42703' ||
    code === '42883' ||
    msg.includes('mss_invoice_item_units') ||
    msg.includes('mss_reservation_item_units') ||
    msg.includes('allocate_mss_sale_units') ||
    msg.includes('batch_id') ||
    msg.includes('is_legacy_converted')
  );
}
