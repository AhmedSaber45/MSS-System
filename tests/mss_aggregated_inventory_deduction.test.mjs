import test from 'node:test';
import assert from 'node:assert/strict';

// ---------------------------------------------------------------------------
// 1. STRICT PRODUCTION ISOLATION GUARDS (Rule 3 & Rule 4)
//    - Block all real network / HTTP traffic via globalThis.fetch
//    - Provide a pure in-memory localStorage implementation before importing services
// ---------------------------------------------------------------------------
globalThis.fetch = async (url) => {
  throw new Error(`ISOLATION_VIOLATION: Blocked outbound network request in test suite: ${String(url)}`);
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
const { mssCommerceService } = await import('../src/services/mssCommerceService.ts');
const { mssInventoryService } = await import('../src/services/mssInventoryService.ts');
const { mssCatalogService } = await import('../src/services/mssCatalogService.ts');
const { mssSyncService } = await import('../src/services/mssSyncService.ts');
const { mssReportsService } = await import('../src/services/mssReportsService.ts');
const { backupService } = await import('../src/services/backupService.ts');
const { desktopAuthService } = await import('../src/services/desktopAuthService.ts');

// Prevent background debounce timers / desktop auth I/O
backupService.notifyDataChanged = () => {};
desktopAuthService.loadSecureSession = async () => null;

// ---------------------------------------------------------------------------
// 2. IN-MEMORY MOCK SUPABASE BACKEND (Enforces DB constraints like quantity >= 1)
// ---------------------------------------------------------------------------
class MockSupabaseDB {
  constructor() {
    this.reset();
  }

  reset() {
    this.isOffline = false;
    this.failSyncLogInsert = false;
    this.failDeviceUpdateIds = new Set();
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

      // Support nested select `*, items:mss_invoice_items(*)`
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
      if (state.table === 'mss_sync_log' && this.failSyncLogInsert) {
        return { data: null, error: { message: 'Simulated sync_log insert failure', code: '50000' } };
      }
      const list = Array.isArray(state.payload) ? state.payload : [state.payload];
      const inserted = [];
      for (const item of list) {
        const now = new Date().toISOString();
        const row = {
          id: item.id || `mock-uuid-${Math.random().toString(36).slice(2, 10)}`,
          created_at: item.created_at || now,
          updated_at: item.updated_at || now,
          ...item,
        };
        if (state.table === 'mss_devices' && row.quantity !== undefined && Number(row.quantity) < 1) {
          return { data: null, error: { message: 'violates check constraint "chk_mss_devices_quantity_positive"', code: '23514' } };
        }
        rows.push(row);
        inserted.push({ ...row });
      }
      if (state.expectSingle || state.expectMaybeSingle) {
        return { data: inserted[0] || null, error: null };
      }
      return { data: inserted, error: null };
    }

    if (state.op === 'upsert') {
      const conflictCol = state.upsertOpts?.onConflict || 'id';
      const list = Array.isArray(state.payload) ? state.payload : [state.payload];
      const out = [];
      for (const item of list) {
        const idx = rows.findIndex((r) => item[conflictCol] && r[conflictCol] === item[conflictCol]);
        if (idx >= 0) {
          rows[idx] = { ...rows[idx], ...item, updated_at: new Date().toISOString() };
          out.push({ ...rows[idx] });
        } else {
          const row = {
            id: item.id || `mock-uuid-${Math.random().toString(36).slice(2, 10)}`,
            created_at: item.created_at || new Date().toISOString(),
            updated_at: item.updated_at || new Date().toISOString(),
            ...item,
          };
          rows.push(row);
          out.push({ ...row });
        }
      }
      if (state.expectSingle || state.expectMaybeSingle) {
        return { data: out[0] || null, error: null };
      }
      return { data: out, error: null };
    }

    if (state.op === 'update') {
      const updated = [];
      for (let i = 0; i < rows.length; i++) {
        if (matchFilters(rows[i])) {
          if (state.table === 'mss_devices' && this.failDeviceUpdateIds.has(rows[i].id)) {
            return { data: null, error: { message: 'Simulated device update failure', code: '50001' } };
          }
          const next = { ...rows[i], ...state.payload };
          if (state.table === 'mss_devices' && next.quantity !== undefined && Number(next.quantity) < 1) {
            return {
              data: null,
              error: { message: 'new row violates check constraint "chk_mss_devices_quantity_positive"', code: '23514' },
            };
          }
          rows[i] = next;
          updated.push({ ...next });
        }
      }
      if (state.expectSingle || state.expectMaybeSingle) {
        return { data: updated[0] || null, error: null };
      }
      return { data: updated, error: null };
    }

    if (state.op === 'delete') {
      const remaining = [];
      for (const r of rows) {
        if (!matchFilters(r)) remaining.push(r);
      }
      this.tables[state.table] = remaining;
      return { data: null, error: null };
    }

    return { data: null, error: null };
  }
}

