import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// 1. STRICT PRODUCTION ISOLATION GUARDS (Rule 3 & Rule 4)
//    - Block any outbound HTTP requests via globalThis.fetch
//    - Use pure in-memory localStorage and in-memory Supabase mock only
// ---------------------------------------------------------------------------
globalThis.fetch = async (url) => {
  throw new Error(`ISOLATION_VIOLATION: Blocked outbound network call in test suite: ${String(url)}`);
};

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
    get length() {
      return store.size;
    },
    key(i) {
      return Array.from(store.keys())[i] ?? null;
    },
  };
}

globalThis.localStorage = createMemoryStorage();

const { supabase } = await import('../src/lib/supabase.ts');
const {
  resolveModelCostPrice,
  getDefaultDeviceFormCost,
  resolveNewDevicePricingOnModelChange,
  resolveModelPricingForEdit,
  resolveNewDevicePayloadPrices,
} = await import('../src/lib/mssPricing.ts');
const { mssCatalogService } = await import('../src/services/mssCatalogService.ts');
const { mssInventoryService } = await import('../src/services/mssInventoryService.ts');
const { mssCommerceService } = await import('../src/services/mssCommerceService.ts');
const { mssSyncService } = await import('../src/services/mssSyncService.ts');
const { extractModelSpecificationsAndNotes } = await import('../src/services/mssModelSpecsService.ts');
const { backupService } = await import('../src/services/backupService.ts');
const { desktopAuthService } = await import('../src/services/desktopAuthService.ts');

backupService.notifyDataChanged = () => {};
desktopAuthService.loadSecureSession = async () => null;

// ---------------------------------------------------------------------------
// 2. IN-MEMORY MOCK SUPABASE BACKEND
// ---------------------------------------------------------------------------
class MockSupabaseDB {
  constructor() {
    this.reset();
  }

  reset() {
    this.isOffline = false;
    this.tables = {
      system_stores: [
        { id: 'store-1', name: 'محل 1', code: 'S1', type: 'SHOP', is_active: true },
        { id: 'store-2', name: 'محل 2', code: 'S2', type: 'SHOP', is_active: true },
      ],
      mss_models: [],
      mss_devices: [],
      mss_invoices: [],
      mss_invoice_items: [],
      mss_reservations: [],
      mss_reservation_items: [],
      mss_returns: [],
      mss_payments: [],
      mss_installment_schedules: [],
      mss_device_movements: [],
      mss_stock_adjustments: [],
      mss_sync_log: [],
      mss_conflicts: [],
    };
  }

  from(table) {
    const db = this;
    const state = {
      table,
      op: 'select',
      selectCols: '*',
      payload: null,
      upsertOpts: null,
      filters: [],
      orderBy: null,
      limitCount: null,
      expectSingle: false,
      expectMaybeSingle: false,
    };

    const builder = {
      select(cols = '*') {
        if (state.op === 'select') {
          state.selectCols = cols;
        }
        return builder;
      },
      insert(payload) {
        state.op = 'insert';
        state.payload = payload;
        return builder;
      },
      update(payload) {
        state.op = 'update';
        state.payload = payload;
        return builder;
      },
      upsert(payload, opts) {
        state.op = 'upsert';
        state.payload = payload;
        state.upsertOpts = opts;
        return builder;
      },
      delete() {
        state.op = 'delete';
        return builder;
      },
      eq(col, val) {
        state.filters.push({ col, val });
        return builder;
      },
      order(col, opts = {}) {
        state.orderBy = { col, ascending: opts.ascending !== false };
        return builder;
      },
      limit(n) {
        state.limitCount = n;
        return builder;
      },
      single() {
        state.expectSingle = true;
        return builder;
      },
      maybeSingle() {
        state.expectMaybeSingle = true;
        return builder;
      },
      then(resolve, reject) {
        Promise.resolve(db._execute(state)).then(resolve, reject);
      },
    };

    return builder;
  }

