-- ==============================================================================
-- STATUS: NOT EXECUTED
-- DO NOT EXECUTE AUTOMATICALLY — SAFE ROLLBACK / RECOVERY SCRIPT
-- ==============================================================================
-- Migration D: Safe Non-Destructive Rollback for Legacy-to-Unit Conversion
-- File: supabase/migrations/20261202_mss_legacy_migration_rollback.sql
--
-- Pre-Execution Recovery Strategy:
--   1. ALWAYS capture a Supabase backup / PITR snapshot before running File B.
--   2. If an immediate issue is found right after running File B (and BEFORE
--      any new post-migration sales, reservations, returns, transfers, edits,
--      or serial assignments happen on the generated unit rows), run this script.
--   3. If live operations HAVE already modified migrated unit rows after File B,
--      this script intentionally ABORTS without altering anything — use Point-In-Time
--      Recovery (PITR) or manual reconciliation instead so real post-migration
--      business transactions are never orphaned or lost.
--
-- What This Rollback Does (Only for Target `COMPLETED` Migration Batch):
--   - Refuses to run if any generated unit row was referenced or mutated after
--     migration completion.
--   - Removes ONLY unit allocation links (`mss_invoice_item_units`,
--     `mss_reservation_item_units`) pointing to generated units of that batch.
--   - Re-activates the preserved legacy source rows (`is_legacy_converted = false`).
--   - Removes ONLY the synthetic generated rows (`legacy_source_device_id IS NOT NULL`
--     AND `legacy_migration_batch_id = v_target_batch_id`) created by that run.
--   - Never deletes any original legacy devices, invoices, reservations, or history.
-- ==============================================================================

BEGIN;

DO $$
DECLARE
    -- Leave NULL to automatically target the most recent COMPLETED batch,
    -- or paste an explicit UUID from `mss_legacy_inventory_migration_runs`.
    v_target_batch_id         UUID := NULL;
    v_run                     RECORD;
    v_mutated_units           INTEGER := 0;
    v_post_refs_count         INTEGER := 0;
    v_restored_sources        INTEGER := 0;
    v_removed_generated_units INTEGER := 0;
