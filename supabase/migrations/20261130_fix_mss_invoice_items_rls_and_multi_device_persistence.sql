-- Migration: Fix RLS policies and multi-device persistence for mss_invoice_items
-- Description:
--   1. Ensures public (anon & authenticated) can SELECT, INSERT, UPDATE, DELETE on mss_invoice_items
--   2. Ensures public (anon & authenticated) can SELECT, INSERT, UPDATE on mss_reservation_items
--   3. Drops any legacy check constraints on source_branch for dynamic branch support
--   4. Ensures subtotal and items_count columns exist on mss_invoices and mss_reservations
-- ==============================================================================

-- 1. mss_invoice_items RLS Policies
ALTER TABLE IF EXISTS public.mss_invoice_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow authenticated users full access to mss_invoice_items" ON public.mss_invoice_items;
DROP POLICY IF EXISTS "Allow service_role full access to mss_invoice_items" ON public.mss_invoice_items;
DROP POLICY IF EXISTS "Allow anon select on mss_invoice_items for offline sync verification" ON public.mss_invoice_items;
DROP POLICY IF EXISTS "Public can view invoice items" ON public.mss_invoice_items;
DROP POLICY IF EXISTS "Public can insert invoice items" ON public.mss_invoice_items;
DROP POLICY IF EXISTS "Public can update invoice items" ON public.mss_invoice_items;
DROP POLICY IF EXISTS "Public can delete invoice items" ON public.mss_invoice_items;

CREATE POLICY "Public can view invoice items"
    ON public.mss_invoice_items
    FOR SELECT
    TO anon, authenticated
    USING (true);

CREATE POLICY "Public can insert invoice items"
    ON public.mss_invoice_items
    FOR INSERT
    TO anon, authenticated
    WITH CHECK (true);

CREATE POLICY "Public can update invoice items"
    ON public.mss_invoice_items
    FOR UPDATE
    TO anon, authenticated
    USING (true)
    WITH CHECK (true);

CREATE POLICY "Public can delete invoice items"
    ON public.mss_invoice_items
    FOR DELETE
    TO anon, authenticated
    USING (true);

-- 2. Drop any legacy source_branch check constraint on mss_invoice_items
ALTER TABLE IF EXISTS public.mss_invoice_items DROP CONSTRAINT IF EXISTS mss_invoice_items_source_branch_check;

-- 3. Ensure subtotal and items_count columns exist on mss_invoices
ALTER TABLE IF EXISTS public.mss_invoices ADD COLUMN IF NOT EXISTS subtotal NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE IF EXISTS public.mss_invoices ADD COLUMN IF NOT EXISTS items_count INTEGER DEFAULT 1;

-- 4. mss_reservation_items RLS Policies
ALTER TABLE IF EXISTS public.mss_reservation_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow authenticated users full access to mss_reservation_items" ON public.mss_reservation_items;
DROP POLICY IF EXISTS "Allow service_role full access to mss_reservation_items" ON public.mss_reservation_items;
DROP POLICY IF EXISTS "Allow anon select on mss_reservation_items for offline sync verification" ON public.mss_reservation_items;
DROP POLICY IF EXISTS "Public can view reservation items" ON public.mss_reservation_items;
DROP POLICY IF EXISTS "Public can insert reservation items" ON public.mss_reservation_items;
DROP POLICY IF EXISTS "Public can update reservation items" ON public.mss_reservation_items;

CREATE POLICY "Public can view reservation items"
    ON public.mss_reservation_items
    FOR SELECT
    TO anon, authenticated
    USING (true);

CREATE POLICY "Public can insert reservation items"
    ON public.mss_reservation_items
    FOR INSERT
    TO anon, authenticated
    WITH CHECK (true);

CREATE POLICY "Public can update reservation items"
    ON public.mss_reservation_items
    FOR UPDATE
    TO anon, authenticated
    USING (true)
    WITH CHECK (true);

-- 5. Drop any legacy source_branch check constraint on mss_reservation_items
ALTER TABLE IF EXISTS public.mss_reservation_items DROP CONSTRAINT IF EXISTS mss_reservation_items_source_branch_check;