  _execute(state) {
    if (this.isOffline) {
      return { data: null, error: { message: 'Failed to fetch (simulated offline)', code: 'NETWORK_ERROR' } };
    }

    const rows = this.tables[state.table] || (this.tables[state.table] = []);
    const matchFilters = (row) => state.filters.every((f) => row[f.col] === f.val);

    if (state.op === 'select') {
      let result = rows.filter(matchFilters).map((r) => ({ ...r }));
      if (state.orderBy) {
        const { col, ascending } = state.orderBy;
        result.sort((a, b) => {
          const av = a[col] ?? '';
          const bv = b[col] ?? '';
          return ascending ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av));
        });
      }
      if (state.limitCount !== null) {
        result = result.slice(0, state.limitCount);
      }
      if (state.table === 'mss_invoices' && String(state.selectCols).includes('mss_invoice_items')) {
        result = result.map((inv) => ({
          ...inv,
          items: this.tables.mss_invoice_items
            .filter((it) => it.invoice_id === inv.id)
            .map((it) => ({ ...it })),
        }));
      }
      if (state.expectSingle || state.expectMaybeSingle) {
        return { data: result[0] || null, error: null };
      }
      return { data: result, error: null };
    }

    if (state.op === 'insert') {
      const list = Array.isArray(state.payload) ? state.payload : [state.payload];
      const inserted = [];
      for (const item of list) {
        const now = new Date().toISOString();
        const row = {
          id: item.id || `mock-id-${Math.random().toString(36).slice(2, 10)}`,
          created_at: item.created_at || now,
          updated_at: item.updated_at || now,
          ...item,
        };
        rows.push(row);
        inserted.push({ ...row });
      }
      if (state.expectSingle || state.expectMaybeSingle) {
        return { data: inserted[0] || null, error: null };
      }
      return { data: inserted, error: null };
    }

    if (state.op === 'update') {
      const updated = [];
      for (let i = 0; i < rows.length; i++) {
        if (matchFilters(rows[i])) {
          rows[i] = { ...rows[i], ...state.payload, updated_at: new Date().toISOString() };
          updated.push({ ...rows[i] });
        }
      }
      if (state.expectSingle || state.expectMaybeSingle) {
        return { data: updated[0] || null, error: null };
      }
      return { data: updated, error: null };
    }

    if (state.op === 'upsert') {
      const conflictCol = state.upsertOpts?.onConflict || 'id';
      const list = Array.isArray(state.payload) ? state.payload : [state.payload];
      const results = [];
      for (const item of list) {
        const idx = rows.findIndex((r) => r[conflictCol] === item[conflictCol]);
        const now = new Date().toISOString();
        if (idx >= 0) {
          rows[idx] = { ...rows[idx], ...item, updated_at: item.updated_at || now };
          results.push({ ...rows[idx] });
        } else {
          const row = {
            id: item.id || `mock-id-${Math.random().toString(36).slice(2, 10)}`,
            created_at: item.created_at || now,
            updated_at: item.updated_at || now,
            ...item,
          };
          rows.push(row);
          results.push({ ...row });
        }
      }
      if (state.expectSingle || state.expectMaybeSingle) {
        return { data: results[0] || null, error: null };
      }
      return { data: results, error: null };
    }

    if (state.op === 'delete') {
      const remaining = rows.filter((r) => !matchFilters(r));
      this.tables[state.table] = remaining;
      return { data: [], error: null };
    }

    return { data: null, error: null };
  }
}

const mockDb = new MockSupabaseDB();
supabase.from = (table) => mockDb.from(table);

function resetAll() {
  globalThis.localStorage.clear();
  mockDb.reset();
}

const REPO_ROOT = path.resolve(process.cwd());

