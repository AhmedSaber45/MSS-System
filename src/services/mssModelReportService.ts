import { jsPDF } from 'jspdf';
import { roundMoney } from '../lib/accounting.ts';
import { formatCurrency } from '../lib/utils.ts';
import { documentPrintService } from '../lib/documentPrintService.ts';
import { exportStorageService } from './exportStorageService.ts';
import {
  deduplicateDevicesById,
  getEffectiveDeviceQuantity,
  resolveCanonicalBranchName,
  type StoreReference,
} from './mssInventoryAggregation.ts';
import { formatArabicExportFilename, formatBrandAndModel } from './mssWholesaleExportService.ts';
import {
  computeDistinguishingSpecParts,
  extractDistinguishingFeatures,
  extractModelSpecs,
  normalizeBaseModelKey,
  type ExtractedModelSpecs,
} from './mssModelSpecDifferentiation.ts';
import type { MSSCatalogModel } from '../types/mssCatalog.ts';
import type { MSSDevice } from '../types/mssInventory.ts';
import type { MSSInvoice } from '../types/mssCommerce.ts';
import type {
  ModelReportColumnConfig,
  ModelReportColumnDef,
  ModelReportConfigurableColumnKey,
  ModelReportData,
  ModelReportOptions,
  ModelReportRow,
} from '../types/mssReports.ts';

export const MODEL_REPORT_PAGE_WIDTH = 1123; // A4 Landscape at 96 DPI
export const MODEL_REPORT_PAGE_HEIGHT = 794; // A4 Landscape at 96 DPI
export const MODEL_REPORT_PAGE_PADDING_X = 32;
export const MODEL_REPORT_PAGE_PADDING_Y = 24;
export const MODEL_REPORT_HEADER_HEIGHT = 38;
export const MODEL_REPORT_BASE_ROW_HEIGHT = 30;
export const MODEL_REPORT_SUMMARY_ROW_HEIGHT = 34;
export const MODEL_REPORT_MAX_BODY_HEIGHT = 696; // 794 - 48 padding - 38 header - 12 safety

export type ModelReportColumnSettingsMap = Record<
  ModelReportConfigurableColumnKey,
  ModelReportColumnConfig
>;

export const MODEL_REPORT_PREFERENCES_STORAGE_KEY =
  'as-system:mss:model-reports:preferences:v1';

export interface ModelReportStoredPreferences {
  version: 1;
  columns: ModelReportColumnSettingsMap;
  wholesaleDiscount?: number;
  showNotes?: boolean;
}

export function getDefaultColumnSettings(): ModelReportColumnSettingsMap {
  return {
    quantity: { visible: true, dataMode: 'blank' },
    available: { visible: true, dataMode: 'blank' },
    sold: { visible: true, dataMode: 'blank' },
    cost_price: { visible: true, dataMode: 'blank' },
    price: { visible: true, dataMode: 'blank' },
    wholesale_price: { visible: true, dataMode: 'blank' },
    total: { visible: true, dataMode: 'blank' },
  };
}

/**
 * Safely loads persisted column preferences from localStorage.
 * Falls back to defaults on missing, corrupted, or incompatible data,
 * while preserving valid fields when new columns are introduced.
 */
export function loadModelReportPreferences(
  storage?: Pick<Storage, 'getItem'> | null
): ModelReportColumnSettingsMap {
  const defaults = getDefaultColumnSettings();
  const targetStorage =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined' && window.localStorage
        ? window.localStorage
        : null;

  if (!targetStorage) return defaults;

  try {
    const raw = targetStorage.getItem(MODEL_REPORT_PREFERENCES_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.columns || typeof parsed.columns !== 'object') {
      return defaults;
    }

    const keys: ModelReportConfigurableColumnKey[] = [
      'quantity',
      'available',
      'sold',
      'cost_price',
      'price',
      'wholesale_price',
      'total',
    ];
    const result = { ...defaults };
    for (const key of keys) {
      const item = parsed.columns[key];
      if (item && typeof item === 'object') {
        result[key] = {
          visible: typeof item.visible === 'boolean' ? item.visible : defaults[key].visible,
          dataMode:
            item.dataMode === 'data' || item.dataMode === 'blank'
              ? item.dataMode
              : defaults[key].dataMode,
        };
      }
    }
    return result;
  } catch {
    return defaults;
  }
}

