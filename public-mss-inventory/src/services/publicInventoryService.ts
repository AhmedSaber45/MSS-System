import { getPublicSupabase, isSupabaseConfigured } from '../lib/supabase';
import {
  buildStoreCanonicalMap,
  resolveCanonicalBranch,
  buildReconciledSoldSummary,
  mergeAuthoritativeSoldDisplayItems,
} from '../lib/inventoryStats';
import type {
  PublicInventoryItem,
  PublicSoldSummaryItem,
  DynamicStore,
  MSSDeviceStatus,
} from '../types/inventory';

export interface FetchInventoryResult {
  items: PublicInventoryItem[];
  soldSummaries: PublicSoldSummaryItem[];
  hasAuthoritativeSoldData: boolean;
  stores: DynamicStore[];
  error?: string;
}

/**
 * Fetches dynamic active branches directly from public.system_stores
 */
export async function fetchDynamicBranches(): Promise<DynamicStore[]> {
  const supabase = getPublicSupabase();
  if (!supabase || !isSupabaseConfigured()) {
    return [];
  }

  try {
    const { data, error } = await supabase
      .from('system_stores')
      .select('id, code, name')
      .eq('is_active', true)
      .eq('is_archived', false)
      .order('name', { ascending: true });

    if (error) {
      console.warn('Failed to fetch dynamic stores from Supabase:', error.message);
      return [];
    }

    return (data || []).map((s: any) => ({
      id: String(s.id),
      code: String(s.code),
      name: String(s.name),
    }));
  } catch (err: any) {
    console.warn('Exception fetching dynamic stores:', err?.message || err);
    return [];
  }
}

/**
 * Fetches authoritative sold device quantities per (model_id, branch_name).
 * 1. Primary: SECURITY DEFINER RPC `get_public_mss_sold_by_branch_model()` (zero customer/financial columns).
 * 2. Fallback: Minimal non-confidential invoice item projection + orphaned SOLD devices, never exposing PII, costs, or serials.
 */
export async function fetchAuthoritativeSoldSummary(
  supabase: NonNullable<ReturnType<typeof getPublicSupabase>>,
  stores: DynamicStore[],
  preloadedSoldDevices?: Array<{
    id: string;
    model_id: string;
    stock_location?: string | null;
    quantity?: number | null;
    status?: string | null;
  }>
): Promise<{ soldSummaries: PublicSoldSummaryItem[]; authoritative: boolean }> {
  const storeMap = buildStoreCanonicalMap(stores);

  // 1. Primary path: dedicated read-only RPC
  try {
    const { data: rpcData, error: rpcError } = await supabase.rpc('get_public_mss_sold_by_branch_model');
    if (!rpcError && Array.isArray(rpcData)) {
      const normalized = new Map<string, PublicSoldSummaryItem>();
      for (const row of rpcData) {
        const modelId = row.model_id ? String(row.model_id) : '';
        const qty = Math.max(0, Math.floor(Number(row.sold_quantity) || 0));
        if (!modelId || qty <= 0) continue;
        const branchName = resolveCanonicalBranch(row.branch_name, storeMap);
        const key = `${modelId}:::${branchName}`;
        const existing = normalized.get(key);
        if (existing) {
          existing.sold_quantity += qty;
        } else {
          normalized.set(key, {
            model_id: modelId,
            branch_name: branchName,
            sold_quantity: qty,
          });
        }
      }
      return { soldSummaries: Array.from(normalized.values()), authoritative: true };
    }
  } catch (err) {
    console.warn('RPC get_public_mss_sold_by_branch_model unavailable, using minimal safe fallback:', err);
  }

  // 2. Fallback path: Strictly select ONLY non-confidential model/branch/quantity fields
  try {
    let { data: invoicesData, error: invError } = await supabase
      .from('mss_invoices')
      .select(
        'id, device_id, model_id, source_branch, selling_branch, items_count, is_returned, items:mss_invoice_items(device_id, model_id, quantity, source_branch, allocated_units:mss_invoice_item_units(device_id, is_active))'
      )
      .eq('is_returned', false);

    if (
      invError &&
      (String(invError.code || '') === 'PGRST205' ||
        String(invError.code || '') === '42P01' ||
        String(invError.message || '').toLowerCase().includes('mss_invoice_item_units'))
    ) {
      const retryRes = await supabase
        .from('mss_invoices')
        .select(
          'id, device_id, model_id, source_branch, selling_branch, items_count, is_returned, items:mss_invoice_items(device_id, model_id, quantity, source_branch)'
        )
        .eq('is_returned', false);
      invoicesData = retryRes.data as any;
      invError = retryRes.error;
    }

    if (invError) {
      console.warn('Public sold fallback query blocked/failed:', invError.message);
      return { soldSummaries: [], authoritative: false };
    }

    let soldDevices = preloadedSoldDevices;
    if (!soldDevices) {
      const { data: devSoldData, error: devSoldErr } = await supabase
        .from('mss_devices')
        .select('id, model_id, stock_location, quantity, status, is_legacy_converted')
        .eq('status', 'SOLD');

      if (!devSoldErr && Array.isArray(devSoldData)) {
        soldDevices = devSoldData.filter((d: any) => d?.is_legacy_converted !== true);
      } else {
        const { data: devSoldLegacy } = await supabase
          .from('mss_devices')
          .select('id, model_id, stock_location, quantity, status')
          .eq('status', 'SOLD');
        soldDevices = Array.isArray(devSoldLegacy)
          ? devSoldLegacy.filter((d: any) => d?.is_legacy_converted !== true)
          : [];
      }
    }

    const reconciled = buildReconciledSoldSummary({
      invoices: Array.isArray(invoicesData) ? invoicesData : [],
      soldDevices,
      stores,
    });
    return { soldSummaries: reconciled, authoritative: true };
  } catch (err) {
    console.warn('Exception fetching public sold statistics fallback:', err);
    return { soldSummaries: [], authoritative: false };
  }
}

