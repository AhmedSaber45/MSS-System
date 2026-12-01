-- ==============================================================================
-- STATUS: NOT EXECUTED
-- DO NOT EXECUTE DIRECTLY IN PRODUCTION WITHOUT EXPLICIT USER AUTHORIZATION
-- ==============================================================================
-- Migration: Public MSS Inventory — Authoritative Branch & Sold Device Statistics
-- File: supabase/migrations/20261201_public_mss_inventory_sold_statistics.sql
-- Description:
--   Creates a dedicated read-only view and SECURITY DEFINER RPC providing exact
--   sold device quantities grouped strictly by (model_id, branch_name) for the
--   standalone Public MSS Inventory web application.
--
--   Accounting Rules:
--     1. Active sales from non-returned invoice items (mss_invoice_items JOIN mss_invoices
--        WHERE is_returned = false) using actual sold quantity (handles bulk & multi-device sales).
--     2. Legacy non-returned invoice headers that have no rows in mss_invoice_items
--        (using COALESCE(items_count, 1)).
--     3. Orphaned/legacy mss_devices rows marked status = 'SOLD' only when NOT already
--        linked to any active non-returned invoice (prevents double-counting).
--     4. Branch names normalized against active non-archived public.system_stores
--        by name, code, or id::text.
--     5. Strictly exposes ONLY (model_id, branch_name, sold_quantity). Zero PII,
--        zero customer data, zero cost/profit margins, zero serial numbers.
-- Target: Supabase PostgreSQL (MSS Schema)
-- Safe to execute: YES (Idempotent, read-only view & SECURITY DEFINER function)
-- ==============================================================================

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

COMMENT ON VIEW public.vw_public_mss_sold_summary IS
'Public read-only sold unit counts grouped by model_id and canonical branch_name. Exposes zero confidential or customer data.';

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

COMMENT ON FUNCTION public.get_public_mss_sold_by_branch_model() IS
'Public RPC returning authoritative sold device quantities per model and branch without exposing customer or financial records.';

-- ==============================================================================
-- End of Migration
-- STATUS: NOT EXECUTED
-- ==============================================================================
