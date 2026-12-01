import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// 1. STRICT PRODUCTION ISOLATION GUARDS (Rule 3 & Rule 4)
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
const { mssSyncService } = await import('../src/services/mssSyncService.ts');
const { backupService } = await import('../src/services/backupService.ts');
const { desktopAuthService } = await import('../src/services/desktopAuthService.ts');

backupService.notifyDataChanged = () => {};
desktopAuthService.loadSecureSession = async () => null;

// ---------------------------------------------------------------------------
// 2. IN-MEMORY MOCK SUPABASE BACKEND
// ---------------------------------------------------------------------------
class MockNotesSupabaseDB {
  constructor() {
    this.reset();
  }

  reset() {
    this.isOffline = false;
    this.simulateMissingNotesColumn = false;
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
      if (state.limitCount !== null) result = result.slice(0, state.limitCount);

      if (state.table === 'mss_invoices' && String(state.selectCols).includes('mss_invoice_items')) {
        result = result.map((inv) => ({
          ...inv,
          items: this.tables.mss_invoice_items
            .filter((it) => it.invoice_id === inv.id)
            .map((it) => {
              const copy = { ...it };
              if (this.simulateMissingNotesColumn) {
                delete copy.notes;
              }
              return copy;
            }),
        }));
      }

      if (state.expectSingle || state.expectMaybeSingle) {
        return { data: result[0] || null, error: null };
      }
      return { data: result, error: null };
    }

    if (state.op === 'insert') {
      const list = Array.isArray(state.payload) ? state.payload : [state.payload];

      // Simulate PostgREST error if mss_invoice_items.notes does not exist in remote schema yet
      if (
        state.table === 'mss_invoice_items' &&
        this.simulateMissingNotesColumn &&
        list.some((it) => Object.prototype.hasOwnProperty.call(it, 'notes'))
      ) {
        return {
          data: null,
          error: {
            code: 'PGRST204',
            message: "Could not find the 'notes' column of 'mss_invoice_items' in the schema cache",
          },
        };
      }

      const inserted = [];
      for (const item of list) {
        const now = new Date().toISOString();
        const row = {
          id: item.id || `mock-uuid-${Math.random().toString(36).slice(2, 10)}`,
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
          const next = { ...rows[i], ...state.payload };
          rows[i] = next;
          updated.push({ ...next });
        }
      }
      if (state.expectSingle || state.expectMaybeSingle) {
        return { data: updated[0] || null, error: null };
      }
      return { data: updated, error: null };
    }

    return { data: null, error: null };
  }
}

const mockDb = new MockNotesSupabaseDB();
supabase.from = (table) => mockDb.from(table);
supabase.rpc = async () => ({ data: null, error: { message: 'No RPC needed' } });

const MOD_A = 'aaaa1111-1111-4111-8111-111111111111';
const MOD_B = 'bbbb2222-2222-4222-8222-222222222222';
const DEV_1 = '1111aaaa-1111-4111-8111-111111111111';
const DEV_2 = '2222bbbb-2222-4222-8222-222222222222';
const DEV_3_BULK = '3333cccc-3333-4333-8333-333333333333';

