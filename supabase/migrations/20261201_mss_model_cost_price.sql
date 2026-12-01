-- ==============================================================================
-- Migration: MSS Model Cost Price Column (Non-Destructive Additive Migration)
-- STATUS: NOT EXECUTED (Do not apply automatically to production; review manually)
-- Description:
--   Adds nullable `default_cost_price` to `public.mss_models` so catalog models
--   store their default acquisition cost (`سعر التكلفة`) separately from the
--   legacy `default_list_price` column.
--
-- Data Safety Guarantees:
--   - Does NOT modify, backfill, copy, convert, or overwrite any existing rows
--     in `mss_models`, `mss_devices`, `mss_invoices`, or `mss_invoice_items`.
--   - Legacy models keep their existing `default_list_price` intact with
--     `default_cost_price = NULL` so historical values are never misinterpreted.
-- ==============================================================================

ALTER TABLE public.mss_models
    ADD COLUMN IF NOT EXISTS default_cost_price NUMERIC(12, 2)
    CHECK (default_cost_price IS NULL OR default_cost_price >= 0);

COMMENT ON COLUMN public.mss_models.default_cost_price IS
    'Default acquisition cost price (سعر التكلفة) used to auto-populate purchase_cost on newly added devices. NULL on pre-migration models whose default_list_price holds historical list pricing.';
