-- ==============================================================================
-- STATUS: NOT EXECUTED
-- READ-ONLY RECONCILIATION & VALIDATION QUERIES — ZERO WRITES / ZERO MUTATIONS
-- ==============================================================================
-- Migration C: Legacy-to-Unit Conversion Reconciliation & Integrity Checks
-- File: supabase/migrations/20261202_mss_legacy_migration_validation.sql
--
-- Purpose:
--   Run each query section in Supabase SQL Editor BEFORE and/or AFTER executing
--   `20261202_mss_legacy_inventory_conversion.sql` to verify 100% numeric,
--   financial, status, branch, and relational parity with zero double-counting.
--
-- Safety: Strictly SELECT-only. Performs zero INSERT, UPDATE, DELETE, or DDL.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Migration Execution Runs Summary
-- ------------------------------------------------------------------------------
SELECT
    batch_id,
    status,
    pre_active_rows,
    pre_total_units,
    pre_total_cost,
    pre_total_list_price,
    legacy_rows_converted,
    unit_rows_created,
    post_active_rows,
    post_total_units,
    post_total_cost,
    post_total_list_price,
    (post_total_units - pre_total_units) AS unit_variance,
    (post_total_cost - pre_total_cost) AS cost_variance,
    (post_total_list_price - pre_total_list_price) AS list_price_variance,
    started_at,
    completed_at,
    notes
FROM public.mss_legacy_inventory_migration_runs
ORDER BY started_at DESC;

-- ------------------------------------------------------------------------------
-- 2. Residual Aggregated Rows Check (Expected: 0 rows after conversion)
-- ------------------------------------------------------------------------------
SELECT
    d.id,
    m.brand,
    m.model_name,
    d.stock_location,
    d.status,
    d.quantity,
    d.serial_number,
    d.is_serialized,
    d.is_legacy_converted,
    d.created_at
FROM public.mss_devices d
LEFT JOIN public.mss_models m ON d.model_id = m.id
WHERE COALESCE(d.is_legacy_converted, false) = false
  AND COALESCE(d.quantity, 1) > 1
ORDER BY d.created_at ASC;

-- ------------------------------------------------------------------------------
-- 3. Per-Source Row Expansion Check (Source Quantity vs Generated Unit Rows)
-- ------------------------------------------------------------------------------
SELECT
    src.id AS legacy_source_device_id,
    m.brand,
    m.model_name,
    src.stock_location,
    src.status AS source_status,
    COALESCE(src.quantity, 1) AS source_quantity,
    COUNT(u.id)::INTEGER AS generated_unit_count,
    (COUNT(u.id)::INTEGER - COALESCE(src.quantity, 1)) AS count_variance,
    SUM(u.purchase_cost)::NUMERIC(14, 2) AS generated_total_cost,
    (src.purchase_cost * COALESCE(src.quantity, 1))::NUMERIC(14, 2) AS source_total_cost,
    SUM(u.list_price)::NUMERIC(14, 2) AS generated_total_list_price,
    (src.list_price * COALESCE(src.quantity, 1))::NUMERIC(14, 2) AS source_total_list_price
FROM public.mss_devices src
LEFT JOIN public.mss_models m ON src.model_id = m.id
LEFT JOIN public.mss_devices u ON u.legacy_source_device_id = src.id
WHERE COALESCE(src.is_legacy_converted, false) = true
GROUP BY
    src.id,
    m.brand,
    m.model_name,
    src.stock_location,
    src.status,
    src.quantity,
    src.purchase_cost,
    src.list_price
ORDER BY count_variance DESC, src.created_at ASC;

-- ------------------------------------------------------------------------------
-- 4. Per-Model, Per-Branch, Per-Status Converted Source vs Generated Parity
-- ------------------------------------------------------------------------------
WITH source_totals AS (
    SELECT
        d.model_id,
        d.stock_location,
        d.status,
        SUM(COALESCE(d.quantity, 1))::INTEGER AS qty,
        SUM(COALESCE(d.purchase_cost, 0) * COALESCE(d.quantity, 1))::NUMERIC(14, 2) AS cost_total,
        SUM(COALESCE(d.list_price, 0) * COALESCE(d.quantity, 1))::NUMERIC(14, 2) AS list_total
    FROM public.mss_devices d
    WHERE COALESCE(d.is_legacy_converted, false) = true
    GROUP BY d.model_id, d.stock_location, d.status
),
generated_totals AS (
    SELECT
        d.model_id,
        d.stock_location,
        d.status,
        COUNT(*)::INTEGER AS qty,
        SUM(COALESCE(d.purchase_cost, 0))::NUMERIC(14, 2) AS cost_total,
        SUM(COALESCE(d.list_price, 0))::NUMERIC(14, 2) AS list_total
    FROM public.mss_devices d
    WHERE d.legacy_source_device_id IS NOT NULL
      AND COALESCE(d.is_legacy_converted, false) = false
    GROUP BY d.model_id, d.stock_location, d.status
)
SELECT
    COALESCE(s.model_id, g.model_id) AS model_id,
    m.brand,
    m.model_name,
    COALESCE(s.stock_location, g.stock_location) AS stock_location,
    COALESCE(s.status, g.status) AS status,
    COALESCE(s.qty, 0) AS legacy_source_qty,
    COALESCE(g.qty, 0) AS generated_unit_qty,
    (COALESCE(g.qty, 0) - COALESCE(s.qty, 0)) AS qty_variance,
    COALESCE(s.cost_total, 0.00) AS legacy_source_cost,
    COALESCE(g.cost_total, 0.00) AS generated_unit_cost,
    (COALESCE(g.cost_total, 0.00) - COALESCE(s.cost_total, 0.00)) AS cost_variance,
    COALESCE(s.list_total, 0.00) AS legacy_source_list_price,
    COALESCE(g.list_total, 0.00) AS generated_unit_list_price
