-- ==============================================================================
-- STATUS: NOT EXECUTED
-- DO NOT EXECUTE AUTOMATICALLY — FOR OPERATOR REVIEW & CONTROLLED EXECUTION ONLY
-- ==============================================================================
-- Migration A: Legacy Aggregated Inventory Conversion — Schema & Views Extension
-- File: supabase/migrations/20261202_mss_legacy_conversion_schema.sql
--
-- Purpose:
--   1. Ensures unit-level foundation schema (`batch_id`, `mss_invoice_item_units`,
--      `mss_reservation_item_units`) is present.
--   2. Adds deterministic provenance, idempotency, and audit-preservation columns
--      to `public.mss_devices` so converted legacy aggregated rows are preserved
--      in-place (`is_legacy_converted = true`) without breaking existing FKs.
--   3. Creates audit tables `public.mss_legacy_inventory_migration_runs` and
--      `public.mss_legacy_inventory_migration_log`.
--   4. Updates active inventory, availability, allocation RPC, and public catalog
--      views to strictly filter out `is_legacy_converted = true` rows so zero
--      double-counting can occur during or after migration.
--
-- Target: Supabase PostgreSQL (MSS Schema)
-- Safe to re-run: YES (Idempotent DDL)
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ==============================================================================
-- 1. Ensure Unit-Level Foundation Columns & Link Tables Exist
-- ==============================================================================

ALTER TABLE IF EXISTS public.mss_devices
    ADD COLUMN IF NOT EXISTS batch_id UUID;

ALTER TABLE IF EXISTS public.mss_devices
    ADD COLUMN IF NOT EXISTS is_serialized BOOLEAN DEFAULT TRUE;

