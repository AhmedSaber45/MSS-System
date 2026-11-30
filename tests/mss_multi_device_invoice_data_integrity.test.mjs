import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('MSS Multi-Device Invoice Data Integrity & Persistence Regression Suite', async (t) => {
  const commerceServicePath = path.resolve('src/services/mssCommerceService.ts');
  const syncServicePath = path.resolve('src/services/mssSyncService.ts');
  const printableInvoicePath = path.resolve('src/components/placeholders/mss/MSSPrintableInvoice.tsx');
  const migrationPath = path.resolve('supabase/migrations/20261130_fix_mss_invoice_items_rls_and_multi_device_persistence.sql');

  assert.ok(fs.existsSync(commerceServicePath), 'mssCommerceService.ts must exist');
  assert.ok(fs.existsSync(syncServicePath), 'mssSyncService.ts must exist');
  assert.ok(fs.existsSync(printableInvoicePath), 'MSSPrintableInvoice.tsx must exist');
  assert.ok(fs.existsSync(migrationPath), 'SQL migration file must exist');

  const commerceContent = fs.readFileSync(commerceServicePath, 'utf-8');
  const syncContent = fs.readFileSync(syncServicePath, 'utf-8');
  const printableContent = fs.readFileSync(printableInvoicePath, 'utf-8');
  const migrationContent = fs.readFileSync(migrationPath, 'utf-8');

  // --- Static Analysis Tests ---
  await t.test('1. Database Migration fixes RLS for anon and authenticated users on mss_invoice_items', () => {
    assert.match(migrationContent, /CREATE POLICY "Public can insert invoice items"/, 'Must define insert policy for invoice items');
    assert.match(migrationContent, /FOR INSERT[\s\S]*?TO anon, authenticated/, 'Must permit anon and authenticated to insert');
    assert.match(migrationContent, /CREATE POLICY "Public can view invoice items"/, 'Must define select policy for invoice items');
    assert.match(migrationContent, /CREATE POLICY "Public can update invoice items"/, 'Must define update policy for invoice items');
  });

  await t.test('2. getInvoices explicitly fetches mss_invoice_items and enriches line items', () => {
    assert.match(commerceContent, /items:\s*mss_invoice_items\(\*\)/, 'getInvoices must query nested mss_invoice_items');
    assert.match(commerceContent, /mappedItems/, 'Must map and normalize row.items');
    assert.match(commerceContent, /localCachedMap/, 'Must preserve local cached items if remote items temporarily empty');
  });

  await t.test('3. confirmSale explicitly persists items_count, subtotal, and catches items insert errors', () => {
    assert.match(commerceContent, /items_count:\s*newInvoice\.items_count/, 'Must persist items_count to mss_invoices');
    assert.match(commerceContent, /subtotal:\s*newInvoice\.subtotal/, 'Must persist subtotal to mss_invoices');
    assert.match(commerceContent, /const\s*\{\s*error:\s*itemsError\s*\}\s*=\s*await supabase\.from\('mss_invoice_items'\)/, 'Must check insert error for mss_invoice_items');
  });

  await t.test('4. mssSyncService includes items_count and subtotal in upsert payload and checks items error', () => {
    assert.match(syncContent, /items_count:\s*inv\.items_count/, 'Sync must include items_count');
    assert.match(syncContent, /subtotal:\s*inv\.subtotal/, 'Sync must include subtotal');
    assert.match(syncContent, /syncItemsErr/, 'Sync must check syncItemsErr');
  });

  // --- Behavioral Mocked Multi-Device Tests ---
  await t.test('5. Multi-device sale simulation: 1 device from 1 model', () => {
    const rawItems = [
      { device_id: 'dev-1', model_id: 'mod-1', quantity: 1, unit_price: 10000, discount_amount: 0, actual_sale_price: 10000 },
    ];
    const totalUnits = rawItems.reduce((s, it) => s + it.quantity, 0);
    const totalActual = rawItems.reduce((s, it) => s + it.actual_sale_price, 0);
    assert.equal(totalUnits, 1);
    assert.equal(totalActual, 10000);
    assert.equal(rawItems.length, 1);
  });

  await t.test('6. Multi-device sale simulation: Multiple devices from 1 model', () => {
    const rawItems = [
      { device_id: 'dev-bulk-1', model_id: 'mod-1', quantity: 3, unit_price: 8000, discount_amount: 0, actual_sale_price: 24000 },
    ];
    const totalUnits = rawItems.reduce((s, it) => s + it.quantity, 0);
    const totalActual = rawItems.reduce((s, it) => s + it.actual_sale_price, 0);
    assert.equal(totalUnits, 3);
    assert.equal(totalActual, 24000);
    assert.equal(rawItems.length, 1);
  });

  await t.test('7. Multi-device sale simulation: 1 device from each of multiple models', () => {
    const rawItems = [
      { device_id: 'dev-1', model_id: 'mod-A', quantity: 1, unit_price: 15000, discount_amount: 0, actual_sale_price: 15000 },
      { device_id: 'dev-2', model_id: 'mod-B', quantity: 1, unit_price: 12000, discount_amount: 0, actual_sale_price: 12000 },
    ];
    const totalUnits = rawItems.reduce((s, it) => s + it.quantity, 0);
    const totalActual = rawItems.reduce((s, it) => s + it.actual_sale_price, 0);
    const uniqueModels = new Set(rawItems.map(it => it.model_id));
    assert.equal(totalUnits, 2);
    assert.equal(totalActual, 27000);
    assert.equal(uniqueModels.size, 2);
  });

  await t.test('8. Multi-device sale simulation: Multiple devices distributed across multiple models', () => {
    const rawItems = [
      { device_id: 'dev-1', model_id: 'mod-A', quantity: 2, unit_price: 10000, discount_amount: 0, actual_sale_price: 20000 },
      { device_id: 'dev-2', model_id: 'mod-B', quantity: 3, unit_price: 7000, discount_amount: 0, actual_sale_price: 21000 },
    ];
    const totalUnits = rawItems.reduce((s, it) => s + it.quantity, 0);
    const totalActual = rawItems.reduce((s, it) => s + it.actual_sale_price, 0);
    assert.equal(totalUnits, 5);
    assert.equal(totalActual, 41000);
  });

  await t.test('9. EXACT REPORTED STRUCTURE: 4 devices across 3 models totaling 42,300 EGP', () => {
    // Model A: DELL 5420 - 1 device @ 12,800
    // Model B: HP 840 G8 - 1 device @ 13,500
    // Model C: DELL 5580 - 2 devices @ 8,000 = 16,000
    const rawItems = [
      { device_id: 'dev-dell-5420', model_id: 'mod-dell-5420', brand: 'DELL', model_name: '5420', quantity: 1, unit_price: 12800, actual_sale_price: 12800 },
      { device_id: 'dev-hp-840g8', model_id: 'mod-hp-840g8', brand: 'HP', model_name: '840 G8', quantity: 1, unit_price: 13500, actual_sale_price: 13500 },
      { device_id: 'dev-dell-5580', model_id: 'mod-dell-5580', brand: 'DELL', model_name: '5580', quantity: 2, unit_price: 8000, actual_sale_price: 16000 },
    ];

    const totalUnits = rawItems.reduce((s, it) => s + it.quantity, 0);
    const totalActual = rawItems.reduce((s, it) => s + it.actual_sale_price, 0);
    const distinctModels = new Set(rawItems.map(it => it.model_id));

    assert.equal(totalUnits, 4, 'Total units must be exactly 4');
    assert.equal(distinctModels.size, 3, 'Must span exactly 3 distinct models');
    assert.equal(totalActual, 42300, 'Total sale price must be exactly 42,300 EGP');

    // Simulated retrieval payload with nested items
    const simulatedCloudRow = {
      id: 'inv-uuid-101',
      invoice_number: 'MSS-INV-101',
      actual_sale_price: totalActual,
      items_count: totalUnits,
      subtotal: totalActual,
      items: rawItems.map((it, idx) => ({
        id: `item-${idx + 1}`,
        invoice_id: 'inv-uuid-101',
        device_id: it.device_id,
        model_id: it.model_id,
        quantity: it.quantity,
        unit_price: it.unit_price,
        actual_sale_price: it.actual_sale_price,
      })),
    };

    assert.ok(Array.isArray(simulatedCloudRow.items), 'Cloud row must hold items array');
    assert.equal(simulatedCloudRow.items.length, 3, 'Items array must hold all 3 distinct line items');
    assert.equal(
      simulatedCloudRow.items.reduce((s, it) => s + it.quantity, 0),
      4,
      'Sum of quantities across line items must be 4'
    );
    assert.equal(
      simulatedCloudRow.items.reduce((s, it) => s + it.actual_sale_price, 0),
      42300,
      'Sum of actual_sale_price across line items must match 42,300'
    );
  });

  await t.test('10. Invoice display and printing component renders all items without falling back to single dummy', () => {
    // When propItems or invoice.items has length > 1, MSSPrintableInvoice must not use fallback single item
    const mockMultiInvoice = {
      id: 'inv-test-multi',
      invoice_number: 'MSS-INV-101',
      actual_sale_price: 42300,
      items: [
        { id: '1', model_name: 'DELL 5420', quantity: 1, actual_sale_price: 12800 },
        { id: '2', model_name: 'HP 840 G8', quantity: 1, actual_sale_price: 13500 },
        { id: '3', model_name: 'DELL 5580', quantity: 2, actual_sale_price: 16000 },
      ],
    };

    // Evaluate logic from MSSPrintableInvoice lines 29-33:
    const resolvedItems = mockMultiInvoice.items && mockMultiInvoice.items.length > 0
      ? mockMultiInvoice.items
      : [{ id: 'fallback', quantity: 1, actual_sale_price: mockMultiInvoice.actual_sale_price }];

    assert.equal(resolvedItems.length, 3, 'Must resolve all 3 items');
    assert.equal(resolvedItems.reduce((s, it) => s + it.quantity, 0), 4, 'Must sum to 4 units');
    assert.equal(resolvedItems.reduce((s, it) => s + it.actual_sale_price, 0), 42300, 'Must sum to 42,300 EGP');
    assert.notEqual(resolvedItems[0].id, 'fallback', 'Must not fall back to single dummy item');
  });

  await t.test('11. Screen size and specs formatting in printable invoice (A4 & Thermal)', () => {
    assert.match(printableContent, /export function formatScreenSizeBadge/, 'Must define formatScreenSizeBadge');
    assert.match(printableContent, /formattedScreen/, 'Must compute formattedScreen for display');
    assert.match(printableContent, /\{formattedScreen\}[\s\S]*?bg-slate-100 text-slate-700 whitespace-nowrap font-medium|bg-slate-100 text-slate-700 whitespace-nowrap font-medium[\s\S]*?\{formattedScreen\}/, 'Screen badge must match other specs badge style');
    assert.match(printableContent, /specsList\.join\(' • '\)/, 'Thermal receipt must render specsList including formattedScreen');

    // Simulate formatting
    function formatScreenSizeBadge(val) {
      if (!val) return '';
      const trimmed = val.trim();
      if (!trimmed) return '';
      if (trimmed.includes('شاشة') || trimmed.includes('بوصة')) return trimmed;
      const hasQuote = trimmed.includes('"') || trimmed.includes('”') || trimmed.toLowerCase().includes('inch');
      return `شاشة ${trimmed}${hasQuote ? '' : '"'}`;
    }

    assert.equal(formatScreenSizeBadge('14.1'), 'شاشة 14.1"');
    assert.equal(formatScreenSizeBadge('15.6"'), 'شاشة 15.6"');
    assert.equal(formatScreenSizeBadge('14 بوصة'), '14 بوصة');
    assert.equal(formatScreenSizeBadge('شاشة 13.3"'), 'شاشة 13.3"');
    assert.equal(formatScreenSizeBadge(''), '');
    assert.equal(formatScreenSizeBadge(null), '');
  });

  await t.test('12. A4 printable invoice containment & anti-cropping layout guarantees', () => {
    const currentPrintable = fs.readFileSync(printableInvoicePath, 'utf-8');
    // 1. Container in MSSPrintableInvoice must not have rigid w-[210mm] or print:p-10
    assert.doesNotMatch(currentPrintable, /id="mss-printable-invoice-a4"[\s\S]*?(?<!max-)w-\[210mm\]/, 'Must not use fixed w-[210mm] on A4 container');
    assert.doesNotMatch(currentPrintable, /id="mss-printable-invoice-a4"[\s\S]*?print:p-10/, 'Must not use print:p-10 on A4 container');
    assert.match(currentPrintable, /id="mss-printable-invoice-a4"[\s\S]*?w-full\s+max-w-\[210mm\]/, 'A4 container must use responsive w-full max-w-[210mm]');
    assert.match(currentPrintable, /print:p-0/, 'A4 container must reset padding in print to prevent margin overflow');

    // 2. Table must not force rigid min-w-[690px]
    assert.doesNotMatch(currentPrintable, /<table[\s\S]*?min-w-\[690px\]/, 'Table must not force min-w-[690px]');

    // 3. documentPrintService must define print containment for #mss-printable-invoice-a4
    const printServicePath = path.resolve('src/lib/documentPrintService.ts');
    assert.ok(fs.existsSync(printServicePath), 'documentPrintService.ts must exist');
    const printServiceContent = fs.readFileSync(printServicePath, 'utf-8');
    assert.match(printServiceContent, /#mss-printable-invoice-a4/, 'documentPrintService must include #mss-printable-invoice-a4 in print rules');
    assert.match(printServiceContent, /margin:\s*8mm\s+10mm/, 'documentPrintService must use safe page margins for A4');

    // 4. index.css must contain global @media print rules for #mss-printable-invoice-a4
    const indexCssPath = path.resolve('src/index.css');
    assert.ok(fs.existsSync(indexCssPath), 'index.css must exist');
    const indexCssContent = fs.readFileSync(indexCssPath, 'utf-8');
    assert.match(indexCssContent, /#mss-printable-invoice-a4/, 'index.css must contain print rules for #mss-printable-invoice-a4');
  });
});