/**
 * Fetches real inventory records from Supabase with zero mock or fake data
 */
export async function fetchPublicInventory(): Promise<FetchInventoryResult> {
  const supabase = getPublicSupabase();

  if (!supabase || !isSupabaseConfigured()) {
    return {
      items: [],
      soldSummaries: [],
      hasAuthoritativeSoldData: false,
      stores: [],
      error: 'الاتصال بقاعدة البيانات غير مهيأ. يرجى ضبط متغيرات البيئة في .env.local أو إعدادات Vercel.',
    };
  }

  try {
    // 1. Fetch active stores dynamically
    const stores = await fetchDynamicBranches();
    const storeMap = buildStoreCanonicalMap(stores);

    // 2. Attempt primary read from the dedicated read-only view
    const { data: viewData, error: viewError } = await supabase
      .from('vw_public_mss_inventory')
      .select('*')
      .order('brand', { ascending: true })
      .order('model_name', { ascending: true });

    if (!viewError && Array.isArray(viewData)) {
      const items: PublicInventoryItem[] = viewData
        .filter((row: any) => Number(row.quantity) > 0)
        .map((row: any) => ({
          id: String(row.id || `${row.model_id}_${row.branch_name}_${row.status}`),
          model_id: String(row.model_id),
          model_name: String(row.model_name || 'جهاز بدون اسم'),
          brand: String(row.brand || 'عام'),
          category: String(row.category || 'أخرى'),
          processor: row.processor || null,
          gpu: row.gpu || null,
          ram: row.ram || null,
          storage: row.storage || null,
          screen_size: row.screen_size || null,
          specifications: row.specifications || null,
          selling_price: Number(row.selling_price) || 0,
          branch_name: resolveCanonicalBranch(row.branch_name, storeMap),
          status: (row.status || 'AVAILABLE') as MSSDeviceStatus,
          quantity: Number(row.quantity) || 1,
          last_updated_at: row.last_updated_at || null,
        }));

      const { soldSummaries, authoritative } = await fetchAuthoritativeSoldSummary(supabase, stores);
      const modelMetaMap = new Map<string, Partial<PublicInventoryItem>>();
      for (const it of items) {
        if (!modelMetaMap.has(it.model_id)) {
          modelMetaMap.set(it.model_id, it);
        }
      }
      // Enrich any sold-only historical models not currently in viewData
      const missingModelIds = Array.from(
        new Set(soldSummaries.map((s) => s.model_id).filter((id) => id && !modelMetaMap.has(id)))
      );
      if (missingModelIds.length > 0) {
        try {
          const { data: extraModels } = await supabase
            .from('mss_models')
            .select('id, brand, model_name, category, processor, gpu, ram, storage, screen_size, specifications, default_list_price')
            .in('id', missingModelIds);
          for (const m of extraModels || []) {
            modelMetaMap.set(m.id, {
              model_id: m.id,
              brand: m.brand,
              model_name: m.model_name,
              category: m.category,
              processor: m.processor || null,
              gpu: m.gpu || null,
              ram: m.ram || null,
              storage: m.storage || null,
              screen_size: m.screen_size || null,
              specifications: m.specifications || null,
              selling_price: Number(m.default_list_price) || 0,
            });
          }
        } catch {
          // Non-fatal: sold summaries still accurately drive stats
        }
      }

      const mergedItems = mergeAuthoritativeSoldDisplayItems(
        items,
        soldSummaries,
        modelMetaMap,
        authoritative
      );

      return {
        items: mergedItems,
        soldSummaries,
        hasAuthoritativeSoldData: authoritative,
        stores,
      };
    }

    // 3. Safe fallback query: Query mss_devices and mss_models directly with strict public-only columns
    let devices: any[] | null = null;
    const { data: devWithQty, error: devError } = await supabase
      .from('mss_devices')
      .select('id, model_id, list_price, stock_location, quantity, status, updated_at, is_legacy_converted')
      .in('status', ['AVAILABLE', 'RESERVED', 'SOLD']);

    if (!devError && devWithQty) {
      devices = devWithQty.filter((d: any) => d?.is_legacy_converted !== true);
    } else {
      const { data: devWithLegacyQty, error: qtyErr } = await supabase
        .from('mss_devices')
        .select('id, model_id, list_price, stock_location, quantity, status, updated_at')
        .in('status', ['AVAILABLE', 'RESERVED', 'SOLD']);

      if (!qtyErr && devWithLegacyQty) {
        devices = devWithLegacyQty.filter((d: any) => d?.is_legacy_converted !== true);
      } else {
        const { data: devWithoutQty, error: fallbackError } = await supabase
          .from('mss_devices')
          .select('id, model_id, list_price, stock_location, status, updated_at')
          .in('status', ['AVAILABLE', 'RESERVED', 'SOLD']);

        if (fallbackError) {
          throw new Error(`خطأ في استعلام الأجهزة: ${fallbackError.message}`);
        }
        devices = (devWithoutQty || []).filter((d: any) => d?.is_legacy_converted !== true);
      }
    }

    const preloadedSoldDevices = (devices || []).filter((d: any) => d.status === 'SOLD');
    const { soldSummaries, authoritative } = await fetchAuthoritativeSoldSummary(
      supabase,
      stores,
      preloadedSoldDevices
    );

    if (!devices || devices.length === 0) {
      return {
        items: [],
        soldSummaries,
        hasAuthoritativeSoldData: authoritative,
        stores,
      };
    }

    // Fetch catalog models for these devices & sold summaries
    const modelIds = Array.from(
      new Set([
        ...devices.map((d: any) => d.model_id).filter(Boolean),
        ...soldSummaries.map((s) => s.model_id).filter(Boolean),
      ])
    );
    const { data: models, error: modError } = await supabase
      .from('mss_models')
      .select('id, brand, model_name, category, processor, gpu, ram, storage, screen_size, specifications, default_list_price')
      .in('id', modelIds);

    if (modError) {
      throw new Error(`خطأ في استعلام موديلات الأجهزة: ${modError.message}`);
    }

    const modelsMap = new Map((models || []).map((m: any) => [m.id, m]));

    // Group available/reserved/sold items by model_id, branch, and status
    const groupKeyMap = new Map<string, {
      model: any;
      branchName: string;
      status: MSSDeviceStatus;
      quantity: number;
      maxPrice: number;
      lastUpdated: string | null;
    }>();

    for (const d of devices) {
      const model = modelsMap.get(d.model_id);
      if (!model) continue;

      const branchName = resolveCanonicalBranch(d.stock_location, storeMap);
      const devStatus = (d.status || 'AVAILABLE') as MSSDeviceStatus;
      const key = `${d.model_id}___${branchName}___${devStatus}`;
      const qty = Number(d.quantity) > 0 ? Number(d.quantity) : 1;
      const price = Number(d.list_price) > 0 ? Number(d.list_price) : Number(model.default_list_price) || 0;

      const existing = groupKeyMap.get(key);
      if (existing) {
        existing.quantity += qty;
        if (price > existing.maxPrice) existing.maxPrice = price;
        if (d.updated_at && (!existing.lastUpdated || d.updated_at > existing.lastUpdated)) {
          existing.lastUpdated = d.updated_at;
        }
      } else {
        groupKeyMap.set(key, {
          model,
          branchName,
          status: devStatus,
          quantity: qty,
          maxPrice: price,
          lastUpdated: d.updated_at || null,
        });
      }
    }

    const rawItems: PublicInventoryItem[] = Array.from(groupKeyMap.entries())
      .filter(([_, grp]) => grp.quantity > 0)
      .map(([key, grp]) => ({
        id: key,
        model_id: grp.model.id,
        model_name: grp.model.model_name,
        brand: grp.model.brand,
        category: grp.model.category,
        processor: grp.model.processor || null,
        gpu: grp.model.gpu || null,
        ram: grp.model.ram || null,
        storage: grp.model.storage || null,
        screen_size: grp.model.screen_size || null,
        specifications: grp.model.specifications || null,
        selling_price: grp.maxPrice,
        branch_name: grp.branchName,
        status: grp.status,
        quantity: grp.quantity,
        last_updated_at: grp.lastUpdated,
      }));

    const fallbackModelMetaMap = new Map<string, Partial<PublicInventoryItem>>();
    for (const [id, m] of modelsMap.entries()) {
      fallbackModelMetaMap.set(id, {
        model_id: id,
        brand: m.brand,
        model_name: m.model_name,
        category: m.category,
        processor: m.processor || null,
        gpu: m.gpu || null,
        ram: m.ram || null,
        storage: m.storage || null,
        screen_size: m.screen_size || null,
        specifications: m.specifications || null,
        selling_price: Number(m.default_list_price) || 0,
      });
    }

    const items = mergeAuthoritativeSoldDisplayItems(
      rawItems,
      soldSummaries,
      fallbackModelMetaMap,
      authoritative
    );

    return {
      items,
      soldSummaries,
      hasAuthoritativeSoldData: authoritative,
      stores,
    };
  } catch (err: any) {
    console.error('Failed to fetch public inventory:', err);
    return {
      items: [],
      soldSummaries: [],
      hasAuthoritativeSoldData: false,
      stores: [],
      error: err?.message || 'تعذر الاتصال بقاعدة البيانات. يرجى إعادة المحاولة.',
    };
  }
}

