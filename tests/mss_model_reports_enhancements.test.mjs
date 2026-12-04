import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildModelReportData,
  getModelReportColumns,
  getDefaultColumnSettings,
  loadModelReportPreferences,
  saveModelReportPreferences,
  MODEL_REPORT_PREFERENCES_STORAGE_KEY,
  formatCellDisplayValue,
  formatSummaryCellValue,
  buildModelReportPrintHtml,
  renderModelReportPageToCanvas,
} from '../src/services/mssModelReportService.ts';

describe('AS System — Advanced Device Model Reports Enhancements (Isolated)', () => {
  it('1. Identical models always display core specs (CPU, RAM without GB, Storage) when available', () => {
    const data = buildModelReportData({
      models: [
        { id: 'm1', brand: 'Dell', model_name: 'Latitude 5420', processor: 'Core i5 11th Gen', ram: '16GB', storage: '512GB SSD', gpu: 'Intel Iris Xe', screen_size: '14.1' },
      ],
      devices: [
        { id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 3, purchase_cost: 10000, list_price: 13000, stock_location: 'Main' },
      ],
      invoices: [],
    });
    assert.equal(data.rows.length, 1);
    assert.equal(data.rows[0].display_name, 'Dell Latitude 5420 (Core i5, 11th, 16, 512 SSD, Intel Iris Xe, 14.1)');
    assert.equal(data.rows[0].display_spec_parts.every(p => p.isDiff === false), true);
  });

  it('2. Identical base models with different CPU classes display only differing CPU class', () => {
    const data = buildModelReportData({
      models: [
        { id: 'm1', brand: 'HP', model_name: '840 G8', processor: 'Core i5 11th Gen', gpu: 'Intel Iris Xe', screen_size: '14.1' },
        { id: 'm2', brand: 'HP', model_name: '840 G8', processor: 'Core i3 11th Gen', gpu: 'Intel Iris Xe', screen_size: '14.1' },
      ],
      devices: [
        { id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 2, purchase_cost: 10000, list_price: 13000, stock_location: 'Main' },
        { id: 'd2', model_id: 'm2', status: 'AVAILABLE', quantity: 2, purchase_cost: 8500, list_price: 11000, stock_location: 'Main' },
      ],
      invoices: [],
    });
    assert.equal(data.rows.length, 2);
    const names = data.rows.map(r => r.display_name).sort();
    assert.deepEqual(names, ['HP 840 G8 (Core i3, 11th, Intel Iris Xe, 14.1)', 'HP 840 G8 (Core i5, 11th, Intel Iris Xe, 14.1)']);
  });

  it('3. Identical base models with different screen sizes display only differing screen size', () => {
    const data = buildModelReportData({
      models: [
        { id: 'm1', brand: 'Dell', model_name: 'Latitude 5420', processor: 'Core i5 11th Gen', gpu: 'Intel Iris Xe', screen_size: '14.1' },
        { id: 'm2', brand: 'Dell', model_name: 'Latitude 5420', processor: 'Core i5 11th Gen', gpu: 'Intel Iris Xe', screen_size: '15.6 inch' },
      ],
      devices: [
        { id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 1, purchase_cost: 9000, list_price: 12000, stock_location: 'Main' },
        { id: 'd2', model_id: 'm2', status: 'AVAILABLE', quantity: 1, purchase_cost: 9500, list_price: 12500, stock_location: 'Main' },
      ],
      invoices: [],
    });
    const names = data.rows.map(r => r.display_name).sort();
    assert.deepEqual(names, ['Dell Latitude 5420 (Core i5, 11th, Intel Iris Xe, 14.1)', 'Dell Latitude 5420 (Core i5, 11th, Intel Iris Xe, 15.6 inch)']);
    const row14 = data.rows.find(r => r.display_name.includes('14.1'));
    assert.equal(row14.display_spec_parts.find(p => p.text === 'Core i5').isDiff, false);
    assert.equal(row14.display_spec_parts.find(p => p.text === '14.1').isDiff, true);
  });

  it('4. Multiple differing specs are displayed without repeating identical specs', () => {
    const data = buildModelReportData({
      models: [
        { id: 'm1', brand: 'Lenovo', model_name: 'ThinkPad T14', processor: 'Core i5 11th Gen', gpu: 'NVIDIA MX450', screen_size: '14.1' },
        { id: 'm2', brand: 'Lenovo', model_name: 'ThinkPad T14', processor: 'Core i7 11th Gen', gpu: 'Intel Iris Xe', screen_size: '14.1' },
      ],
      devices: [
        { id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 1, purchase_cost: 11000, list_price: 14000, stock_location: 'Main' },
        { id: 'd2', model_id: 'm2', status: 'AVAILABLE', quantity: 1, purchase_cost: 12500, list_price: 16000, stock_location: 'Main' },
      ],
      invoices: [],
    });
    const names = data.rows.map(r => r.display_name).sort();
    assert.deepEqual(names, [
      'Lenovo ThinkPad T14 (Core i5, 11th, NVIDIA MX450, 14.1)',
      'Lenovo ThinkPad T14 (Core i7, 11th, Intel Iris Xe, 14.1)',
    ]);
  });

  it('5. Touch/Pen notes distinguish variants within the same model_id', () => {
    const data = buildModelReportData({
      models: [
        { id: 'm1', brand: 'Lenovo', model_name: 'X1 Carbon', processor: 'Core i7 11th Gen' },
      ],
      devices: [
        { id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 2, purchase_cost: 15000, list_price: 19000, notes: 'Touch', stock_location: 'Main' },
        { id: 'd2', model_id: 'm1', status: 'AVAILABLE', quantity: 3, purchase_cost: 14000, list_price: 18000, notes: '', stock_location: 'Main' },
      ],
      invoices: [],
    });
    assert.equal(data.rows.length, 2);
    const names = data.rows.map(r => r.display_name).sort();
    assert.deepEqual(names, ['Lenovo X1 Carbon (Core i7, 11th)', 'Lenovo X1 Carbon (Core i7, 11th, Touch)']);
  });

  it('6. Different base models are never merged', () => {
    const data = buildModelReportData({
      models: [
        { id: 'm1', brand: 'HP', model_name: '840 G8', processor: 'Core i5' },
        { id: 'm2', brand: 'HP', model_name: '840 G7', processor: 'Core i5' },
      ],
      devices: [
        { id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 1, purchase_cost: 10000, list_price: 13000, stock_location: 'Main' },
        { id: 'd2', model_id: 'm2', status: 'AVAILABLE', quantity: 1, purchase_cost: 9000, list_price: 12000, stock_location: 'Main' },
      ],
      invoices: [],
    });
    assert.equal(data.rows.length, 2);
  });

  it('7 & 8. Cost price uses weighted average and is independent of selling price & historical revenue', () => {
    const data = buildModelReportData({
      models: [
        { id: 'm1', brand: 'HP', model_name: '840 G8', default_list_price: 15000, default_cost_price: 9000 },
      ],
      devices: [
        { id: 'd1', model_id: 'm1', status: 'AVAILABLE', quantity: 2, purchase_cost: 10000, list_price: 15000, stock_location: 'Main' },
        { id: 'd2', model_id: 'm1', status: 'AVAILABLE', quantity: 2, purchase_cost: 12000, list_price: 15000, stock_location: 'Main' },
      ],
      invoices: [
        { id: 'inv1', model_id: 'm1', actual_sale_price: 14200, items_count: 1, source_branch: 'Main', is_returned: false },
      ],
    });
    assert.equal(data.rows[0].cost_price, 11000);
    assert.equal(data.rows[0].selling_price, 15000);
    assert.equal(data.rows[0].total_revenue, 14200);
  });

  it('9, 10, 11, 12 & 13. Independent visibility, blank-data controls, width recalculation, and summary row', () => {
    const settings = getDefaultColumnSettings();
    settings.sold.visible = false;
    settings.available.dataMode = 'data';
    settings.quantity.dataMode = 'blank';
    settings.price.dataMode = 'blank';
    settings.cost_price.dataMode = 'data';
    settings.total.dataMode = 'blank';

    const cols = getModelReportColumns({ columns: settings });
    assert.equal(cols.some(c => c.key === 'sold'), false);
    assert.equal(cols.some(c => c.key === 'cost_price'), true);
    const totalWidth = cols.reduce((s, c) => s + c.widthPercent, 0);
    assert.ok(Math.abs(totalWidth - 100) < 0.2, `Expected ~100% width, got ${totalWidth}`);

    const sampleRow = {
      model_id: 'm1',
      brand: 'HP',
      model_name: '840 G8',
      display_name: 'HP 840 G8',
      total_quantity: 5,
      available_quantity: 4,
      sold_quantity: 1,
      selling_price: 15000,
      cost_price: 11000,
      total_revenue: 14000,
    };

    assert.equal(formatCellDisplayValue(sampleRow, 'model', settings), 'HP 840 G8');
    assert.equal(formatCellDisplayValue(sampleRow, 'quantity', settings), '');
    assert.equal(formatCellDisplayValue(sampleRow, 'price', settings), '');
    assert.equal(formatCellDisplayValue(sampleRow, 'total', settings), '');
    assert.ok(formatCellDisplayValue(sampleRow, 'cost_price', settings).includes('11'));

    const totals = { total_quantity: 5, available_quantity: 4, sold_quantity: 1, total_revenue: 14000 };
    assert.equal(formatSummaryCellValue(totals, 'quantity', settings), '');
    assert.equal(formatSummaryCellValue(totals, 'total', settings), '');
    assert.equal(formatSummaryCellValue(totals, 'available', settings), '4');

    const html = buildModelReportPrintHtml({
      pages: [[sampleRow]],
      columns: cols,
      totals,
      columnSettings: settings,
    });
    assert.ok(html.includes('سعر التكلفة'));
    assert.equal(html.includes('تم البيع'), false);
  });

  it('17. Notes column is narrowed to prioritize Model and can be hidden completely', () => {
    const cols = getModelReportColumns({ columns: getDefaultColumnSettings(), showNotes: true });
    const notesCol = cols.find(c => c.key === 'notes');
    assert.ok(notesCol && notesCol.widthPercent >= 8 && notesCol.widthPercent <= 14, `Expected narrowed notes width 8-14%, got ${notesCol?.widthPercent}`);

    const noNotesCols = getModelReportColumns({ columns: getDefaultColumnSettings(), showNotes: false });
    assert.equal(noNotesCols.some(c => c.key === 'notes'), false);
    const modelColWithNotes = cols.find(c => c.key === 'model');
    const modelColWithoutNotes = noNotesCols.find(c => c.key === 'model');
    assert.ok(modelColWithoutNotes.widthPercent > modelColWithNotes.widthPercent);
  });

  it('20. Wholesale price calculation, validation, and non-negative guard', () => {
    const settings = getDefaultColumnSettings();
    settings.wholesale_price.dataMode = 'data';
    const row = {
      model_id: 'm1',
      brand: 'Dell',
      model_name: '5420',
      display_name: 'Dell 5420',
      total_quantity: 2,
      available_quantity: 2,
      sold_quantity: 0,
      selling_price: 12500,
      cost_price: 10000,
      total_revenue: 0,
    };
    assert.ok(formatCellDisplayValue(row, 'wholesale_price', settings, 500).includes('12,000'));
    assert.equal(formatCellDisplayValue(row, 'wholesale_price', settings, 15000), '');
    assert.equal(formatCellDisplayValue(row, 'wholesale_price', settings, -100), '');
  });

  it('18. Default configuration is blank-by-default for all 6 numeric columns', () => {
    const defaults = getDefaultColumnSettings();
    for (const key of ['quantity', 'available', 'sold', 'price', 'cost_price', 'total']) {
      assert.equal(defaults[key].visible, true);
      assert.equal(defaults[key].dataMode, 'blank');
    }
  });

  it('19. localStorage preferences persist, restore, handle corruption, and preserve partial schemas', () => {
    const store = new Map();
    const mockStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, v),
    };

    // Save custom preferences
    const custom = getDefaultColumnSettings();
    custom.quantity = { visible: false, dataMode: 'data' };
    custom.cost_price = { visible: true, dataMode: 'data' };
    saveModelReportPreferences(custom, mockStorage);

    const restored = loadModelReportPreferences(mockStorage);
    assert.deepEqual(restored.quantity, { visible: false, dataMode: 'data' });
    assert.deepEqual(restored.cost_price, { visible: true, dataMode: 'data' });
    assert.deepEqual(restored.price, { visible: true, dataMode: 'blank' });

    // Corrupted JSON falls back safely to defaults
    mockStorage.setItem(MODEL_REPORT_PREFERENCES_STORAGE_KEY, '{corrupted-json');
    const fallback = loadModelReportPreferences(mockStorage);
    assert.deepEqual(fallback, getDefaultColumnSettings());

    // Partial/older schema preserves valid fields and fills missing ones with defaults
    mockStorage.setItem(
      MODEL_REPORT_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        columns: {
          available: { visible: true, dataMode: 'data' },
        },
      })
    );
    const merged = loadModelReportPreferences(mockStorage);
    assert.deepEqual(merged.available, { visible: true, dataMode: 'data' });
    assert.deepEqual(merged.cost_price, { visible: true, dataMode: 'blank' });
  });

  it('21. Exact reproduction: blank columns stay blank, hidden columns are absent, and 500 EGP wholesale discount applies', () => {
    const columnSettings = {
      quantity: { visible: true, dataMode: 'data' },
      available: { visible: true, dataMode: 'blank' },
      sold: { visible: true, dataMode: 'blank' },
      cost_price: { visible: true, dataMode: 'blank' },
      price: { visible: true, dataMode: 'blank' },
      wholesale_price: { visible: true, dataMode: 'blank' },
      total: { visible: true, dataMode: 'blank' },
    };

    const cols = getModelReportColumns({ columns: columnSettings, showNotes: true });
    const row = {
      group_key: 'g1',
      model_id: 'm1',
      base_model: 'DELL 5410',
      display_name: 'DELL 5410 (Core i5, 11th, 16, 256 SSD, Intel, 14.1)',
      total_quantity: 5,
      available_quantity: 3,
      sold_quantity: 2,
      cost_price: 9750,
      selling_price: 12500,
      total_revenue: 25000,
    };

    for (const key of ['available', 'sold', 'cost_price', 'price', 'wholesale_price', 'total']) {
      assert.equal(formatCellDisplayValue(row, key, columnSettings, 500), '');
    }
    assert.equal(formatCellDisplayValue(row, 'quantity', columnSettings, 500), '5');

    const drawnTexts = [];
    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textBaseline: '',
      textAlign: '',
      fillRect() {},
      strokeRect() {},
      save() {},
      restore() {},
      setLineDash() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      fillText(text) {
        drawnTexts.push(String(text));
      },
    };
    const mockCanvas = { width: 0, height: 0, getContext: () => mockCtx };

    renderModelReportPageToCanvas([row], cols, mockCanvas, columnSettings, 500);
    assert.ok(drawnTexts.includes('5'));
    assert.ok(drawnTexts.includes(row.display_name));
    assert.ok(!drawnTexts.some(t => t.includes('EGP') || t === '3' || t === '2'));

    const hiddenSettings = {
      ...columnSettings,
      cost_price: { visible: false, dataMode: 'data' },
      sold: { visible: false, dataMode: 'data' },
      wholesale_price: { visible: true, dataMode: 'data' },
    };
    const hiddenCols = getModelReportColumns({ columns: hiddenSettings, showNotes: true });
    assert.ok(!hiddenCols.some(c => c.key === 'cost_price' || c.key === 'sold'));

    const drawnTexts2 = [];
    mockCtx.fillText = text => drawnTexts2.push(String(text));
    renderModelReportPageToCanvas([row], hiddenCols, mockCanvas, hiddenSettings, 500);
    assert.ok(!drawnTexts2.includes('سعر التكلفة'));
    assert.ok(!drawnTexts2.includes('تم البيع'));
    assert.ok(drawnTexts2.some(t => t.includes('12,000')));
  });
});