ALTER TABLE IF EXISTS public.mss_devices
    ADD COLUMN IF NOT EXISTS quantity INTEGER DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_mss_devices_batch_id
    ON public.mss_devices (batch_id)
    WHERE batch_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.mss_invoice_item_units (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    invoice_id UUID NOT NULL REFERENCES public.mss_invoices(id) ON DELETE CASCADE,
    invoice_item_id UUID NOT NULL REFERENCES public.mss_invoice_items(id) ON DELETE CASCADE,
    device_id UUID NOT NULL REFERENCES public.mss_devices(id) ON DELETE RESTRICT,
    model_id UUID NOT NULL REFERENCES public.mss_models(id) ON DELETE RESTRICT,
    serial_number TEXT,
    unit_cost_snapshot NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (unit_cost_snapshot >= 0),
    unit_list_price_snapshot NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (unit_list_price_snapshot >= 0),
    unit_discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (unit_discount_amount >= 0),
    unit_sale_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (unit_sale_price >= 0),
    unit_gross_profit NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    source_branch TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    returned_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    CONSTRAINT uq_mss_invoice_item_units_item_device UNIQUE (invoice_item_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_mss_iiu_invoice ON public.mss_invoice_item_units (invoice_id);
CREATE INDEX IF NOT EXISTS idx_mss_iiu_invoice_item ON public.mss_invoice_item_units (invoice_item_id);
CREATE INDEX IF NOT EXISTS idx_mss_iiu_device ON public.mss_invoice_item_units (device_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mss_iiu_active_device
    ON public.mss_invoice_item_units (device_id)
    WHERE is_active = true;

CREATE TABLE IF NOT EXISTS public.mss_reservation_item_units (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id UUID NOT NULL REFERENCES public.mss_reservations(id) ON DELETE CASCADE,
    reservation_item_id UUID NOT NULL REFERENCES public.mss_reservation_items(id) ON DELETE CASCADE,
    device_id UUID NOT NULL REFERENCES public.mss_devices(id) ON DELETE RESTRICT,
    model_id UUID NOT NULL REFERENCES public.mss_models(id) ON DELETE RESTRICT,
    serial_number TEXT,
    source_branch TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    released_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    CONSTRAINT uq_mss_reservation_item_units_item_device UNIQUE (reservation_item_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_mss_riu_reservation ON public.mss_reservation_item_units (reservation_id);
CREATE INDEX IF NOT EXISTS idx_mss_riu_reservation_item ON public.mss_reservation_item_units (reservation_item_id);
CREATE INDEX IF NOT EXISTS idx_mss_riu_device ON public.mss_reservation_item_units (device_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mss_riu_active_device
    ON public.mss_reservation_item_units (device_id)
    WHERE is_active = true;

-- ==============================================================================
-- 2. Legacy Conversion Provenance & Preservation Columns on public.mss_devices
-- ==============================================================================

ALTER TABLE IF EXISTS public.mss_devices
    ADD COLUMN IF NOT EXISTS is_legacy_converted BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE IF EXISTS public.mss_devices
    ADD COLUMN IF NOT EXISTS legacy_source_device_id UUID REFERENCES public.mss_devices(id) ON DELETE RESTRICT;

ALTER TABLE IF EXISTS public.mss_devices
    ADD COLUMN IF NOT EXISTS legacy_unit_index INTEGER;

ALTER TABLE IF EXISTS public.mss_devices
    ADD COLUMN IF NOT EXISTS legacy_converted_at TIMESTAMPTZ;

ALTER TABLE IF EXISTS public.mss_devices
    ADD COLUMN IF NOT EXISTS legacy_migration_batch_id UUID;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_mss_devices_legacy_unit_index_positive'
    ) THEN
        ALTER TABLE public.mss_devices
            ADD CONSTRAINT chk_mss_devices_legacy_unit_index_positive
            CHECK (legacy_unit_index IS NULL OR legacy_unit_index >= 1);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_mss_devices_legacy_unit_not_self'
    ) THEN
        ALTER TABLE public.mss_devices
            ADD CONSTRAINT chk_mss_devices_legacy_unit_not_self
            CHECK (legacy_source_device_id IS NULL OR legacy_source_device_id <> id);
    END IF;
END $$;

-- Idempotency guarantee: a given (legacy_source_device_id, legacy_unit_index)
-- can never be inserted twice even if migration SQL is re-executed.
CREATE UNIQUE INDEX IF NOT EXISTS idx_mss_devices_legacy_source_unit
    ON public.mss_devices (legacy_source_device_id, legacy_unit_index)
    WHERE legacy_source_device_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mss_devices_is_legacy_converted
    ON public.mss_devices (is_legacy_converted);

CREATE INDEX IF NOT EXISTS idx_mss_devices_legacy_migration_batch
    ON public.mss_devices (legacy_migration_batch_id)
    WHERE legacy_migration_batch_id IS NOT NULL;

-- ==============================================================================
-- 3. Audit Tables for Migration Execution & Per-Device Provenance
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.mss_legacy_inventory_migration_runs (
    batch_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    status TEXT NOT NULL DEFAULT 'STARTED' CHECK (status IN ('STARTED', 'COMPLETED', 'NO_OP', 'ROLLED_BACK')),
    pre_active_rows INTEGER NOT NULL DEFAULT 0,
    pre_total_units INTEGER NOT NULL DEFAULT 0,
    pre_total_cost NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
    pre_total_list_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
    legacy_rows_converted INTEGER NOT NULL DEFAULT 0,
    unit_rows_created INTEGER NOT NULL DEFAULT 0,
    post_active_rows INTEGER,
    post_total_units INTEGER,
    post_total_cost NUMERIC(14, 2),
    post_total_list_price NUMERIC(14, 2),
    notes TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    completed_at TIMESTAMPTZ,
    rolled_back_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.mss_legacy_inventory_migration_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    migration_batch_id UUID NOT NULL REFERENCES public.mss_legacy_inventory_migration_runs(batch_id) ON DELETE CASCADE,
    source_device_id UUID NOT NULL REFERENCES public.mss_devices(id) ON DELETE RESTRICT,
    model_id UUID NOT NULL REFERENCES public.mss_models(id) ON DELETE RESTRICT,
    stock_location TEXT NOT NULL,
    source_status TEXT NOT NULL,
    source_quantity INTEGER NOT NULL CHECK (source_quantity >= 1),
    source_purchase_cost NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    source_list_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    units_created INTEGER NOT NULL CHECK (units_created >= 1),
    generated_unit_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
    linking_status TEXT NOT NULL DEFAULT 'NOT_APPLICABLE' CHECK (
        linking_status IN ('NOT_APPLICABLE', 'LINKED_EXACT', 'UNMATCHED_OR_AMBIGUOUS', 'ROLLED_BACK')
    ),
    linking_notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    CONSTRAINT uq_mss_legacy_migration_log_batch_source UNIQUE (migration_batch_id, source_device_id)
);

CREATE INDEX IF NOT EXISTS idx_mss_legacy_log_batch
    ON public.mss_legacy_inventory_migration_log (migration_batch_id);
CREATE INDEX IF NOT EXISTS idx_mss_legacy_log_source
    ON public.mss_legacy_inventory_migration_log (source_device_id);
CREATE INDEX IF NOT EXISTS idx_mss_legacy_log_linking_status
    ON public.mss_legacy_inventory_migration_log (linking_status);

ALTER TABLE public.mss_legacy_inventory_migration_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mss_legacy_inventory_migration_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow read access to mss_legacy_inventory_migration_runs" ON public.mss_legacy_inventory_migration_runs;
CREATE POLICY "Allow read access to mss_legacy_inventory_migration_runs"
    ON public.mss_legacy_inventory_migration_runs
    FOR SELECT
    TO anon, authenticated
    USING (true);

DROP POLICY IF EXISTS "Allow service_role manage mss_legacy_inventory_migration_runs" ON public.mss_legacy_inventory_migration_runs;
CREATE POLICY "Allow service_role manage mss_legacy_inventory_migration_runs"
    ON public.mss_legacy_inventory_migration_runs
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "Allow read access to mss_legacy_inventory_migration_log" ON public.mss_legacy_inventory_migration_log;
CREATE POLICY "Allow read access to mss_legacy_inventory_migration_log"
    ON public.mss_legacy_inventory_migration_log
    FOR SELECT
    TO anon, authenticated
    USING (true);

DROP POLICY IF EXISTS "Allow service_role manage mss_legacy_inventory_migration_log" ON public.mss_legacy_inventory_migration_log;
CREATE POLICY "Allow service_role manage mss_legacy_inventory_migration_log"
    ON public.mss_legacy_inventory_migration_log
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

GRANT SELECT ON public.mss_legacy_inventory_migration_runs TO anon, authenticated;
GRANT SELECT ON public.mss_legacy_inventory_migration_log TO anon, authenticated;
GRANT ALL ON public.mss_legacy_inventory_migration_runs TO service_role;
GRANT ALL ON public.mss_legacy_inventory_migration_log TO service_role;

-- ==============================================================================
-- 4. Update Views & Unit Allocation RPC to Exclude is_legacy_converted = true
-- ==============================================================================

-- 4.1 Concurrency-safe sale allocation RPC
CREATE OR REPLACE FUNCTION public.allocate_mss_sale_units(
    p_model_id UUID,
    p_branch TEXT,
    p_quantity INTEGER,
    p_preferred_unit_ids UUID[] DEFAULT NULL
)
RETURNS TABLE (
    allocated_device_id UUID,
    unit_cost NUMERIC(12, 2),
    unit_list_price NUMERIC(12, 2)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_claimed_count INTEGER := 0;
BEGIN
    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE EXCEPTION 'Requested quantity must be positive';
    END IF;

    RETURN QUERY
    WITH locked_candidates AS (
        SELECT d.id, d.purchase_cost, d.list_price
        FROM public.mss_devices d
        WHERE d.model_id = p_model_id
          AND d.stock_location = p_branch
          AND d.status = 'AVAILABLE'
          AND COALESCE(d.is_legacy_converted, false) = false
          AND (d.serial_number IS NULL OR TRIM(d.serial_number) = '' OR d.is_serialized = false)
          AND COALESCE(d.quantity, 1) = 1
        ORDER BY
            CASE
                WHEN p_preferred_unit_ids IS NOT NULL AND d.id = ANY(p_preferred_unit_ids) THEN 0
                ELSE 1
            END,
            d.created_at ASC,
            d.id ASC
        LIMIT p_quantity
        FOR UPDATE SKIP LOCKED
    ),
    updated_units AS (
        UPDATE public.mss_devices d
        SET status = 'SOLD',
            quantity = 1,
            updated_at = timezone('utc', now())
        FROM locked_candidates lc
        WHERE d.id = lc.id
        RETURNING d.id, d.purchase_cost, d.list_price
    )
    SELECT uu.id, uu.purchase_cost, uu.list_price
    FROM updated_units uu;

    GET DIAGNOSTICS v_claimed_count = ROW_COUNT;
    IF v_claimed_count < p_quantity THEN
        RAISE EXCEPTION 'INSUFFICIENT_UNIT_STOCK: Requested %, locked % for model % at %',
            p_quantity, v_claimed_count, p_model_id, p_branch;
    END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.allocate_mss_sale_units(UUID, TEXT, INTEGER, UUID[]) TO anon, authenticated;

-- 4.2 Public inventory catalog view (zero double-counting)
CREATE OR REPLACE VIEW public.vw_public_mss_inventory AS
SELECT
    md5(m.id::text || '_' || COALESCE(s.name, d.stock_location) || '_' || d.status) AS id,
    m.id AS model_id,
    m.model_name,
    m.brand,
    m.category,
    m.processor,
    m.gpu,
    m.ram,
    m.storage,
    m.screen_size,
    m.specifications,
    COALESCE(NULLIF(MAX(d.list_price), 0), m.default_list_price, 0)::NUMERIC(12, 2) AS selling_price,
    COALESCE(s.name, d.stock_location) AS branch_name,
    d.status AS status,
    SUM(COALESCE(d.quantity, 1))::INTEGER AS quantity,
    MAX(d.updated_at) AS last_updated_at
FROM public.mss_devices d
JOIN public.mss_models m ON d.model_id = m.id
LEFT JOIN public.system_stores s ON (
    d.stock_location = s.name
    OR d.stock_location = s.code
    OR d.stock_location = s.id::text
)
WHERE d.status IN ('AVAILABLE', 'RESERVED', 'SOLD')
  AND COALESCE(d.is_legacy_converted, false) = false
  AND (s.is_active IS NULL OR s.is_active = true)
  AND (s.is_archived IS NULL OR s.is_archived = false)
GROUP BY
    m.id,
    m.model_name,
    m.brand,
    m.category,
    m.processor,
    m.gpu,
    m.ram,
    m.storage,
    m.screen_size,
    m.specifications,
    COALESCE(s.name, d.stock_location),
    d.status
HAVING SUM(COALESCE(d.quantity, 1)) > 0;

GRANT SELECT ON public.vw_public_mss_inventory TO anon, authenticated;

-- 4.3 Public sold statistics view (exclude converted legacy source rows from orphan check)
CREATE OR REPLACE VIEW public.vw_public_mss_sold_summary AS
WITH active_stores AS (
    SELECT id::text AS store_id, code, name, is_archived
    FROM public.system_stores
),
invoice_item_sales AS (
    SELECT
        ii.model_id,
        COALESCE(s.name, COALESCE(ii.source_branch, inv.source_branch, inv.selling_branch)) AS branch_name,
        COALESCE(ii.quantity, 1)::INTEGER AS sold_qty
    FROM public.mss_invoice_items ii
    JOIN public.mss_invoices inv ON ii.invoice_id = inv.id
    LEFT JOIN active_stores s ON (
        COALESCE(ii.source_branch, inv.source_branch, inv.selling_branch) = s.name
        OR COALESCE(ii.source_branch, inv.source_branch, inv.selling_branch) = s.code
        OR COALESCE(ii.source_branch, inv.source_branch, inv.selling_branch) = s.store_id
    )
    WHERE inv.is_returned = false
      AND (s.is_archived IS NULL OR s.is_archived = false)
),
legacy_header_sales AS (
    SELECT
        inv.model_id,
        COALESCE(s.name, COALESCE(inv.source_branch, inv.selling_branch)) AS branch_name,
        COALESCE(inv.items_count, 1)::INTEGER AS sold_qty
    FROM public.mss_invoices inv
    LEFT JOIN active_stores s ON (
        COALESCE(inv.source_branch, inv.selling_branch) = s.name
        OR COALESCE(inv.source_branch, inv.selling_branch) = s.code
        OR COALESCE(inv.source_branch, inv.selling_branch) = s.store_id
    )
    WHERE inv.is_returned = false
      AND NOT EXISTS (
          SELECT 1 FROM public.mss_invoice_items ii WHERE ii.invoice_id = inv.id
      )
      AND (s.is_archived IS NULL OR s.is_archived = false)
),
orphan_sold_devices AS (
    SELECT
        d.model_id,
        COALESCE(s.name, d.stock_location) AS branch_name,
        COALESCE(d.quantity, 1)::INTEGER AS sold_qty
    FROM public.mss_devices d
    LEFT JOIN active_stores s ON (
        d.stock_location = s.name
        OR d.stock_location = s.code
        OR d.stock_location = s.store_id
    )
    WHERE d.status = 'SOLD'
      AND COALESCE(d.is_legacy_converted, false) = false
      AND (s.is_archived IS NULL OR s.is_archived = false)
      AND NOT EXISTS (
          SELECT 1
          FROM public.mss_invoice_items ii
          JOIN public.mss_invoices inv ON ii.invoice_id = inv.id
          WHERE inv.is_returned = false AND ii.device_id = d.id
      )
      AND NOT EXISTS (
          SELECT 1
          FROM public.mss_invoice_item_units iiu
          JOIN public.mss_invoices inv ON iiu.invoice_id = inv.id
          WHERE inv.is_returned = false AND iiu.is_active = true AND iiu.device_id = d.id
      )
      AND NOT EXISTS (
          SELECT 1
          FROM public.mss_invoices inv
          WHERE inv.is_returned = false AND inv.device_id = d.id
      )
      AND (
          d.legacy_source_device_id IS NULL
          OR (
              NOT EXISTS (
                  SELECT 1
                  FROM public.mss_invoice_items ii
                  JOIN public.mss_invoices inv ON ii.invoice_id = inv.id
                  WHERE inv.is_returned = false AND ii.device_id = d.legacy_source_device_id
              )
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.mss_invoices inv
                  WHERE inv.is_returned = false AND inv.device_id = d.legacy_source_device_id
              )
          )
      )
),
combined_sales AS (
    SELECT model_id, branch_name, sold_qty FROM invoice_item_sales
    UNION ALL
    SELECT model_id, branch_name, sold_qty FROM legacy_header_sales
    UNION ALL
    SELECT model_id, branch_name, sold_qty FROM orphan_sold_devices
)
SELECT
    model_id,
    branch_name,
    SUM(sold_qty)::INTEGER AS sold_quantity
FROM combined_sales
WHERE model_id IS NOT NULL
  AND branch_name IS NOT NULL
GROUP BY model_id, branch_name
HAVING SUM(sold_qty) > 0;

GRANT SELECT ON public.vw_public_mss_sold_summary TO anon, authenticated;

-- 4.4 Internal catalog availability views (exclude converted legacy source rows, sum quantities cleanly)
CREATE OR REPLACE VIEW public.mss_model_availability_view AS
SELECT
    m.id AS model_id,
    m.brand,
    m.model_name,
    m.category,
    m.processor,
    m.ram,
    m.storage,
    m.screen_size,
    m.default_list_price,
    COALESCE(SUM(CASE WHEN d.stock_location = 'محل 1' AND d.status = 'AVAILABLE' THEN COALESCE(d.quantity, 1) ELSE 0 END), 0)::BIGINT AS available_shop1,
    COALESCE(SUM(CASE WHEN d.stock_location = 'محل 2' AND d.status = 'AVAILABLE' THEN COALESCE(d.quantity, 1) ELSE 0 END), 0)::BIGINT AS available_shop2,
    COALESCE(SUM(CASE WHEN d.status = 'AVAILABLE' THEN COALESCE(d.quantity, 1) ELSE 0 END), 0)::BIGINT AS total_available,
    COALESCE(SUM(CASE WHEN d.status = 'RESERVED' THEN COALESCE(d.quantity, 1) ELSE 0 END), 0)::BIGINT AS reserved_count,
    COALESCE(SUM(CASE WHEN d.status = 'SOLD' THEN COALESCE(d.quantity, 1) ELSE 0 END), 0)::BIGINT AS sold_count
FROM public.mss_models m
LEFT JOIN public.mss_devices d
    ON m.id = d.model_id
   AND COALESCE(d.is_legacy_converted, false) = false
GROUP BY m.id;

CREATE OR REPLACE VIEW public.vw_mss_model_availability AS
SELECT
    m.id AS model_id,
    m.brand,
    m.model_name,
    m.category,
    m.default_list_price,
    COALESCE(SUM(COALESCE(d.quantity, 1)) FILTER (WHERE d.status = 'AVAILABLE' AND d.stock_location = 'محل 1'), 0)::BIGINT AS available_shop1,
    COALESCE(SUM(COALESCE(d.quantity, 1)) FILTER (WHERE d.status = 'AVAILABLE' AND d.stock_location = 'محل 2'), 0)::BIGINT AS available_shop2,
    COALESCE(SUM(COALESCE(d.quantity, 1)) FILTER (WHERE d.status = 'AVAILABLE'), 0)::BIGINT AS total_available,
    COALESCE(SUM(COALESCE(d.quantity, 1)) FILTER (WHERE d.status = 'RESERVED'), 0)::BIGINT AS reserved_count,
    COALESCE(SUM(COALESCE(d.quantity, 1)) FILTER (WHERE d.status = 'SOLD'), 0)::BIGINT AS sold_count
FROM public.mss_models m
LEFT JOIN public.mss_devices d
    ON m.id = d.model_id
   AND COALESCE(d.is_legacy_converted, false) = false
GROUP BY m.id, m.brand, m.model_name, m.category, m.default_list_price;

GRANT SELECT ON public.mss_model_availability_view TO anon, authenticated;
GRANT SELECT ON public.vw_mss_model_availability TO anon, authenticated;

-- ==============================================================================
-- End of Migration A (Schema & Views Extension)
-- STATUS: NOT EXECUTED
-- ==============================================================================
