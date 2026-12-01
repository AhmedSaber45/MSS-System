import type {
  PublicInventoryItem,
  PublicSoldSummaryItem,
  DynamicStore,
  InventoryStats,
  BranchInventoryStats,
} from '../types/inventory';

/**
 * Builds a canonical lookup map from store id, code, and trimmed name -> canonical store name.
 */
export function buildStoreCanonicalMap(stores: DynamicStore[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const s of stores) {
    const cleanName = (s.name || '').trim();
    if (!cleanName) continue;
    map.set(cleanName, cleanName);
    if (s.id) map.set(String(s.id).trim(), cleanName);
    if (s.code) map.set(String(s.code).trim(), cleanName);
  }
  return map;
}

/**
 * Resolves a raw branch identifier/name to its canonical active store name when present.
 */
export function resolveCanonicalBranch(
  rawBranch: string | null | undefined,
  storeMap: Map<string, string>
): string {
  const trimmed = (rawBranch || '').trim();
  if (!trimmed) return 'غير محدد';
  return storeMap.get(trimmed) || trimmed;
}

/**
 * Reconciles invoice-based sales (non-returned mss_invoices & mss_invoice_items)
 * with any orphaned SOLD device rows in mss_devices into deduplicated per-(model_id, branch_name) sums.
 */
export function buildReconciledSoldSummary(params: {
  invoices: Array<{
    id?: string;
    device_id?: string | null;
    model_id?: string | null;
    source_branch?: string | null;
    selling_branch?: string | null;
    items_count?: number | null;
    is_returned?: boolean | null;
    items?: Array<{
      device_id?: string | null;
      model_id?: string | null;
      quantity?: number | null;
      source_branch?: string | null;
      allocated_unit_ids?: string[] | null;
      allocated_units?: Array<{ device_id?: string | null; is_active?: boolean | null }> | null;
    }> | null;
  }>;
  soldDevices?: Array<{
    id: string;
    model_id: string;
    stock_location?: string | null;
    quantity?: number | null;
    status?: string | null;
  }>;
  stores: DynamicStore[];
}): PublicSoldSummaryItem[] {
  const storeMap = buildStoreCanonicalMap(params.stores);
  const aggMap = new Map<string, PublicSoldSummaryItem>();
  const invoicedDeviceIds = new Set<string>();

  const addSold = (modelId: string | null | undefined, rawBranch: string | null | undefined, qty: number) => {
    if (!modelId || qty <= 0) return;
    const branchName = resolveCanonicalBranch(rawBranch, storeMap);
    const key = `${modelId}:::${branchName}`;
    const existing = aggMap.get(key);
    if (existing) {
      existing.sold_quantity += qty;
    } else {
      aggMap.set(key, {
        model_id: String(modelId),
        branch_name: branchName,
        sold_quantity: qty,
      });
    }
  };

  for (const inv of params.invoices) {
    if (inv.is_returned) continue;
    if (inv.device_id) invoicedDeviceIds.add(String(inv.device_id));

    const items = Array.isArray(inv.items) && inv.items.length > 0 ? inv.items : null;
    if (items) {
      for (const it of items) {
        if (it.device_id) invoicedDeviceIds.add(String(it.device_id));
        if (Array.isArray(it.allocated_unit_ids)) {
          for (const uid of it.allocated_unit_ids) {
            if (uid) invoicedDeviceIds.add(String(uid));
          }
        }
        if (Array.isArray(it.allocated_units)) {
          for (const au of it.allocated_units) {
            if (au?.device_id && au.is_active !== false) {
              invoicedDeviceIds.add(String(au.device_id));
            }
          }
        }
        const qty = Math.max(1, Math.floor(Number(it.quantity) || 1));
        addSold(
          it.model_id || inv.model_id,
          it.source_branch || inv.source_branch || inv.selling_branch,
          qty
        );
      }
    } else {
      const qty = Math.max(1, Math.floor(Number(inv.items_count) || 1));
      addSold(inv.model_id, inv.source_branch || inv.selling_branch, qty);
    }
  }

  // Fallback for orphaned SOLD devices that have no active non-returned invoice reference
  for (const dev of params.soldDevices || []) {
    if (dev.status !== 'SOLD') continue;
    if (dev.id && invoicedDeviceIds.has(String(dev.id))) continue;
    const qty = Number(dev.quantity) > 0 ? Math.floor(Number(dev.quantity)) : 1;
    addSold(dev.model_id, dev.stock_location, qty);
  }

  return Array.from(aggMap.values());
}

/**
 * Computes global inventory statistics across all active branches.
 * Note: Distinct models span active stock (AVAILABLE/RESERVED) and branches' historical sales.
 */
