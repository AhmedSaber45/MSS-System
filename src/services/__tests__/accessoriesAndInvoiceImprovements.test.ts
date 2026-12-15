import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getShortageReportProducts,
  getShortageFilterLabel,
  isShortageFilter,
} from '../../lib/shortageReport.ts';
import {
  getPresetDateRange,
  clampCustomDateRange,
  formatLocalDateYYYYMMDD,
} from '../../lib/salesDateFilters.ts';
import {
  formatEgyptDate,
  formatEgyptTime12Hour,
  buildInvoiceFilename,
} from '../../lib/invoiceDateTime.ts';
import {
  computeModelReportTotals,
  filterAndSelectModelReportRows,
  computeDeductionSummary,
} from '../mssModelReportService.ts';
import type { ModelReportRow } from '../../types/mssReports.ts';
import type { Product } from '../../types/product.ts';

const makeProduct = (overrides: Partial<Product>): Product => ({
  id: 'p1',
  name: 'منتج تجريبي',
  code: 'ACC-001',
  barcode: null,
  category: 'كابلات',
  cost: 50,
  price: 100,
  stock: 2,
  low_stock_threshold: 5,
  exclude_from_shortage: false,
  description: null,
  created_at: '2026-12-15T10:00:00.000Z',
  updated_at: '2026-12-15T10:00:00.000Z',
  ...overrides,
});

test('Shortage report filters and exclusion', () => {
  const products: Product[] = [
    makeProduct({ id: '1', name: 'شاحن', stock: 0, low_stock_threshold: 5, exclude_from_shortage: false }),
    makeProduct({ id: '2', name: 'كابل', stock: 3, low_stock_threshold: 5, exclude_from_shortage: false }),
    makeProduct({ id: '3', name: 'سماعة متوفرة', stock: 10, low_stock_threshold: 5, exclude_from_shortage: false }),
    makeProduct({ id: '4', name: 'جراب مستبعد', stock: 0, low_stock_threshold: 5, exclude_from_shortage: true }),
    makeProduct({ id: '5', name: 'حامل مستبعد', stock: 2, low_stock_threshold: 5, exclude_from_shortage: true }),
  ];

  assert.equal(isShortageFilter('low_and_out'), true);
  assert.equal(isShortageFilter('low_stock'), true);
  assert.equal(isShortageFilter('out_of_stock'), true);
  assert.equal(isShortageFilter('all'), false);

  assert.equal(getShortageFilterLabel('low_and_out'), 'كافة النواقص');
  assert.equal(getShortageFilterLabel('low_stock'), 'المخزون المنخفض');
  assert.equal(getShortageFilterLabel('out_of_stock'), 'المنعدم تماماً');

  const allShortages = getShortageReportProducts(products, 'low_and_out');
  assert.deepEqual(allShortages.map(p => p.id), ['1', '2']);

  const lowOnly = getShortageReportProducts(products, 'low_stock');
  assert.deepEqual(lowOnly.map(p => p.id), ['2']);

  const outOnly = getShortageReportProducts(products, 'out_of_stock');
  assert.deepEqual(outOnly.map(p => p.id), ['1']);
});

test('Sales date presets (Egyptian Saturday week start) and future date clamping', () => {
  // Tuesday, Dec 15, 2026
  const tuesday = new Date(2026, 11, 15, 16, 0, 0);
  assert.equal(formatLocalDateYYYYMMDD(tuesday), '2026-12-15');

  assert.deepEqual(getPresetDateRange('today', tuesday), {
    startDate: '2026-12-15',
    endDate: '2026-12-15',
  });

  assert.deepEqual(getPresetDateRange('yesterday', tuesday), {
    startDate: '2026-12-14',
    endDate: '2026-12-14',
  });

  // Saturday Dec 12, 2026 -> Tuesday Dec 15, 2026
  assert.deepEqual(getPresetDateRange('this_week', tuesday), {
    startDate: '2026-12-12',
    endDate: '2026-12-15',
  });

  assert.deepEqual(getPresetDateRange('this_month', tuesday), {
    startDate: '2026-12-01',
    endDate: '2026-12-15',
  });

  // Year boundary: Jan 1, 2027 -> yesterday is Dec 31, 2026
  const jan1 = new Date(2027, 0, 1, 0, 5, 0);
  assert.deepEqual(getPresetDateRange('yesterday', jan1), {
    startDate: '2026-12-31',
    endDate: '2026-12-31',
  });

  // Future date clamping
  assert.deepEqual(clampCustomDateRange('2026-12-20', '2026-12-25', '2026-12-15'), {
    startDate: '2026-12-15',
    endDate: '2026-12-15',
  });

  // Start date after end date clamping
  assert.deepEqual(clampCustomDateRange('2026-12-12', '2026-12-10', '2026-12-15'), {
    startDate: '2026-12-10',
    endDate: '2026-12-10',
  });
});

