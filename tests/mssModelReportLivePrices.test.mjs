import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildModelReportData,
  loadModelReportPreferences,
  loadModelReportWholesaleDiscount,
  saveModelReportPreferences,
  getDefaultColumnSettings,
  MODEL_REPORT_PREFERENCES_STORAGE_KEY,
} from '../src/services/mssModelReportService.ts';

function createMockStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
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
    dump() {
      return Object.fromEntries(store.entries());
    },
  };
}

test('MSS Model Reports — Live Prices & Preference-Only Persistence (Isolated)', async (t) => {
  await t.test('1. Changing model default_cost_price updates report cost_price when no device purchase_cost overrides', () => {
    const model = { id: 'm1', brand: 'Dell', model_name: 'Latitude 5420', default_cost_price: 10000, default_list_price: 15000 };
    const devices = [{ id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 1, stock_location: 'Main' }];

    const r1 = buildModelReportData({ models: [model], devices, invoices: [] });
    assert.equal(r1.rows[0].cost_price, 10000);

    const updatedModel = { ...model, default_cost_price: 11500 };
    const r2 = buildModelReportData({ models: [updatedModel], devices, invoices: [] });
    assert.equal(r2.rows[0].cost_price, 11500);
  });

  await t.test('2. Changing model default_list_price updates report selling_price', () => {
    const model = { id: 'm1', brand: 'HP', model_name: 'EliteBook 840', default_cost_price: 9000, default_list_price: 14000 };
    const devices = [{ id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 2, stock_location: 'Main' }];

    const r1 = buildModelReportData({ models: [model], devices, invoices: [] });
    assert.equal(r1.rows[0].selling_price, 14000);

    const updatedModel = { ...model, default_list_price: 16200 };
    const r2 = buildModelReportData({ models: [updatedModel], devices, invoices: [] });
    assert.equal(r2.rows[0].selling_price, 16200);
  });

  await t.test('3. Individual device purchase_cost and list_price follow existing pricing rules', () => {
    const model = { id: 'm1', brand: 'Lenovo', model_name: 'ThinkPad T14', default_cost_price: 0, default_list_price: 0 };
    const devices = [
      { id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 1, purchase_cost: 9500, list_price: 13500, stock_location: 'Main' },
      { id: 'd2', model_id: 'm1', status: 'AVAILABLE', quantity: 1, purchase_cost: 10500, list_price: 14500, stock_location: 'Main' },
    ];

    const r1 = buildModelReportData({ models: [model], devices, invoices: [] });
    assert.equal(r1.rows[0].cost_price, 10000); // weighted average (9500 + 10500) / 2
    assert.equal(r1.rows[0].selling_price, 14500); // max available list_price when model default_list_price is 0
  });

  await t.test('4. Preferences persist only UI configuration and never store business data or touch unrelated keys', () => {
    const storage = createMockStorage({ unrelated_app_key: 'keep-me' });
    const cols = getDefaultColumnSettings();
    cols.cost_price = { visible: false, dataMode: 'data' };
    cols.price = { visible: true, dataMode: 'data' };

    saveModelReportPreferences(cols, storage, 500, false);

    const raw = storage.getItem(MODEL_REPORT_PREFERENCES_STORAGE_KEY);
    assert.ok(raw, 'Preferences key should be saved');
    const parsed = JSON.parse(raw);

    assert.equal(parsed.version, 1);
    assert.equal(parsed.wholesaleDiscount, 500);
    assert.equal(parsed.showNotes, false);
    assert.equal('rows' in parsed, false);
    assert.equal('models' in parsed, false);
    assert.equal('devices' in parsed, false);
    assert.equal('cost_price' in parsed, false);
    assert.equal(storage.getItem('unrelated_app_key'), 'keep-me');

    const reloadedCols = loadModelReportPreferences(storage);
    assert.deepEqual(reloadedCols.cost_price, { visible: false, dataMode: 'data' });
    assert.deepEqual(reloadedCols.price, { visible: true, dataMode: 'data' });
    assert.equal(loadModelReportWholesaleDiscount(storage), 500);
  });
});