const mockDb = new MockSupabaseDB();
supabase.from = (table) => mockDb.from(table);
supabase.rpc = async () => ({ data: null, error: { message: 'No RPC needed in mock' } });

// Helper to seed isolated scenario
const MODEL_DELL_5580_ID = '11111111-1111-4111-8111-111111111111';
const BULK_DELL_5580_ID = '22222222-2222-4222-8222-222222222222';
const BULK_BATCH_25_ID = '33333333-3333-4333-8333-333333333333';
const SERIALIZED_DEV_ID = '44444444-4444-4444-8444-444444444444';

function seedScenario({ bulkQty = 10, batch25Qty = 25 } = {}) {
  globalThis.localStorage.clear();
  mockDb.reset();

  mockDb.tables.mss_models.push({
    id: MODEL_DELL_5580_ID,
    brand: 'DELL',
    model_name: '5580',
    category: 'لابتوب',
    processor: 'CORE i5 6TH',
    gpu: 'INTEL',
    ram: '8 GB',
    storage: '128 SSD',
    screen_size: '15.6',
    specifications: 'CORE i5 6TH • 8 GB • 128 SSD',
    default_list_price: 8000,
    created_at: '2026-11-29T10:00:00.000Z',
    updated_at: '2026-11-29T10:00:00.000Z',
  });

  mockDb.tables.mss_devices.push(
    {
      id: BULK_DELL_5580_ID,
      serial_number: null,
      is_serialized: false,
      quantity: bulkQty,
      model_id: MODEL_DELL_5580_ID,
      purchase_cost: 6000,
      list_price: 8000,
      purchase_date: '2026-11-29',
      physical_condition: 'فرز أول ممتاز',
      stock_location: 'محل 1',
      status: 'AVAILABLE',
      notes: null,
      created_at: '2026-11-29T10:00:00.000Z',
      updated_at: '2026-11-29T10:00:00.000Z',
    },
    {
      id: BULK_BATCH_25_ID,
      serial_number: null,
      is_serialized: false,
      quantity: batch25Qty,
      model_id: MODEL_DELL_5580_ID,
      purchase_cost: 6000,
      list_price: 8000,
      purchase_date: '2026-11-29',
      physical_condition: 'فرز أول ممتاز',
      stock_location: 'محل 2',
      status: 'AVAILABLE',
      notes: null,
      created_at: '2026-11-29T10:00:00.000Z',
      updated_at: '2026-11-29T10:00:00.000Z',
    },
    {
      id: SERIALIZED_DEV_ID,
      serial_number: 'SN-DELL-5580-001',
      is_serialized: true,
      quantity: 1,
      model_id: MODEL_DELL_5580_ID,
      purchase_cost: 6200,
      list_price: 8500,
      purchase_date: '2026-11-29',
      physical_condition: 'فرز أول ممتاز',
      stock_location: 'محل 1',
      status: 'AVAILABLE',
      notes: null,
      created_at: '2026-11-29T10:00:00.000Z',
      updated_at: '2026-11-29T10:00:00.000Z',
    }
  );
}

