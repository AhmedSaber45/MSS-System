import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ---------------------------------------------------------------------------
// STRICT PRODUCTION ISOLATION GUARDS (Rule 3 & Rule 4)
//  - Blocks any outbound HTTP requests via globalThis.fetch
//  - Pure in-memory storage & MockSupabaseDB only
//  - Temporary disposable OS temp directory for file export verification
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
const { mssCatalogService } = await import('../src/services/mssCatalogService.ts');
const { mssInventoryService } = await import('../src/services/mssInventoryService.ts');
const { mssCommerceService } = await import('../src/services/mssCommerceService.ts');
const { mssReportsService } = await import('../src/services/mssReportsService.ts');
const { mssWholesaleExportService } = await import('../src/services/mssWholesaleExportService.ts');
const { exportStorageService, EXPORT_FOLDERS, ROOT_EXPORT_FOLDER } = await import('../src/services/exportStorageService.ts');
const {
  buildModelReportData,
  getModelReportColumns,
  paginateModelReportRows,
  formatCellDisplayValue,
  formatSummaryCellValue,
  formatModelReportFilename,
  buildModelReportPrintHtml,
  exportModelReportAsImages,
  exportModelReportAsPdf,
} = await import('../src/services/mssModelReportService.ts');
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
        { id: 'store-1', name: 'محل 1', code: 'SH01', type: 'store', is_active: true, is_archived: false },
        { id: 'store-2', name: 'محل 2', code: 'SH02', type: 'store', is_active: true, is_archived: false },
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