export function loadModelReportWholesaleDiscount(
  storage?: Pick<Storage, 'getItem'> | null
): number {
  const targetStorage =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined' && window.localStorage
        ? window.localStorage
        : null;
  if (!targetStorage) return 0;
  try {
    const raw = targetStorage.getItem(MODEL_REPORT_PREFERENCES_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    const val = Number(parsed?.wholesaleDiscount);
    return Number.isFinite(val) && val >= 0 ? roundMoney(val) : 0;
  } catch {
    return 0;
  }
}

export function loadModelReportShowNotes(
  storage?: Pick<Storage, 'getItem'> | null
): boolean {
  const targetStorage =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined' && window.localStorage
        ? window.localStorage
        : null;
  if (!targetStorage) return true;
  try {
    const raw = targetStorage.getItem(MODEL_REPORT_PREFERENCES_STORAGE_KEY);
    if (!raw) return true;
    const parsed = JSON.parse(raw);
    return typeof parsed?.showNotes === 'boolean' ? parsed.showNotes : true;
  } catch {
    return true;
  }
}

/**
 * Persists column preferences (and optional wholesale discount / showNotes) to localStorage immediately.
 */
export function saveModelReportPreferences(
  columns: ModelReportColumnSettingsMap,
  storage?: Pick<Storage, 'setItem' | 'getItem'> | null,
  wholesaleDiscount?: number,
  showNotes?: boolean
): void {
  const targetStorage =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined' && window.localStorage
        ? window.localStorage
        : null;

  if (!targetStorage) return;

  try {
    let discountToSave = wholesaleDiscount;
    if (discountToSave === undefined && 'getItem' in targetStorage && typeof targetStorage.getItem === 'function') {
      discountToSave = loadModelReportWholesaleDiscount(targetStorage);
    }
    let showNotesToSave = showNotes;
    if (showNotesToSave === undefined && 'getItem' in targetStorage && typeof targetStorage.getItem === 'function') {
      showNotesToSave = loadModelReportShowNotes(targetStorage);
    }
    const payload: ModelReportStoredPreferences = {
      version: 1,
      columns,
      wholesaleDiscount:
        typeof discountToSave === 'number' && Number.isFinite(discountToSave) && discountToSave >= 0
          ? roundMoney(discountToSave)
          : 0,
      showNotes: typeof showNotesToSave === 'boolean' ? showNotesToSave : true,
    };
    targetStorage.setItem(MODEL_REPORT_PREFERENCES_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

/**
 * Resolves the active ordered columns and recalculates widths proportionally
 * when any configurable column is hidden. Notes is slightly narrowed (26% base)
 * to give Model and Cost Price comfortable room while preserving handwriting space.
 */
export function getModelReportColumns(
  options:
    | { columns: Partial<ModelReportColumnSettingsMap>; showNotes?: boolean }
    | { showQuantity?: boolean; showPrice?: boolean; showNotes?: boolean }
    | Partial<ModelReportColumnSettingsMap>
): ModelReportColumnDef[] {
  const defaults = getDefaultColumnSettings();
  let settings: ModelReportColumnSettingsMap;
  const showNotes =
    'showNotes' in options && typeof options.showNotes === 'boolean' ? options.showNotes : true;

  if ('columns' in options && options.columns) {
    settings = {
      quantity: options.columns.quantity ?? defaults.quantity,
      available: options.columns.available ?? defaults.available,
      sold: options.columns.sold ?? defaults.sold,
      cost_price: options.columns.cost_price ?? defaults.cost_price,
      price: options.columns.price ?? defaults.price,
      wholesale_price: options.columns.wholesale_price ?? defaults.wholesale_price,
      total: options.columns.total ?? defaults.total,
    };
  } else if ('showQuantity' in options || 'showPrice' in options) {
    const legacy = options as { showQuantity?: boolean; showPrice?: boolean };
    settings = {
      ...defaults,
      quantity: { visible: legacy.showQuantity !== false, dataMode: 'data' },
      price: { visible: legacy.showPrice !== false, dataMode: 'data' },
    };
  } else {
    const partial = options as Partial<ModelReportColumnSettingsMap>;
    settings = {
      quantity: partial.quantity ?? defaults.quantity,
      available: partial.available ?? defaults.available,
      sold: partial.sold ?? defaults.sold,
      cost_price: partial.cost_price ?? defaults.cost_price,
      price: partial.price ?? defaults.price,
      wholesale_price: partial.wholesale_price ?? defaults.wholesale_price,
      total: partial.total ?? defaults.total,
    };
  }

  const baseColumns: Array<{
    key: ModelReportColumnDef['key'];
    header: string;
    baseWidth: number;
    align: ModelReportColumnDef['align'];
    visible: boolean;
  }> = [
    {
      key: 'quantity',
      header: 'الكمية',
      baseWidth: 5.5,
      align: 'center',
      visible: settings.quantity.visible,
    },
    {
      key: 'model',
      header: 'الموديل',
      baseWidth: showNotes ? 31 : 45,
      align: 'right',
      visible: true,
    },
    {
      key: 'available',
      header: 'متاح',
      baseWidth: 5.5,
      align: 'center',
      visible: settings.available.visible,
    },
    {
      key: 'sold',
      header: 'تم البيع',
      baseWidth: 6,
      align: 'center',
      visible: settings.sold.visible,
    },
    {
      key: 'cost_price',
      header: 'سعر التكلفة',
      baseWidth: 8,
      align: 'center',
      visible: settings.cost_price.visible,
    },
    {
      key: 'price',
      header: 'السعر القطاعي',
      baseWidth: 8,
      align: 'center',
      visible: settings.price.visible,
    },
    {
      key: 'wholesale_price',
      header: 'سعر الجملة',
      baseWidth: 8,
      align: 'center',
      visible: settings.wholesale_price.visible,
    },
    {
      key: 'total',
      header: 'الإجمالي',
      baseWidth: 10,
      align: 'center',
      visible: settings.total.visible,
    },
    {
      key: 'notes',
      header: 'الملاحظات',
      baseWidth: 10,
      align: 'right',
      visible: showNotes,
    },
  ];

  const active = baseColumns.filter(c => c.visible);
  const totalBase = active.reduce((sum, c) => sum + c.baseWidth, 0);

  const cols: ModelReportColumnDef[] = active.map(c => ({
    key: c.key,
    header: c.header,
    widthPercent: Math.round(((c.baseWidth / totalBase) * 100) * 10) / 10,
    align: c.align,
  }));

  // Ensure exact 100% sum by adjusting 'model' column
  const sum = cols.reduce((s, c) => s + c.widthPercent, 0);
  const diff = Math.round((100 - sum) * 10) / 10;
  const modelCol = cols.find(c => c.key === 'model');
  if (modelCol && diff !== 0) {
    modelCol.widthPercent = Math.round((modelCol.widthPercent + diff) * 10) / 10;
  }

  return cols;
}

/**
 * Pure read-only aggregation of MSS device models, physical inventory units,
 * legacy aggregate batches, and completed invoice line items.
 *
 * Guarantees:
 * - Zero mutations to inventory, models, or sales records.
 * - Consolidated view across branches without double-counting transferred units.
 * - Sold quantity and total revenue strictly derived from completed non-returned sales.
 * - Model selling price never falls back to cost price.
 */
export function buildModelReportData(params: {
  models: MSSCatalogModel[];
  devices: MSSDevice[];
  invoices: MSSInvoice[];
  stores?: StoreReference[];
  branch?: string;
}): ModelReportData {
  const { models = [], devices = [], invoices = [], stores = [], branch = 'ALL' } = params;

  const cleanDevices = deduplicateDevicesById(devices);
  const selectedBranch =
    branch && branch !== 'ALL' ? resolveCanonicalBranchName(branch, stores) : 'ALL';

  const modelMap = new Map<string, MSSCatalogModel>();
  for (const m of models) {
    if (m && m.id) {
      modelMap.set(m.id, m);
    }
  }

  // Deduplicate active (non-returned) invoices
  const seenInvoices = new Set<string>();
  const activeInvoices: MSSInvoice[] = [];
  for (const inv of invoices) {
    if (!inv || inv.is_returned) continue;
    const key = inv.id || inv.invoice_number;
    if (key && seenInvoices.has(key)) continue;
    if (key) seenInvoices.add(key);
    activeInvoices.push(inv);
  }

  // Track all unit/device IDs already accounted for by active invoices
  // so unit-level SOLD rows and converted legacy rows are never double-counted.
  const invoicedDeviceIds = new Set<string>();
  const coveredLegacySourceIds = new Set<string>();

  for (const inv of activeInvoices) {
    if (inv.device_id) {
      invoicedDeviceIds.add(inv.device_id);
      coveredLegacySourceIds.add(inv.device_id);
    }
    if (Array.isArray(inv.items)) {
      for (const it of inv.items) {
        if (it.device_id) {
          invoicedDeviceIds.add(it.device_id);
          coveredLegacySourceIds.add(it.device_id);
        }
        if (Array.isArray(it.allocated_unit_ids)) {
          for (const uid of it.allocated_unit_ids) {
            if (uid) invoicedDeviceIds.add(uid);
          }
        }
        if (Array.isArray(it.allocated_units)) {
          for (const au of it.allocated_units) {
            if (au?.device_id && (au as any).is_active !== false) {
              invoicedDeviceIds.add(au.device_id);
            }
          }
        }
      }
    }
  }

  interface ModelAccumulator {
    variant_key: string;
    model_id: string;
    brand: string;
    model_name: string;
    feature_notes: string;
    total_quantity: number;
    available_quantity: number;
    sold_quantity: number;
    total_revenue: number;
    max_available_list_price: number;
    max_any_list_price: number;
    cost_weighted_sum: number;
    cost_weight_qty: number;
  }

  const accMap = new Map<string, ModelAccumulator>();
  const deviceVariantMap = new Map<string, string>();

  const ensureEntry = (
    modelId: string,
    featureSignature: string = '',
    fallback?: { brand?: string | null; model_name?: string | null }
  ): ModelAccumulator => {
    const variantKey = featureSignature ? `${modelId}::${featureSignature}` : modelId;
    const existing = accMap.get(variantKey);
    if (existing) return existing;

    const catalogModel = modelMap.get(modelId);
    const entry: ModelAccumulator = {
      variant_key: variantKey,
      model_id: modelId,
      brand: (catalogModel?.brand || fallback?.brand || '').trim(),
      model_name: (catalogModel?.model_name || fallback?.model_name || 'موديل غير محدد').trim(),
      feature_notes: featureSignature,
      total_quantity: 0,
      available_quantity: 0,
      sold_quantity: 0,
      total_revenue: 0,
      max_available_list_price: 0,
      max_any_list_price: 0,
      cost_weighted_sum: 0,
      cost_weight_qty: 0,
    };
    accMap.set(variantKey, entry);
    return entry;
  };

  // 1. Aggregate physical inventory units in scope
  for (const d of cleanDevices) {
    if (!d || !d.model_id) continue;
    const devBranch = resolveCanonicalBranchName(d.stock_location, stores);
    if (selectedBranch !== 'ALL' && devBranch !== selectedBranch) {
      continue;
    }

    const deviceFeatures = extractDistinguishingFeatures(d.notes);
    const featureSignature = deviceFeatures.join('|');
    const entry = ensureEntry(d.model_id, featureSignature, {
      brand: d.brand || d.model?.brand,
      model_name: d.model_name || d.model?.model_name,
    });
    if (d.id) {
      deviceVariantMap.set(d.id, entry.variant_key);
    }

    const qty = getEffectiveDeviceQuantity(d);
    const listPrice = Number(d.list_price);
    const safeListPrice = Number.isFinite(listPrice) && listPrice > 0 ? listPrice : 0;
    const purchaseCost = Number(d.purchase_cost);
    if (Number.isFinite(purchaseCost) && purchaseCost > 0 && qty > 0) {
      entry.cost_weighted_sum += purchaseCost * qty;
      entry.cost_weight_qty += qty;
    }

    if (safeListPrice > entry.max_any_list_price) {
      entry.max_any_list_price = safeListPrice;
    }

    if (d.status === 'AVAILABLE') {
      entry.available_quantity += qty;
      entry.total_quantity += qty;
      if (safeListPrice > entry.max_available_list_price) {
        entry.max_available_list_price = safeListPrice;
      }
    } else if (d.status === 'RESERVED' || d.status === 'MAINTENANCE' || d.status === 'RETURNED') {
      entry.total_quantity += qty;
    } else if (d.status === 'SOLD') {
      const coveredByInvoice =
        invoicedDeviceIds.has(d.id) ||
        Boolean(d.legacy_source_device_id && coveredLegacySourceIds.has(d.legacy_source_device_id));

      if (!coveredByInvoice) {
        // Historical orphan SOLD device row without an invoice record
        entry.sold_quantity += qty;
        entry.total_quantity += qty;
      }
    }
  }

  // 2. Aggregate completed non-returned sales from invoice items (source of truth)
  for (const inv of activeInvoices) {
    const items =
      Array.isArray(inv.items) && inv.items.length > 0
        ? inv.items
        : [
            {
              device_id: inv.device_id,
              model_id: inv.model_id,
              quantity: Math.max(1, Number(inv.items_count) || 1),
              actual_sale_price: Number(inv.actual_sale_price) || 0,
              source_branch: inv.source_branch || inv.selling_branch,
              brand: inv.brand,
              model_name: inv.model_name,
            },
          ];

    for (const it of items) {
      const itemBranch = resolveCanonicalBranchName(
        it.source_branch || inv.source_branch || inv.selling_branch,
        stores
      );
      if (selectedBranch !== 'ALL' && itemBranch !== selectedBranch) {
        continue;
      }

      const modelId = it.model_id || inv.model_id;
      if (!modelId) continue;

      // Match to the device's variant if this invoice item references a known device_id
      const refDeviceId =
        it.device_id ||
        (Array.isArray((it as any).allocated_unit_ids) ? (it as any).allocated_unit_ids[0] : undefined);
      const matchedVariantKey = refDeviceId ? deviceVariantMap.get(refDeviceId) : undefined;
      let entry: ModelAccumulator;
      if (matchedVariantKey && accMap.has(matchedVariantKey)) {
        entry = accMap.get(matchedVariantKey)!;
      } else {
        entry = ensureEntry(modelId, '', {
          brand: it.brand || inv.brand,
          model_name: it.model_name || inv.model_name,
        });
      }

      const qty = Math.max(1, Math.floor(Number(it.quantity) || 1));
      const revenue = roundMoney(Number(it.actual_sale_price) || 0);

      entry.sold_quantity += qty;
      entry.total_quantity += qty;
      entry.total_revenue = roundMoney(entry.total_revenue + revenue);
    }
  }

  // 3. Build final normalized rows with intelligent spec differentiation
  const activeEntries = Array.from(accMap.values()).filter(
    entry => entry.total_quantity > 0 || entry.available_quantity > 0 || entry.sold_quantity > 0
  );

  // Group active variants by base model (brand + model_name) to detect only meaningful differences
  const baseModelGroups = new Map<
    string,
    Array<{ variantKey: string; specs: ExtractedModelSpecs }>
  >();
  for (const entry of activeEntries) {
    const baseKey = normalizeBaseModelKey(entry.brand, entry.model_name);
    const catalogModel = modelMap.get(entry.model_id);
    const specs = extractModelSpecs(catalogModel, entry.feature_notes);
    const list = baseModelGroups.get(baseKey) || [];
    list.push({ variantKey: entry.variant_key, specs });
    baseModelGroups.set(baseKey, list);
  }

  const specPartsMap = new Map<string, Array<{ text: string; isDiff: boolean }>>();
  for (const group of baseModelGroups.values()) {
    const partsByVariant = computeDistinguishingSpecParts(group);
    for (const [k, v] of partsByVariant.entries()) {
      specPartsMap.set(k, v);
    }
  }

  const rows: ModelReportRow[] = [];
  for (const entry of activeEntries) {
    const catalogModel = modelMap.get(entry.model_id);
    const modelDefaultSellingPrice = Number(catalogModel?.default_list_price);
    let sellingPrice = 0;
    if (Number.isFinite(modelDefaultSellingPrice) && modelDefaultSellingPrice > 0) {
      sellingPrice = roundMoney(modelDefaultSellingPrice);
    } else if (entry.max_available_list_price > 0) {
      sellingPrice = roundMoney(entry.max_available_list_price);
    } else if (entry.max_any_list_price > 0) {
      sellingPrice = roundMoney(entry.max_any_list_price);
    }

    const modelDefaultCost = Number(catalogModel?.default_cost_price);
    let costPrice: number | null = null;
    if (Number.isFinite(modelDefaultCost) && modelDefaultCost > 0) {
      costPrice = roundMoney(modelDefaultCost);
    } else if (entry.cost_weight_qty > 0) {
      costPrice = roundMoney(entry.cost_weighted_sum / entry.cost_weight_qty);
    }

    const baseDisplay = formatBrandAndModel(entry.brand, entry.model_name);
    const cleanBase = baseDisplay === '---' ? entry.model_name || 'موديل غير محدد' : baseDisplay;
    const specParts = specPartsMap.get(entry.variant_key) || [];
    const specSuffix = specParts.map(p => p.text).join(', ');
    const displayName = specSuffix ? `${cleanBase} (${specSuffix})` : cleanBase;

    rows.push({
      model_id: entry.model_id,
      brand: entry.brand,
      model_name: entry.model_name,
      base_display_name: cleanBase,
      display_name: displayName,
      display_spec_parts: specParts,
      total_quantity: entry.total_quantity,
      available_quantity: entry.available_quantity,
      sold_quantity: entry.sold_quantity,
      selling_price: sellingPrice,
      cost_price: costPrice,
      total_revenue: roundMoney(entry.total_revenue),
    });
  }

  rows.sort(
    (a, b) =>
      a.brand.localeCompare(b.brand, 'ar') ||
      a.model_name.localeCompare(b.model_name, 'ar') ||
      a.display_name.localeCompare(b.display_name, 'ar')
  );

  const totals = computeModelReportTotals(rows);

  return {
    branch: selectedBranch,
    generated_at: new Date().toISOString(),
    rows,
    totals,
  };
}

export function computeModelReportTotals(
  rows: ModelReportRow[],
  wholesaleDiscount: number = 0
): ModelReportData['totals'] {
  const validDiscount =
    Number.isFinite(wholesaleDiscount) && wholesaleDiscount >= 0 ? wholesaleDiscount : 0;

  return rows.reduce(
    (acc, r) => {
      const retailUnit = r.selling_price ?? 0;
      const wholesaleUnit = retailUnit > 0 ? Math.max(0, roundMoney(retailUnit - validDiscount)) : 0;
      const costUnit = r.cost_price ?? 0;

      return {
        total_quantity: acc.total_quantity + r.total_quantity,
        available_quantity: acc.available_quantity + r.available_quantity,
        sold_quantity: acc.sold_quantity + r.sold_quantity,
        total_revenue: roundMoney(acc.total_revenue + r.total_revenue),
        available_cost_total: roundMoney(acc.available_cost_total + r.available_quantity * costUnit),
        available_wholesale_total: roundMoney(
          acc.available_wholesale_total + r.available_quantity * wholesaleUnit
        ),
        available_retail_total: roundMoney(acc.available_retail_total + r.available_quantity * retailUnit),
      };
    },
    {
      total_quantity: 0,
      available_quantity: 0,
      sold_quantity: 0,
      total_revenue: 0,
      available_cost_total: 0,
      available_wholesale_total: 0,
      available_retail_total: 0,
    }
  );
}

export function filterAndSelectModelReportRows(
  rows: ModelReportRow[],
  options: { availableOnly: boolean; excludedIds: Set<string> }
): ModelReportRow[] {
  return rows.filter(r => {
    if (options.availableOnly && r.available_quantity <= 0) return false;
    if (options.excludedIds.has(r.model_id)) return false;
    return true;
  });
}

export function computeDeductionSummary(
  grandTotalBefore: number,
  additionalDeduction: number
): {
  grandTotalBefore: number;
  additionalDeduction: number;
  grandTotalAfter: number;
  isValid: boolean;
  error?: string;
} {
  const before = roundMoney(Math.max(0, grandTotalBefore));
  if (!Number.isFinite(additionalDeduction) || additionalDeduction < 0) {
    return {
      grandTotalBefore: before,
      additionalDeduction: 0,
      grandTotalAfter: before,
      isValid: false,
      error: 'قيمة الخصم يجب أن تكون رقماً غير سالب.',
    };
  }
  const deduction = roundMoney(additionalDeduction);
  if (deduction > before) {
    return {
      grandTotalBefore: before,
      additionalDeduction: deduction,
      grandTotalAfter: before,
      isValid: false,
      error: 'قيمة الخصم لا يمكن أن تتجاوز الإجمالي قبل الخصم.',
    };
  }
  return {
    grandTotalBefore: before,
    additionalDeduction: deduction,
    grandTotalAfter: roundMoney(before - deduction),
    isValid: true,
  };
}

/**
 * Estimates height of a single row in pixels so rows are never split across page boundaries.
 */
export function estimateModelReportRowHeight(
  row: ModelReportRow,
  columns: ModelReportColumnDef[]
): number {
  const modelCol = columns.find(c => c.key === 'model');
  const usableTableWidth = MODEL_REPORT_PAGE_WIDTH - MODEL_REPORT_PAGE_PADDING_X * 2;
  const modelColPx = ((modelCol?.widthPercent || 26) / 100) * usableTableWidth;
  const charsPerLine = Math.max(20, Math.floor((modelColPx - 16) / 7.8));
  const textLen = (row.display_name || '').trim().length;
  const estimatedLines = Math.max(1, Math.ceil(textLen / charsPerLine));
  return MODEL_REPORT_BASE_ROW_HEIGHT + Math.max(0, estimatedLines - 1) * 17;
}

/**
 * Splits report rows cleanly into whole-row pages using actual measured DOM row heights
 * when available (with deterministic estimation fallback for headless/Node environments).
 */
export function paginateModelReportRows(
  rows: ModelReportRow[],
  columns: ModelReportColumnDef[],
  maxBodyHeight: number = MODEL_REPORT_MAX_BODY_HEIGHT,
  measuredRowHeights?: Record<string, number>,
  summaryRowHeight: number = MODEL_REPORT_SUMMARY_ROW_HEIGHT
): ModelReportRow[][] {
  if (!rows || rows.length === 0) {
    return [];
  }

  const pages: ModelReportRow[][] = [];
  let currentPage: ModelReportRow[] = [];
  let currentHeight = 0;

  for (const row of rows) {
    const measured = measuredRowHeights?.[row.model_id];
    const rowHeight =
      typeof measured === 'number' && Number.isFinite(measured) && measured > 0
        ? measured
        : estimateModelReportRowHeight(row, columns);

    if (currentPage.length > 0 && currentHeight + rowHeight > maxBodyHeight) {
      pages.push(currentPage);
      currentPage = [row];
      currentHeight = rowHeight;
    } else {
      currentPage.push(row);
      currentHeight += rowHeight;
    }
  }

  if (currentPage.length > 0) {
    // Ensure the final summary row fits on the last page without clipping
    if (summaryRowHeight > 0 && currentHeight + summaryRowHeight > maxBodyHeight && currentPage.length > 1) {
      const lastRow = currentPage.pop()!;
      pages.push(currentPage);
      pages.push([lastRow]);
    } else {
      pages.push(currentPage);
    }
  }

  return pages;
}

/**
 * Formats Windows-safe Arabic filename containing date, branch, and optional page index.
 */
export function formatModelReportFilename(
  branch: string,
  ext: 'png' | 'pdf',
  pageNumber?: number,
  totalPages?: number
): string {
  const branchLabel = branch && branch !== 'ALL' ? branch : 'الكل';
  const baseWithDate = formatArabicExportFilename(`تقرير_اعداد_الموديلات_${branchLabel}`, ext);

  if (pageNumber !== undefined && totalPages !== undefined && totalPages > 1) {
    const baseNoExt = baseWithDate.replace(/\.(png|pdf)$/i, '');
    return `${baseNoExt}_صفحة_${pageNumber}.${ext}`;
  }

  return baseWithDate;
}

export function formatCellDisplayValue(
  row: ModelReportRow,
  key: ModelReportColumnDef['key'],
  columnSettings?: Partial<ModelReportColumnSettingsMap>,
  wholesaleDiscount: number = 0
): string {
  if (key !== 'model' && key !== 'notes') {
    const cfg = columnSettings?.[key as ModelReportConfigurableColumnKey];
    if (cfg && cfg.dataMode === 'blank') {
      return '';
    }
  }

  switch (key) {
    case 'quantity':
      return new Intl.NumberFormat('en-US').format(row.total_quantity);
    case 'model':
      return row.display_name;
    case 'available':
      return new Intl.NumberFormat('en-US').format(row.available_quantity);
    case 'sold':
      return new Intl.NumberFormat('en-US').format(row.sold_quantity);
    case 'cost_price':
      return row.cost_price != null && row.cost_price > 0 ? formatCurrency(row.cost_price) : '';
    case 'price':
      return formatCurrency(row.selling_price);
    case 'wholesale_price': {
      if (row.selling_price <= 0) return '';
      if (!Number.isFinite(wholesaleDiscount) || wholesaleDiscount < 0) return '';
      if (wholesaleDiscount > row.selling_price) return '';
      return formatCurrency(roundMoney(row.selling_price - wholesaleDiscount));
    }
    case 'total':
      return formatCurrency(row.total_revenue);
    case 'notes':
      return '';
  }
}

export function formatSummaryCellValue(
  totals: ModelReportData['totals'],
  key: ModelReportColumnDef['key'],
  columnSettings?: Partial<ModelReportColumnSettingsMap>
): string {
  if (key !== 'model' && key !== 'notes') {
    const cfg = columnSettings?.[key as ModelReportConfigurableColumnKey];
    if (cfg && cfg.dataMode === 'blank') {
      return '';
    }
  }

  switch (key) {
    case 'quantity':
      return new Intl.NumberFormat('en-US').format(totals.total_quantity);
    case 'model':
      return 'الإجمالي الكلي';
    case 'available':
      return new Intl.NumberFormat('en-US').format(totals.available_quantity);
    case 'sold':
      return new Intl.NumberFormat('en-US').format(totals.sold_quantity);
    case 'price':
      return formatCurrency(totals.available_retail_total);
    case 'cost_price':
      return formatCurrency(totals.available_cost_total);
    case 'wholesale_price':
      return formatCurrency(totals.available_wholesale_total);
    case 'total':
      return formatCurrency(totals.total_revenue);
    case 'notes':
      return '';
  }
}

/**
 * Pure Canvas fallback renderer for Node.js / headless environments where DOM html-to-image is unavailable.
 * Produces an authentic monochrome A4 Landscape page matching the DOM preview.
 */
export function renderModelReportPageToCanvas(
  pageRows: ModelReportRow[],
  columns: ModelReportColumnDef[],
  canvasOverride?: any,
  columnSettings?: Partial<ModelReportColumnSettingsMap>,
  wholesaleDiscount: number = 0
): any {
  const width = MODEL_REPORT_PAGE_WIDTH;
  const height = MODEL_REPORT_PAGE_HEIGHT;
  let canvas = canvasOverride;

  if (!canvas && typeof document !== 'undefined' && document.createElement) {
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
  }

  if (!canvas) {
    // Minimal deterministic fallback binary PNG buffer wrapper for Node tests without node-canvas
    const minimalPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    return {
      toDataURL: () => `data:image/png;base64,${minimalPngBase64}`,
    };
  }

  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return canvas;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  const tableX = MODEL_REPORT_PAGE_PADDING_X;
  const tableW = width - MODEL_REPORT_PAGE_PADDING_X * 2;
  let y = MODEL_REPORT_PAGE_PADDING_Y;

  // Draw table header (white background, black text, thin clear borders)
  const headerH = MODEL_REPORT_HEADER_HEIGHT;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(tableX, y, tableW, headerH);
  ctx.strokeStyle = '#374151';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(tableX, y, tableW, headerH);

  // RTL layout: column 0 is rightmost
  let cursorRight = tableX + tableW;
  ctx.font = 'bold 14px "Cairo", "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = '#000000';
  ctx.textBaseline = 'middle';

  for (const col of columns) {
    const colW = (col.widthPercent / 100) * tableW;
    const colX = cursorRight - colW;
    ctx.strokeStyle = '#6b7280';
    ctx.lineWidth = 1;
    ctx.strokeRect(colX, y, colW, headerH);
    ctx.textAlign = 'center';
    ctx.fillText(col.header, colX + colW / 2, y + headerH / 2);
    cursorRight = colX;
  }

  y += headerH;

  // Draw data rows (alternating white and very light gray)
  ctx.font = '500 13px "Cairo", "Segoe UI", Arial, sans-serif';
  pageRows.forEach((row, idx) => {
    const rowH = estimateModelReportRowHeight(row, columns);
    const bgColor = idx % 2 === 0 ? '#ffffff' : '#f3f4f6';
    ctx.fillStyle = bgColor;
    ctx.fillRect(tableX, y, tableW, rowH);

    let rowCursorRight = tableX + tableW;
    for (const col of columns) {
      const colW = (col.widthPercent / 100) * tableW;
      const colX = rowCursorRight - colW;
      ctx.strokeStyle = '#6b7280';
      ctx.lineWidth = 1;
      ctx.strokeRect(colX, y, colW, rowH);

      const text = formatCellDisplayValue(row, col.key, columnSettings, wholesaleDiscount);
      if (col.key === 'notes') {
        // Draw subtle dotted writing guide across 92% of Notes cell width
        const guideMargin = colW * 0.04;
        const guideY = y + rowH * 0.65;
        ctx.save();
        ctx.strokeStyle = '#4b5563';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([2, 4]);
        ctx.beginPath();
        ctx.moveTo(colX + guideMargin, guideY);
        ctx.lineTo(colX + colW - guideMargin, guideY);
        ctx.stroke();
        ctx.restore();
      } else if (text) {
        ctx.fillStyle = '#111827';
        const baseFont = '500 13px "Cairo", "Segoe UI", Arial, sans-serif';
        ctx.font = baseFont;
        if (col.key === 'model' && typeof ctx.measureText === 'function') {
          const maxTextW = Math.max(40, colW - 16);
          let fontSize = 13;
          while (fontSize > 9 && ctx.measureText(text).width > maxTextW) {
            fontSize -= 0.5;
            ctx.font = `600 ${fontSize}px "Cairo", "Segoe UI", Arial, sans-serif`;
          }
        }
        if (col.align === 'right') {
          ctx.textAlign = 'right';
          ctx.fillText(text, colX + colW - 8, y + rowH / 2);
        } else if (col.align === 'left') {
          ctx.textAlign = 'left';
          ctx.fillText(text, colX + 8, y + rowH / 2);
        } else {
          ctx.textAlign = 'center';
          ctx.fillText(text, colX + colW / 2, y + rowH / 2);
        }
        ctx.font = baseFont;
      }
      rowCursorRight = colX;
    }

    y += rowH;
  });

  return canvas;
}

async function capturePageDataUrl(
  pageIndex: number,
  pageRows: ModelReportRow[],
  columns: ModelReportColumnDef[],
  columnSettings?: Partial<ModelReportColumnSettingsMap>,
  wholesaleDiscount: number = 0
): Promise<string> {
  const isNodeEnv =
    typeof process !== 'undefined' &&
    Boolean(process.versions?.node) &&
    !(process.versions as any)?.electron &&
    !(globalThis as any).__FORCE_BROWSER_IMAGE_CAPTURE__;

  if (!isNodeEnv && typeof document !== 'undefined') {
    const el = document.getElementById(`mss-model-report-export-page-${pageIndex}`);
    if (el) {
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }
      const { toPng } = await import('html-to-image');
      return await toPng(el, {
        quality: 1.0,
        pixelRatio: 2,
        backgroundColor: '#ffffff',
        cacheBust: true,
      });
    }
  }

  const canvas = renderModelReportPageToCanvas(
    pageRows,
    columns,
    undefined,
    columnSettings,
    wholesaleDiscount
  );
  return canvas.toDataURL('image/png', 1.0);
}

export async function exportModelReportAsImages(params: {
  pages: ModelReportRow[][];
  columns: ModelReportColumnDef[];
  branch: string;
  columnSettings?: Partial<ModelReportColumnSettingsMap>;
  wholesaleDiscount?: number;
  onProgress?: (current: number, total: number) => void;
}): Promise<{ filenames: string[]; totalPages: number; folderPath?: string }> {
  const { pages, columns, branch, columnSettings, wholesaleDiscount = 0, onProgress } = params;
  if (!pages || pages.length === 0) {
    throw new Error('لا توجد بيانات لتصديرها كصورة.');
  }

  if (exportStorageService.isDestinationConfigured()) {
    const locRes = await exportStorageService.ensureValidStorageLocation({ interactive: true });
    if (!locRes.valid || !locRes.path) {
      throw new Error(locRes.error || 'مجلد التصدير غير متاح أو غير محدد.');
    }
  }

  const totalPages = pages.length;
  const filenames: string[] = [];
  let folderPath: string | undefined;

  for (let p = 0; p < totalPages; p++) {
    onProgress?.(p + 1, totalPages);
    const dataUrl = await capturePageDataUrl(
      p,
      pages[p],
      columns,
      columnSettings,
      wholesaleDiscount
    );
    const filename = formatModelReportFilename(branch, 'png', p + 1, totalPages);

    const saveRes = await exportStorageService.saveExportedFile({
      exportType: 'mss_model_count_reports',
      filename,
      data: dataUrl,
      mimeType: 'image/png',
    });

    if (!saveRes.success) {
      throw new Error(saveRes.error || 'تعذر حفظ صورة تقرير الموديلات.');
    }

    filenames.push(saveRes.filename);
    if (!folderPath && saveRes.folderPath) {
      folderPath = saveRes.folderPath;
    }

    if (totalPages > 1 && p < totalPages - 1 && typeof window !== 'undefined') {
      await new Promise(res => setTimeout(res, 150));
    }
  }

  return { filenames, totalPages, folderPath };
}

export async function exportModelReportAsPdf(params: {
  pages: ModelReportRow[][];
  columns: ModelReportColumnDef[];
  branch: string;
  columnSettings?: Partial<ModelReportColumnSettingsMap>;
  wholesaleDiscount?: number;
  onProgress?: (current: number, total: number) => void;
}): Promise<{ filename: string; pageCount: number; buffer: Uint8Array; folderPath?: string }> {
  const { pages, columns, branch, columnSettings, wholesaleDiscount = 0, onProgress } = params;
  if (!pages || pages.length === 0) {
    throw new Error('لا توجد بيانات لتصديرها كملف PDF.');
  }

  if (exportStorageService.isDestinationConfigured()) {
    const locRes = await exportStorageService.ensureValidStorageLocation({ interactive: true });
    if (!locRes.valid || !locRes.path) {
      throw new Error(locRes.error || 'مجلد التصدير غير متاح أو غير محدد.');
    }
  }

  const totalPages = pages.length;
  const pdf = new jsPDF({
    orientation: 'landscape',
    unit: 'px',
    format: [MODEL_REPORT_PAGE_WIDTH, MODEL_REPORT_PAGE_HEIGHT],
    hotfixes: ['px_scaling'],
  });

  for (let p = 0; p < totalPages; p++) {
    onProgress?.(p + 1, totalPages);
    const pageDataUrl = await capturePageDataUrl(
      p,
      pages[p],
      columns,
      columnSettings,
      wholesaleDiscount
    );

    if (p > 0) {
      pdf.addPage([MODEL_REPORT_PAGE_WIDTH, MODEL_REPORT_PAGE_HEIGHT], 'landscape');
    }

    pdf.addImage(
      pageDataUrl,
      'PNG',
      0,
      0,
      MODEL_REPORT_PAGE_WIDTH,
      MODEL_REPORT_PAGE_HEIGHT,
      undefined,
      'FAST'
    );
  }

  const rawBuffer = pdf.output('arraybuffer');
  const buffer = new Uint8Array(rawBuffer);
  const targetFilename = formatModelReportFilename(branch, 'pdf');

  const saveRes = await exportStorageService.saveExportedFile({
    exportType: 'mss_model_count_reports',
    filename: targetFilename,
    data: buffer,
    mimeType: 'application/pdf',
  });

  if (!saveRes.success) {
    throw new Error(saveRes.error || 'تعذر حفظ ملف PDF لتقرير الموديلات.');
  }

  return {
    filename: saveRes.filename,
    pageCount: totalPages,
    buffer,
    folderPath: saveRes.folderPath,
  };
}

function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildModelReportPrintHtml(params: {
  pages: ModelReportRow[][];
  columns: ModelReportColumnDef[];
  totals?: ModelReportData['totals'];
  columnSettings?: Partial<ModelReportColumnSettingsMap>;
  wholesaleDiscount?: number;
}): string {
  const { pages, columns, totals, columnSettings, wholesaleDiscount = 0 } = params;

  const colgroup = columns
    .map(c => `<col style="width: ${c.widthPercent}%;" />`)
    .join('');

  const thead = `
    <thead>
      <tr>
        ${columns
          .map(
            c =>
              `<th style="background:#ffffff;color:#000000;font-weight:700;font-size:12.5px;padding:7px 6px;border:1px solid #374151;border-bottom:2px solid #111827;text-align:center;vertical-align:middle;">${escapeHtml(c.header)}</th>`
          )
          .join('')}
      </tr>
    </thead>
  `;

  const pagesHtml = pages
    .map((pageRows, pageIdx) => {
      const tbodyRows = pageRows
        .map((row, rowIdx) => {
          const bg = rowIdx % 2 === 0 ? '#ffffff' : '#f3f4f6';
          const cells = columns
            .map(col => {
              if (col.key === 'model' && row.display_spec_parts && row.display_spec_parts.length > 0 && row.base_display_name) {
                const partsHtml = row.display_spec_parts
                  .map(p =>
                    p.isDiff
                      ? `<bdi style="color: #dc2626; font-weight: 700;">${escapeHtml(p.text)}</bdi>`
                      : `<bdi>${escapeHtml(p.text)}</bdi>`
                  )
                  .join(', ');
                return `<td style="background-color: ${bg}; color: #000000; font-size: 12px; font-weight: 600; padding: 5px 6px; border: 1px solid #374151; text-align: ${col.align}; vertical-align: middle; line-height: 1.35; white-space: nowrap;"><span dir="ltr" style="unicode-bidi: isolate; display: inline-block;">${escapeHtml(row.base_display_name)} (${partsHtml})</span></td>`;
              }
              const val = formatCellDisplayValue(row, col.key, columnSettings, wholesaleDiscount);
              const textAlign = col.align === 'right' ? 'right' : col.align === 'left' ? 'left' : 'center';
              const fontWeight = col.key === 'model' || col.key === 'total' ? '600' : '500';
              const extraDir = col.key === 'model' ? 'dir="auto"' : '';
              const cellInner =
                col.key === 'notes'
                  ? '<div style="width:92%;margin:0 auto;border-bottom:1.5px dotted #4b5563;height:14px;"></div>'
                  : escapeHtml(val);
              const wrapStyle =
                col.key === 'model'
                  ? 'white-space:nowrap;'
                  : 'white-space:normal;overflow-wrap:break-word;word-break:break-word;';
              return `<td ${extraDir} style="background:${bg};color:#111827;font-size:12px;line-height:1.35;font-weight:${fontWeight};padding:5px 8px;border:1px solid #6b7280;text-align:${textAlign};vertical-align:middle;min-height:30px;${wrapStyle}">${cellInner}</td>`;
            })
            .join('');
          return `<tr style="background:${bg};page-break-inside:avoid;break-inside:avoid;">${cells}</tr>`;
        })
        .join('');

      const isLast = pageIdx === pages.length - 1;
      const summaryRowHtml =
        isLast && totals
          ? `<tr style="background:#e5e7eb;page-break-inside:avoid;break-inside:avoid;">
              ${columns
                .map(col => {
                  const val = formatSummaryCellValue(totals, col.key, columnSettings);
                  const textAlign =
                    col.align === 'right' ? 'right' : col.align === 'left' ? 'left' : 'center';
                  return `<td style="background:#e5e7eb;color:#000000;font-size:12.5px;font-weight:700;padding:6px 8px;border:1px solid #374151;border-top:2px solid #111827;text-align:${textAlign};vertical-align:middle;">${escapeHtml(val)}</td>`;
                })
                .join('')}
            </tr>`
          : '';

      return `
        <div class="model-report-print-page" style="width:100%;background:#ffffff;page-break-after:${isLast ? 'auto' : 'always'};break-after:${isLast ? 'auto' : 'page'};">
          <table style="width:100%;table-layout:fixed;border-collapse:collapse;direction:rtl;background:#ffffff;">
            <colgroup>${colgroup}</colgroup>
            ${thead}
            <tbody>${tbodyRows}${summaryRowHtml}</tbody>
          </table>
        </div>
      `;
    })
    .join('');

  return `
    <style>
      @media print {
        @page {
          size: A4 landscape;
          margin: 8mm 10mm;
        }
        .model-report-print-page {
          width: 100% !important;
          max-width: 100% !important;
          margin: 0 !important;
          padding: 0 !important;
        }
        table {
          width: 100% !important;
          table-layout: fixed !important;
          border-collapse: collapse !important;
        }
        thead {
          display: table-header-group !important;
        }
        tr {
          page-break-inside: avoid !important;
          break-inside: avoid !important;
        }
      }
    </style>
    ${pagesHtml}
  `;
}

export async function printModelReport(params: {
  pages: ModelReportRow[][];
  columns: ModelReportColumnDef[];
  branch: string;
  totals?: ModelReportData['totals'];
  columnSettings?: Partial<ModelReportColumnSettingsMap>;
  wholesaleDiscount?: number;
}): Promise<void> {
  const { pages, columns, branch, totals, columnSettings, wholesaleDiscount = 0 } = params;
  if (!pages || pages.length === 0) {
    throw new Error('لا توجد بيانات للطباعة.');
  }

  const title = formatModelReportFilename(branch, 'pdf').replace(/\.pdf$/i, '');
  const html = buildModelReportPrintHtml({
    pages,
    columns,
    totals,
    columnSettings,
    wholesaleDiscount,
  });

  await documentPrintService.printHtml(html, {
    title,
    format: 'report',
    orientation: 'landscape',
    exportType: 'mss_model_count_reports',
  });
}

export function getModelReportDefaultOptions(): ModelReportOptions {
  return {
    branch: 'ALL',
    columns: getDefaultColumnSettings(),
  };
}