// ---------------------------------------------------------------------------
// 3. REGRESSION TEST SUITE
// ---------------------------------------------------------------------------
test('MSS Aggregated Inventory Deduction & Sync Idempotency Regression Suite (Isolated Mock)', async (t) => {
  await t.test('1 & 5-8. Sell 1 unit from aggregated quantity of 10 -> leaves exactly 9 even after syncOutbox()', async () => {
    seedScenario({ bulkQty: 10 });

    const invoice = await mssCommerceService.confirmSale({
      device_id: BULK_DELL_5580_ID,
      selling_branch: 'محل 1',
      actual_sale_price: 8000,
      items: [
        {
          device_id: BULK_DELL_5580_ID,
          quantity: 1,
          unit_price: 8000,
          actual_sale_price: 8000,
          discount_amount: 0,
          source_branch: 'محل 1',
        },
      ],
    });

    // Wait for any background syncOutbox triggered by queueOperation, then explicitly run syncOutbox
    await new Promise((r) => setTimeout(r, 30));
    await mssSyncService.syncOutbox();

    // Verify remote Supabase device state (MUST remain AVAILABLE with quantity = 9!)
    const remoteDev = mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID);
    assert.equal(remoteDev.status, 'AVAILABLE', 'Bulk batch must remain AVAILABLE after selling 1 of 10');
    assert.equal(remoteDev.quantity, 9, 'Remaining aggregated stock must be 10 - 1 = 9');

    // Verify local/re-fetched device state
    const fetchedDev = await mssInventoryService.getDeviceById(BULK_DELL_5580_ID);
    assert.equal(fetchedDev.status, 'AVAILABLE');
    assert.equal(fetchedDev.quantity, 9);

    // Verify invoice, sales record, and profit calculations reflect 1 unit
    assert.equal(invoice.items_count, 1);
    assert.equal(invoice.items.length, 1);
    assert.equal(invoice.items[0].quantity, 1);
    assert.equal(invoice.actual_sale_price, 8000);
    assert.equal(invoice.cost_snapshot, 6000);
    assert.equal(invoice.gross_profit, 2000);

    // Verify Sales Report & Model Summary
    const soldReport = await mssReportsService.getSoldLaptopsByModelReport({ warehouse: 'محل 1' });
    assert.equal(soldReport.total_sold_units, 1, 'Sales report must show exactly 1 sold unit');
    assert.equal(soldReport.total_revenue, 8000);

    const modelSummary = await mssInventoryService.getModelInventorySummary({ branch: 'محل 1' });
    const dellSummary = modelSummary.find((s) => s.model_id === MODEL_DELL_5580_ID);
    assert.equal(dellSummary.available_non_serialized, 9);
    assert.equal(dellSummary.sold_count, 1);
    assert.equal(dellSummary.total_units, 11); // 9 bulk + 1 serialized + 1 sold
  });

  await t.test('2. Sell 2 units from aggregated quantity of 10 -> leaves 8 units', async () => {
    seedScenario({ bulkQty: 10 });

    const invoice = await mssCommerceService.confirmSale({
      device_id: BULK_DELL_5580_ID,
      selling_branch: 'محل 1',
      actual_sale_price: 15500,
      items: [
        {
          device_id: BULK_DELL_5580_ID,
          quantity: 2,
          unit_price: 7750,
          actual_sale_price: 15500,
          discount_amount: 500,
          source_branch: 'محل 1',
        },
      ],
    });

    await mssSyncService.syncOutbox();

    const remoteDev = mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID);
    assert.equal(remoteDev.status, 'AVAILABLE');
    assert.equal(remoteDev.quantity, 8);
    assert.equal(invoice.items_count, 2);
    assert.equal(invoice.cost_snapshot, 12000);
    assert.equal(invoice.gross_profit, 3500);
  });

  await t.test('3. Sell entire aggregated quantity (10 from 10) -> marks SOLD without violating quantity >= 1 constraint', async () => {
    seedScenario({ bulkQty: 10 });

    const invoice = await mssCommerceService.confirmSale({
      device_id: BULK_DELL_5580_ID,
      selling_branch: 'محل 1',
      actual_sale_price: 80000,
      items: [
        {
          device_id: BULK_DELL_5580_ID,
          quantity: 10,
          unit_price: 8000,
          actual_sale_price: 80000,
          source_branch: 'محل 1',
        },
      ],
    });

    await mssSyncService.syncOutbox();

    const remoteDev = mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID);
    assert.equal(remoteDev.status, 'SOLD', 'Supabase must accept SOLD status cleanly without CHECK constraint rejection');
    assert.ok(remoteDev.quantity >= 1, 'Supabase quantity constraint >= 1 must hold');
    assert.equal(invoice.items_count, 10);
    assert.equal(invoice.cost_snapshot, 60000);
    assert.equal(invoice.gross_profit, 20000);

    const modelSummary = await mssInventoryService.getModelInventorySummary({ branch: 'محل 1' });
    const dellSummary = modelSummary.find((s) => s.model_id === MODEL_DELL_5580_ID);
    assert.equal(dellSummary.available_non_serialized, 0);
    assert.equal(dellSummary.sold_count, 10);
  });

  await t.test('4. Sell 1 and then 5 from larger batch of 25 -> leaves 24 then 19', async () => {
    seedScenario({ batch25Qty: 25 });

    await mssCommerceService.confirmSale({
      device_id: BULK_BATCH_25_ID,
      selling_branch: 'محل 2',
      items: [
        {
          device_id: BULK_BATCH_25_ID,
          quantity: 1,
          unit_price: 8000,
          actual_sale_price: 8000,
          source_branch: 'محل 2',
        },
      ],
    });
    await mssSyncService.syncOutbox();

    let remote25 = mockDb.tables.mss_devices.find((d) => d.id === BULK_BATCH_25_ID);
    assert.equal(remote25.status, 'AVAILABLE');
    assert.equal(remote25.quantity, 24);

    await mssCommerceService.confirmSale({
      device_id: BULK_BATCH_25_ID,
      selling_branch: 'محل 2',
      items: [
        {
          device_id: BULK_BATCH_25_ID,
          quantity: 5,
          unit_price: 8000,
          actual_sale_price: 40000,
          source_branch: 'محل 2',
        },
      ],
    });
    await mssSyncService.syncOutbox();

    remote25 = mockDb.tables.mss_devices.find((d) => d.id === BULK_BATCH_25_ID);
    assert.equal(remote25.status, 'AVAILABLE');
    assert.equal(remote25.quantity, 19);

    const modelSummary = await mssInventoryService.getModelInventorySummary({ branch: 'محل 2' });
    const shop2Summary = modelSummary.find((s) => s.model_id === MODEL_DELL_5580_ID);
    assert.equal(shop2Summary.available_non_serialized, 19);
    assert.equal(shop2Summary.sold_count, 6);
    assert.equal(shop2Summary.total_units, 25);
  });

  await t.test('9. Retry after partial sync failure does NOT deduct stock twice', async () => {
    seedScenario({ bulkQty: 10 });
    // Populate local caches while online before disconnecting
    await mssInventoryService.getDevices();

    // Offline sale of 1 unit
    mockDb.isOffline = true;
    await mssCommerceService.confirmSale({
      device_id: BULK_DELL_5580_ID,
      selling_branch: 'محل 1',
      items: [
        {
          device_id: BULK_DELL_5580_ID,
          quantity: 1,
          unit_price: 8000,
          actual_sale_price: 8000,
          source_branch: 'محل 1',
        },
      ],
    });

    // Come back online, but simulate mss_sync_log failing on first sync attempt
    mockDb.isOffline = false;
    mockDb.failSyncLogInsert = true;
    await mssSyncService.syncOutbox();

    // Wait and retry sync again cleanly
    mockDb.failSyncLogInsert = false;
    await mssSyncService.syncOutbox();
    await mssSyncService.syncOutbox();

    const remoteDev = mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID);
    assert.equal(remoteDev.status, 'AVAILABLE');
    assert.equal(remoteDev.quantity, 9, 'Repeated syncOutbox retries must deduct 1 unit strictly once (10 -> 9)');
  });

  await t.test('10. Offline sale followed by syncOutbox() deducts exact quantity once (10 -> 9) in cloud', async () => {
    seedScenario({ bulkQty: 10 });
    // Populate local caches while online before disconnecting
    await mssInventoryService.getDevices();

    mockDb.isOffline = true;
    const offlineInvoice = await mssCommerceService.confirmSale({
      device_id: BULK_DELL_5580_ID,
      selling_branch: 'محل 1',
      items: [
        {
          device_id: BULK_DELL_5580_ID,
          quantity: 1,
          unit_price: 8000,
          actual_sale_price: 8000,
          source_branch: 'محل 1',
        },
      ],
    });

    // Locally, cache already deducted to 9; remote still has 10 while offline
    assert.equal(mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID).quantity, 10);
    assert.equal((await mssInventoryService.getDeviceById(BULK_DELL_5580_ID)).quantity, 9);

    // Reconnect and sync
    mockDb.isOffline = false;
    const syncRes = await mssSyncService.syncOutbox();
    assert.equal(syncRes.status, 'SUCCESS');
    assert.equal(syncRes.synced, 1);

    const remoteDev = mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID);
    assert.equal(remoteDev.status, 'AVAILABLE', 'Offline bulk sale sync must NOT mark batch SOLD');
    assert.equal(remoteDev.quantity, 9, 'Offline bulk sale sync must leave 9 units in cloud');

    // Syncing again must remain idempotent
    await mssSyncService.syncOutbox();
    assert.equal(mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID).quantity, 9);
    assert.equal(mockDb.tables.mss_invoices.length, 1);
    assert.equal(mockDb.tables.mss_invoices[0].invoice_number, offlineInvoice.invoice_number);
  });

  await t.test('11. Individual serialized device sales remain unaffected', async () => {
    seedScenario({ bulkQty: 10 });

    await assert.rejects(
      () =>
        mssCommerceService.confirmSale({
          device_id: SERIALIZED_DEV_ID,
          selling_branch: 'محل 1',
          items: [
            {
              device_id: SERIALIZED_DEV_ID,
              quantity: 2,
              unit_price: 8500,
              actual_sale_price: 17000,
              source_branch: 'محل 1',
            },
          ],
        }),
      /الأجهزة المسلسلة تباع كوحدة واحدة/
    );

    const inv = await mssCommerceService.confirmSale({
      device_id: SERIALIZED_DEV_ID,
      selling_branch: 'محل 1',
      items: [
        {
          device_id: SERIALIZED_DEV_ID,
          quantity: 1,
          unit_price: 8500,
          actual_sale_price: 8500,
          source_branch: 'محل 1',
        },
      ],
    });

    await mssSyncService.syncOutbox();

    const remoteSer = mockDb.tables.mss_devices.find((d) => d.id === SERIALIZED_DEV_ID);
    assert.equal(remoteSer.status, 'SOLD');
    assert.equal(remoteSer.quantity, 1);
    assert.equal(inv.serial_number, 'SN-DELL-5580-001');
    assert.equal(inv.gross_profit, 2300);

    // Bulk batch remains untouched at 10
    assert.equal(mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID).quantity, 10);
  });

  await t.test('12. Failed sales do NOT partially corrupt inventory', async () => {
    seedScenario({ bulkQty: 10 });

    // Oversell blocked before touching inventory
    await assert.rejects(
      () =>
        mssCommerceService.confirmSale({
          device_id: BULK_DELL_5580_ID,
          selling_branch: 'محل 1',
          items: [
            {
              device_id: BULK_DELL_5580_ID,
              quantity: 11,
              unit_price: 8000,
              actual_sale_price: 88000,
              source_branch: 'محل 1',
            },
          ],
        }),
      /أكبر من المخزون المتاح/
    );

    assert.equal(mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID).quantity, 10);
    assert.equal(mockDb.tables.mss_invoices.length, 0);

    // Zero / fractional quantity blocked cleanly
    await assert.rejects(
      () =>
        mssCommerceService.confirmSale({
          device_id: BULK_DELL_5580_ID,
          selling_branch: 'محل 1',
          items: [
            {
              device_id: BULK_DELL_5580_ID,
              quantity: 0,
              unit_price: 8000,
              actual_sale_price: 0,
              source_branch: 'محل 1',
            },
          ],
        }),
      /غير صالحة/
    );
    assert.equal(mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID).quantity, 10);
  });

  await t.test('13. Catalog getAvailabilityMap() counts aggregated quantities and never strips local device cache', async () => {
    seedScenario({ bulkQty: 10, batch25Qty: 25 });

    // Populate full local device cache first
    await mssInventoryService.getDevices();
    const map = await mssCatalogService.getAvailabilityMap();

    assert.equal(map[MODEL_DELL_5580_ID].available_shop1, 11); // 10 bulk + 1 serialized
    assert.equal(map[MODEL_DELL_5580_ID].available_shop2, 25);
    assert.equal(map[MODEL_DELL_5580_ID].total_available, 36);

    // Simulate offline immediately after getAvailabilityMap(): full device cache must still have quantity=10!
    mockDb.isOffline = true;
    const offlineDev = await mssInventoryService.getDeviceById(BULK_DELL_5580_ID);
    assert.equal(offlineDev.quantity, 10, 'getAvailabilityMap must never strip quantity from shop_mss_devices_cache_v1');
    assert.equal(offlineDev.list_price, 8000);
  });

  await t.test('14. Partial bulk reservation + fulfillment leaves exact stock (10 -> 9) without double deduction', async () => {
    seedScenario({ bulkQty: 10 });

    const res = await mssCommerceService.createReservation({
      device_id: BULK_DELL_5580_ID,
      branch: 'محل 1',
      customer_name: 'عميل حجز',
      customer_phone: '01000000000',
      deposit_amount: 1000,
      agreed_price: 8000,
      expiry_date: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      items: [
        {
          device_id: BULK_DELL_5580_ID,
          quantity: 1,
          agreed_price: 8000,
          source_branch: 'محل 1',
        },
      ],
    });

    assert.equal(mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID).quantity, 9);

    await mssCommerceService.confirmSale({
      device_id: BULK_DELL_5580_ID,
      reservation_id: res.id,
      selling_branch: 'محل 1',
      actual_sale_price: 8000,
      customer_name: res.customer_name,
      customer_phone: res.customer_phone,
      items: [
        {
          device_id: BULK_DELL_5580_ID,
          quantity: 1,
          unit_price: 8000,
          actual_sale_price: 8000,
          source_branch: 'محل 1',
        },
      ],
    });

    await mssSyncService.syncOutbox();

    const remoteDev = mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID);
    assert.equal(remoteDev.status, 'AVAILABLE');
    assert.equal(remoteDev.quantity, 9, 'Fulfilling a 1-unit reservation from a 10-unit batch must leave 9 units (no double deduction)');

    const updatedRes = (await mssCommerceService.getReservations()).find((r) => r.id === res.id);
    assert.equal(updatedRes.status, 'FULFILLED');
  });

  await t.test('15. Full bulk sale followed by sales return restores exact quantity (10 -> SOLD -> 10)', async () => {
    seedScenario({ bulkQty: 10 });

    const inv = await mssCommerceService.confirmSale({
      device_id: BULK_DELL_5580_ID,
      selling_branch: 'محل 1',
      items: [
        {
          device_id: BULK_DELL_5580_ID,
          quantity: 10,
          unit_price: 8000,
          actual_sale_price: 80000,
          source_branch: 'محل 1',
        },
      ],
    });

    assert.equal(mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID).status, 'SOLD');

    await mssCommerceService.processReturn({
      invoice_id: inv.id,
      return_reason: 'إرجاع تجريبي معزول',
      restock_location: 'محل 1',
      new_status: 'AVAILABLE',
      refund_amount: 80000,
    });

    const restored = mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID);
    assert.equal(restored.status, 'AVAILABLE');
    assert.equal(restored.quantity, 10, 'Returning a sold-out 10-unit bulk batch must restore exactly 10 units (not 20)');
  });

  await t.test('16. Split bulk sales (1 unit then remaining 9 units) yield accurate model summary totals (0 avail, 10 sold, 10 total)', async () => {
    seedScenario({ bulkQty: 10 });

    await mssCommerceService.confirmSale({
      device_id: BULK_DELL_5580_ID,
      selling_branch: 'محل 1',
      items: [
        {
          device_id: BULK_DELL_5580_ID,
          quantity: 1,
          unit_price: 8000,
          actual_sale_price: 8000,
          source_branch: 'محل 1',
        },
      ],
    });
    await mssSyncService.syncOutbox();

    await mssCommerceService.confirmSale({
      device_id: BULK_DELL_5580_ID,
      selling_branch: 'محل 1',
      items: [
        {
          device_id: BULK_DELL_5580_ID,
          quantity: 9,
          unit_price: 8000,
          actual_sale_price: 72000,
          source_branch: 'محل 1',
        },
      ],
    });
    await mssSyncService.syncOutbox();

    const remoteDev = mockDb.tables.mss_devices.find((d) => d.id === BULK_DELL_5580_ID);
    assert.equal(remoteDev.status, 'SOLD');

    const modelSummary = await mssInventoryService.getModelInventorySummary({ branch: 'محل 1' });
    const dellSummary = modelSummary.find((s) => s.model_id === MODEL_DELL_5580_ID);
    assert.equal(dellSummary.available_non_serialized, 0);
    assert.equal(dellSummary.sold_count, 10, 'Combined sold units across both invoices must be 1 + 9 = 10');
    assert.equal(dellSummary.total_units, 11, '10 bulk sold + 1 serialized available = 11');
  });
});