BEGIN
    IF v_target_batch_id IS NULL THEN
        SELECT r.*
        INTO v_run
        FROM public.mss_legacy_inventory_migration_runs r
        WHERE r.status = 'COMPLETED'
        ORDER BY r.completed_at DESC NULLS LAST, r.started_at DESC
        LIMIT 1;
    ELSE
        SELECT r.*
        INTO v_run
        FROM public.mss_legacy_inventory_migration_runs r
        WHERE r.batch_id = v_target_batch_id
          AND r.status = 'COMPLETED';
    END IF;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'ROLLBACK_ABORT: No COMPLETED legacy migration batch found matching target (%).', v_target_batch_id;
    END IF;

    v_target_batch_id := v_run.batch_id;

    -- Safety Guard 1: Check if any generated unit was edited, serialized, moved,
    -- sold, or changed status after migration.
    SELECT COUNT(*)::INTEGER
    INTO v_mutated_units
    FROM public.mss_devices u
    JOIN public.mss_legacy_inventory_migration_log l
      ON l.migration_batch_id = u.legacy_migration_batch_id
     AND l.source_device_id = u.legacy_source_device_id
    WHERE u.legacy_migration_batch_id = v_target_batch_id
      AND u.legacy_source_device_id IS NOT NULL
      AND (
          (u.serial_number IS NOT NULL AND TRIM(u.serial_number) <> '')
          OR u.is_serialized = true
          OR COALESCE(u.quantity, 1) <> 1
          OR u.status <> l.source_status
          OR u.stock_location <> l.stock_location
          OR u.purchase_cost <> l.source_purchase_cost
          OR u.list_price <> l.source_list_price
          OR u.updated_at > COALESCE(v_run.completed_at, v_run.started_at)
      );

    IF v_mutated_units > 0 THEN
        RAISE EXCEPTION 'ROLLBACK_ABORT_UNSAFE: % generated unit rows in batch % were modified after conversion. Restore from DB backup or reconcile manually.',
            v_mutated_units, v_target_batch_id;
    END IF;

    -- Safety Guard 2: Check if any post-migration transaction directly references
    -- a generated unit ID in movements, transfers, returns, invoices, or reservations.
    SELECT (
        (SELECT COUNT(*) FROM public.mss_device_movements m
         JOIN public.mss_devices u ON m.device_id = u.id
         WHERE u.legacy_migration_batch_id = v_target_batch_id)
        +
        (SELECT COUNT(*) FROM public.inventory_transfer_items ti
         JOIN public.mss_devices u ON ti.device_id = u.id
         WHERE u.legacy_migration_batch_id = v_target_batch_id)
        +
        (SELECT COUNT(*) FROM public.mss_returns rt
         JOIN public.mss_devices u ON rt.device_id = u.id
         WHERE u.legacy_migration_batch_id = v_target_batch_id)
        +
        (SELECT COUNT(*) FROM public.mss_invoice_items ii
         JOIN public.mss_devices u ON ii.device_id = u.id
         WHERE u.legacy_migration_batch_id = v_target_batch_id)
        +
        (SELECT COUNT(*) FROM public.mss_invoices inv
         JOIN public.mss_devices u ON inv.device_id = u.id
         WHERE u.legacy_migration_batch_id = v_target_batch_id)
        +
        (SELECT COUNT(*) FROM public.mss_reservation_items ri
         JOIN public.mss_devices u ON ri.device_id = u.id
         WHERE u.legacy_migration_batch_id = v_target_batch_id)
        +
        (SELECT COUNT(*) FROM public.mss_reservations res
         JOIN public.mss_devices u ON res.device_id = u.id
         WHERE u.legacy_migration_batch_id = v_target_batch_id)
        +
        (SELECT COUNT(*) FROM public.mss_invoice_item_units iiu
         JOIN public.mss_devices u ON iiu.device_id = u.id
         WHERE u.legacy_migration_batch_id = v_target_batch_id
           AND iiu.created_at > COALESCE(v_run.completed_at, v_run.started_at))
        +
        (SELECT COUNT(*) FROM public.mss_reservation_item_units riu
         JOIN public.mss_devices u ON riu.device_id = u.id
         WHERE u.legacy_migration_batch_id = v_target_batch_id
           AND riu.created_at > COALESCE(v_run.completed_at, v_run.started_at))
    )::INTEGER
    INTO v_post_refs_count;

    IF v_post_refs_count > 0 THEN
        RAISE EXCEPTION 'ROLLBACK_ABORT_REFERENCED: % live transaction rows already reference generated unit IDs from batch %. Refusing automatic rollback.',
            v_post_refs_count, v_target_batch_id;
    END IF;

    -- Remove unit-level link rows created specifically for generated units of this batch
    DELETE FROM public.mss_invoice_item_units iiu
    USING public.mss_devices u
    WHERE iiu.device_id = u.id
      AND u.legacy_migration_batch_id = v_target_batch_id
      AND u.legacy_source_device_id IS NOT NULL;

    DELETE FROM public.mss_reservation_item_units riu
    USING public.mss_devices u
    WHERE riu.device_id = u.id
      AND u.legacy_migration_batch_id = v_target_batch_id
      AND u.legacy_source_device_id IS NOT NULL;

    -- Restore preserved legacy source rows back to active state
    UPDATE public.mss_devices src
    SET is_legacy_converted = false,
        legacy_converted_at = NULL,
        legacy_migration_batch_id = NULL
    WHERE src.legacy_migration_batch_id = v_target_batch_id
      AND src.is_legacy_converted = true
      AND src.legacy_source_device_id IS NULL;

    GET DIAGNOSTICS v_restored_sources = ROW_COUNT;

    -- Delete ONLY the synthetic child unit rows created by this migration batch
    DELETE FROM public.mss_devices u
    WHERE u.legacy_migration_batch_id = v_target_batch_id
      AND u.legacy_source_device_id IS NOT NULL;

    GET DIAGNOSTICS v_removed_generated_units = ROW_COUNT;

    UPDATE public.mss_legacy_inventory_migration_log
    SET linking_status = 'ROLLED_BACK',
        linking_notes = COALESCE(linking_notes || ' | ', '') || 'Batch rolled back cleanly.'
    WHERE migration_batch_id = v_target_batch_id;

    UPDATE public.mss_legacy_inventory_migration_runs
    SET status = 'ROLLED_BACK',
        rolled_back_at = timezone('utc', now()),
        notes = COALESCE(notes || ' | ', '') || format('Rolled back: restored %s legacy source rows, removed %s generated unit rows.',
            v_restored_sources, v_removed_generated_units)
    WHERE batch_id = v_target_batch_id;

    RAISE NOTICE 'Rollback complete for batch %: restored % legacy source rows, removed % generated unit rows.',
        v_target_batch_id, v_restored_sources, v_removed_generated_units;
END $$;

COMMIT;

-- ==============================================================================
-- End of Rollback / Recovery Script
-- STATUS: NOT EXECUTED
-- ==============================================================================