export function computeGlobalInventoryStats(
  items: PublicInventoryItem[],
  soldSummaries: PublicSoldSummaryItem[],
  stores: DynamicStore[] = [],
  hasAuthoritativeSoldData = true
): InventoryStats {
  const uniqueModelIds = new Set<string>();
  let availableCount = 0;
  let reservedCount = 0;
  let fallbackSoldCount = 0;

  for (const item of items) {
    const qty = Math.max(0, Math.floor(Number(item.quantity) || 0));
    if (item.status === 'AVAILABLE') {
      availableCount += qty;
      if (item.model_id) uniqueModelIds.add(item.model_id);
    } else if (item.status === 'RESERVED') {
      reservedCount += qty;
      if (item.model_id) uniqueModelIds.add(item.model_id);
    } else if (item.status === 'SOLD' && !hasAuthoritativeSoldData) {
      fallbackSoldCount += qty;
      if (item.model_id) uniqueModelIds.add(item.model_id);
    }
  }

  let soldCount = 0;
  if (hasAuthoritativeSoldData) {
    const storeMap = buildStoreCanonicalMap(stores);
    for (const s of soldSummaries) {
      const branch = resolveCanonicalBranch(s.branch_name, storeMap);
      if (!branch || branch === 'غير محدد') continue;
      const qty = Math.max(0, Math.floor(Number(s.sold_quantity) || 0));
      if (qty > 0) {
        soldCount += qty;
        if (s.model_id) uniqueModelIds.add(s.model_id);
      }
    }
  } else {
    soldCount = fallbackSoldCount;
  }

  return {
    totalModels: uniqueModelIds.size,
    availableCount,
    reservedCount,
    soldCount,
    totalDevices: availableCount + reservedCount + soldCount,
  };
}

/**
 * Computes the four branch-specific inventory statistics for a selected store/branch:
 * 1. modelsCount: distinct models currently stocked (AVAILABLE/RESERVED) or sold from this branch
 * 2. totalDevices: availableDevices + reservedDevices + soldDevices
 * 3. availableDevices: remaining sellable units in this branch
 * 4. soldDevices: authoritative sold device quantities attributed to this branch
 */
export function computeBranchInventoryStats(
  items: PublicInventoryItem[],
  soldSummaries: PublicSoldSummaryItem[],
  selectedBranch: string,
  stores: DynamicStore[] = [],
  hasAuthoritativeSoldData = true
): BranchInventoryStats {
  const storeMap = buildStoreCanonicalMap(stores);
  const targetBranch = resolveCanonicalBranch(selectedBranch, storeMap);
  const uniqueModelIds = new Set<string>();

  let availableDevices = 0;
  let reservedDevices = 0;
  let fallbackSoldDevices = 0;

  for (const item of items) {
    const itemBranch = resolveCanonicalBranch(item.branch_name, storeMap);
    if (itemBranch !== targetBranch) continue;

    const qty = Math.max(0, Math.floor(Number(item.quantity) || 0));
    if (item.status === 'AVAILABLE') {
      availableDevices += qty;
      if (item.model_id) uniqueModelIds.add(item.model_id);
    } else if (item.status === 'RESERVED') {
      reservedDevices += qty;
      if (item.model_id) uniqueModelIds.add(item.model_id);
    } else if (item.status === 'SOLD' && !hasAuthoritativeSoldData) {
      fallbackSoldDevices += qty;
      if (item.model_id) uniqueModelIds.add(item.model_id);
    }
  }

  let soldDevices = 0;
  if (hasAuthoritativeSoldData) {
    for (const s of soldSummaries) {
      const sBranch = resolveCanonicalBranch(s.branch_name, storeMap);
      if (sBranch !== targetBranch) continue;
      const qty = Math.max(0, Math.floor(Number(s.sold_quantity) || 0));
      if (qty > 0) {
        soldDevices += qty;
        if (s.model_id) uniqueModelIds.add(s.model_id);
      }
    }
  } else {
    soldDevices = fallbackSoldDevices;
  }

  return {
    branchName: targetBranch,
    modelsCount: uniqueModelIds.size,
    totalDevices: availableDevices + reservedDevices + soldDevices,
    availableDevices,
    reservedDevices,
    soldDevices,
  };
}

/**
 * Synchronizes display `SOLD` rows in PublicInventoryItem[] with authoritative `soldSummaries`
 * while preserving `AVAILABLE` and `RESERVED` rows untouched.
 */
export function mergeAuthoritativeSoldDisplayItems(
  items: PublicInventoryItem[],
  soldSummaries: PublicSoldSummaryItem[],
  modelsMetadata: Map<string, Partial<PublicInventoryItem>>,
  hasAuthoritativeSoldData: boolean
): PublicInventoryItem[] {
  if (!hasAuthoritativeSoldData) {
    return items;
  }

  const nonSoldItems = items.filter((it) => it.status !== 'SOLD');
  const existingSoldByKey = new Map<string, PublicInventoryItem>();
  for (const it of items) {
    if (it.status === 'SOLD') {
      existingSoldByKey.set(`${it.model_id}:::${it.branch_name}`, it);
    }
  }

  const soldDisplayItems: PublicInventoryItem[] = [];
  for (const s of soldSummaries) {
    if (!s.model_id || s.sold_quantity <= 0) continue;
    const key = `${s.model_id}:::${s.branch_name}`;
    const existingRow = existingSoldByKey.get(key);
    const meta = modelsMetadata.get(s.model_id) || existingRow;

    soldDisplayItems.push({
      id: existingRow?.id || `${s.model_id}___${s.branch_name}___SOLD`,
      model_id: s.model_id,
      model_name: meta?.model_name || 'موديل مباع',
      brand: meta?.brand || 'Compu MSS',
      category: meta?.category || 'لابتوب',
      processor: meta?.processor ?? null,
      gpu: meta?.gpu ?? null,
      ram: meta?.ram ?? null,
      storage: meta?.storage ?? null,
      screen_size: meta?.screen_size ?? null,
      specifications: meta?.specifications ?? null,
      selling_price: existingRow?.selling_price || meta?.selling_price || 0,
      branch_name: s.branch_name,
      status: 'SOLD',
      quantity: s.sold_quantity,
      last_updated_at: existingRow?.last_updated_at || null,
    });
  }

  return [...nonSoldItems, ...soldDisplayItems];
}