/**
 * Subscribes to live device status and store changes with automatic periodic fallback polling
 */
export function subscribeToLiveInventory(onUpdate: () => void): () => void {
  const supabase = getPublicSupabase();

  let devChannel: any = null;
  let storeChannel: any = null;
  let invoiceChannel: any = null;

  if (supabase && isSupabaseConfigured()) {
    try {
      devChannel = supabase
        .channel('public-inventory-devices')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'mss_devices' },
          () => {
            onUpdate();
          }
        )
        .subscribe();

      storeChannel = supabase
        .channel('public-inventory-stores')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'system_stores' },
          () => {
            onUpdate();
          }
        )
        .subscribe();

      invoiceChannel = supabase
        .channel('public-inventory-sales')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'mss_invoices' },
          () => {
            onUpdate();
          }
        )
        .subscribe();
    } catch (e) {
      console.warn('Realtime subscription not available, using periodic interval fallback:', e);
    }
  }

  // Periodic fallback refresh every 45 seconds
  const intervalId = setInterval(() => {
    onUpdate();
  }, 45000);

  return () => {
    clearInterval(intervalId);
    if (supabase) {
      if (devChannel) {
        try {
          supabase.removeChannel(devChannel);
        } catch {}
      }
      if (storeChannel) {
        try {
          supabase.removeChannel(storeChannel);
        } catch {}
      }
      if (invoiceChannel) {
        try {
          supabase.removeChannel(invoiceChannel);
        } catch {}
      }
    }
  };
}
