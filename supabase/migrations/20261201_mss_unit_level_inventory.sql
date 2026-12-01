-- ==============================================================================
-- STATUS: NOT EXECUTED
-- DO NOT EXECUTE AUTOMATICALLY IN PRODUCTION WITHOUT EXPLICIT USER REVIEW
-- ==============================================================================
-- Migration: MSS Internal Unit-Level Inventory Tracking & Atomic Sale Allocation
-- File: supabase/migrations/20261201_mss_unit_level_inventory.sql
--
-- Purpose:
--   1. Adds nullable provenance column `batch_id` to `public.mss_devices` for
--      aggregated batches stored internally as individual 1-unit records.
--   2. Creates relational linking tables `public.mss_invoice_item_units` and
--      `public.mss_reservation_item_units` with partial unique active-device indexes
--      to guarantee a physical unit can NEVER be allocated to two active sales
--      or two active reservations simultaneously.
--   3. Creates atomic PostgreSQL RPC `public.allocate_mss_sale_units` using
--      `FOR UPDATE SKIP LOCKED` for concurrency-safe unit allocation.
--   4. Updates `public.vw_public_mss_sold_summary` so `mss_invoice_item_units`
--      exclusions prevent double-counting unit-level sold rows in public stats.
--
-- Data Safety Guarantees:
--   - ZERO historical mutations: does NOT split, delete, backfill, or rewrite
--     any existing `mss_devices`, `mss_models`, `mss_invoices`, or `mss_invoice_items`.
--   - Legacy unsplit aggregated rows (`quantity > 1`) coexist safely alongside
--     newly created individual unit rows (`quantity = 1`).
-- ==============================================================================

-- 1. Optional internal batch provenance column on mss_devices
ALTER TABLE IF EXISTS public.mss_devices
    ADD COLUMN IF NOT EXISTS batch_id UUID;

CREATE INDEX IF NOT EXISTS idx_mss_devices_batch_id
    ON public.mss_devices (batch_id)
    WHERE batch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mss_devices_unit_lookup
    ON public.mss_devices (model_id, stock_location, status, is_serialized, created_at);

COMMENT ON COLUMN public.mss_devices.batch_id IS
    'Optional internal UUID linking units created together in an aggregated stock entry. Never displayed in UI.';

-- 2. Linking Table: mss_invoice_item_units (Maps 1 aggregated invoice item -> N physical units)
CREATE TABLE IF NOT EXISTS public.mss_invoice_item_units (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    invoice_item_id UUID NOT NULL REFERENCES public.mss_invoice_items(id) ON DELETE CASCADE,
    invoice_id UUID NOT NULL REFERENCES public.mss_invoices(id) ON DELETE CASCADE,
    device_id UUID NOT NULL REFERENCES public.mss_devices(id) ON DELETE RESTRICT,
    model_id UUID NOT NULL REFERENCES public.mss_models(id) ON DELETE RESTRICT,
    unit_cost NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (unit_cost >= 0),
    unit_list_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (unit_list_price >= 0),
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    CONSTRAINT uq_mss_invoice_item_units_pair UNIQUE (invoice_item_id, device_id)
);

-- Guarantees a physical device unit cannot belong to two active (non-returned) sales at once
CREATE UNIQUE INDEX IF NOT EXISTS idx_mss_invoice_item_units_active_device
    ON public.mss_invoice_item_units (device_id)
    WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_mss_invoice_item_units_invoice
    ON public.mss_invoice_item_units (invoice_id);

CREATE INDEX IF NOT EXISTS idx_mss_invoice_item_units_item
    ON public.mss_invoice_item_units (invoice_item_id);

ALTER TABLE public.mss_invoice_item_units ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view invoice item units" ON public.mss_invoice_item_units;
DROP POLICY IF EXISTS "Public can insert invoice item units" ON public.mss_invoice_item_units;
DROP POLICY IF EXISTS "Public can update invoice item units" ON public.mss_invoice_item_units;

-- Match mss_invoice_items desktop write architecture while preventing public deletes
CREATE POLICY "Public can view invoice item units"
    ON public.mss_invoice_item_units
    FOR SELECT
    TO anon, authenticated
    USING (true);

CREATE POLICY "Public can insert invoice item units"
    ON public.mss_invoice_item_units
    FOR INSERT
    TO anon, authenticated
    WITH CHECK (true);

CREATE POLICY "Public can update invoice item units"
    ON public.mss_invoice_item_units
    FOR UPDATE
    TO anon, authenticated
    USING (true)
    WITH CHECK (true);

-- 3. Linking Table: mss_reservation_item_units (Maps reservation item -> N physical units)
CREATE TABLE IF NOT EXISTS public.mss_reservation_item_units (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_item_id UUID NOT NULL REFERENCES public.mss_reservation_items(id) ON DELETE CASCADE,
    reservation_id UUID NOT NULL REFERENCES public.mss_reservations(id) ON DELETE CASCADE,
    device_id UUID NOT NULL REFERENCES public.mss_devices(id) ON DELETE RESTRICT,
    model_id UUID NOT NULL REFERENCES public.mss_models(id) ON DELETE RESTRICT,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    CONSTRAINT uq_mss_reservation_item_units_pair UNIQUE (reservation_item_id, device_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mss_reservation_item_units_active_device
    ON public.mss_reservation_item_units (device_id)
    WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_mss_reservation_item_units_res
    ON public.mss_reservation_item_units (reservation_id);

ALTER TABLE public.mss_reservation_item_units ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view reservation item units" ON public.mss_reservation_item_units;
DROP POLICY IF EXISTS "Public can insert reservation item units" ON public.mss_reservation_item_units;
DROP POLICY IF EXISTS "Public can update reservation item units" ON public.mss_reservation_item_units;

CREATE POLICY "Public can view reservation item units"
    ON public.mss_reservation_item_units
    FOR SELECT
    TO anon, authenticated
    USING (true);

CREATE POLICY "Public can insert reservation item units"
    ON public.mss_reservation_item_units
    FOR INSERT
    TO anon, authenticated
    WITH CHECK (true);

CREATE POLICY "Public can update reservation item units"
    ON public.mss_reservation_item_units
    FOR UPDATE
    TO anon, authenticated
    USING (true)
    WITH CHECK (true);

-- 4. Atomic PostgreSQL Unit Allocation RPC (Concurrency-Safe via FOR UPDATE SKIP LOCKED)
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

-- 5. Keep Public Sold Statistics View Strictly Synchronized with Unit-Level Link Table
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

CREATE OR REPLACE FUNCTION public.get_public_mss_sold_by_branch_model()
RETURNS TABLE (
    model_id UUID,
    branch_name TEXT,
    sold_quantity INTEGER
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        v.model_id,
        v.branch_name,
        v.sold_quantity
    FROM public.vw_public_mss_sold_summary v
    ORDER BY v.branch_name ASC, v.model_id ASC;
$$;

GRANT EXECUTE ON FUNCTION public.get_public_mss_sold_by_branch_model() TO anon, authenticated;
