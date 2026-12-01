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

const statsMod = await import('../public-mss-inventory/src/lib/inventoryStats.ts');
const {
  buildReconciledSoldSummary,
  computeGlobalInventoryStats,
  computeBranchInventoryStats,
  mergeAuthoritativeSoldDisplayItems,
} = statsMod;

// Load StatsBanner React component via Vite SSR (pure isolated DOM check)
async function loadStatsBannerRenderer() {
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
    const bannerMod = await vite.ssrLoadModule('/public-mss-inventory/src/components/StatsBanner.tsx');
    return {
      renderBanner(props) {
        return renderToStaticMarkup(React.createElement(bannerMod.StatsBanner, props));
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

test('Public MSS Inventory — Branch-Specific & Global Sold Statistics Suite (Isolated)', async (t) => {
  const ssr = await loadStatsBannerRenderer();
  t.after(async () => {
    await ssr.close();
  });

  const serviceSource = fs.readFileSync(
    path.resolve('public-mss-inventory/src/services/publicInventoryService.ts'),
    'utf-8'
  );
  const bannerSource = fs.readFileSync(
    path.resolve('public-mss-inventory/src/components/StatsBanner.tsx'),
    'utf-8'
  );
  const migrationSource = fs.readFileSync(
    path.resolve('supabase/migrations/20261201_public_mss_inventory_sold_statistics.sql'),
    'utf-8'
  );

  // Sample dynamic stores (never hardcoded in app code)
  const STORES = [
    { id: 'st-mahmoud', code: 'MHM', name: 'مخزن محمود مسعود' },
    { id: 'st-shop1', code: 'S1', name: 'محل 1' },
    { id: 'st-empty', code: 'EMP', name: 'فرع جديد فارغ' },
  ];

  // Construct fixture matching illustrative scenario:
  // "مخزن محمود مسعود": 10 distinct models, 35 available units, 15 sold units -> 50 total devices
  function buildRichFixture() {
    const items = [];
    // 10 distinct models in مخزن محمود مسعود totaling 35 AVAILABLE units (including bulk batches + duplicate lots of same model)
    // Models m1..m9 have AVAILABLE stock = 35 units; m10 is completely sold out (2 units sold historically -> still part of 10 models!)
    const availDistribution = [
      { model_id: 'm1', qty: 10 }, // bulk lot 1
      { model_id: 'm1', qty: 5 },  // second lot of SAME model m1 -> must count m1 as 1 model!
      { model_id: 'm2', qty: 4 },
      { model_id: 'm3', qty: 3 },
      { model_id: 'm4', qty: 3 },
      { model_id: 'm5', qty: 2 },
      { model_id: 'm6', qty: 2 },
      { model_id: 'm7', qty: 2 },
      { model_id: 'm8', qty: 2 },
      { model_id: 'm9', qty: 2 },
    ]; // Sum = 35 units across 9 available models

    availDistribution.forEach((d, idx) => {
      items.push({
        id: `mhm-avail-${idx}`,
        model_id: d.model_id,
        model_name: `Model ${d.model_id}`,
        brand: 'DELL',
        category: 'لابتوب',
        processor: null,
        gpu: null,
        ram: null,
        storage: null,
        screen_size: null,
        specifications: null,
        selling_price: 10000,
        branch_name: 'مخزن محمود مسعود',
        status: 'AVAILABLE',
        quantity: d.qty,
        last_updated_at: null,
      });
    });

    // Branch "محل 1": 2 models (m1: 6 avail + 1 reserved, m11: 4 avail) = 10 avail, 1 reserved
    items.push(
      {
        id: 's1-avail-1',
        model_id: 'm1',
        model_name: 'Model m1',
        brand: 'DELL',
        category: 'لابتوب',
        processor: null,
        gpu: null,
        ram: null,
        storage: null,
        screen_size: null,
        specifications: null,
        selling_price: 10000,
        branch_name: 'محل 1',
        status: 'AVAILABLE',
        quantity: 6,
        last_updated_at: null,
      },
      {
        id: 's1-res-1',
        model_id: 'm1',
        model_name: 'Model m1',
        brand: 'DELL',
        category: 'لابتوب',
        processor: null,
        gpu: null,
        ram: null,
        storage: null,
        screen_size: null,
        specifications: null,
        selling_price: 10000,
        branch_name: 'محل 1',
        status: 'RESERVED',
        quantity: 1,
        last_updated_at: null,
      },
      {
        id: 's1-avail-2',
        model_id: 'm11',
        model_name: 'Model m11',
        brand: 'HP',
        category: 'لابتوب',
        processor: null,
        gpu: null,
        ram: null,
        storage: null,
        screen_size: null,
        specifications: null,
        selling_price: 13000,
        branch_name: 'محل 1',
        status: 'AVAILABLE',
        quantity: 4,
        last_updated_at: null,
      },
      // Simulate raw mss_devices SOLD row for dev-sold-m10 which ALSO has an invoice (tests deduplication!)
      {
        id: 'mhm-raw-sold-m10',
        model_id: 'm10',
        model_name: 'Model m10',
        brand: 'LENOVO',
        category: 'لابتوب',
        processor: null,
        gpu: null,
        ram: null,
        storage: null,
        screen_size: null,
        specifications: null,
        selling_price: 9000,
        branch_name: 'مخزن محمود مسعود',
        status: 'SOLD',
        quantity: 2,
        last_updated_at: null,
      }
    );

    // Invoices for sales reconciliation
    const invoices = [
      // Multi-device invoice from مخزن محمود مسعود (sold via store code 'MHM' to test branch canonicalization):
      // m1 (5 bulk units) + m2 (3 units) + m10 (2 units, linked to dev-sold-m10) = 10 units
      {
        id: 'inv-1',
        device_id: 'dev-bulk-m1',
        model_id: 'm1',
        source_branch: 'MHM',
        selling_branch: 'محل 1',
        items_count: 10,
        is_returned: false,
        items: [
          { device_id: 'dev-bulk-m1', model_id: 'm1', quantity: 5, source_branch: 'MHM' },
          { device_id: 'dev-bulk-m2', model_id: 'm2', quantity: 3, source_branch: 'مخزن محمود مسعود' },
          { device_id: 'dev-sold-m10', model_id: 'm10', quantity: 2, source_branch: 'مخزن محمود مسعود' },
        ],
      },
      // Legacy header-only invoice from مخزن محمود مسعود (no items array): 4 units
      {
        id: 'inv-2-legacy',
        device_id: 'dev-legacy-m3',
        model_id: 'm3',
        source_branch: 'مخزن محمود مسعود',
        selling_branch: 'مخزن محمود مسعود',
        items_count: 4,
        is_returned: false,
        items: [],
      },
      // Single serialized sale from مخزن محمود مسعود: 1 unit (total sold for branch = 10 + 4 + 1 = 15!)
      {
        id: 'inv-3',
        device_id: 'dev-ser-m4',
        model_id: 'm4',
        source_branch: 'مخزن محمود مسعود',
        selling_branch: 'مخزن محمود مسعود',
        items_count: 1,
        is_returned: false,
        items: [{ device_id: 'dev-ser-m4', model_id: 'm4', quantity: 1, source_branch: 'مخزن محمود مسعود' }],
      },
      // Returned/cancelled invoice MUST BE EXCLUDED (was 7 units from مخزن محمود مسعود)
      {
        id: 'inv-4-returned',
        device_id: 'dev-ret-m5',
        model_id: 'm5',
        source_branch: 'مخزن محمود مسعود',
        selling_branch: 'مخزن محمود مسعود',
        items_count: 7,
        is_returned: true,
        items: [{ device_id: 'dev-ret-m5', model_id: 'm5', quantity: 7, source_branch: 'مخزن محمود مسعود' }],
      },
      // Sale from محل 1: 3 units of m11
      {
        id: 'inv-5-shop1',
        device_id: 'dev-s1-m11',
        model_id: 'm11',
        source_branch: 'محل 1',
        selling_branch: 'محل 1',
        items_count: 3,
        is_returned: false,
        items: [{ device_id: 'dev-s1-m11', model_id: 'm11', quantity: 3, source_branch: 'S1' }],
      },
    ];

    // Also simulate raw SOLD device rows: dev-sold-m10 is already covered by inv-1 (NO double count!),
    // while dev-orphan-s1 (1 unit in محل 1) has NO invoice record -> counted as historical fallback!
    const soldDevices = [
      { id: 'dev-sold-m10', model_id: 'm10', stock_location: 'مخزن محمود مسعود', quantity: 2, status: 'SOLD' },
      { id: 'dev-orphan-s1', model_id: 'm12', stock_location: 'محل 1', quantity: 1, status: 'SOLD' },
    ];

    return { items, invoices, soldDevices };
  }

  await t.test('1, 9, 10, 11, 12 & 13. Global sold count handles bulk, multi-device invoices, excludes returns, avoids double-counting', () => {
    const { items, invoices, soldDevices } = buildRichFixture();
    const soldSummaries = buildReconciledSoldSummary({ invoices, soldDevices, stores: STORES });

    const globalStats = computeGlobalInventoryStats(items, soldSummaries, STORES, true);
    // Available: 35 (MHM) + 10 (S1) = 45
    // Reserved: 1 (S1)
    // Sold: 15 (MHM) + 3 (S1 from inv-5) + 1 (S1 orphan SOLD dev) = 19 (NOT 26 with returned, NOT 21 double-counted m10)
    // Models: m1..m10 (MHM) + m11, m12 (S1) = 12 distinct models
    assert.equal(globalStats.availableCount, 45);
    assert.equal(globalStats.reservedCount, 1);
    assert.equal(globalStats.soldCount, 19);
    assert.equal(globalStats.totalDevices, 45 + 1 + 19);
    assert.equal(globalStats.totalModels, 12);
  });

  await t.test('2, 3, 4, 5 & 8. Branch-specific stats for "مخزن محمود مسعود" yield exact 10 models, 50 total, 35 available, 15 sold', () => {
    const { items, invoices, soldDevices } = buildRichFixture();
    const soldSummaries = buildReconciledSoldSummary({ invoices, soldDevices, stores: STORES });

    const mhmStats = computeBranchInventoryStats(items, soldSummaries, 'مخزن محمود مسعود', STORES, true);
    assert.equal(mhmStats.branchName, 'مخزن محمود مسعود');
    assert.equal(mhmStats.modelsCount, 10, 'Duplicate batches of m1 must count once, plus historical sold m10 -> 10 models');
    assert.equal(mhmStats.availableDevices, 35);
    assert.equal(mhmStats.reservedDevices, 0);
    assert.equal(mhmStats.soldDevices, 15);
    assert.equal(mhmStats.totalDevices, 50, 'Total Devices = 35 Available + 15 Sold = 50');
  });

  await t.test('6. Switching between branches updates all 4 statistics and returning restores exact values', () => {
    const { items, invoices, soldDevices } = buildRichFixture();
    const soldSummaries = buildReconciledSoldSummary({ invoices, soldDevices, stores: STORES });

    const stats1 = computeBranchInventoryStats(items, soldSummaries, 'مخزن محمود مسعود', STORES, true);
    const stats2 = computeBranchInventoryStats(items, soldSummaries, 'محل 1', STORES, true);
    const stats1Again = computeBranchInventoryStats(items, soldSummaries, 'مخزن محمود مسعود', STORES, true);

    assert.equal(stats1.modelsCount, 10);
    assert.equal(stats1.totalDevices, 50);

    // محل 1: models = {m1, m11, m12} = 3; avail = 6 + 4 = 10; reserved = 1; sold = 3 (inv-5) + 1 (orphan) = 4; total = 15
    assert.equal(stats2.branchName, 'محل 1');
    assert.equal(stats2.modelsCount, 3);
    assert.equal(stats2.availableDevices, 10);
    assert.equal(stats2.reservedDevices, 1);
    assert.equal(stats2.soldDevices, 4);
    assert.equal(stats2.totalDevices, 15);

    assert.deepEqual(stats1Again, stats1);
  });

  await t.test('7. Adding a brand-new branch dynamically requires zero hardcoded branch names', () => {
    const newBranchName = 'فرع التجمع الخامس الجديد';
    const stores = [...STORES, { id: 'st-new', code: 'NC5', name: newBranchName }];
    const items = [
      {
        id: 'new-1',
        model_id: 'm-new-1',
        model_name: 'Precision 5560',
        brand: 'DELL',
        category: 'لابتوب',
        processor: null,
        gpu: null,
        ram: null,
        storage: null,
        screen_size: null,
        specifications: null,
        selling_price: 25000,
        branch_name: newBranchName,
        status: 'AVAILABLE',
        quantity: 8,
        last_updated_at: null,
      },
    ];
    const soldSummaries = buildReconciledSoldSummary({
      invoices: [
        {
          id: 'inv-nc5',
          model_id: 'm-new-1',
          source_branch: 'NC5',
          selling_branch: newBranchName,
          is_returned: false,
          items: [{ device_id: 'd-nc5', model_id: 'm-new-1', quantity: 3, source_branch: 'NC5' }],
        },
      ],
      stores,
    });

    const newBranchStats = computeBranchInventoryStats(items, soldSummaries, newBranchName, stores, true);
    assert.equal(newBranchStats.branchName, newBranchName);
    assert.equal(newBranchStats.modelsCount, 1);
    assert.equal(newBranchStats.availableDevices, 8);
    assert.equal(newBranchStats.soldDevices, 3);
    assert.equal(newBranchStats.totalDevices, 11);
  });

  await t.test('14. Empty branches display clean zero states', () => {
    const { items, invoices, soldDevices } = buildRichFixture();
    const soldSummaries = buildReconciledSoldSummary({ invoices, soldDevices, stores: STORES });

    const emptyStats = computeBranchInventoryStats(items, soldSummaries, 'فرع جديد فارغ', STORES, true);
    assert.equal(emptyStats.branchName, 'فرع جديد فارغ');
    assert.equal(emptyStats.modelsCount, 0);
    assert.equal(emptyStats.totalDevices, 0);
    assert.equal(emptyStats.availableDevices, 0);
    assert.equal(emptyStats.reservedDevices, 0);
    assert.equal(emptyStats.soldDevices, 0);
  });

  await t.test('StatsBanner UI replaces old "فروع متوفر بها أجهزة" with "الأجهزة المباعة" and renders 4 branch stats dynamically', () => {
    assert.doesNotMatch(bannerSource, /فروع متوفر بها أجهزة/, 'Old branch-count label must be completely removed');

    const { items, invoices, soldDevices } = buildRichFixture();
    const soldSummaries = buildReconciledSoldSummary({ invoices, soldDevices, stores: STORES });
    const globalStats = computeGlobalInventoryStats(items, soldSummaries, STORES, true);
    const mhmStats = computeBranchInventoryStats(items, soldSummaries, 'مخزن محمود مسعود', STORES, true);

    // 1. Global banner render
    const globalHtml = ssr.renderBanner({ stats: globalStats, branchStats: null });
    assert.match(globalHtml, /الأجهزة المباعة/);
    assert.doesNotMatch(globalHtml, /فروع متوفر بها أجهزة/);
    assert.match(globalHtml, /data-testid="global-stat-sold"/);
    assert.doesNotMatch(globalHtml, /data-testid="branch-stat-total"/);

    // 2. Branch-specific banner render
    const branchHtml = ssr.renderBanner({ stats: globalStats, branchStats: mhmStats });
    assert.match(branchHtml, /مخزن محمود مسعود/);
    assert.match(branchHtml, /عدد الموديلات/);
    assert.match(branchHtml, /إجمالي الأجهزة/);
    assert.match(branchHtml, /الأجهزة المتاحة/);
    assert.match(branchHtml, /الأجهزة المباعة/);
    assert.match(branchHtml, /data-testid="branch-stat-models"/);
    assert.match(branchHtml, /data-testid="branch-stat-total"/);
    assert.match(branchHtml, /data-testid="branch-stat-available"/);
    assert.match(branchHtml, /data-testid="branch-stat-sold"/);
  });

  await t.test('15. Privacy & RLS: public queries and SQL view/RPC never expose customer PII, costs, profits, or serial numbers', () => {
    assert.doesNotMatch(serviceSource, /customer_name|customer_phone|purchase_cost|gross_profit|cost_snapshot|serial_number/);
    assert.doesNotMatch(migrationSource, /customer_name|customer_phone|purchase_cost|gross_profit|cost_snapshot|serial_number/);
    assert.match(migrationSource, /STATUS:\s*NOT EXECUTED/);
    assert.match(migrationSource, /SECURITY DEFINER/);
    assert.match(migrationSource, /GRANT EXECUTE ON FUNCTION public\.get_public_mss_sold_by_branch_model\(\) TO anon, authenticated/);

    // Verify mergeAuthoritativeSoldDisplayItems syncs sold table items safely
    const { items, invoices, soldDevices } = buildRichFixture();
    const soldSummaries = buildReconciledSoldSummary({ invoices, soldDevices, stores: STORES });
    const merged = mergeAuthoritativeSoldDisplayItems(items, soldSummaries, new Map(), true);
    const mhmSoldRows = merged.filter((it) => it.status === 'SOLD' && it.branch_name === 'مخزن محمود مسعود');
    const mhmSoldSum = mhmSoldRows.reduce((s, it) => s + it.quantity, 0);
    assert.equal(mhmSoldSum, 15, 'Table display rows for SOLD in MHM must match card sum of 15');
  });
});