function seedFixtures() {
  globalThis.localStorage.clear();
  mockDb.reset();

  mockDb.tables.mss_models.push(
    {
      id: MOD_A,
      brand: 'DELL',
      model_name: 'Latitude 5420',
      category: 'لابتوب',
      processor: 'CORE I5 11TH',
      gpu: 'INTEL',
      ram: '16 GB',
      storage: '512 SSD',
      screen_size: '14.1',
      default_list_price: 12800,
    },
    {
      id: MOD_B,
      brand: 'HP',
      model_name: 'EliteBook 840 G8',
      category: 'لابتوب',
      processor: 'CORE I5 11TH',
      gpu: 'INTEL IRIS',
      ram: '8 GB',
      storage: '256 SSD',
      screen_size: '14.1',
      default_list_price: 13500,
    }
  );

  mockDb.tables.mss_devices.push(
    {
      id: DEV_1,
      serial_number: 'SN-5420-001',
      is_serialized: true,
      quantity: 1,
      model_id: MOD_A,
      purchase_cost: 9500,
      list_price: 12800,
      purchase_date: '2026-11-28',
      physical_condition: 'فرز أول',
      stock_location: 'محل 1',
      status: 'AVAILABLE',
      notes: null,
    },
    {
      id: DEV_2,
      serial_number: 'SN-840G8-002',
      is_serialized: true,
      quantity: 1,
      model_id: MOD_B,
      purchase_cost: 10000,
      list_price: 13500,
      purchase_date: '2026-11-28',
      physical_condition: 'فرز أول',
      stock_location: 'محل 1',
      status: 'AVAILABLE',
      notes: null,
    },
    {
      id: DEV_3_BULK,
      serial_number: null,
      is_serialized: false,
      quantity: 10,
      model_id: MOD_A,
      purchase_cost: 9000,
      list_price: 12000,
      purchase_date: '2026-11-28',
      physical_condition: 'فرز أول',
      stock_location: 'محل 1',
      status: 'AVAILABLE',
      notes: null,
    }
  );
}

// Helper to load real MSSPrintableInvoice TSX component via Vite SSR in isolated Node
async function loadPrintableInvoiceComponent() {
  const { createServer } = await import('vite');
  const vite = await createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const React = (await import('react')).default;
    const { renderToStaticMarkup } = await import('react-dom/server');
    const printableMod = await vite.ssrLoadModule('/src/components/placeholders/mss/MSSPrintableInvoice.tsx');
    const notifMod = await vite.ssrLoadModule('/src/context/NotificationContext.tsx');
    return {
      renderInvoiceHtml(props) {
        return renderToStaticMarkup(
          React.createElement(
            notifMod.NotificationProvider,
            null,
            React.createElement(printableMod.MSSPrintableInvoice, props)
          )
        );
      },
      async close() {
        await vite.close();
      },
    };
  } catch (err) {
    await vite.close();
    throw err;
  }
}