FROM source_totals s
FULL OUTER JOIN generated_totals g
  ON s.model_id = g.model_id
 AND s.stock_location = g.stock_location
 AND s.status = g.status
LEFT JOIN public.mss_models m ON COALESCE(s.model_id, g.model_id) = m.id
ORDER BY ABS(COALESCE(g.qty, 0) - COALESCE(s.qty, 0)) DESC, m.brand, m.model_name;

-- ------------------------------------------------------------------------------
-- 5. Active Inventory Status Breakdown (Should Match Pre-Conversion Counts)
-- ------------------------------------------------------------------------------
SELECT
    status,
    COUNT(*) FILTER (WHERE is_serialized = true)::INTEGER AS serialized_units,
    COUNT(*) FILTER (WHERE COALESCE(is_serialized, false) = false)::INTEGER AS non_serialized_units,
    SUM(COALESCE(quantity, 1))::INTEGER AS total_active_units,
    SUM(COALESCE(purchase_cost, 0) * COALESCE(quantity, 1))::NUMERIC(14, 2) AS total_cost_value,
    SUM(COALESCE(list_price, 0) * COALESCE(quantity, 1))::NUMERIC(14, 2) AS total_list_value
FROM public.mss_devices
WHERE COALESCE(is_legacy_converted, false) = false
GROUP BY status
ORDER BY status;

-- ------------------------------------------------------------------------------
-- 6. Duplicate Unit Index & Duplicate Serial Audit (Expected: 0 rows)
-- ------------------------------------------------------------------------------
SELECT
    legacy_source_device_id,
    legacy_unit_index,
    COUNT(*)::INTEGER AS duplicate_count
FROM public.mss_devices
WHERE legacy_source_device_id IS NOT NULL
GROUP BY legacy_source_device_id, legacy_unit_index
HAVING COUNT(*) > 1;

-- ------------------------------------------------------------------------------
-- 7. Unmatched / Ambiguous Historical Invoice & Reservation References Report
-- (Operator Review Queue — never guessed during migration)
-- ------------------------------------------------------------------------------
SELECT
    l.migration_batch_id,
    l.source_device_id,
    m.brand,
    m.model_name,
    l.stock_location,
    l.source_status,
    l.source_quantity,
    l.units_created,
    l.linking_status,
    l.linking_notes,
    (
        SELECT string_agg(inv.invoice_number || ' (qty=' || ii.quantity || ', returned=' || inv.is_returned || ')', ', ')
        FROM public.mss_invoice_items ii
        JOIN public.mss_invoices inv ON ii.invoice_id = inv.id
        WHERE ii.device_id = l.source_device_id
    ) AS related_invoices,
    (
        SELECT string_agg(res.reservation_number || ' (qty=' || ri.quantity || ', status=' || res.status || ')', ', ')
        FROM public.mss_reservation_items ri
        JOIN public.mss_reservations res ON ri.reservation_id = res.id
        WHERE ri.device_id = l.source_device_id
    ) AS related_reservations
FROM public.mss_legacy_inventory_migration_log l
LEFT JOIN public.mss_models m ON l.model_id = m.id
WHERE l.linking_status = 'UNMATCHED_OR_AMBIGUOUS'
ORDER BY l.created_at DESC, m.model_name;

-- ------------------------------------------------------------------------------
-- 8. Public Catalog & Sold Views Zero-Double-Counting Cross-Check
-- ------------------------------------------------------------------------------
WITH active_device_summary AS (
    SELECT
        d.model_id,
        COALESCE(s.name, d.stock_location) AS branch_name,
        d.status,
        SUM(COALESCE(d.quantity, 1))::INTEGER AS raw_active_qty
    FROM public.mss_devices d
    LEFT JOIN public.system_stores s ON (
        d.stock_location = s.name
        OR d.stock_location = s.code
        OR d.stock_location = s.id::text
    )
    WHERE d.status IN ('AVAILABLE', 'RESERVED', 'SOLD')
      AND COALESCE(d.is_legacy_converted, false) = false
      AND (s.is_active IS NULL OR s.is_active = true)
      AND (s.is_archived IS NULL OR s.is_archived = false)
    GROUP BY d.model_id, COALESCE(s.name, d.stock_location), d.status
)
SELECT
    COALESCE(v.model_id, a.model_id) AS model_id,
    COALESCE(v.branch_name, a.branch_name) AS branch_name,
    COALESCE(v.status, a.status) AS status,
    COALESCE(v.quantity, 0) AS public_view_qty,
    COALESCE(a.raw_active_qty, 0) AS unit_ledger_qty,
    (COALESCE(v.quantity, 0) - COALESCE(a.raw_active_qty, 0)) AS view_variance
FROM public.vw_public_mss_inventory v
FULL OUTER JOIN active_device_summary a
  ON v.model_id = a.model_id
 AND v.branch_name = a.branch_name
 AND v.status = a.status
WHERE COALESCE(v.quantity, 0) <> COALESCE(a.raw_active_qty, 0);

-- ==============================================================================
-- End of Validation & Reconciliation Queries
-- STATUS: NOT EXECUTED
-- ==============================================================================