test('MSS Model Reports & Quantity Printing Suite (Isolated)', async (t) => {
  await t.test('1, 2, 3 & 17. 15 serialized + 10 aggregated = 25, accurate available & sold counts, zero mutations', async () => {
    resetAll();

    const model = await mssCatalogService.createModel({
      brand: 'HP',
      model_name: 'EliteBook 840 G8',
      category: 'لابتوب',
      default_cost_price: 900,
      default_list_price: 1500,
    });

    // 15 serialized devices at محل 1
    for (let i = 1; i <= 15; i++) {
      await mssInventoryService.createDevice({
        serial_number: `HP840-S-${i}`,
        model_id: model.id,
        purchase_cost: 900,
        list_price: 1500,
        stock_location: 'محل 1',
      });
    }

    // 10 aggregated non-serialized devices at محل 1
    const bulkRep = await mssInventoryService.createBulkStock({
      model_id: model.id,
      quantity: 10,
      stock_location: 'محل 1',
      purchase_cost: 900,
      list_price: 1500,
    });

    const initialReport = await mssReportsService.getModelStockReport('ALL');
    assert.equal(initialReport.rows.length, 1);
    assert.equal(initialReport.rows[0].total_quantity, 25, '15 serialized + 10 aggregated = 25');
    assert.equal(initialReport.rows[0].available_quantity, 25);
    assert.equal(initialReport.rows[0].sold_quantity, 0);
    assert.equal(initialReport.rows[0].selling_price, 1500, 'Must use selling price, never cost price 900');

    // Reserve 2 serialized devices and put 1 serialized device under maintenance -> available drops to 22, sold stays 0, total stays 25
    const allDevs = await mssInventoryService.getDevices();
    const serializedDevs = allDevs.filter((d) => Boolean(d.serial_number));
    await mssInventoryService.updateDevice(serializedDevs[0].id, { status: 'RESERVED' });
    await mssInventoryService.updateDevice(serializedDevs[1].id, { status: 'RESERVED' });
    await mssInventoryService.updateDevice(serializedDevs[2].id, { status: 'MAINTENANCE' });

    // Sell 3 aggregated devices at 1000 EGP each -> sold = 3, available = 19, total = 25, revenue = 3000
    await mssCommerceService.confirmSale({
      items: [{ device_id: bulkRep.id, quantity: 3, unit_price: 1000, actual_sale_price: 3000 }],
      selling_branch: 'محل 1',
      payment_type: 'FULL',
    });

    const snapshotDevicesBefore = JSON.stringify(mockDb.tables.mss_devices);
    const snapshotInvoicesBefore = JSON.stringify(mockDb.tables.mss_invoices);

    const reportAfter = await mssReportsService.getModelStockReport('ALL');
    assert.equal(reportAfter.rows.length, 1);
    assert.equal(reportAfter.rows[0].total_quantity, 25);
    assert.equal(reportAfter.rows[0].available_quantity, 19);
    assert.equal(reportAfter.rows[0].sold_quantity, 3, 'Sold must NOT equal total - available (25 - 19 = 6)');
    assert.equal(reportAfter.rows[0].total_revenue, 3000);

    // Verify generating report does NOT mutate inventory or invoices
    assert.equal(JSON.stringify(mockDb.tables.mss_devices), snapshotDevicesBefore);
    assert.equal(JSON.stringify(mockDb.tables.mss_invoices), snapshotInvoicesBefore);
  });

  await t.test('4 & 5. Revenue sums actual recorded sale amounts (including historical price variance and excluding returns)', async () => {
    resetAll();

    const model = await mssCatalogService.createModel({
      brand: 'Dell',
      model_name: 'Latitude 5420',
      category: 'لابتوب',
      default_cost_price: 800,
      default_list_price: 1400, // Current selling price = 1400
    });

    const rep = await mssInventoryService.createBulkStock({
      model_id: model.id,
      quantity: 10,
      stock_location: 'محل 1',
      purchase_cost: 800,
      list_price: 1400,
    });

    // Case A: 5 units sold at 1000 EGP each = 5000 EGP (2 + 3 at different historical prices: 2@1000 + 3@1000)
    await mssCommerceService.confirmSale({
      items: [{ device_id: rep.id, quantity: 2, unit_price: 1000, actual_sale_price: 2000 }],
      selling_branch: 'محل 1',
      payment_type: 'FULL',
    });

    let avail = (await mssInventoryService.getDevices()).find((d) => d.status === 'AVAILABLE');
    await mssCommerceService.confirmSale({
      items: [{ device_id: avail.id, quantity: 3, unit_price: 1000, actual_sale_price: 3000 }],
      selling_branch: 'محل 1',
      payment_type: 'FULL',
    });

    let report = await mssReportsService.getModelStockReport('ALL');
    assert.equal(report.rows[0].sold_quantity, 5);
    assert.equal(report.rows[0].total_revenue, 5000, '5 devices at 1,000 EGP = 5,000 EGP');
    assert.equal(report.rows[0].selling_price, 1400);

    // Case B: Sell 1 more at historical discount 1250 and 1 invoice that gets returned (must be excluded!)
    avail = (await mssInventoryService.getDevices()).find((d) => d.status === 'AVAILABLE');
    await mssCommerceService.confirmSale({
      items: [{ device_id: avail.id, quantity: 1, unit_price: 1250, actual_sale_price: 1250 }],
      selling_branch: 'محل 1',
      payment_type: 'FULL',
    });

    avail = (await mssInventoryService.getDevices()).find((d) => d.status === 'AVAILABLE');
    const returnedInv = await mssCommerceService.confirmSale({
      items: [{ device_id: avail.id, quantity: 1, unit_price: 1400, actual_sale_price: 1400 }],
      selling_branch: 'محل 1',
      payment_type: 'FULL',
    });
    await mssCommerceService.processReturn({
      invoice_id: returnedInv.id,
      refund_amount: 1400,
      return_reason: 'استرجاع عميل',
      restock_location: 'محل 1',
      new_status: 'AVAILABLE',
    });

    report = await mssReportsService.getModelStockReport('ALL');
    assert.equal(report.rows[0].sold_quantity, 6);
    assert.equal(report.rows[0].available_quantity, 4);
    assert.equal(report.rows[0].total_quantity, 10);
    assert.equal(report.rows[0].total_revenue, 6250, '5000 + 1250 = 6250 (returned 1400 excluded)');
  });

  await t.test('6 & 7. Branch filtering excludes other branches and الكل consolidates without double-counting transfers', async () => {
    resetAll();

    const model = await mssCatalogService.createModel({
      brand: 'Lenovo',
      model_name: 'ThinkPad T490',
      category: 'لابتوب',
      default_cost_price: 9000,
    });

    // Add 6 units in محل 1 with list_price 13500 (default_list_price = 0 on model)
    const firstUnit = await mssInventoryService.createBulkStock({
      model_id: model.id,
      quantity: 6,
      stock_location: 'محل 1',
      purchase_cost: 9000,
      list_price: 13500,
    });

    // Transfer 2 units from محل 1 -> محل 2
    await mssInventoryService.transferDevice({
      device_id: firstUnit.id,
      to_location: 'محل 2',
      quantity: 2,
    });

    // Sell 1 unit from محل 2 at 13200
    const shop2Unit = (await mssInventoryService.getDevices()).find(
      (d) => d.stock_location === 'محل 2' && d.status === 'AVAILABLE'
    );
    await mssCommerceService.confirmSale({
      items: [{ device_id: shop2Unit.id, quantity: 1, unit_price: 13200, actual_sale_price: 13200 }],
      selling_branch: 'محل 2',
      payment_type: 'FULL',
    });

    const shop1Report = await mssReportsService.getModelStockReport('محل 1');
    assert.equal(shop1Report.rows[0].total_quantity, 4);
    assert.equal(shop1Report.rows[0].available_quantity, 4);
    assert.equal(shop1Report.rows[0].sold_quantity, 0);
    assert.equal(shop1Report.rows[0].total_revenue, 0);
    assert.equal(shop1Report.rows[0].selling_price, 13500, 'Uses device list_price (never purchase_cost 9000)');

    const shop2Report = await mssReportsService.getModelStockReport('محل 2');
    assert.equal(shop2Report.rows[0].total_quantity, 2);
    assert.equal(shop2Report.rows[0].available_quantity, 1);
    assert.equal(shop2Report.rows[0].sold_quantity, 1);
    assert.equal(shop2Report.rows[0].total_revenue, 13200);

    const allReport = await mssReportsService.getModelStockReport('ALL');
    assert.equal(allReport.rows[0].total_quantity, 6, 'Transferred units must NEVER be double-counted');
    assert.equal(allReport.rows[0].available_quantity, 5);
    assert.equal(allReport.rows[0].sold_quantity, 1);
    assert.equal(allReport.rows[0].total_revenue, 13200);
  });

  await t.test('Legacy unsplit aggregate row + legacy sales compatibility without double counting', () => {
    const models = [
      {
        id: 'm-leg',
        brand: 'Asus',
        model_name: 'ZenBook 14',
        category: 'لابتوب',
        default_cost_price: 10000,
        default_list_price: 16000,
        created_at: '',
        updated_at: '',
      },
    ];
    // Legacy bulk row decremented from 10 to 7 when 3 were sold in invoice
    const devices = [
      {
        id: 'leg-bulk-1',
        serial_number: null,
        is_serialized: false,
        quantity: 7,
        model_id: 'm-leg',
        purchase_cost: 10000,
        list_price: 16000,
        purchase_date: '2026-10-01',
        physical_condition: 'ممتازة',
        stock_location: 'محل 1',
        status: 'AVAILABLE',
        notes: null,
        created_at: '',
        updated_at: '',
      },
    ];
    const invoices = [
      {
        id: 'inv-leg-1',
        invoice_number: 'MSS-INV-10',
        device_id: 'leg-bulk-1',
        serial_number: null,
        model_id: 'm-leg',
        selling_branch: 'محل 1',
        source_branch: 'محل 1',
        list_price_snapshot: 48000,
        discount_amount: 1500,
        actual_sale_price: 46500,
        cost_snapshot: 30000,
        gross_profit: 16500,
        sale_date: '2026-10-05T10:00:00Z',
        is_returned: false,
        created_at: '',
        updated_at: '',
        items: [
          {
            id: 'ii-1',
            invoice_id: 'inv-leg-1',
            device_id: 'leg-bulk-1',
            model_id: 'm-leg',
            serial_number: null,
            quantity: 3,
            list_price_snapshot: 48000,
            unit_price: 16000,
            discount_amount: 1500,
            actual_sale_price: 46500,
            cost_snapshot: 30000,
            gross_profit: 16500,
            source_branch: 'محل 1',
          },
        ],
      },
    ];

    const res = buildModelReportData({ models, devices, invoices, branch: 'ALL' });
    assert.equal(res.rows[0].total_quantity, 10);
    assert.equal(res.rows[0].available_quantity, 7);
    assert.equal(res.rows[0].sold_quantity, 3);
    assert.equal(res.rows[0].total_revenue, 46500);
  });

  await t.test('8, 9, 10, 11, 12 & 13. Column visibility, width redistribution, empty Notes, monochrome rows, pagination & repeated headers', () => {
    const allCols = getModelReportColumns({ showQuantity: true, showPrice: true });
    assert.deepEqual(
      allCols.map((c) => c.header),
      ['الكمية', 'الموديل', 'متاح', 'تم البيع', 'سعر التكلفة', 'السعر القطاعي', 'سعر الجملة', 'الإجمالي', 'الملاحظات']
    );
    assert.equal(Math.round(allCols.reduce((s, c) => s + c.widthPercent, 0) * 10) / 10, 100);
    assert.ok(allCols.find((c) => c.key === 'notes').widthPercent >= 8);

    const noQtyCols = getModelReportColumns({ showQuantity: false, showPrice: true });
    assert.deepEqual(
      noQtyCols.map((c) => c.header),
      ['الموديل', 'متاح', 'تم البيع', 'سعر التكلفة', 'السعر القطاعي', 'سعر الجملة', 'الإجمالي', 'الملاحظات']
    );
    assert.ok(Math.abs(noQtyCols.reduce((s, c) => s + c.widthPercent, 0) - 100) < 0.01);

    const noPriceCols = getModelReportColumns({ showQuantity: true, showPrice: false });
    assert.deepEqual(
      noPriceCols.map((c) => c.header),
      ['الكمية', 'الموديل', 'متاح', 'تم البيع', 'سعر التكلفة', 'سعر الجملة', 'الإجمالي', 'الملاحظات']
    );
    assert.ok(Math.abs(noPriceCols.reduce((s, c) => s + c.widthPercent, 0) - 100) < 0.01);
    assert.ok(noPriceCols.some((c) => c.key === 'total'), 'الإجمالي must stay visible when السعر is hidden');

    const sampleRows = Array.from({ length: 50 }, (_, i) => ({
      model_id: `m-${i}`,
      brand: 'HP',
      model_name: `EliteBook ${800 + i}`,
      display_name: `HP EliteBook ${800 + i}`,
      total_quantity: 1000,
      available_quantity: 800,
      sold_quantity: 200,
      selling_price: 15000,
      total_revenue: 3000000,
    }));

    // Compact widths & 1,000+ formatting check
    assert.ok(allCols.find((c) => c.key === 'quantity').widthPercent <= 7);
    assert.ok(allCols.find((c) => c.key === 'available').widthPercent <= 7);
    assert.ok(allCols.find((c) => c.key === 'sold').widthPercent <= 7.5);
    assert.equal(formatCellDisplayValue(sampleRows[0], 'quantity'), '1,000');

    // Empty Notes cell data check
    assert.equal(formatCellDisplayValue(sampleRows[0], 'notes'), '');

    // Pagination check: compact 30px rows allow 23 rows on page 1, and 50 rows split cleanly across 3 pages
    const pages = paginateModelReportRows(sampleRows, allCols);
    assert.ok(pages[0].length >= 20, `Compact rows should fit >= 20 rows on page 1, got ${pages[0].length}`);
    assert.equal(
      pages.reduce((s, p) => s + p.length, 0),
      50
    );

    // Print HTML check: repeated <thead> on every page, alternating #ffffff / #f3f4f6, dotted Notes guide, wrapping, and 1 final summary row
    const totals = {
      total_quantity: 50000,
      available_quantity: 40000,
      sold_quantity: 10000,
      total_revenue: 150000000,
    };
    const html = buildModelReportPrintHtml({ pages, columns: allCols, totals });
    const theadCount = (html.match(/<thead>/g) || []).length;
    assert.equal(theadCount, pages.length, 'Every page must repeat table header');
    assert.equal((html.match(/الإجمالي الكلي/g) || []).length, 1, 'Summary row must appear exactly once on the final page');
    assert.equal(formatSummaryCellValue(totals, 'price'), '0 EGP');
    assert.equal(formatSummaryCellValue(totals, 'notes'), '');
    assert.equal(formatSummaryCellValue(totals, 'quantity'), '50,000');
    assert.match(html, /background:#ffffff;color:#000000/);
    assert.match(html, /background:#f3f4f6/);
    assert.match(html, /border-bottom:1\.5px dotted #4b5563/);
    assert.match(html, /white-space:normal;overflow-wrap:break-word/);
    assert.doesNotMatch(html, /linear-gradient|Compu MSS|<img/i, 'Zero image/logo/gradient decorations');
  });

  await t.test('15 & 16. Exports save to [Default Save Path]/تقرير اعداد الموديلات/ without overwriting existing files', async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-model-report-test-'));
    try {
      exportStorageService.setEnvironmentOverrideForTesting('browser');
      exportStorageService.setStorageLocation(tmpBase);

      const cols = getModelReportColumns({ showQuantity: true, showPrice: true });
      const rows = Array.from({ length: 100 }, (_, i) => ({
        model_id: `m-${i}`,
        brand: 'Dell',
        model_name: `Latitude 54${i}`,
        display_name: `Dell Latitude 54${i}`,
        total_quantity: 5,
        available_quantity: 3,
        sold_quantity: 2,
        selling_price: 12000,
        total_revenue: 24000,
      }));

      // 1-page report -> 1 image
      const onePage = paginateModelReportRows(rows.slice(0, 5), cols);
      assert.equal(onePage.length, 1);
      const singleImg = await exportModelReportAsImages({ pages: onePage, columns: cols, branch: 'ALL' });
      assert.equal(singleImg.totalPages, 1);

      // 5-page report -> 5 separate images
      const fivePages = paginateModelReportRows(rows, cols);
      assert.equal(fivePages.length, 5, `Expected 5 pages for 100 compact rows, got ${fivePages.length}`);

      const expectedFolder = path.join(tmpBase, ROOT_EXPORT_FOLDER, EXPORT_FOLDERS.MSS_MODEL_COUNT_REPORTS);
      assert.equal(ROOT_EXPORT_FOLDER, 'MSS System Files');
      assert.equal(EXPORT_FOLDERS.MSS_MODEL_COUNT_REPORTS, 'تقرير اعداد الموديلات');

      // Export PDF twice -> second save must NOT overwrite first
      const pdf1 = await exportModelReportAsPdf({ pages: fivePages, columns: cols, branch: 'محل 1' });
      const pdf2 = await exportModelReportAsPdf({ pages: fivePages, columns: cols, branch: 'محل 1' });

      assert.ok(fs.existsSync(expectedFolder), 'Folder MSS System Files/تقرير اعداد الموديلات must be created automatically');
      assert.ok(fs.existsSync(path.join(expectedFolder, pdf1.filename)));
      assert.ok(fs.existsSync(path.join(expectedFolder, pdf2.filename)));
      assert.notEqual(pdf1.filename, pdf2.filename, 'Existing PDF must never be overwritten');
      assert.match(pdf1.filename, /محل_1/);
      assert.match(pdf1.filename, /\d{4}-\d{2}-\d{2}/);

      // Export multi-page PNG images -> must produce 5 separate readable page images
      const imgRes = await exportModelReportAsImages({ pages: fivePages, columns: cols, branch: 'ALL' });
      assert.equal(imgRes.totalPages, 5);
      for (const fname of imgRes.filenames) {
        assert.ok(fs.existsSync(path.join(expectedFolder, fname)));
      }
      assert.equal(formatModelReportFilename('ALL', 'png', 1, 5).includes('_صفحة_1.png'), true);
      assert.equal(formatModelReportFilename('ALL', 'png', 5, 5).includes('_صفحة_5.png'), true);
    } finally {
      exportStorageService.clearStorageLocation();
      exportStorageService.setEnvironmentOverrideForTesting(null);
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  await t.test('14. Static UI verification: exact tab order after تصميم عروض السوشيال ميديا & Inventory/Devices navigation buttons', () => {
    const reportsViewSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/components/placeholders/mss/MSSDeviceReportsView.tsx'),
      'utf8'
    );
    const modelSectionSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/components/placeholders/mss/MSSModelReportsSection.tsx'),
      'utf8'
    );
    const inventoryViewSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/components/placeholders/mss/MSSInventoryView.tsx'),
      'utf8'
    );
    const catalogViewSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/components/placeholders/mss/CatalogView.tsx'),
      'utf8'
    );

    const navSection = reportsViewSrc.slice(reportsViewSrc.indexOf('Navigation Sub-Tabs'));
    const promoIdx = navSection.indexOf('تصميم عروض السوشيال ميديا');
    const modelReportsIdx = navSection.indexOf('تقارير موديلات الاجهزة');
    const summaryIdx = navSection.indexOf('ملخص كميات الموديلات');
    const soldIdx = navSection.indexOf('تقرير الأجهزة المباعة');

    assert.ok(promoIdx > -1, 'Existing Social Media Offers tab must exist');
    assert.ok(modelReportsIdx > promoIdx, 'تقارير موديلات الاجهزة must appear AFTER تصميم عروض السوشيال ميديا');
    assert.ok(summaryIdx > modelReportsIdx, 'ملخص كميات الموديلات must appear AFTER تقارير موديلات الاجهزة');
    assert.ok(soldIdx > summaryIdx, 'تقرير الأجهزة المباعة order must be preserved');

    assert.match(modelSectionSrc, /إعدادات الأعمدة/);
    assert.match(modelSectionSrc, /سعر التكلفة/);
    assert.match(modelSectionSrc, /معاينة/);
    assert.match(modelSectionSrc, /حفظ كصورة/);
    assert.match(modelSectionSrc, /حفظ PDF/);
    assert.match(modelSectionSrc, /طباعة/);

    assert.match(inventoryViewSrc, /طباعة تقرير اعداد الموديلات/);
    assert.match(inventoryViewSrc, /setRoute\('device-reports',\s*\{\s*tab:\s*'model-reports'/);
    assert.match(catalogViewSrc, /طباعة تقرير اعداد الموديلات/);
    assert.match(catalogViewSrc, /setRoute\('device-reports',\s*\{\s*tab:\s*'model-reports'/);
  });

  await t.test('Excel export includes Quantity-only SUM summary row when Quantity is visible and omits it when hidden', async () => {
    const sampleRows = [
      {
        'الموديل': 'HP EliteBook 840',
        'المعالج': 'i5',
        'الرام': '16 GB',
        'الهارد': '512 GB',
        'كارت الشاشة': 'Intel',
        'الكمية': 15,
        'السعر': 15000,
      },
      {
        'الموديل': 'Dell Latitude 5420',
        'المعالج': 'i7',
        'الرام': '16 GB',
        'الهارد': '512 GB',
        'كارت الشاشة': 'Intel',
        'الكمية': 10,
        'السعر': 17000,
      },
    ];

    const withQty = await mssWholesaleExportService.buildWholesaleWorkbook(
      {
        includePrices: true,
        includeQuantity: true,
        includeSerialNumbers: false,
        includeBranch: false,
        includeStatus: false,
        includeCategory: false,
        includeScreen: false,
      },
      sampleRows
    );

    const wsWithQty = withQty.wb.Sheets['المخزون المتاح للجملة'];
    // Header = row 0, 2 data rows = rows 1..2, summary = row 3
    // Columns: Model(0), CPU(1), RAM(2), Storage(3), GPU(4), Quantity(5), Price(6)
    assert.equal(wsWithQty['F4'].v, 25);
    assert.equal(wsWithQty['F4'].f, 'SUM(F2:F3)');
    assert.equal(wsWithQty['G4'].v, '', 'Price summary cell must remain empty');
    assert.equal(wsWithQty['A4'].v, '', 'Model summary cell must remain empty');

    const withoutQty = await mssWholesaleExportService.buildWholesaleWorkbook(
      {
        includePrices: true,
        includeQuantity: false,
        includeSerialNumbers: false,
        includeBranch: false,
        includeStatus: false,
        includeCategory: false,
        includeScreen: false,
      },
      sampleRows
    );

    const wsWithoutQty = withoutQty.wb.Sheets['المخزون المتاح للجملة'];
    assert.equal(wsWithoutQty['F4'], undefined, 'No summary row should be added when Quantity is hidden');
  });
});
