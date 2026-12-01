-- ==============================================================================
-- STATUS: NOT EXECUTED
-- DO NOT EXECUTE DIRECTLY IN PRODUCTION WITHOUT EXPLICIT USER AUTHORIZATION
-- ==============================================================================
-- Migration: Add optional per-device notes column to mss_invoice_items
-- File: supabase/migrations/20261201_add_notes_to_mss_invoice_items.sql
-- Description:
--   Adds nullable TEXT column `notes` to public.mss_invoice_items so each line
--   item / sold device in an MSS invoice can store an independent custom note.
--   Existing RLS policies on public.mss_invoice_items remain unchanged.
-- Target: Supabase PostgreSQL (MSS Schema)
-- Safe to execute: YES (Idempotent DDL with ADD COLUMN IF NOT EXISTS)
-- ==============================================================================

ALTER TABLE IF EXISTS public.mss_invoice_items
    ADD COLUMN IF NOT EXISTS notes TEXT;

-- ==============================================================================
-- End of Migration: Add optional per-device notes column to mss_invoice_items
-- STATUS: NOT EXECUTED
-- ==============================================================================