test('Invoice dynamic year and 12-hour Egyptian Cairo time formatting', () => {
  // Historical 2026 date stays 2026
  assert.equal(formatEgyptDate('2026-12-15'), '15/12/2026');
  // New 2027 date shows 2027
  assert.equal(formatEgyptDate('2027-01-05'), '05/01/2027');

  // 16:35 Cairo (UTC+2 in Dec) = 14:35 UTC -> 02:35 م; 14:35 Cairo = 12:35 UTC
  assert.equal(formatEgyptTime12Hour('2026-12-15T14:35:00.000Z'), '04:35 م');
  assert.equal(formatEgyptTime12Hour('2026-12-15T07:15:00.000Z'), '09:15 ص');

  // Midnight & Noon in Cairo (UTC+2 in Dec)
  assert.equal(formatEgyptTime12Hour('2026-12-14T22:00:00.000Z'), '12:00 ص');
  assert.equal(formatEgyptTime12Hour('2026-12-15T10:00:00.000Z'), '12:00 م');

  // Missing or bare-date timestamp never fabricates time
  assert.equal(formatEgyptTime12Hour(null), null);
  assert.equal(formatEgyptTime12Hour(undefined), null);
  assert.equal(formatEgyptTime12Hour('2026-12-15'), null);
});

test('Dynamic invoice filenames use actual issue date year (2026 vs 2027)', () => {
  assert.equal(
    buildInvoiceFilename('فاتورة_مبيعات', 'INV-001', '2026-12-15', 'pdf'),
    'فاتورة_مبيعات_INV-001_2026-12-15.pdf'
  );
  assert.equal(
    buildInvoiceFilename('فاتورة_مبيعات', 'INV-002', '2027-01-05', 'pdf'),
    'فاتورة_مبيعات_INV-002_2027-01-05.pdf'
  );
});

test('MSS Model Report totals, available-only filter, row selection, and deduction', () => {
  const rows: ModelReportRow[] = [
    {
      model_id: 'm1',
      brand: 'Dell',
      model_name: 'Latitude 5420',
      display_name: 'Dell Latitude 5420',
      total_quantity: 5,
      available_quantity: 3,
      sold_quantity: 2,
      cost_price: 900,
      selling_price: 1100,
      total_revenue: 2200,
    },
    {
      model_id: 'm2',
      brand: 'HP',
      model_name: 'EliteBook 840',
      display_name: 'HP EliteBook 840',
      total_quantity: 3,
      available_quantity: 3,
      sold_quantity: 0,
      cost_price: 900,
      selling_price: 1100,
      total_revenue: 0,
    },
    {
      model_id: 'm3',
      brand: 'Lenovo',
      model_name: 'ThinkPad T14',
      display_name: 'Lenovo ThinkPad T14',
      total_quantity: 2,
      available_quantity: 0,
      sold_quantity: 2,
      cost_price: 900,
      selling_price: 1100,
      total_revenue: 2200,
    },
  ];

  // Available-only filter hides m3 (0 available)
  const availableRows = filterAndSelectModelReportRows(rows, {
    availableOnly: true,
    excludedIds: new Set(),
  });
  assert.deepEqual(availableRows.map(r => r.model_id), ['m1', 'm2']);

  // Row selection excludes m2
  const selectedRows = filterAndSelectModelReportRows(rows, {
    availableOnly: true,
    excludedIds: new Set(['m2']),
  });
  assert.deepEqual(selectedRows.map(r => r.model_id), ['m1']);

  // Totals = SUM(available_quantity * unit_price) with wholesaleDiscount = 100
  const totals = computeModelReportTotals(availableRows, 100);
  assert.equal(totals.available_quantity, 6);
  assert.equal(totals.available_cost_total, 5400);
  assert.equal(totals.available_wholesale_total, 6000);
  assert.equal(totals.available_retail_total, 6600);

  // Additional deduction
  const validDed = computeDeductionSummary(10000, 500);
  assert.equal(validDed.isValid, true);
  assert.equal(validDed.grandTotalBefore, 10000);
  assert.equal(validDed.grandTotalAfter, 9500);

  const negDed = computeDeductionSummary(10000, -50);
  assert.equal(negDed.isValid, false);

  const overDed = computeDeductionSummary(10000, 15000);
  assert.equal(overDed.isValid, false);
});
