import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateInvoiceCostSummary, calculateTwoLevelCostWarnings } from '../src/lib/accounting.ts';
import { formatInvoiceDateTime, buildSalesHistoryRecords } from '../src/services/salesService.ts';

test('calculateInvoiceCostSummary triggers warning only when finalTotal < totalCost', () => {
  const items = [
    { quantity: 2, costPrice: 100 },
    { quantity: 1, costPrice: 50 },
  ]; // totalCost = 250

  // Below cost
  const below = calculateInvoiceCostSummary(items, 240);
  assert.equal(below.totalCost, 250);
  assert.equal(below.isBelowCost, true);
  assert.equal(below.lossAmount, 10);

  // Equal to cost
  const equal = calculateInvoiceCostSummary(items, 250);
  assert.equal(equal.isBelowCost, false);
  assert.equal(equal.lossAmount, 0);

  // Above cost
  const above = calculateInvoiceCostSummary(items, 300);
  assert.equal(above.isBelowCost, false);
  assert.equal(above.lossAmount, 0);

  // Quantity change recalculates
  const updated = calculateInvoiceCostSummary([{ quantity: 3, costPrice: 100 }], 290);
  assert.equal(updated.totalCost, 300);
  assert.equal(updated.isBelowCost, true);
});

test('formatInvoiceDateTime formats date and time in the same string', () => {
  const formatted = formatInvoiceDateTime('2026-12-13T14:35:00', '2026-12-13');
  assert.equal(formatted.dateStr, '13/12/2026');
  assert.equal(formatted.timeStr, '02:35 PM');
  assert.equal(formatted.isoDate, '2026-12-13');
  assert.equal(formatted.combined, '13/12/2026 — 02:35 PM');
});

test('buildSalesHistoryRecords expands pieces, preserves historical prices, and filters by date range', () => {
  const invoices = [
    {
      id: 'inv-1',
      invoice_number: 'INV-001',
      invoice_date: '2026-12-10',
      subtotal: 300,
      discount: 0,
      total_amount: 300,
      payment_method: 'نقدي',
      notes: 'ملاحظة اختبارية\nسطر ثاني',
      status: 'COMPLETED',
      items_count: 2,
      created_at: '2026-12-10T10:15:00',
    },
    {
      id: 'inv-2',
      invoice_number: 'INV-002',
      invoice_date: '2026-12-13',
      subtotal: 200,
      discount: 0,
      total_amount: 200,
      payment_method: 'نقدي',
      notes: null,
      status: 'COMPLETED',
      items_count: 1,
      created_at: '2026-12-13T14:35:00',
    },
  ];

  const items = [
    {
      id: 'item-1',
      invoice_id: 'inv-1',
      product_id: 'p-1',
      product_name: 'جراب حماية',
      quantity: 2,
      original_price: 100,
      discount: 0,
      actual_price: 100,
      cost_snapshot: 60,
      line_total: 200,
    },
    {
      id: 'item-2',
      invoice_id: 'inv-1',
      product_id: 'p-2',
      product_name: 'شاحن سريع',
      quantity: 1,
      original_price: 100,
      discount: 0,
      actual_price: 100,
      cost_snapshot: 70,
      line_total: 100,
    },
    {
      id: 'item-3',
      invoice_id: 'inv-2',
      product_id: 'p-3',
      product_name: 'سماعة',
      quantity: 1,
      original_price: 200,
      discount: 0,
      actual_price: 200,
      cost_snapshot: 120,
      line_total: 200,
    },
  ];

  // All records: 2 + 1 + 1 = 4 pieces, newest first
  const all = buildSalesHistoryRecords(invoices, items);
  assert.equal(all.length, 4);
  assert.equal(all[0].invoice_number, 'INV-002');
  assert.equal(all[0].selling_price, 200);
  assert.equal(all[0].cost_price, 120);

  // Single-day filter
  const singleDay = buildSalesHistoryRecords(invoices, items, {
    startDate: '2026-12-13',
    endDate: '2026-12-13',
  });
  assert.equal(singleDay.length, 1);
  assert.equal(singleDay[0].product_name, 'سماعة');

  // Boundary inclusive filter
  const range = buildSalesHistoryRecords(invoices, items, {
    startDate: '2026-12-10',
    endDate: '2026-12-13',
  });
  assert.equal(range.length, 4);
});

test('calculateTwoLevelCostWarnings handles proportional allocation, rounding, and both warning levels', () => {
  // 1 & 7: One product with quantity > 1 sold below cost -> both warnings
  const singleBelow = calculateTwoLevelCostWarnings(
    [{ id: '1', name: 'جراب', quantity: 2, lineTotal: 200, costPrice: 90 }], // cost = 180
    30 // final = 170 < 180
  );
  assert.equal(singleBelow.isInvoiceBelowCost, true);
  assert.equal(singleBelow.invoiceLossAmount, 10);
  assert.equal(singleBelow.lineWarnings[0].isBelowCost, true);
  assert.equal(singleBelow.lineWarnings[0].lossAmount, 10);

  // 2: One product below cost while another is above cost
  const mixed = calculateTwoLevelCostWarnings(
    [
      { id: '1', name: 'منتج أ', quantity: 1, lineTotal: 100, costPrice: 95 }, // share of 30 = 10 -> effective 90 < 95 (loss 5)
      { id: '2', name: 'منتج ب', quantity: 1, lineTotal: 200, costPrice: 100 }, // share of 30 = 20 -> effective 180 > 100
    ],
    30
  );
  assert.equal(mixed.isInvoiceBelowCost, false); // 270 > 195
  assert.equal(mixed.lineWarnings[0].isBelowCost, true);
  assert.equal(mixed.lineWarnings[0].lossAmount, 5);
  assert.equal(mixed.lineWarnings[1].isBelowCost, false);

  // 3: Multiple products below cost
  const multiBelow = calculateTwoLevelCostWarnings(
    [
      { id: '1', name: 'أ', quantity: 1, lineTotal: 100, costPrice: 90 },
      { id: '2', name: 'ب', quantity: 1, lineTotal: 100, costPrice: 90 },
    ],
    40 // 20 each -> effective 80 < 90
  );
  assert.equal(multiBelow.isInvoiceBelowCost, true);
  assert.equal(multiBelow.lineWarnings[0].isBelowCost, true);
  assert.equal(multiBelow.lineWarnings[1].isBelowCost, true);

  // 4 & 5: Equality with cost does not trigger warnings
  const equal = calculateTwoLevelCostWarnings(
    [{ id: '1', name: 'أ', quantity: 2, lineTotal: 200, costPrice: 75 }], // cost = 150
    50 // final = 150
  );
  assert.equal(equal.isInvoiceBelowCost, false);
  assert.equal(equal.lineWarnings[0].isBelowCost, false);

  // 6 & 8: Proportional allocation sums exactly to invoiceDiscount even with repeating decimals
  const rounding = calculateTwoLevelCostWarnings(
    [
      { id: '1', name: 'أ', quantity: 1, lineTotal: 100, costPrice: 50 },
      { id: '2', name: 'ب', quantity: 1, lineTotal: 100, costPrice: 50 },
      { id: '3', name: 'ج', quantity: 1, lineTotal: 100, costPrice: 50 },
    ],
    10
  );
  const sumAllocated = rounding.lineWarnings.reduce((s, w) => s + w.allocatedDiscount, 0);
  assert.equal(Math.round(sumAllocated * 100) / 100, 10);
});