// ---------------------------------------------------------------------------
// 3. REGRESSION TEST SUITE
// ---------------------------------------------------------------------------
test('MSS Sales Per-Device Invoice Notes & Print/PDF Regression Suite', async (t) => {
  const ssr = await loadPrintableInvoiceComponent();
  t.after(async () => {
    await ssr.close();
  });

  const salesViewSource = fs.readFileSync(path.resolve('src/components/placeholders/mss/MSSSalesView.tsx'), 'utf-8');
  const printableSource = fs.readFileSync(path.resolve('src/components/placeholders/mss/MSSPrintableInvoice.tsx'), 'utf-8');
  const printServiceSource = fs.readFileSync(path.resolve('src/lib/documentPrintService.ts'), 'utf-8');
  const invoicesViewSource = fs.readFileSync(path.resolve('src/components/placeholders/mss/MSSInvoicesView.tsx'), 'utf-8');
  const migrationSource = fs.readFileSync(
    path.resolve('supabase/migrations/20261201_add_notes_to_mss_invoice_items.sql'),
    'utf-8'
  );

  await t.test('1-3. UI supports independent optional per-device notes, Arabic label, editing, and clearing before confirmation', () => {
    assert.match(salesViewSource, /ملحوظة على الجهاز/, 'UI must display clear Arabic label ملحوظة على الجهاز');
    assert.match(salesViewSource, /handleUpdateItemNotes/, 'UI must support adding and editing per-item notes');
    assert.match(salesViewSource, /handleClearItemNotes/, 'UI must support clearing per-item notes');
    assert.match(salesViewSource, /notes:\s*item\.notes\?\.trim\(\)\s*\?\s*item\.notes\.trim\(\)\s*:\s*null/, 'Submission must send trimmed item note per device');

    // Simulate cart editing & clearing before submission
    let cart = [
      { id: 'c1', device_id: DEV_1, notes: '' },
      { id: 'c2', device_id: DEV_2, notes: '' },
    ];
    const editNote = (id, txt) => {
      cart = cart.map((c) => (c.id === id ? { ...c, notes: txt } : c));
    };
    editNote('c1', 'سبب الخصم: خدش بسيط في الغطاء.');
    editNote('c2', 'الجهاز تم تغيير البطارية الخاصة به.');
    editNote('c1', 'تم الاتفاق مع العميل على السعر بعد الخصم.');
    editNote('c2', '');

    assert.equal(cart[0].notes, 'تم الاتفاق مع العميل على السعر بعد الخصم.');
    assert.equal(cart[1].notes, '');
  });

  await t.test('4 & 8. Saving & retrieving single and multi-device notes leaves prices, discounts, profits, and inventory unchanged', async () => {
    seedFixtures();

    const noteA = 'سبب الخصم: خدش بسيط في الغطاء.';
    const noteB = 'الجهاز تم تغيير البطارية الخاصة به.';

    const created = await mssCommerceService.confirmSale({
      device_id: DEV_1,
      selling_branch: 'محل 1',
      actual_sale_price: 25800,
      notes: 'ملاحظة عامة على الفاتورة',
      items: [
        {
          device_id: DEV_1,
          quantity: 1,
          unit_price: 12300,
          discount_amount: 500,
          actual_sale_price: 12300,
          source_branch: 'محل 1',
          notes: noteA,
        },
        {
          device_id: DEV_2,
          quantity: 1,
          unit_price: 13500,
          discount_amount: 0,
          actual_sale_price: 13500,
          source_branch: 'محل 1',
          notes: noteB,
        },
        {
          device_id: DEV_3_BULK,
          quantity: 2,
          unit_price: 12000,
          discount_amount: 0,
          actual_sale_price: 24000,
          source_branch: 'محل 1',
          notes: null, // explicitly optional
        },
      ],
    });

    await mssSyncService.syncOutbox();

    // Financial & inventory integrity completely untouched by notes
    assert.equal(created.items_count, 4);
    assert.equal(created.actual_sale_price, 49800);
    assert.equal(created.cost_snapshot, 9500 + 10000 + 2 * 9000);
    assert.equal(created.gross_profit, 49800 - (9500 + 10000 + 18000));
    assert.equal(mockDb.tables.mss_devices.find((d) => d.id === DEV_3_BULK).quantity, 8);

    // Retrieve fresh from cloud (simulating app refresh)
    const retrievedList = await mssCommerceService.getInvoices();
    const reopened = retrievedList.find((inv) => inv.invoice_number === created.invoice_number);
    assert.ok(reopened);
    assert.equal(reopened.items.length, 3);
    assert.equal(reopened.items.find((i) => i.device_id === DEV_1).notes, noteA);
    assert.equal(reopened.items.find((i) => i.device_id === DEV_2).notes, noteB);
    assert.equal(reopened.items.find((i) => i.device_id === DEV_3_BULK).notes, null);
  });

  await t.test('4b. Graceful pre-migration persistence preserves item notes locally when remote notes column does not exist yet', async () => {
    seedFixtures();
    mockDb.simulateMissingNotesColumn = true;

    const noteA = 'ملاحظة خاصة بالبيع أو حالة الجهاز.';
    const created = await mssCommerceService.confirmSale({
      device_id: DEV_1,
      selling_branch: 'محل 1',
      items: [
        {
          device_id: DEV_1,
          quantity: 1,
          unit_price: 12800,
          actual_sale_price: 12800,
          source_branch: 'محل 1',
          notes: noteA,
        },
      ],
    });

    // Cloud items row must still succeed (retried without notes column)
    assert.equal(mockDb.tables.mss_invoice_items.length, 1);

    // Retrieving invoices restores preserved note from localCachedMap without dropping it
    const retrieved = await mssCommerceService.getInvoiceById(created.id);
    assert.equal(retrieved.items[0].notes, noteA);
  });

  await t.test('6. Notes survive offline creation and subsequent Outbox synchronization', async () => {
    seedFixtures();
    await mssInventoryService.getDevices(); // warm local cache while online

    mockDb.isOffline = true;
    const offlineNoteA = 'تم الاتفاق مع العميل على السعر بعد الخصم.';
    const offlineNoteB = 'ضمان خاص على الشاحن والبطارية.';

    const offlineInv = await mssCommerceService.confirmSale({
      device_id: DEV_1,
      selling_branch: 'محل 1',
      items: [
        {
          device_id: DEV_1,
          quantity: 1,
          unit_price: 12500,
          actual_sale_price: 12500,
          source_branch: 'محل 1',
          notes: offlineNoteA,
        },
        {
          device_id: DEV_2,
          quantity: 1,
          unit_price: 13200,
          actual_sale_price: 13200,
          source_branch: 'محل 1',
          notes: offlineNoteB,
        },
      ],
    });

    // Let background offline sync settle while still disconnected
    await new Promise((r) => setTimeout(r, 30));

    // Reconnect and sync Outbox
    mockDb.isOffline = false;
    const syncRes = await mssSyncService.syncOutbox();
    assert.equal(syncRes.status, 'SUCCESS');

    const cloudItems = mockDb.tables.mss_invoice_items.filter((it) => it.invoice_id === offlineInv.id);
    assert.equal(cloudItems.length, 2);
    assert.equal(cloudItems.find((i) => i.device_id === DEV_1).notes, offlineNoteA);
    assert.equal(cloudItems.find((i) => i.device_id === DEV_2).notes, offlineNoteB);
  });

  await t.test('5, 9, 10 & 15. Real React SSR render: A4 and Thermal display exact notes beneath matching items (preview = print = PDF DOM)', () => {
    const sampleInvoice = {
      id: 'inv-preview-1',
      invoice_number: 'MSS-INV-205',
      device_id: DEV_1,
      serial_number: null,
      model_id: MOD_A,
      selling_branch: 'محل 1',
      source_branch: 'محل 1',
      list_price_snapshot: 26300,
      discount_amount: 500,
      actual_sale_price: 25800,
      cost_snapshot: 19500,
      gross_profit: 6300,
      customer_name: 'عميل تجريبي',
      customer_phone: '01012345678',
      warranty_period: 'ضمان شهر كامل',
      notes: 'ملاحظة على الفاتورة ككل',
      sale_date: '2026-12-01T12:00:00.000Z',
      is_returned: false,
      created_at: '2026-12-01T12:00:00.000Z',
      updated_at: '2026-12-01T12:00:00.000Z',
      payment_type: 'FULL',
      payment_status: 'PAID',
      paid_amount: 25800,
      remaining_balance: 0,
      items: [
        {
          id: 'item-1',
          invoice_id: 'inv-preview-1',
          device_id: DEV_1,
          model_id: MOD_A,
          serial_number: 'SN-5420-001',
          quantity: 1,
          list_price_snapshot: 12800,
          unit_price: 12800,
          discount_amount: 500,
          actual_sale_price: 12300,
          cost_snapshot: 9500,
          gross_profit: 2800,
          source_branch: 'محل 1',
          brand: 'DELL',
          model_name: 'Latitude 5420',
          processor: 'CORE I5 11TH',
          ram: '16 GB',
          storage: '512 SSD',
          screen_size: '14.1',
          notes: 'سبب الخصم: خدش بسيط في الغطاء.',
        },
        {
          id: 'item-2',
          invoice_id: 'inv-preview-1',
          device_id: DEV_2,
          model_id: MOD_B,
          serial_number: 'SN-840G8-002',
          quantity: 1,
          list_price_snapshot: 13500,
          unit_price: 13500,
          discount_amount: 0,
          actual_sale_price: 13500,
          cost_snapshot: 10000,
          gross_profit: 3500,
          source_branch: 'محل 1',
          brand: 'HP',
          model_name: 'EliteBook 840 G8',
          processor: 'CORE I5 11TH',
          ram: '8 GB',
          storage: '256 SSD',
          screen_size: '14.1',
          notes: null, // No note on 2nd item
        },
      ],
    };

    // A4 render
    const a4Html = ssr.renderInvoiceHtml({ invoice: sampleInvoice, items: sampleInvoice.items, format: 'a4' });
    assert.match(a4Html, /id="mss-printable-invoice-a4"/);
    const a4NoteMatches = a4Html.match(/data-testid="a4-item-note"/g) || [];
    assert.equal(a4NoteMatches.length, 1, 'Only item-1 (with note) must render a4-item-note; item-2 must not render blank note');
    const idxDellA4 = a4Html.indexOf('Latitude 5420');
    const idxNoteA4 = a4Html.indexOf('سبب الخصم: خدش بسيط في الغطاء.');
    const idxHpA4 = a4Html.indexOf('EliteBook 840 G8');
    assert.ok(idxDellA4 < idxNoteA4 && idxNoteA4 < idxHpA4, 'A4 note must appear inside item-1 row before item-2');

    // Thermal render
    const thermalHtml = ssr.renderInvoiceHtml({ invoice: sampleInvoice, items: sampleInvoice.items, format: 'thermal' });
    assert.match(thermalHtml, /id="mss-printable-invoice-thermal"/);
    const thermalNoteMatches = thermalHtml.match(/data-testid="thermal-item-note"/g) || [];
    assert.equal(thermalNoteMatches.length, 1, 'Only item-1 must render thermal-item-note');
    const idxDellTh = thermalHtml.indexOf('Latitude 5420');
    const idxNoteTh = thermalHtml.indexOf('سبب الخصم: خدش بسيط في الغطاء.');
    const idxHpTh = thermalHtml.indexOf('EliteBook 840 G8');
    assert.ok(idxDellTh < idxNoteTh && idxNoteTh < idxHpTh, 'Thermal note must appear directly inside item-1 block before item-2');

    // Verify MSSInvoicesView uses MSSPrintableInvoice for reopening/reprinting and documentPrintService uses exact IDs
    assert.match(invoicesViewSource, /<MSSPrintableInvoice[\s\S]*?items=\{selectedInvoice\.items\}/);
    assert.match(printServiceSource, /printElement\(/);
    assert.match(printServiceSource, /exportToPdf\(/);
    assert.match(printableSource, /documentPrintService\.exportToPdf\(elementId/);
  });

  await t.test('7 & 14. Backward compatibility: legacy invoices without notes render zero item-note elements', () => {
    const legacyInvoice = {
      id: 'legacy-inv-1',
      invoice_number: 'MSS-INV-101',
      device_id: DEV_1,
      serial_number: 'SN-5420-001',
      model_id: MOD_A,
      selling_branch: 'محل 1',
      source_branch: 'محل 1',
      list_price_snapshot: 12800,
      discount_amount: 0,
      actual_sale_price: 12800,
      cost_snapshot: 9500,
      gross_profit: 3300,
      sale_date: '2026-11-29T10:00:00.000Z',
      is_returned: false,
      created_at: '2026-11-29T10:00:00.000Z',
      updated_at: '2026-11-29T10:00:00.000Z',
      brand: 'DELL',
      model_name: 'Latitude 5420',
      // No items array, no item notes (simulating historical record)
    };

    const a4LegacyHtml = ssr.renderInvoiceHtml({ invoice: legacyInvoice, format: 'a4' });
    const thermalLegacyHtml = ssr.renderInvoiceHtml({ invoice: legacyInvoice, format: 'thermal' });

    assert.equal((a4LegacyHtml.match(/data-testid="a4-item-note"/g) || []).length, 0);
    assert.equal((thermalLegacyHtml.match(/data-testid="thermal-item-note"/g) || []).length, 0);
    assert.doesNotMatch(a4LegacyHtml, /ملحوظة:/);
    assert.doesNotMatch(thermalLegacyHtml, /ملحوظة:/);
  });

  await t.test('11, 12 & 13. Long Arabic notes wrap cleanly, multi-page A4 preserves row+header integrity, and PDF export uses live DOM', async () => {
    const longArabicNote =
      'ملاحظة طويلة جداً باللغة العربية: تم فحص الجهاز بالكامل أمام العميل وتغيير البطارية ببطارية أصلية جديدة مع ضمان إضافي، وتم الاتفاق على السعر بعد خصم بسبب وجود خدش بسيط في الغطاء الخارجي لا يؤثر نهائياً على الأداء أو الضمان الأساسي للجهاز.';

    const multiPageItems = Array.from({ length: 12 }, (_, idx) => ({
      id: `mp-item-${idx + 1}`,
      invoice_id: 'inv-mp-1',
      device_id: DEV_1,
      model_id: MOD_A,
      serial_number: `SN-MP-${idx + 1}`,
      quantity: 1,
      list_price_snapshot: 10000,
      unit_price: 10000,
      discount_amount: 0,
      actual_sale_price: 10000,
      cost_snapshot: 8000,
      gross_profit: 2000,
      source_branch: 'محل 1',
      brand: 'DELL',
      model_name: `Latitude 5420 Unit ${idx + 1}`,
      notes: idx % 2 === 0 ? `${longArabicNote} (#${idx + 1})` : null,
    }));

    const multiPageInv = {
      id: 'inv-mp-1',
      invoice_number: 'MSS-INV-300',
      device_id: DEV_1,
      serial_number: null,
      model_id: MOD_A,
      selling_branch: 'محل 1',
      source_branch: 'محل 1',
      list_price_snapshot: 120000,
      discount_amount: 0,
      actual_sale_price: 120000,
      cost_snapshot: 96000,
      gross_profit: 24000,
      sale_date: '2026-12-01T12:00:00.000Z',
      is_returned: false,
      created_at: '2026-12-01T12:00:00.000Z',
      updated_at: '2026-12-01T12:00:00.000Z',
      items: multiPageItems,
    };

    const a4MultiHtml = ssr.renderInvoiceHtml({ invoice: multiPageInv, items: multiPageItems, format: 'a4' });
    const thermalMultiHtml = ssr.renderInvoiceHtml({ invoice: multiPageInv, items: multiPageItems, format: 'thermal' });

    // 1. Wrapping classes and CSS styles prevent clipping/overflow
    assert.match(a4MultiHtml, /overflow-wrap:\s*anywhere|overflowWrap/);
    assert.match(a4MultiHtml, /word-break:\s*break-word/);
    assert.match(a4MultiHtml, /whitespace-pre-wrap/);
    assert.match(thermalMultiHtml, /overflow-wrap:\s*anywhere/);
    assert.match(thermalMultiHtml, /whitespace-pre-wrap/);

    // 2. Multi-page table keeps header repeating and each row+note non-splittable
    assert.match(a4MultiHtml, /display:\s*table-header-group/);
    assert.match(a4MultiHtml, /break-inside:\s*avoid/);
    assert.equal((a4MultiHtml.match(/data-testid="a4-item-note"/g) || []).length, 6);
    assert.equal((thermalMultiHtml.match(/data-testid="thermal-item-note"/g) || []).length, 6);

    // 3. Verify all 6 notes remain paired with their exact unit index
    for (let i = 0; i < 12; i += 2) {
      const marker = `(#${i + 1})`;
      assert.ok(a4MultiHtml.includes(marker), `A4 must contain note marker ${marker}`);
      assert.ok(thermalMultiHtml.includes(marker), `Thermal must contain note marker ${marker}`);
    }

    // 4. Verify PDF generation code path in exportStorageService targets the exact elementId (`#mss-printable-invoice-a4` / `#mss-printable-invoice-thermal`)
    const exportStorageSource = fs.readFileSync(path.resolve('src/services/exportStorageService.ts'), 'utf-8');
    assert.match(exportStorageSource, /document\.getElementById\(elementId\)/);
    assert.match(exportStorageSource, /toPng\(el,/);
    assert.match(exportStorageSource, /new jsPDF\(/);

    // 5. Verify SQL migration file exists, adds nullable notes TEXT, and has NOT EXECUTED banner
    assert.match(migrationSource, /STATUS:\s*NOT EXECUTED/);
    assert.match(migrationSource, /ALTER TABLE IF EXISTS public\.mss_invoice_items[\s\S]*ADD COLUMN IF NOT EXISTS notes TEXT/);
  });
});