test('MSS Model Cost Price vs. Device Selling/Offer Price Regression Suite (Isolated)', async (t) => {
  await t.test('1 & 2. Creating and editing a new HP 840 G8 model saves default_cost_price without putting cost into default_list_price', async () => {
    resetAll();

    const created = await mssCatalogService.createModel({
      brand: 'HP',
      model_name: 'EliteBook 840 G8',
      category: 'لابتوب',
      processor: 'CI 5 11TH',
      ram: '16 GB',
      storage: 'SSD 512',
      default_cost_price: 11500,
    });

    assert.equal(created.default_cost_price, 11500);
    assert.equal(created.default_list_price, 0, 'New model must not write cost into default_list_price');
    assert.equal(mockDb.tables.mss_models[0].default_cost_price, 11500);
    assert.equal(mockDb.tables.mss_models[0].default_list_price, 0);

    const updated = await mssCatalogService.updateModel(created.id, {
      default_cost_price: 12000,
    });
    assert.equal(updated.default_cost_price, 12000);
    assert.equal(updated.default_list_price, 0);
    assert.equal(mockDb.tables.mss_models[0].default_cost_price, 12000);
  });

  await t.test('3, 4, 5 & 7. Selecting or switching model fills device cost only and keeps selling/offer price independent without overwriting manual cost', () => {
    const modelHP = { id: 'm1', brand: 'HP', model_name: '840 G8', default_cost_price: 12000, default_list_price: 0 };
    const modelDell = { id: 'm2', brand: 'Dell', model_name: '5420', default_cost_price: 10500, default_list_price: 0 };

    // Initial selection
    const initial = resolveNewDevicePricingOnModelChange({
      selectedModel: modelHP,
      currentCost: '',
      currentListPrice: '',
      isCostManuallyEdited: false,
    });
    assert.equal(initial.cost, 12000, 'Selected model cost must populate unit cost');
    assert.equal(initial.listPrice, '', 'Selected model cost must NEVER populate selling/offer price');

    // User sets independent offer price 15500, switches model while cost wasn't manually overridden
    const switchedAuto = resolveNewDevicePricingOnModelChange({
      selectedModel: modelDell,
      currentCost: 12000,
      currentListPrice: 15500,
      isCostManuallyEdited: false,
    });
    assert.equal(switchedAuto.cost, 10500, 'Switching model updates default cost if not manually customized');
    assert.equal(switchedAuto.listPrice, 15500, 'Switching model must preserve independently entered selling/offer price');

    // User manually overrides cost to 11250 and offer price to 15900, then switches back to HP
    const switchedManual = resolveNewDevicePricingOnModelChange({
      selectedModel: modelHP,
      currentCost: 11250,
      currentListPrice: 15900,
      isCostManuallyEdited: true,
    });
    assert.equal(switchedManual.cost, 11250, 'Manually customized device cost must not be silently overwritten');
    assert.equal(switchedManual.listPrice, 15900, 'Manually entered offer price must stay intact');
  });

  await t.test('6, 10, 11, 12 & 13. Multiple devices of same model support independent cost overrides, distinct selling prices, and accurate profit calculation', async () => {
    resetAll();

    const model = await mssCatalogService.createModel({
      brand: 'HP',
      model_name: '840 G8',
      category: 'لابتوب',
      default_cost_price: 12000,
    });

    // Device A uses model default cost (12000), selling/offer price 15500
    const devA = await mssInventoryService.createDevice({
      serial_number: 'HP840-A1',
      model_id: model.id,
      purchase_cost: getDefaultDeviceFormCost(model) || 0,
      list_price: 15500,
      stock_location: 'محل 1',
    });

    // Device B overrides cost (12400 — battery replaced) and has higher offer price 16800
    const devB = await mssInventoryService.createDevice({
      serial_number: 'HP840-B2',
      model_id: model.id,
      purchase_cost: 12400,
      list_price: 16800,
      stock_location: 'محل 1',
    });

    assert.equal(devA.purchase_cost, 12000);
    assert.equal(devA.list_price, 15500);
    assert.equal(devB.purchase_cost, 12400);
    assert.equal(devB.list_price, 16800);

    // Sell Device B with 300 discount -> actual sale 16500 -> profit = 16500 - 12400 = 4100
    const sale = await mssCommerceService.confirmSale({
      items: [
        {
          device_id: devB.id,
          quantity: 1,
          unit_price: 16500,
          actual_sale_price: 16500,
          discount_amount: 300,
        },
      ],
      selling_branch: 'محل 1',
      payment_type: 'FULL',
    });

    assert.equal(sale.list_price_snapshot, 16800);
    assert.equal(sale.cost_snapshot, 12400);
    assert.equal(sale.actual_sale_price, 16500);
    assert.equal(sale.gross_profit, 4100);
  });

  await t.test('8, 17, 18, 19 & 20. Pre-existing legacy models, existing devices, sold devices, and historical invoices remain completely unchanged', async () => {
    resetAll();

    // Seed pre-migration legacy records directly in DB (as they existed before this fix)
    const legacyModel = {
      id: 'legacy-model-1',
      brand: 'DELL',
      model_name: 'Latitude 5580',
      category: 'لابتوب',
      processor: 'CI 5 7TH',
      gpu: null,
      ram: '8 GB',
      storage: 'SSD 256',
      screen_size: '15.6"',
      specifications: null,
      default_cost_price: null,
      default_list_price: 14000, // Old historical list price in pre-existing record!
      created_at: '2026-10-01T10:00:00Z',
      updated_at: '2026-10-01T10:00:00Z',
    };
    const existingAvailableDevice = {
      id: 'old-dev-avail',
      serial_number: 'LEGACY-001',
      is_serialized: true,
      quantity: 1,
      model_id: legacyModel.id,
      purchase_cost: 9500,
      list_price: 13800,
      purchase_date: '2026-10-02',
      physical_condition: 'فرز أول ممتاز',
      stock_location: 'محل 1',
      status: 'AVAILABLE',
      notes: null,
      created_at: '2026-10-02T10:00:00Z',
      updated_at: '2026-10-02T10:00:00Z',
    };
    const existingSoldDevice = {
      id: 'old-dev-sold',
      serial_number: 'LEGACY-SOLD-999',
      is_serialized: true,
      quantity: 1,
      model_id: legacyModel.id,
      purchase_cost: 9000,
      list_price: 13500,
      purchase_date: '2026-09-15',
      physical_condition: 'فرز أول ممتاز',
      stock_location: 'محل 1',
      status: 'SOLD',
      notes: 'Historical sold unit',
      created_at: '2026-09-15T10:00:00Z',
      updated_at: '2026-09-20T12:00:00Z',
    };
    const historicalInvoice = {
      id: 'hist-inv-1',
      invoice_number: 'MSS-INV-55',
      device_id: existingSoldDevice.id,
      serial_number: existingSoldDevice.serial_number,
      model_id: legacyModel.id,
      selling_branch: 'محل 1',
      source_branch: 'محل 1',
      list_price_snapshot: 13500,
      discount_amount: 500,
      actual_sale_price: 13000,
      cost_snapshot: 9000,
      gross_profit: 4000,
      sale_date: '2026-09-20T12:00:00Z',
      is_returned: false,
    };

    mockDb.tables.mss_models.push(legacyModel);
    mockDb.tables.mss_devices.push(existingAvailableDevice, existingSoldDevice);
    mockDb.tables.mss_invoices.push(historicalInvoice);

    // 15. Verify legacy model with null default_cost_price & old default_list_price = 14000
    const fetchedModels = await mssCatalogService.getModels();
    const fetchedLegacy = fetchedModels.find((m) => m.id === legacyModel.id);
    assert.equal(fetchedLegacy.default_cost_price, null, 'Legacy default_list_price must never be auto-reinterpreted as cost');
    assert.equal(fetchedLegacy.default_list_price, 14000);
    assert.equal(getDefaultDeviceFormCost(fetchedLegacy), '', 'Legacy model without cost must not copy legacy selling price into unit cost');

    const editPrep = resolveModelPricingForEdit(fetchedLegacy);
    assert.equal(editPrep.initialCostInput, '', 'Edit modal leaves cost blank instead of falsely loading legacy list price');
    assert.equal(editPrep.preservedLegacyListPrice, 14000);
    assert.equal(editPrep.hasAmbiguousLegacyListPrice, true);

    // Manually update legacy model to add default_cost_price = 9800 -> must NOT overwrite default_list_price or touch any existing devices!
    await mssCatalogService.updateModel(legacyModel.id, {
      default_cost_price: 9800,
    });
    assert.equal(mockDb.tables.mss_models[0].default_cost_price, 9800);
    assert.equal(mockDb.tables.mss_models[0].default_list_price, 14000, 'Legacy model list price must remain untouched');
    assert.equal(mockDb.tables.mss_devices[0].purchase_cost, 9500, 'Existing available device cost must NOT change');
    assert.equal(mockDb.tables.mss_devices[0].list_price, 13800, 'Existing available device offer price must NOT change');
    assert.equal(mockDb.tables.mss_devices[1].purchase_cost, 9000, 'Existing sold device cost must NOT change');
    assert.equal(mockDb.tables.mss_devices[1].list_price, 13500, 'Existing sold device offer price must NOT change');
    assert.equal(mockDb.tables.mss_invoices[0].gross_profit, 4000, 'Historical invoice profit must remain exact');

    // Editing an existing device preserves all saved prices unless explicitly changed
    await mssInventoryService.getDevices(); // populate cache
    const updatedDev = await mssInventoryService.updateDevice(existingAvailableDevice.id, {
      notes: 'ملاحظة فنية فقط',
    });
    assert.equal(updatedDev.purchase_cost, 9500);
    assert.equal(updatedDev.list_price, 13800);
  });

  await t.test('9 & 14. Bulk device creation and offline sync preserve exact default_cost_price, purchase_cost, and list_price', async () => {
    resetAll();

    // Simulate offline model creation
    mockDb.isOffline = true;
    const offlineModel = await mssCatalogService.createModel({
      brand: 'Lenovo',
      model_name: 'ThinkPad T490',
      category: 'لابتوب',
      default_cost_price: 10200,
    });
    assert.equal(offlineModel._synced, false);
    assert.equal(offlineModel.default_cost_price, 10200);
    assert.equal(offlineModel.default_list_price, 0);

    // Offline bulk stock creation: omit list_price -> service must NOT copy model cost/list into list_price!
    const fallbackResolved = resolveNewDevicePayloadPrices({
      inputCost: undefined,
      inputListPrice: undefined,
      model: offlineModel,
    });
    assert.equal(fallbackResolved.purchaseCost, 10200);
    assert.equal(fallbackResolved.listPrice, 0);

    // Create bulk batch while offline with default model cost 10200 & independent offer price 13900
    const bulk = await mssInventoryService.createBulkStock({
      model_id: offlineModel.id,
      quantity: 5,
      stock_location: 'محل 2',
      purchase_cost: 10200,
      list_price: 13900,
    });
    assert.equal(bulk.purchase_cost, 10200);
    assert.equal(bulk.list_price, 13900);
    assert.equal(bulk._synced, false);

    // Come back online and run pending syncs
    mockDb.isOffline = false;
    await mssCatalogService.syncPendingModels();
    await mssSyncService.syncOutbox();

    assert.equal(mockDb.tables.mss_models.length, 1);
    assert.equal(mockDb.tables.mss_models[0].default_cost_price, 10200);
    assert.equal(mockDb.tables.mss_models[0].default_list_price, 0);

    assert.equal(mockDb.tables.mss_devices.length, 5);
    assert.ok(mockDb.tables.mss_devices.every((d) => d.quantity === 1 && d.serial_number === null));
    assert.equal(mockDb.tables.mss_devices[0].purchase_cost, 10200);
    assert.equal(mockDb.tables.mss_devices[0].list_price, 13900);
  });

  await t.test('19 & 20. Static code & migration checks confirm no auto-migration, correct labels, and public inventory privacy', () => {
    const migrationSql = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase/migrations/20261201_mss_model_cost_price.sql'),
      'utf8'
    );
    const modelModalSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/components/placeholders/mss/MSSModelModal.tsx'),
      'utf8'
    );
    const deviceModalSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/components/placeholders/mss/MSSDeviceCreationModal.tsx'),
      'utf8'
    );
    const catalogViewSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/components/placeholders/mss/CatalogView.tsx'),
      'utf8'
    );
    const publicServiceSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'public-mss-inventory/src/services/publicInventoryService.ts'),
      'utf8'
    );

    // Migration is additive only and never modifies or backfills existing records
    assert.match(migrationSql, /STATUS:\s*NOT EXECUTED/);
    assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS default_cost_price/);
    assert.doesNotMatch(migrationSql, /\bUPDATE\b/i, 'Migration must never bulk-update existing models or devices');

    // UI labels & mappings
    assert.match(modelModalSrc, /سعر التكلفة \(EGP\)/);
    assert.doesNotMatch(modelModalSrc, /السعر الاسترشادي الافتراضي/);
    assert.doesNotMatch(deviceModalSrc, /setFormListPrice\([^)]*default_list_price/);
    assert.doesNotMatch(deviceModalSrc, /setFormListPrice\([^)]*default_cost_price/);
    assert.match(deviceModalSrc, /سعر التكلفة الافتراضي/);
    assert.match(catalogViewSrc, /<th className="p-3\.5">سعر التكلفة<\/th>/);

    // Public inventory never exposes default_cost_price
    assert.doesNotMatch(publicServiceSrc, /default_cost_price/);

    // Model spec extractor ignores default_cost_price so it never leaks as a hardware spec pill
    const { specs } = extractModelSpecificationsAndNotes({
      id: 'm',
      brand: 'HP',
      model_name: '840 G8',
      category: 'لابتوب',
      default_cost_price: 12000,
      default_list_price: 0,
      created_at: '',
      updated_at: '',
    });
    assert.equal(specs.some((s) => s.key === 'default_cost_price'), false);
  });
});
