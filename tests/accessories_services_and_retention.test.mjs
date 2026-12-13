import test from 'node:test';
import assert from 'node:assert/strict';
import { validateServiceInput } from '../src/services/accessoriesServicesService.ts';

test('validateServiceInput validates Arabic/English names and non-negative prices', () => {
  const okAr = validateServiceInput('تصوير مستندات', 50);
  assert.equal(okAr.valid, true);
  assert.equal(okAr.cleanName, 'تصوير مستندات');
  assert.equal(okAr.cleanPrice, 50);

  const okEn = validateServiceInput('Cable Crimping', 25.5);
  assert.equal(okEn.valid, true);
  assert.equal(okEn.cleanPrice, 25.5);

  const empty = validateServiceInput('   ', 10);
  assert.equal(empty.valid, false);

  const neg = validateServiceInput('صيانة', -5);
  assert.equal(neg.valid, false);
});
