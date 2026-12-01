import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// STRICT PRODUCTION ISOLATION GUARDS (Rule 3 & Rule 4)
//  - Blocks any outbound network call via globalThis.fetch
//  - Pure in-memory storage & MockSupabaseDB only
// ---------------------------------------------------------------------------
globalThis.fetch = async (url) => {
  throw new Error(`ISOLATION_VIOLATION: Blocked outbound network request: ${String(url)}`);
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
  buildGroupedSelectableDevices,
  buildInventoryDisplayRows,
} = await import('../src/lib/mssUnitInventory.ts');
const { mssCatalogService } = await import('../src/services/mssCatalogService.ts');
const { mssInventoryService } = await import('../src/services/mssInventoryService.ts');
const { mssCommerceService } = await import('../src/services/mssCommerceService.ts');
const { mssSyncService } = await import('../src/services/mssSyncService.ts');
const { buildReconciledSoldSummary } = await import('../public-mss-inventory/src/lib/inventoryStats.ts');
const { backupService } = await import('../src/services/backupService.ts');
const { desktopAuthService } = await import('../src/services/desktopAuthService.ts');

backupService.notifyDataChanged = () => {};
desktopAuthService.loadSecureSession = async () => null;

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
      mss_invoice_item_units: [],
      mss_reservations: [],
      mss_reservation_items: [],
      mss_reservation_item_units: [],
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
        if (state.op === 'select') state.selectCols = cols;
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
    const match = (r) => state.filters.every((f) => r[f.col] === f.val);

    if (state.op === 'select') {
      let result = rows.filter(match).map((r) => ({ ...r }));
      if (state.orderBy) {
        const { col, ascending } = state.orderBy;
        result.sort((a, b) =>
          ascending ? String(a[col] ?? '').localeCompare(String(b[col] ?? '')) : String(b[col] ?? '').localeCompare(String(a[col] ?? ''))
        );
      }
      if (state.limitCount !== null) result = result.slice(0, state.limitCount);

      if (state.table === 'mss_invoices' && String(state.selectCols).includes('mss_invoice_items')) {
        result = result.map((inv) => ({
          ...inv,
          items: this.tables.mss_invoice_items
            .filter((it) => it.invoice_id === inv.id)
            .map((it) => ({
              ...it,
              allocated_units: this.tables.mss_invoice_item_units.filter((u) => u.invoice_item_id === it.id),
            })),
        }));
      }

      if (state.table === 'mss_reservations' && String(state.selectCols).includes('mss_reservation_items')) {
        result = result.map((res) => ({
          ...res,
          items: this.tables.mss_reservation_items
            .filter((it) => it.reservation_id === res.id)
            .map((it) => ({
              ...it,
              allocated_units: this.tables.mss_reservation_item_units.filter((u) => u.reservation_item_id === it.id),
            })),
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
          id: item.id || `mock-${Math.random().toString(36).slice(2, 10)}`,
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
        if (match(rows[i])) {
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
      const cols = String(state.upsertOpts?.onConflict || 'id').split(',').map((c) => c.trim());
      const list = Array.isArray(state.payload) ? state.payload : [state.payload];
      const results = [];
      for (const item of list) {
        const idx = rows.findIndex((r) => cols.every((c) => r[c] === item[c]));
        const now = new Date().toISOString();
        if (idx >= 0) {
          rows[idx] = { ...rows[idx], ...item, updated_at: item.updated_at || now };
          results.push({ ...rows[idx] });
        } else {
          const row = {
            id: item.id || `mock-${Math.random().toString(36).slice(2, 10)}`,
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
      this.tables[state.table] = rows.filter((r) => !match(r));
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

test('MSS Internal Unit-Level Inventory Architecture Suite (Isolated)', async (t) => {
  await t.test('Scenario A — Mixed 5 serialized + 10 aggregated creates 15 internal units while UI shows 5 serialized + 1 aggregated group', async () => {
    resetAll();

    const model = await mssCatalogService.createModel({
      brand: 'HP',
      model_name: 'EliteBook 840 G8',
      category: 'لابتوب',
      default_cost_price: 12000,
    });

    for (let i = 1; i <= 5; i++) {
      await mssInventoryService.createDevice({
        serial_number: `HP840-SN00${i}`,
        model_id: model.id,
        purchase_cost: 12000,
        list_price: 15500,
        stock_location: 'محل 1',
      });
    }

    await mssInventoryService.createBulkStock({
      model_id: model.id,
      quantity: 10,
      stock_location: 'محل 1',
      purchase_cost: 12000,
      list_price: 15500,
    });

    const allDevices = await mssInventoryService.getDevices();
    assert.equal(allDevices.length, 15, 'Internally 15 distinct unit records must exist');
    const unitIds = new Set(allDevices.map((d) => d.id));
    assert.equal(unitIds.size, 15, 'Every physical unit must have a unique internal database ID');
    const nonSer = allDevices.filter((d) => !d.serial_number);
    assert.equal(nonSer.length, 10, '10 non-serialized units must keep serial_number = null');
    assert.ok(nonSer.every((d) => d.quantity === 1 && d.is_serialized === false));

    // Sales & Inventory grouped displays
    const salesSelectable = buildGroupedSelectableDevices(allDevices, 'AVAILABLE');
    assert.equal(salesSelectable.length, 6, 'Sales view must show 5 serialized + 1 aggregated option (6 items)');
    const bulkOption = salesSelectable.find((d) => !d.serial_number);
    assert.equal(bulkOption.quantity, 10);

    const invDisplay = buildInventoryDisplayRows(allDevices, []);
    assert.equal(invDisplay.length, 6, 'Inventory table must display 5 serialized + 1 aggregated row');
    assert.equal(invDisplay.find((d) => !d.serial_number).quantity, 10);
  });

  await t.test('Scenario B & C — Partial aggregated sales allocate exact units, group SOLD filter by invoice item, and prevent double allocation', async () => {
    resetAll();

    const model = await mssCatalogService.createModel({
      brand: 'HP',
      model_name: 'EliteBook 840 G8',
      category: 'لابتوب',
      default_cost_price: 12000,
    });

    const firstRep = await mssInventoryService.createBulkStock({
      model_id: model.id,
      quantity: 10,
      stock_location: 'محل 1',
      purchase_cost: 12000,
      list_price: 15500,
    });

    // Sell 2 in Invoice 1
    const inv1 = await mssCommerceService.confirmSale({
      items: [{ device_id: firstRep.id, quantity: 2, unit_price: 15500, actual_sale_price: 31000 }],
      selling_branch: 'محل 1',
      payment_type: 'FULL',
    });

    assert.equal(inv1.items.length, 1, 'Invoice must preserve single grouped line item');
    assert.equal(inv1.items[0].quantity, 2);
    assert.equal(inv1.items[0].allocated_unit_ids.length, 2, 'Two internal units allocated');
    assert.equal(mockDb.tables.mss_invoice_item_units.length, 2);

    // Remaining available = 8
    let currentDevices = await mssInventoryService.getDevices();
    let salesOptions = buildGroupedSelectableDevices(currentDevices, 'AVAILABLE');
    assert.equal(salesOptions.length, 1);
    assert.equal(salesOptions[0].quantity, 8);

    // Sell 1 in Invoice 2 and 1 in Invoice 3
    const inv2 = await mssCommerceService.confirmSale({
      items: [{ device_id: salesOptions[0].id, quantity: 1, unit_price: 15500, actual_sale_price: 15500 }],
      selling_branch: 'محل 1',
      payment_type: 'FULL',
    });
    currentDevices = await mssInventoryService.getDevices();
    salesOptions = buildGroupedSelectableDevices(currentDevices, 'AVAILABLE');
    const inv3 = await mssCommerceService.confirmSale({
      items: [{ device_id: salesOptions[0].id, quantity: 1, unit_price: 15500, actual_sale_price: 15500 }],
      selling_branch: 'محل 1',
      payment_type: 'FULL',
    });

    // Verify all 4 sold units are mutually exclusive across invoices
    const soldSet = new Set([
      ...inv1.items[0].allocated_unit_ids,
      ...inv2.items[0].allocated_unit_ids,
      ...inv3.items[0].allocated_unit_ids,
    ]);
    assert.equal(soldSet.size, 4, 'No internal unit may ever be allocated to two completed sales');

    // Verify Sold filter groups by invoice item: 3 separate SOLD rows (qty 2, qty 1, qty 1) + 1 AVAILABLE row (qty 6)
    const finalDevices = await mssInventoryService.getDevices();
    const invoices = await mssCommerceService.getInvoices();
    const displayRows = buildInventoryDisplayRows(finalDevices, invoices);
    const soldRows = displayRows.filter((r) => r.status === 'SOLD');
    const availRows = displayRows.filter((r) => r.status === 'AVAILABLE');

    assert.equal(availRows.length, 1);
    assert.equal(availRows[0].quantity, 6);
    assert.equal(soldRows.length, 3, 'Sold filter must display 1 row per invoice item across 3 separate invoices');
    assert.equal(soldRows.reduce((s, r) => s + r.quantity, 0), 4);

    // Verify getModelInventorySummary + Public stats report zero double counting: 6 avail + 4 sold = 10 total
    const modSummary = await mssInventoryService.getModelInventorySummary();
    assert.equal(modSummary[0].total_available, 6);
    assert.equal(modSummary[0].sold_count, 4);
    assert.equal(modSummary[0].total_units, 10);

    const publicSold = buildReconciledSoldSummary({
      invoices,
      soldDevices: finalDevices.filter((d) => d.status === 'SOLD'),
      stores: [{ id: 'store-1', name: 'محل 1', code: 'S1' }],
    });
    assert.equal(publicSold[0].sold_quantity, 4, 'Public inventory sold count must be exact 4 with zero double counting');
  });

  await t.test('Mixed unit costs in aggregated group preserve unit-level acquisition cost and profit accuracy', async () => {
    resetAll();

    const model = await mssCatalogService.createModel({
      brand: 'Dell',
      model_name: 'Latitude 5420',
      category: 'لابتوب',
      default_cost_price: 11000,
    });

    await mssInventoryService.createBulkStock({
      model_id: model.id,
      quantity: 1,
      stock_location: 'محل 1',
      purchase_cost: 11000,
      list_price: 14500,
    });
    await mssInventoryService.createBulkStock({
      model_id: model.id,
      quantity: 1,
      stock_location: 'محل 1',
      purchase_cost: 12000,
      list_price: 14500,
    });

    const grouped = buildGroupedSelectableDevices(await mssInventoryService.getDevices(), 'AVAILABLE');
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].quantity, 2);

    // Sell both together: unit costs 11000 + 12000 = 23000 (not 22000 or 24000!)
    const inv = await mssCommerceService.confirmSale({
      items: [{ device_id: grouped[0].id, quantity: 2, unit_price: 14500, actual_sale_price: 29000 }],
      selling_branch: 'محل 1',
      payment_type: 'FULL',
    });

    assert.equal(inv.cost_snapshot, 23000, 'Cost snapshot must sum actual unit-level costs (11000 + 12000)');
    assert.equal(inv.gross_profit, 6000);
  });

  await t.test('Transfers, Reservations (Reserve -> Cancel / Fulfill), Returns, and Serial Assignment work atomically at unit level', async () => {
    resetAll();

    const model = await mssCatalogService.createModel({
      brand: 'Lenovo',
      model_name: 'ThinkPad T490',
      category: 'لابتوب',
      default_cost_price: 9500,
    });

    const firstUnit = await mssInventoryService.createBulkStock({
      model_id: model.id,
      quantity: 6,
      stock_location: 'محل 1',
      purchase_cost: 9500,
      list_price: 13000,
    });

    // 1. Transfer 2 units from محل 1 -> محل 2
    await mssInventoryService.transferDevice({
      device_id: firstUnit.id,
      to_location: 'محل 2',
      quantity: 2,
    });

    let all = await mssInventoryService.getDevices();
    assert.equal(all.filter((d) => d.stock_location === 'محل 1' && d.status === 'AVAILABLE').length, 4);
    assert.equal(all.filter((d) => d.stock_location === 'محل 2' && d.status === 'AVAILABLE').length, 2);

    // 2. Reserve 2 units at محل 1
    const shop1Group = buildGroupedSelectableDevices(all.filter((d) => d.stock_location === 'محل 1'), 'AVAILABLE')[0];
    const res = await mssCommerceService.createReservation({
      branch: 'محل 1',
      customer_name: 'أحمد محمود',
      customer_phone: '01000000001',
      items: [{ device_id: shop1Group.id, quantity: 2, agreed_price: 13000, source_branch: 'محل 1' }],
    });
    assert.equal(res.items[0].allocated_unit_ids.length, 2);
    assert.equal(mockDb.tables.mss_reservation_item_units.filter((u) => u.is_active).length, 2);

    all = await mssInventoryService.getDevices();
    assert.equal(all.filter((d) => d.stock_location === 'محل 1' && d.status === 'AVAILABLE').length, 2);
    assert.equal(all.filter((d) => d.stock_location === 'محل 1' && d.status === 'RESERVED').length, 2);

    // 3. Cancel reservation -> releases exact 2 units back to AVAILABLE
    await mssCommerceService.cancelReservation(res.id, 'تراجع العميل');
    all = await mssInventoryService.getDevices();
    assert.equal(all.filter((d) => d.stock_location === 'محل 1' && d.status === 'AVAILABLE').length, 4);
    assert.equal(mockDb.tables.mss_reservation_item_units.filter((u) => u.is_active).length, 0);

    // 4. Sell 2 at محل 1 and then Return -> restocks exact 2 units back to AVAILABLE cleanly
    const inv = await mssCommerceService.confirmSale({
      items: [{ device_id: shop1Group.id, quantity: 2, unit_price: 13000, actual_sale_price: 26000 }],
      selling_branch: 'محل 1',
      payment_type: 'FULL',
    });
    await mssCommerceService.processReturn({
      invoice_id: inv.id,
      refund_amount: 26000,
      return_reason: 'تغيير موديل',
      restock_location: 'محل 1',
      new_status: 'AVAILABLE',
    });

    all = await mssInventoryService.getDevices();
    assert.equal(all.filter((d) => d.stock_location === 'محل 1' && d.status === 'AVAILABLE').length, 4);
    assert.equal(mockDb.tables.mss_invoice_item_units.filter((u) => u.is_active).length, 0);

    // 5. Assign real serial to 1 remaining unit -> 1 serialized + 3 non-serialized at محل 1
    await mssInventoryService.assignSerialsToBulkStock({
      stock_id: all.find((d) => d.stock_location === 'محل 1' && !d.serial_number).id,
      serial_numbers: ['T490-REAL-001'],
    });
    all = await mssInventoryService.getDevices();
    const shop1Serialized = all.filter((d) => d.stock_location === 'محل 1' && d.is_serialized);
    const shop1Bulk = all.filter((d) => d.stock_location === 'محل 1' && !d.is_serialized);
    assert.equal(shop1Serialized.length, 1);
    assert.equal(shop1Serialized[0].serial_number, 'T490-REAL-001');
    assert.equal(shop1Bulk.length, 3);
  });

  await t.test('Legacy coexistence, invoice count badge fix, and static SQL migration safety', () => {
    const legacyBulk = {
      id: 'legacy-lot-1',
      serial_number: null,
      is_serialized: false,
      quantity: 5,
      model_id: 'm-legacy',
      purchase_cost: 6000,
      list_price: 8500,
      purchase_date: '2026-10-01',
      physical_condition: 'فرز أول',
      stock_location: 'محل 1',
      status: 'AVAILABLE',
      notes: null,
      created_at: '2026-10-01T00:00:00Z',
      updated_at: '2026-10-01T00:00:00Z',
    };
    const newUnit = {
      ...legacyBulk,
      id: 'new-unit-1',
      quantity: 1,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    };

    const grouped = buildGroupedSelectableDevices([legacyBulk, newUnit], 'AVAILABLE');
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].quantity, 6, 'Legacy 5 + New unit 1 must sum accurately to 6 without mutating legacy rows');

    const migrationSql = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase/migrations/20261201_mss_unit_level_inventory.sql'),
      'utf8'
    );
    assert.match(migrationSql, /STATUS:\s*NOT EXECUTED/);
    assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS public\.mss_invoice_item_units/);
    assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.allocate_mss_sale_units/);
    const topLevelSql = migrationSql.replace(/\$\$[\s\S]*?\$\$/g, '');
    assert.doesNotMatch(topLevelSql, /^\s*(?:UPDATE|DELETE|TRUNCATE)\b/im, 'Migration must never batch-rewrite existing mss_devices');

    const invoicesViewSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/components/placeholders/mss/MSSInvoicesView.tsx'),
      'utf8'
    );
    assert.match(invoicesViewSrc, /const summedQty/);
  });
});
