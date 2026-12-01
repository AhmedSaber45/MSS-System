import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildGroupedSelectableDevices,
  buildInventoryDisplayRows,
  selectUnitsForQuantity,
  isMissingUnitSchemaError,
} from '../../lib/mssUnitInventory.ts';
import {
  aggregateInventorySummary,
  deduplicateDevicesById,
} from '../mssInventoryAggregation.ts';
import type { MSSDevice } from '../../types/mssInventory.ts';
import type { MSSInvoice } from '../../types/mssCommerce.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIGRATIONS_DIR = path.resolve(__dirname, '../../../supabase/migrations');

function makeDevice(overrides: Partial<MSSDevice> & { id: string }): MSSDevice {
  return {
    serial_number: null,
    is_serialized: false,
    quantity: 1,
    batch_id: null,
    model_id: 'model-hp-840',
    purchase_cost: 12000,
    list_price: 14500,
    purchase_date: '2026-11-01',
    physical_condition: 'فرز أول ممتاز',
    stock_location: 'محل 1',
    status: 'AVAILABLE',
    notes: null,
    created_at: '2026-11-01T10:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
    ...overrides,
  };
}

describe('MSS Legacy Aggregated Inventory Migration SQL & App Compatibility (Offline)', () => {
  it('verifies all 4 SQL deliverables exist with NOT EXECUTED headers and required safeguards', () => {
    const schemaSql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '20261202_mss_legacy_conversion_schema.sql'),
      'utf8'
    );
    const convertSql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '20261202_mss_legacy_inventory_conversion.sql'),
      'utf8'
    );
    const validationSql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '20261202_mss_legacy_migration_validation.sql'),
      'utf8'
    );
    const rollbackSql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '20261202_mss_legacy_migration_rollback.sql'),
      'utf8'
    );

    for (const content of [schemaSql, convertSql, validationSql, rollbackSql]) {
      assert.match(content, /STATUS:\s*NOT EXECUTED/i);
    }

    // Schema SQL excludes is_legacy_converted across all views & RPC
    assert.match(schemaSql, /idx_mss_devices_legacy_source_unit/i);
    assert.match(schemaSql, /vw_public_mss_inventory/i);
    assert.match(schemaSql, /vw_public_mss_sold_summary/i);
    assert.match(schemaSql, /allocate_mss_sale_units/i);
    assert.match(schemaSql, /COALESCE\(d\.is_legacy_converted,\s*false\)\s*=\s*false/i);

    // Conversion SQL is transactional, non-destructive (zero DELETE FROM mss_devices), and idempotent
    assert.match(convertSql, /\bBEGIN;/);
    assert.match(convertSql, /\bCOMMIT;/);
    assert.match(convertSql, /PREFLIGHT_ABORT/);
    assert.match(convertSql, /POSTCHECK_ABORT/);
    assert.match(convertSql, /ON CONFLICT \(legacy_source_device_id, legacy_unit_index\)/);
    assert.match(convertSql, /UNMATCHED_OR_AMBIGUOUS/);
    assert.equal(/\bDELETE\s+FROM\s+public\.mss_devices\b/i.test(convertSql), false);

    // Validation SQL must contain zero mutating SQL keywords outside comments
    const strippedValidation = validationSql
      .replace(/--.*$/gm, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(
      /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER|CREATE)\b/i.test(strippedValidation),
      false
    );

    // Rollback SQL protects against overwriting post-migration business mutations
    assert.match(rollbackSql, /ROLLBACK_ABORT_UNSAFE/);
    assert.match(rollbackSql, /ROLLBACK_ABORT_REFERENCED/);
    assert.match(rollbackSql, /d?\.legacy_source_device_id IS NOT NULL|u\.legacy_source_device_id IS NOT NULL/);
  });

  it('excludes is_legacy_converted=true source rows cleanly to guarantee zero double counting', () => {
    const legacySource = makeDevice({
      id: 'legacy-src-5',
      quantity: 5,
      status: 'AVAILABLE',
      is_legacy_converted: true,
    });
    const convertedUnits: MSSDevice[] = Array.from({ length: 5 }, (_, idx) =>
      makeDevice({
        id: `unit-${idx + 1}`,
        quantity: 1,
        batch_id: legacySource.id,
        legacy_source_device_id: legacySource.id,
        legacy_unit_index: idx + 1,
        is_legacy_converted: false,
      })
    );

    const mixed = [legacySource, ...convertedUnits];
    assert.equal(deduplicateDevicesById(mixed).length, 5);

    const summary = aggregateInventorySummary(mixed);
    assert.equal(summary.available_total, 5);
    assert.equal(summary.total_units, 5);
    assert.equal(summary.total_cost_value, 60000);

    const selectable = buildGroupedSelectableDevices(mixed, 'AVAILABLE');
    assert.equal(selectable.length, 1);
    assert.equal(selectable[0].quantity, 5);
    assert.equal(selectable[0]._unitIds?.length, 5);

    const picks = selectUnitsForQuantity({
      devices: mixed,
      modelId: 'model-hp-840',
      branch: 'محل 1',
      requestedQty: 3,
    });
    assert.equal(picks.length, 3);
    assert.ok(picks.every(p => p.device.id !== legacySource.id && !p.isLegacyBulkRow));
  });

  it('prevents duplicate SOLD fallback rows when converted SOLD units share an ambiguous legacy invoice source', () => {
    const legacySoldSrc = makeDevice({
      id: 'legacy-sold-src',
      quantity: 2,
      status: 'SOLD',
      is_legacy_converted: true,
    });
    const unitA = makeDevice({
      id: 'sold-unit-1',
      quantity: 1,
      status: 'SOLD',
      legacy_source_device_id: legacySoldSrc.id,
      legacy_unit_index: 1,
    });
    const unitB = makeDevice({
      id: 'sold-unit-2',
      quantity: 1,
      status: 'SOLD',
      legacy_source_device_id: legacySoldSrc.id,
      legacy_unit_index: 2,
    });

    const invoice: MSSInvoice = {
      id: 'inv-107',
      invoice_number: 'MSS-INV-107',
      device_id: legacySoldSrc.id,
      serial_number: null,
      model_id: 'model-hp-840',
      selling_branch: 'محل 1',
      source_branch: 'محل 1',
      list_price_snapshot: 29000,
      discount_amount: 0,
      actual_sale_price: 29000,
      cost_snapshot: 24000,
      gross_profit: 5000,
      subtotal: 29000,
      items_count: 2,
      customer_name: 'عميل نقدي',
      customer_phone: null,
      warranty_period: 'شهر',
      notes: null,
      sale_date: '2026-11-29T12:00:00Z',
      is_returned: false,
      created_at: '2026-11-29T12:00:00Z',
      updated_at: '2026-11-29T12:00:00Z',
      items: [
        {
          id: 'item-1',
          invoice_id: 'inv-107',
          device_id: legacySoldSrc.id,
          model_id: 'model-hp-840',
          serial_number: null,
          is_serialized: false,
          quantity: 2,
          unit_price: 14500,
          list_price_snapshot: 29000,
          discount_amount: 0,
          actual_sale_price: 29000,
          cost_snapshot: 24000,
          gross_profit: 5000,
          source_branch: 'محل 1',
        },
      ],
    };

    const displayRows = buildInventoryDisplayRows([legacySoldSrc, unitA, unitB], [invoice]);
    const soldRows = displayRows.filter(r => r.status === 'SOLD');
    assert.equal(soldRows.length, 1);
    assert.equal(soldRows[0].quantity, 2);
    assert.equal(soldRows[0]._invoiceNumber, 'MSS-INV-107');
  });

  it('continues handling pre-migration devices (undefined is_legacy_converted) and detects missing column errors', () => {
    const preMigrationBulk = makeDevice({
      id: 'pre-bulk',
      quantity: 4,
      status: 'AVAILABLE',
    });
    const summary = aggregateInventorySummary([preMigrationBulk]);
    assert.equal(summary.available_total, 4);

    assert.equal(
      isMissingUnitSchemaError({ code: '42703', message: 'column "is_legacy_converted" does not exist' }),
      true
    );
  });
});
