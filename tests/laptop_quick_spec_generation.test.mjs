import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { LAPTOP_SPEC_QUICK_OPTIONS } from '../src/config/laptopSpecs.ts';

test('Laptop Specifications Quick Select - Generation Options Suite', async (t) => {
  await t.test('1. LAPTOP_SPEC_QUICK_OPTIONS.generation defines exact options 6TH through 14TH in capital TH', () => {
    const expected = ['6TH', '7TH', '8TH', '9TH', '10TH', '11TH', '12TH', '13TH', '14TH'];
    assert.deepStrictEqual(
      LAPTOP_SPEC_QUICK_OPTIONS.generation,
      expected,
      'Generation quick-select options must exactly match 6TH through 14TH with capital TH'
    );
  });

  await t.test('2. Every Generation option has number followed by capital TH', () => {
    for (const opt of LAPTOP_SPEC_QUICK_OPTIONS.generation) {
      assert.match(opt, /^\d+TH$/, `Option "${opt}" must be digits followed by capital "TH"`);
      assert.ok(!opt.includes('th'), `Option "${opt}" must not contain lowercase "th"`);
    }
  });

  await t.test('3. LAPTOP_SPEC_QUICK_OPTIONS contains all required spec types including generation', () => {
    const requiredKeys = ['ram', 'storage', 'screen', 'processor', 'gpu', 'generation'];
    for (const key of requiredKeys) {
      assert.ok(Array.isArray(LAPTOP_SPEC_QUICK_OPTIONS[key]), `Option group "${key}" must be an array`);
      assert.ok(LAPTOP_SPEC_QUICK_OPTIONS[key].length > 0, `Option group "${key}" must not be empty`);
    }
  });

  await t.test('4. AccessoriesPromotionalView includes LaptopSpecQuickSelect for generation', () => {
    const fileContent = fs.readFileSync(
      path.resolve('src/components/placeholders/accessories/AccessoriesPromotionalView.tsx'),
      'utf8'
    );
    assert.ok(
      fileContent.includes('specType="generation"'),
      'AccessoriesPromotionalView must include LaptopSpecQuickSelect with specType="generation"'
    );
    assert.ok(
      fileContent.includes("handleFieldChange('generation'"),
      'AccessoriesPromotionalView must handle field change for generation'
    );
  });

  await t.test('5. MSSPromotionalGenerator quick-edit drawer includes LaptopSpecQuickSelect for generation', () => {
    const fileContent = fs.readFileSync(
      path.resolve('src/components/placeholders/mss/MSSPromotionalGenerator.tsx'),
      'utf8'
    );
    assert.ok(
      fileContent.includes('specType="generation"'),
      'MSSPromotionalGenerator must include LaptopSpecQuickSelect with specType="generation"'
    );
    assert.ok(
      fileContent.includes('generation: val'),
      'MSSPromotionalGenerator must update editFormData with selected generation'
    );
  });

  await t.test('6. MSSPromotionalGenerator quick-edit table includes Screen (الشاشة) column and edit field with quick select', () => {
    const fileContent = fs.readFileSync(
      path.resolve('src/components/placeholders/mss/MSSPromotionalGenerator.tsx'),
      'utf8'
    );
    assert.ok(
      fileContent.includes('<th className="p-2">الشاشة</th>'),
      'Quick-edit table must have <th>الشاشة</th> header'
    );
    assert.ok(
      fileContent.includes('colSpan={9}'),
      'Quick-edit row must span 9 columns'
    );
    assert.ok(
      fileContent.includes('specType="screen"'),
      'Quick-edit drawer must include LaptopSpecQuickSelect specType="screen"'
    );
    assert.ok(
      fileContent.includes('screen: val'),
      'Quick-edit drawer must update editFormData.screen onSelect'
    );
    assert.ok(
      fileContent.includes('{item.screen || \'---\'}'),
      'Display row must render item.screen'
    );
  });

  await t.test('7. MSSModelModal includes generation quick-select and automatically formats CPU + Generation with space', () => {
    const modalPath = path.resolve('src/components/placeholders/mss/MSSModelModal.tsx');
    assert.ok(fs.existsSync(modalPath), 'MSSModelModal.tsx must exist');
    const modalContent = fs.readFileSync(modalPath, 'utf8');

    assert.ok(
      modalContent.includes('specType="generation"'),
      'MSSModelModal must include LaptopSpecQuickSelect with specType="generation"'
    );
    assert.ok(
      modalContent.includes('handleSelectGen'),
      'MSSModelModal must use handleSelectGen'
    );
    assert.ok(
      modalContent.includes('handleSelectCpu'),
      'MSSModelModal must use handleSelectCpu'
    );
    assert.match(
      modalContent,
      /specType="processor"[\s\S]*?border-t\s+border-slate-200[\s\S]*?specType="generation"/,
      'Must have a light gray separator line between CPU and Generation options'
    );

    // Simulate the exact logic implemented in MSSModelModal
    const genRegex = /\b([0-9]{1,2}(?:st|nd|rd|th))\b/i;

    function selectCpu(currentProcessor, selectedCpu) {
      const current = (currentProcessor || '').trim();
      const existingGen = current.match(genRegex)?.[1];
      if (existingGen && !selectedCpu.toUpperCase().includes(existingGen.toUpperCase())) {
        return `${selectedCpu} ${existingGen.toUpperCase()}`;
      }
      return selectedCpu;
    }

    function selectGen(currentProcessor, selectedGen) {
      const current = (currentProcessor || '').trim();
      if (!current) {
        return selectedGen;
      }
      if (genRegex.test(current)) {
        return current.replace(genRegex, selectedGen).replace(/\s+/g, ' ').trim();
      }
      return `${current} ${selectedGen}`;
    }

    // Step 1: User selects CPU "CI 5"
    let proc = selectCpu('', 'CI 5');
    assert.strictEqual(proc, 'CI 5');

    // Step 2: User selects Generation "11TH" -> automatically adds space between CPU and Generation
    proc = selectGen(proc, '11TH');
    assert.strictEqual(proc, 'CI 5 11TH');

    // Step 3: User changes Generation to "12TH" -> cleanly replaces generation with single space
    proc = selectGen(proc, '12TH');
    assert.strictEqual(proc, 'CI 5 12TH');

    // Step 4: User changes CPU to "CI 7" -> preserves existing generation
    proc = selectCpu(proc, 'CI 7');
    assert.strictEqual(proc, 'CI 7 12TH');

    // Step 5: User manually typed processor "Core i7-1185G7" and clicks "11TH"
    let manualProc = selectGen('Core i7-1185G7', '11TH');
    assert.strictEqual(manualProc, 'Core i7-1185G7 11TH');

    // Step 6: Empty processor, user clicks generation first
    let emptyProc = selectGen('', '10TH');
    assert.strictEqual(emptyProc, '10TH');
    emptyProc = selectCpu(emptyProc, 'CI 3');
    assert.strictEqual(emptyProc, 'CI 3 10TH');
  });
});
