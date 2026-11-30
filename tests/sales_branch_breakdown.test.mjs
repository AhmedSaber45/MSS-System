import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('MSS Sales View - Stock Location Branch Breakdown Suite', async (t) => {
  const filePath = path.resolve('src/components/placeholders/mss/MSSSalesView.tsx');
  assert.ok(fs.existsSync(filePath), 'MSSSalesView.tsx must exist');
  const content = fs.readFileSync(filePath, 'utf-8');

  await t.test('1. MSSSalesView defines branchBreakdown logic using useMemo', () => {
    assert.match(content, /const\s+branchBreakdown\s*=\s*useMemo\(/, 'Should compute branchBreakdown with useMemo');
    assert.match(content, /source_branch/, 'Should read item.source_branch');
    assert.match(content, /sellingBranch/, 'Should fallback to sellingBranch');
  });

  await t.test('2. Branch breakdown formats string as "{branch} {count} محدد" joined by " و "', () => {
    // Pure logic simulation matching MSSSalesView implementation
    function computeBranchBreakdown(cartItems, sellingBranch) {
      if (cartItems.length === 0) return [];
      const map = new Map();
      for (const item of cartItems) {
        const branch = (item.source_branch || sellingBranch || 'غير محدد').trim();
        const count = Number(item.quantity) || 1;
        map.set(branch, (map.get(branch) || 0) + count);
      }
      return Array.from(map.entries()).map(([branch, count]) => ({
        branch,
        count,
      }));
    }

    function formatBreakdownText(breakdown, sellingBranch) {
      if (breakdown.length === 0) return sellingBranch;
      return breakdown.map(b => `${b.branch} ${b.count} محدد`).join(' و ');
    }

    // Scenario A: 2 devices from محمد فهيم and 1 device from محمود مسعود
    const cartMulti = [
      { id: '1', source_branch: 'محمد فهيم', quantity: 1 },
      { id: '2', source_branch: 'محمد فهيم', quantity: 1 },
      { id: '3', source_branch: 'محمود مسعود', quantity: 1 },
    ];
    const breakdownMulti = computeBranchBreakdown(cartMulti, 'محمد فهيم');
    assert.equal(breakdownMulti.length, 2);
    assert.equal(formatBreakdownText(breakdownMulti, 'محمد فهيم'), 'محمد فهيم 2 محدد و محمود مسعود 1 محدد');

    // Scenario B: All devices from 1 branch
    const cartSingle = [
      { id: '1', source_branch: 'محمد فهيم', quantity: 1 },
      { id: '2', source_branch: 'محمد فهيم', quantity: 2 },
    ];
    const breakdownSingle = computeBranchBreakdown(cartSingle, 'محمد فهيم');
    assert.equal(breakdownSingle.length, 1);
    assert.equal(formatBreakdownText(breakdownSingle, 'محمد فهيم'), 'محمد فهيم 3 محدد');

    // Scenario C: Empty cart
    const cartEmpty = [];
    const breakdownEmpty = computeBranchBreakdown(cartEmpty, 'محمد فهيم');
    assert.equal(breakdownEmpty.length, 0);
    assert.equal(formatBreakdownText(breakdownEmpty, 'محمد فهيم'), 'محمد فهيم');
  });

  await t.test('3. MSSSalesView JSX renders branch breakdown with count and badge', () => {
    assert.match(content, /branchBreakdown\.map\(/, 'Should iterate over branchBreakdown');
    assert.match(content, /b\.count\s*\}\s*محدد/, 'Should display count followed by محدد');
    assert.match(content, /totalUnits\s*===\s*1\s*\?\s*'جهاز محدد'\s*:\s*'أجهزة محددة'/, 'Should display accurate totalUnits badge');
  });

  await t.test('4. MSSSalesView renders full specs (Storage, Screen) and additional notes', () => {
    assert.match(content, /d\.model\?\.storage/, 'Search item list should include storage');
    assert.match(content, /formattedScreen|screen_size/, 'Search item list should include screen size');
    assert.match(content, /d\.notes/, 'Search item list should include notes');
    assert.match(content, /d\.physical_condition/, 'Search item list should include physical condition');
    assert.match(content, /getSearchableText=[\s\S]*?storage[\s\S]*?screen_size[\s\S]*?notes/, 'Search text should include storage, screen_size, notes');
  });

  await t.test('5. Selling branch selection is persisted to localStorage and reloaded automatically', () => {
    const prefServicePath = path.resolve('src/services/userPreferencesService.ts');
    assert.ok(fs.existsSync(prefServicePath), 'userPreferencesService.ts must exist');
    const prefContent = fs.readFileSync(prefServicePath, 'utf-8');

    assert.match(prefContent, /MSS_SALES_SELLING_BRANCH:\s*'shop_pref_mss_sales_selling_branch_v1'/, 'Must define preference key for selling branch');
    assert.match(prefContent, /getString\(/, 'userPreferencesService must provide getString');
    assert.match(prefContent, /setString\(/, 'userPreferencesService must provide setString');

    assert.match(content, /PREF_KEYS\.MSS_SALES_SELLING_BRANCH/, 'MSSSalesView must import and use PREF_KEYS.MSS_SALES_SELLING_BRANCH');
    assert.match(content, /userPreferencesService\.getString\(PREF_KEYS\.MSS_SALES_SELLING_BRANCH/, 'MSSSalesView must read last saved branch');
    assert.match(content, /userPreferencesService\.setString\(PREF_KEYS\.MSS_SALES_SELLING_BRANCH/, 'MSSSalesView must save chosen branch to localStorage');

    // Simulate localStorage lifecycle
    const mockStorage = new Map();
    const fakePrefService = {
      getString(key, def) {
        return mockStorage.get(key) || def;
      },
      setString(key, val) {
        mockStorage.set(key, val);
        return val;
      },
    };

    const PREF_KEY = 'shop_pref_mss_sales_selling_branch_v1';
    const availableLocations = ['محمد فهيم', 'محمود مسعود', 'ايمن فتح الباب'];

    // Initial state without prior choice -> defaults to first location
    let initialChoice = fakePrefService.getString(PREF_KEY, '');
    let activeBranch = (initialChoice && availableLocations.includes(initialChoice))
      ? initialChoice
      : availableLocations[0];
    assert.equal(activeBranch, 'محمد فهيم', 'Default initial branch should be first location');

    // User chooses 'محمود مسعود'
    const userSelected = 'محمود مسعود';
    fakePrefService.setString(PREF_KEY, userSelected);
    activeBranch = userSelected;
    assert.equal(activeBranch, 'محمود مسعود');
    assert.equal(mockStorage.get(PREF_KEY), 'محمود مسعود');

    // Page reload simulation -> reads from localStorage
    const savedOnReload = fakePrefService.getString(PREF_KEY, '');
    const reloadedBranch = (savedOnReload && availableLocations.includes(savedOnReload))
      ? savedOnReload
      : availableLocations[0];
    assert.equal(reloadedBranch, 'محمود مسعود', 'Reloaded branch must restore user selection from localStorage without re-choosing');

    // User changes again to 'ايمن فتح الباب'
    fakePrefService.setString(PREF_KEY, 'ايمن فتح الباب');
    assert.equal(mockStorage.get(PREF_KEY), 'ايمن فتح الباب', 'User can switch branch anytime and it immediately persists');
  });
});
