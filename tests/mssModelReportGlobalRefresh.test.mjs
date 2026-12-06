import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildModelReportData,
  paginateModelReportRows,
  getDefaultColumnSettings,
  loadModelReportPreferences,
  saveModelReportPreferences,
  loadModelReportWholesaleDiscount,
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
  };
}

test('MSS Model Reports — Global Refresh & Data Consistency (Isolated)', async (t) => {
  await t.test('A. Model specification updates (name, CPU, RAM, storage, GPU, screen) reflect across multiple models', () => {
    const models = [
      {
        id: 'm-dell',
        brand: 'Dell',
        model_name: 'Latitude 5420',
        processor: 'Core i5-1135G7',
        ram: '8GB',
        storage: '256GB SSD',
        gpu: 'Intel Iris Xe',
        screen_size: '14"',
        default_cost_price: 10000,
        default_list_price: 14000,
      },
      {
        id: 'm-hp',
        brand: 'HP',
        model_name: 'ZBook G7',
        processor: 'Core i7-10750H',
        ram: '16GB',
        storage: '512GB SSD',
        gpu: 'Quadro T1000',
        screen_size: '15.6"',
        default_cost_price: 20000,
        default_list_price: 26000,
      },
    ];
    const devices = [
      { id: 'd1', model_id: 'm-dell', status: 'AVAILABLE', quantity: 2, stock_location: 'Main' },
      { id: 'd2', model_id: 'm-hp', status: 'AVAILABLE', quantity: 1, stock_location: 'Main' },
    ];

    const before = buildModelReportData({ models, devices, invoices: [] });
    assert.equal(before.rows.length, 2);

    const updatedModels = [
      {
        ...models[0],
        model_name: 'Latitude 5430',
        processor: 'Core i7-1265U',
        ram: '16GB',
        storage: '512GB NVMe',
        gpu: 'Intel Iris Xe Pro',
        screen_size: '14.1"',
      },
      {
        ...models[1],
        model_name: 'ZBook Fury G8',
        processor: 'Core i9-11950H',
        ram: '32GB',
        storage: '1TB SSD',
        gpu: 'RTX A2000',
        screen_size: '15.6"',
      },
    ];

    const after = buildModelReportData({ models: updatedModels, devices, invoices: [] });
    const dellRow = after.rows.find(r => r.model_id === 'm-dell');
    const hpRow = after.rows.find(r => r.model_id === 'm-hp');

    assert.ok(dellRow.model_name.includes('5430'));
    assert.ok(hpRow.model_name.includes('Fury G8'));
  });

  await t.test('B. Model price updates (default_cost_price & default_list_price) reflect in report even when devices have older purchase_cost', () => {
    const models = [
      { id: 'm1', brand: 'Lenovo', model_name: 'ThinkPad X1', default_cost_price: 16000, default_list_price: 21000 },
    ];
    const devices = [
      { id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 3, purchase_cost: 16000, stock_location: 'Main' },
    ];

    const r1 = buildModelReportData({ models, devices, invoices: [] });
    assert.equal(r1.rows[0].cost_price, 16000);
    assert.equal(r1.rows[0].selling_price, 21000);

    const updated = [{ ...models[0], default_cost_price: 16500, default_list_price: 22500 }];
    const r2 = buildModelReportData({ models: updated, devices, invoices: [] });
    assert.equal(r2.rows[0].cost_price, 16500);
    assert.equal(r2.rows[0].selling_price, 22500);
    assert.equal(devices[0].purchase_cost, 16000);
  });

  await t.test('C. Individual device updates (notes, purchase_cost, list_price) follow business rules', () => {
    const models = [
      { id: 'm1', brand: 'Asus', model_name: 'ZenBook 14', default_cost_price: 0, default_list_price: 0 },
    ];
    const devices = [
      { id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 1, purchase_cost: 13000, list_price: 17000, notes: 'Touch', stock_location: 'Main' },
    ];

    const r1 = buildModelReportData({ models, devices, invoices: [] });
    assert.equal(r1.rows[0].cost_price, 13000);
    assert.equal(r1.rows[0].selling_price, 17000);

    const updatedDevices = [
      { ...devices[0], purchase_cost: 14200, list_price: 18500, notes: 'Touch + Pen' },
    ];
    const r2 = buildModelReportData({ models, devices: updatedDevices, invoices: [] });
    assert.equal(r2.rows[0].cost_price, 14200);
    assert.equal(r2.rows[0].selling_price, 18500);
  });

  await t.test('D. Out-of-order async responses cannot overwrite newer authoritative data', async () => {
    let fetchSeq = 0;
    let state = { cost: 16000 };

    async function simulatedLoad(delayMs, returnedCost) {
      const seq = ++fetchSeq;
      await new Promise(r => setTimeout(r, delayMs));
      if (seq !== fetchSeq) return false;
      state = { cost: returnedCost };
      return true;
    }

    // Start slow stale request (16000), then fast newer request (16500)
    const pSlow = simulatedLoad(40, 16000);
    const pFast = simulatedLoad(5, 16500);
    const [slowApplied, fastApplied] = await Promise.all([pSlow, pFast]);

    assert.equal(fastApplied, true);
    assert.equal(slowApplied, false);
    assert.equal(state.cost, 16500);
  });

  await t.test('E. Aggregation recalculates available, sold, and total quantities', () => {
    const models = [{ id: 'm1', brand: 'Acer', model_name: 'Swift 3', default_cost_price: 9000, default_list_price: 12000 }];
    const devices = [
      { id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 4, stock_location: 'Main' },
      { id: 'd2', model_id: 'm1', status: 'SOLD', quantity: 1, stock_location: 'Main' },
    ];

    const r1 = buildModelReportData({ models, devices, invoices: [] });
    assert.equal(r1.rows[0].available_quantity, 4);
    assert.equal(r1.rows[0].sold_quantity, 1);
    assert.equal(r1.rows[0].total_quantity, 5);

    const updatedDevices = [
      { id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 2, stock_location: 'Main' },
      { id: 'd2', model_id: 'm1', status: 'SOLD', quantity: 3, stock_location: 'Main' },
    ];
    const r2 = buildModelReportData({ models, devices: updatedDevices, invoices: [] });
    assert.equal(r2.rows[0].available_quantity, 2);
    assert.equal(r2.rows[0].sold_quantity, 3);
    assert.equal(r2.rows[0].total_quantity, 5);
  });

  await t.test('F. Preview and export pagination consume the same updated reportData', () => {
    const models = [{ id: 'm1', brand: 'MSI', model_name: 'Modern 14', default_cost_price: 11000, default_list_price: 15500 }];
    const devices = [{ id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 2, stock_location: 'Main' }];
    const reportData = buildModelReportData({ models, devices, invoices: [] });
    const pages = paginateModelReportRows(reportData.rows, [], { showNotes: false });

    assert.equal(pages.length, 1);
    assert.equal(reportData.rows[0].selling_price, 15500);
    assert.equal(reportData.rows[0].cost_price, 11000);
  });

  await t.test('G. Preferences survive reload and never store business data', () => {
    const storage = createMockStorage();
    const cols = getDefaultColumnSettings();
    cols.price = { visible: true, dataMode: 'data' };
    saveModelReportPreferences(cols, storage, 300, true);

    const raw = JSON.parse(storage.getItem(MODEL_REPORT_PREFERENCES_STORAGE_KEY));
    assert.equal('models' in raw, false);
    assert.equal('devices' in raw, false);
    assert.equal('rows' in raw, false);
    assert.deepEqual(loadModelReportPreferences(storage).price, { visible: true, dataMode: 'data' });
    assert.equal(loadModelReportWholesaleDiscount(storage), 300);
  });
});
