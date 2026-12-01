    -- ==============================================================================
    -- STATUS: NOT EXECUTED
    -- DO NOT EXECUTE AUTOMATICALLY — FOR OPERATOR REVIEW & CONTROLLED EXECUTION ONLY
    -- ==============================================================================
    -- Migration B: Automatic Conversion of Legacy Aggregated MSS Inventory to Unit-Level
    -- File: supabase/migrations/20261202_mss_legacy_inventory_conversion.sql
    --
    -- Prerequisites:
    --   1. Run `20261202_mss_legacy_conversion_schema.sql` first.
    --   2. Take a full PostgreSQL/Supabase backup or PITR checkpoint before executing.
    --   3. Verify no active bulk edits are in flight while running this transaction.
    --
    -- Guarantees:
    --   - Runs inside an explicit `BEGIN ... COMMIT` atomic transaction.
    --   - Preflight validation aborts cleanly BEFORE changing any row if corrupt
    --     or inconsistent prerequisites are detected.
    --   - Preserves EVERY legacy source row in `public.mss_devices` marked with
    --     `is_legacy_converted = true` (zero FK breakage, zero history deletion).
    --   - Expands every eligible legacy aggregated row (`quantity > 1`, non-serialized)
    --     into exact `quantity` individual unit rows (`quantity = 1`, nullable
    --     `serial_number = NULL`, `batch_id = COALESCE(src.batch_id, src.id)`,
    --     `legacy_source_device_id = src.id`, `legacy_unit_index = 1..Q`).
    --   - Preserves per-unit `purchase_cost`, `list_price`, `purchase_date`,
    --     `physical_condition`, `stock_location`, `status`, `notes`, and timestamps.
    --   - Conservatively links `mss_invoice_item_units` / `mss_reservation_item_units`
    --     ONLY when deterministic, 100% unambiguous evidence matches `src.quantity`.
    --     Ambiguous/partial bulk history is preserved via `src.id` and flagged in
    --     `public.mss_legacy_inventory_migration_log` with `'UNMATCHED_OR_AMBIGUOUS'`.
    --   - Safe to re-run (idempotent): converted source rows have
    --     `is_legacy_converted = true` and `(legacy_source_device_id, legacy_unit_index)`
    --     has a unique index with `ON CONFLICT DO NOTHING`.
    -- ==============================================================================

    BEGIN;

    DO $$
    DECLARE
        v_now                    TIMESTAMPTZ := timezone('utc', now());
        v_batch_id               UUID := gen_random_uuid();
        v_missing_schema_count   INTEGER := 0;
        v_bad_qty_count          INTEGER := 0;
        v_serialized_bulk_count  INTEGER := 0;
        v_orphan_model_count     INTEGER := 0;
        v_bad_price_count        INTEGER := 0;
        v_partial_state_count    INTEGER := 0;
        v_eligible_count         INTEGER := 0;

        v_pre_active_rows        INTEGER := 0;
        v_pre_total_units        INTEGER := 0;
        v_pre_total_cost         NUMERIC(14, 2) := 0.00;
        v_pre_total_list_price   NUMERIC(14, 2) := 0.00;

        v_post_active_rows       INTEGER := 0;
        v_post_total_units       INTEGER := 0;
        v_post_total_cost        NUMERIC(14, 2) := 0.00;
        v_post_total_list_price  NUMERIC(14, 2) := 0.00;
        v_remaining_bulk_count   INTEGER := 0;
        v_mismatch_buckets       INTEGER := 0;

        v_legacy_rows_converted  INTEGER := 0;
        v_unit_rows_created      INTEGER := 0;

        rec                      RECORD;
        i                        INTEGER;
        v_new_unit_id            UUID;
        v_unit_ids               UUID[];
        v_active_inv_qty         INTEGER;
        v_existing_iiu_count     INTEGER;
        v_active_res_qty         INTEGER;
        v_existing_riu_count     INTEGER;
        v_link_status            TEXT;
        v_link_notes             TEXT;
        v_cursor                 INTEGER;

        inv_item                 RECORD;
        v_item_qty               INTEGER;
        v_unit_list              NUMERIC(12, 2);
        v_unit_disc              NUMERIC(12, 2);
        v_unit_sale              NUMERIC(12, 2);
        v_unit_profit            NUMERIC(12, 2);
        v_rem_list               NUMERIC(12, 2);
        v_rem_disc               NUMERIC(12, 2);
        v_rem_sale               NUMERIC(12, 2);
        v_rem_profit             NUMERIC(12, 2);
        v_k                      INTEGER;

        res_item                 RECORD;
        v_mismatch_detail        TEXT;
    BEGIN
        -- ==========================================================================
        -- STEP 1: Verify Schema Prerequisites (File A must be applied first)
        -- ==========================================================================
        SELECT COUNT(*)
        INTO v_missing_schema_count
        FROM (
            SELECT 'is_legacy_converted' AS col
            UNION ALL SELECT 'legacy_source_device_id'
            UNION ALL SELECT 'legacy_unit_index'
            UNION ALL SELECT 'legacy_converted_at'
            UNION ALL SELECT 'legacy_migration_batch_id'
            UNION ALL SELECT 'batch_id'
            UNION ALL SELECT 'quantity'
            UNION ALL SELECT 'is_serialized'
        ) req
        WHERE NOT EXISTS (
            SELECT 1
            FROM information_schema.columns c
            WHERE c.table_schema = 'public'
            AND c.table_name = 'mss_devices'
            AND c.column_name = req.col
        );

        IF v_missing_schema_count > 0
        OR to_regclass('public.mss_invoice_item_units') IS NULL
        OR to_regclass('public.mss_reservation_item_units') IS NULL
        OR to_regclass('public.mss_legacy_inventory_migration_runs') IS NULL
        OR to_regclass('public.mss_legacy_inventory_migration_log') IS NULL THEN
            RAISE EXCEPTION 'MIGRATION_ABORTED_PREREQUISITE: Run 20261202_mss_legacy_conversion_schema.sql before running conversion.';
        END IF;

        -- ==========================================================================
        -- STEP 2: Preflight Integrity Checks
        -- ==========================================================================
        -- 2.1 Invalid or NULL quantities on active devices
        SELECT COUNT(*)
        INTO v_bad_qty_count
        FROM public.mss_devices d
        WHERE COALESCE(d.is_legacy_converted, false) = false
        AND (d.quantity IS NULL OR d.quantity < 1);

        IF v_bad_qty_count > 0 THEN
            RAISE EXCEPTION 'PREFLIGHT_ABORT: Found % active mss_devices rows with NULL or < 1 quantity.', v_bad_qty_count;
        END IF;

        -- 2.2 Serialized rows that somehow carry quantity > 1 must be reviewed manually
        SELECT COUNT(*)
        INTO v_serialized_bulk_count
        FROM public.mss_devices d
        WHERE COALESCE(d.is_legacy_converted, false) = false
        AND COALESCE(d.quantity, 1) > 1
        AND d.serial_number IS NOT NULL
        AND TRIM(d.serial_number) <> '';

        IF v_serialized_bulk_count > 0 THEN
            RAISE EXCEPTION 'PREFLIGHT_ABORT: Found % serialized rows with non-empty serial_number AND quantity > 1. Resolve serial uniqueness before migration.', v_serialized_bulk_count;
        END IF;

        -- 2.3 Missing foreign-key model or empty stock_location on eligible legacy rows
        SELECT COUNT(*)
        INTO v_orphan_model_count
        FROM public.mss_devices d
        WHERE COALESCE(d.is_legacy_converted, false) = false
        AND d.legacy_source_device_id IS NULL
        AND COALESCE(d.quantity, 1) > 1
        AND (
            d.model_id IS NULL
            OR NOT EXISTS (SELECT 1 FROM public.mss_models m WHERE m.id = d.model_id)
            OR d.stock_location IS NULL
            OR TRIM(d.stock_location) = ''
            OR d.status NOT IN ('AVAILABLE', 'RESERVED', 'SOLD', 'MAINTENANCE', 'RETURNED')
        );

        IF v_orphan_model_count > 0 THEN
            RAISE EXCEPTION 'PREFLIGHT_ABORT: Found % eligible legacy rows with missing model, blank stock_location, or invalid status.', v_orphan_model_count;
        END IF;

        -- 2.4 Negative purchase_cost or list_price on eligible legacy rows
        SELECT COUNT(*)
        INTO v_bad_price_count
        FROM public.mss_devices d
        WHERE COALESCE(d.is_legacy_converted, false) = false
        AND d.legacy_source_device_id IS NULL
        AND COALESCE(d.quantity, 1) > 1
        AND (d.purchase_cost IS NULL OR d.purchase_cost < 0 OR d.list_price IS NULL OR d.list_price < 0);

        IF v_bad_price_count > 0 THEN
            RAISE EXCEPTION 'PREFLIGHT_ABORT: Found % eligible legacy rows with NULL or negative purchase_cost/list_price.', v_bad_price_count;
        END IF;

        -- 2.5 Verify no half-converted / inconsistent previous conversion state exists
        SELECT COUNT(*)
        INTO v_partial_state_count
        FROM public.mss_devices d
        WHERE (
            COALESCE(d.is_legacy_converted, false) = true
            AND (
                SELECT COUNT(*)
                FROM public.mss_devices child
                WHERE child.legacy_source_device_id = d.id
            ) <> COALESCE(d.quantity, 1)
        )
        OR (
            COALESCE(d.is_legacy_converted, false) = false
            AND EXISTS (
                SELECT 1
                FROM public.mss_devices child
                WHERE child.legacy_source_device_id = d.id
            )
        );

        IF v_partial_state_count > 0 THEN
            RAISE EXCEPTION 'PREFLIGHT_ABORT: Detected % rows with inconsistent partial migration linkage. Inspect mss_devices before proceeding.', v_partial_state_count;
        END IF;

        -- ==========================================================================
        -- STEP 3: Capture Exact Pre-Conversion Baseline Snapshot
        -- ==========================================================================
        CREATE TEMP TABLE pg_temp.pre_conversion_snapshot ON COMMIT DROP AS
        SELECT
            d.model_id,
            d.stock_location,
            d.status,
            SUM(COALESCE(d.quantity, 1))::BIGINT AS total_units,
            SUM(COALESCE(d.purchase_cost, 0) * COALESCE(d.quantity, 1))::NUMERIC(14, 2) AS total_cost,
            SUM(COALESCE(d.list_price, 0) * COALESCE(d.quantity, 1))::NUMERIC(14, 2) AS total_list_price
        FROM public.mss_devices d
        WHERE COALESCE(d.is_legacy_converted, false) = false
        GROUP BY d.model_id, d.stock_location, d.status;

        SELECT
            COUNT(*)::INTEGER,
            COALESCE(SUM(COALESCE(d.quantity, 1)), 0)::INTEGER,
            COALESCE(SUM(COALESCE(d.purchase_cost, 0) * COALESCE(d.quantity, 1)), 0.00)::NUMERIC(14, 2),
            COALESCE(SUM(COALESCE(d.list_price, 0) * COALESCE(d.quantity, 1)), 0.00)::NUMERIC(14, 2)
        INTO v_pre_active_rows, v_pre_total_units, v_pre_total_cost, v_pre_total_list_price
        FROM public.mss_devices d
        WHERE COALESCE(d.is_legacy_converted, false) = false;

        SELECT COUNT(*)::INTEGER
        INTO v_eligible_count
        FROM public.mss_devices d
        WHERE COALESCE(d.is_legacy_converted, false) = false
        AND d.legacy_source_device_id IS NULL
        AND COALESCE(d.quantity, 1) > 1
        AND (d.serial_number IS NULL OR TRIM(d.serial_number) = '');

        -- Record run header
        INSERT INTO public.mss_legacy_inventory_migration_runs (
            batch_id,
            status,
            pre_active_rows,
            pre_total_units,
            pre_total_cost,
            pre_total_list_price,
            started_at
        ) VALUES (
            v_batch_id,
            'STARTED',
            v_pre_active_rows,
            v_pre_total_units,
            v_pre_total_cost,
            v_pre_total_list_price,
            v_now
        );

        -- Idempotent fast-path if zero eligible aggregated rows remain
        IF v_eligible_count = 0 THEN
            UPDATE public.mss_legacy_inventory_migration_runs
            SET status = 'NO_OP',
                legacy_rows_converted = 0,
                unit_rows_created = 0,
                post_active_rows = v_pre_active_rows,
                post_total_units = v_pre_total_units,
                post_total_cost = v_pre_total_cost,
                post_total_list_price = v_pre_total_list_price,
                notes = 'No eligible legacy aggregated rows (quantity > 1, non-serialized) required conversion.',
                completed_at = timezone('utc', now())
            WHERE batch_id = v_batch_id;

            RAISE NOTICE 'No eligible legacy aggregated rows found (batch_id=%). Database is already unit-level.', v_batch_id;
            RETURN;
        END IF;

        -- ==========================================================================
        -- STEP 4: Deterministic Expansion & Conservative Reference Linking
        -- ==========================================================================
        FOR rec IN
            SELECT d.*
            FROM public.mss_devices d
            WHERE COALESCE(d.is_legacy_converted, false) = false
            AND d.legacy_source_device_id IS NULL
            AND COALESCE(d.quantity, 1) > 1
            AND (d.serial_number IS NULL OR TRIM(d.serial_number) = '')
            ORDER BY d.created_at ASC, d.id ASC
            FOR UPDATE
        LOOP
            v_unit_ids := '{}'::UUID[];

            -- Generate exact `rec.quantity` unit rows
            FOR i IN 1..rec.quantity LOOP
                v_new_unit_id := gen_random_uuid();

                INSERT INTO public.mss_devices (
                    id,
                    serial_number,
                    is_serialized,
                    quantity,
                    batch_id,
                    model_id,
                    purchase_cost,
                    list_price,
                    purchase_date,
                    physical_condition,
                    stock_location,
                    status,
                    notes,
                    created_at,
                    updated_at,
                    is_legacy_converted,
                    legacy_source_device_id,
                    legacy_unit_index,
                    legacy_migration_batch_id
                ) VALUES (
                    v_new_unit_id,
                    NULL,
                    false,
                    1,
                    COALESCE(rec.batch_id, rec.id),
                    rec.model_id,
                    rec.purchase_cost,
                    rec.list_price,
                    rec.purchase_date,
                    rec.physical_condition,
                    rec.stock_location,
                    rec.status,
                    rec.notes,
                    rec.created_at,
                    rec.updated_at,
                    false,
                    rec.id,
                    i,
                    v_batch_id
                )
                ON CONFLICT (legacy_source_device_id, legacy_unit_index)
                WHERE legacy_source_device_id IS NOT NULL
                DO NOTHING;

                -- Retrieve actual ID if already present (defense-in-depth)
                IF NOT FOUND THEN
                    SELECT existing_u.id
                    INTO v_new_unit_id
                    FROM public.mss_devices existing_u
                    WHERE existing_u.legacy_source_device_id = rec.id
                    AND existing_u.legacy_unit_index = i;
                ELSE
                    v_unit_rows_created := v_unit_rows_created + 1;
                END IF;

                v_unit_ids := array_append(v_unit_ids, v_new_unit_id);
            END LOOP;

            IF COALESCE(array_length(v_unit_ids, 1), 0) <> rec.quantity THEN
                RAISE EXCEPTION 'CONVERSION_ABORT: Source device % expected % generated units, got %.',
                    rec.id, rec.quantity, COALESCE(array_length(v_unit_ids, 1), 0);
            END IF;

            -- Conservative historical link evaluation (never guess ambiguous allocations)
            v_link_status := 'NOT_APPLICABLE';
            v_link_notes := NULL;

            SELECT
                COALESCE(SUM(COALESCE(ii.quantity, 1)), 0)::INTEGER,
                (
                    SELECT COUNT(*)::INTEGER
                    FROM public.mss_invoice_item_units iiu
                    JOIN public.mss_invoice_items ii2 ON iiu.invoice_item_id = ii2.id
                    WHERE ii2.device_id = rec.id
                )
            INTO v_active_inv_qty, v_existing_iiu_count
            FROM public.mss_invoice_items ii
            JOIN public.mss_invoices inv ON ii.invoice_id = inv.id
            WHERE ii.device_id = rec.id
            AND inv.is_returned = false;

            SELECT
                COALESCE(SUM(COALESCE(ri.quantity, 1)), 0)::INTEGER,
                (
                    SELECT COUNT(*)::INTEGER
                    FROM public.mss_reservation_item_units riu
                    JOIN public.mss_reservation_items ri2 ON riu.reservation_item_id = ri2.id
                    WHERE ri2.device_id = rec.id
                )
            INTO v_active_res_qty, v_existing_riu_count
            FROM public.mss_reservation_items ri
            JOIN public.mss_reservations res ON ri.reservation_id = res.id
            WHERE ri.device_id = rec.id
            AND res.status = 'ACTIVE';

            IF rec.status = 'SOLD' THEN
                IF v_active_inv_qty = rec.quantity AND v_existing_iiu_count = 0 THEN
                    v_cursor := 1;
                    FOR inv_item IN
                        SELECT
                            ii.id AS invoice_item_id,
                            ii.invoice_id,
                            ii.model_id,
                            COALESCE(ii.quantity, 1)::INTEGER AS item_qty,
                            ii.list_price_snapshot,
                            ii.discount_amount,
                            ii.actual_sale_price,
                            ii.cost_snapshot,
                            ii.gross_profit,
                            COALESCE(ii.source_branch, rec.stock_location) AS source_branch
                        FROM public.mss_invoice_items ii
                        JOIN public.mss_invoices inv ON ii.invoice_id = inv.id
                        WHERE ii.device_id = rec.id
                        AND inv.is_returned = false
                        ORDER BY inv.sale_date ASC, ii.created_at ASC, ii.id ASC
                    LOOP
                        v_item_qty := inv_item.item_qty;
                        v_rem_list := inv_item.list_price_snapshot;
                        v_rem_disc := inv_item.discount_amount;
                        v_rem_sale := inv_item.actual_sale_price;
                        v_rem_profit := inv_item.gross_profit;

                        FOR v_k IN 1..v_item_qty LOOP
                            IF v_k < v_item_qty THEN
                                v_unit_list := ROUND((inv_item.list_price_snapshot / v_item_qty)::NUMERIC, 2);
                                v_unit_disc := ROUND((inv_item.discount_amount / v_item_qty)::NUMERIC, 2);
                                v_unit_sale := ROUND((inv_item.actual_sale_price / v_item_qty)::NUMERIC, 2);
                                v_unit_profit := ROUND((inv_item.gross_profit / v_item_qty)::NUMERIC, 2);
                                v_rem_list := v_rem_list - v_unit_list;
                                v_rem_disc := v_rem_disc - v_unit_disc;
                                v_rem_sale := v_rem_sale - v_unit_sale;
                                v_rem_profit := v_rem_profit - v_unit_profit;
                            ELSE
                                v_unit_list := v_rem_list;
                                v_unit_disc := v_rem_disc;
                                v_unit_sale := v_rem_sale;
                                v_unit_profit := v_rem_profit;
                            END IF;

                            INSERT INTO public.mss_invoice_item_units (
                                invoice_id,
                                invoice_item_id,
                                device_id,
                                model_id,
                                serial_number,
                                unit_cost_snapshot,
                                unit_list_price_snapshot,
                                unit_discount_amount,
                                unit_sale_price,
                                unit_gross_profit,
                                source_branch,
                                is_active
                            ) VALUES (
                                inv_item.invoice_id,
                                inv_item.invoice_item_id,
                                v_unit_ids[v_cursor],
                                inv_item.model_id,
                                NULL,
                                COALESCE(rec.purchase_cost, inv_item.cost_snapshot, 0.00),
                                GREATEST(0.00, v_unit_list),
                                GREATEST(0.00, v_unit_disc),
                                GREATEST(0.00, v_unit_sale),
                                v_unit_profit,
                                inv_item.source_branch,
                                true
                            )
                            ON CONFLICT (invoice_item_id, device_id) DO NOTHING;

                            v_cursor := v_cursor + 1;
                        END LOOP;
                    END LOOP;

                    v_link_status := 'LINKED_EXACT';
                    v_link_notes := format('Exact 1:1 linkage of %s SOLD units to active mss_invoice_items.', rec.quantity);
                ELSE
                    v_link_status := 'UNMATCHED_OR_AMBIGUOUS';
                    v_link_notes := format(
                        'SOLD lot qty=%s vs active mss_invoice_items qty=%s (existing unit links=%s). Left invoice_items pointing to preserved legacy source_device_id without guessing.',
                        rec.quantity, v_active_inv_qty, v_existing_iiu_count
                    );
                END IF;

            ELSIF rec.status = 'RESERVED' THEN
                IF v_active_res_qty = rec.quantity AND v_existing_riu_count = 0 THEN
                    v_cursor := 1;
                    FOR res_item IN
                        SELECT
                            ri.id AS reservation_item_id,
                            ri.reservation_id,
                            ri.model_id,
                            COALESCE(ri.quantity, 1)::INTEGER AS item_qty,
                            COALESCE(ri.source_branch, rec.stock_location) AS source_branch
                        FROM public.mss_reservation_items ri
                        JOIN public.mss_reservations res ON ri.reservation_id = res.id
                        WHERE ri.device_id = rec.id
                        AND res.status = 'ACTIVE'
                        ORDER BY res.created_at ASC, ri.created_at ASC, ri.id ASC
                    LOOP
                        FOR v_k IN 1..res_item.item_qty LOOP
                            INSERT INTO public.mss_reservation_item_units (
                                reservation_id,
                                reservation_item_id,
                                device_id,
                                model_id,
                                serial_number,
                                source_branch,
                                is_active
                            ) VALUES (
                                res_item.reservation_id,
                                res_item.reservation_item_id,
                                v_unit_ids[v_cursor],
                                res_item.model_id,
                                NULL,
                                res_item.source_branch,
                                true
                            )
                            ON CONFLICT (reservation_item_id, device_id) DO NOTHING;

                            v_cursor := v_cursor + 1;
                        END LOOP;
                    END LOOP;

                    v_link_status := 'LINKED_EXACT';
                    v_link_notes := format('Exact 1:1 linkage of %s RESERVED units to active mss_reservation_items.', rec.quantity);
                ELSE
                    v_link_status := 'UNMATCHED_OR_AMBIGUOUS';
                    v_link_notes := format(
                        'RESERVED lot qty=%s vs active mss_reservation_items qty=%s (existing unit links=%s). Kept reservation_items pointing to preserved legacy source_device_id.',
                        rec.quantity, v_active_res_qty, v_existing_riu_count
                    );
                END IF;

            ELSIF v_active_inv_qty > 0 OR v_active_res_qty > 0 THEN
                v_link_status := 'UNMATCHED_OR_AMBIGUOUS';
                v_link_notes := format(
                    'Legacy source row (%s, remaining qty=%s) also referenced by active invoice_items qty=%s and active reservation_items qty=%s (earlier partial bulk operations). Remaining units expanded cleanly; historical items remain linked to preserved legacy source row.',
                    rec.status, rec.quantity, v_active_inv_qty, v_active_res_qty
                );
            END IF;

            -- Preserve original legacy source row and mark it converted
            UPDATE public.mss_devices
            SET is_legacy_converted = true,
                legacy_converted_at = v_now,
                legacy_migration_batch_id = v_batch_id
            WHERE id = rec.id;

            INSERT INTO public.mss_legacy_inventory_migration_log (
                migration_batch_id,
                source_device_id,
                model_id,
                stock_location,
                source_status,
                source_quantity,
                source_purchase_cost,
                source_list_price,
                units_created,
                generated_unit_ids,
                linking_status,
                linking_notes
            ) VALUES (
                v_batch_id,
                rec.id,
                rec.model_id,
                rec.stock_location,
                rec.status,
                rec.quantity,
                rec.purchase_cost,
                rec.list_price,
                rec.quantity,
                v_unit_ids,
                v_link_status,
                v_link_notes
            );

            v_legacy_rows_converted := v_legacy_rows_converted + 1;
        END LOOP;

        -- ==========================================================================
        -- STEP 5: Post-Conversion Strict Invariant Assertions (Zero-Variance Gate)
        -- ==========================================================================
        -- 5.1 Zero active devices may remain with quantity > 1
        SELECT COUNT(*)::INTEGER
        INTO v_remaining_bulk_count
        FROM public.mss_devices d
        WHERE COALESCE(d.is_legacy_converted, false) = false
        AND COALESCE(d.quantity, 1) > 1;

        IF v_remaining_bulk_count > 0 THEN
            RAISE EXCEPTION 'POSTCHECK_ABORT: % active mss_devices rows still have quantity > 1 after conversion.', v_remaining_bulk_count;
        END IF;

        -- 5.2 Exact per-(model_id, stock_location, status) unit & valuation parity
        WITH post_snapshot AS (
            SELECT
                d.model_id,
                d.stock_location,
                d.status,
                SUM(COALESCE(d.quantity, 1))::BIGINT AS total_units,
                SUM(COALESCE(d.purchase_cost, 0) * COALESCE(d.quantity, 1))::NUMERIC(14, 2) AS total_cost,
                SUM(COALESCE(d.list_price, 0) * COALESCE(d.quantity, 1))::NUMERIC(14, 2) AS total_list_price
            FROM public.mss_devices d
            WHERE COALESCE(d.is_legacy_converted, false) = false
            GROUP BY d.model_id, d.stock_location, d.status
        ),
        diffs AS (
            SELECT
                COALESCE(pre.model_id, post.model_id) AS model_id,
                COALESCE(pre.stock_location, post.stock_location) AS stock_location,
                COALESCE(pre.status, post.status) AS status,
                COALESCE(pre.total_units, 0) AS pre_units,
                COALESCE(post.total_units, 0) AS post_units,
                COALESCE(pre.total_cost, 0.00) AS pre_cost,
                COALESCE(post.total_cost, 0.00) AS post_cost,
                COALESCE(pre.total_list_price, 0.00) AS pre_list,
                COALESCE(post.total_list_price, 0.00) AS post_list
            FROM pg_temp.pre_conversion_snapshot pre
            FULL OUTER JOIN post_snapshot post
            ON pre.model_id = post.model_id
            AND pre.stock_location = post.stock_location
            AND pre.status = post.status
            WHERE COALESCE(pre.total_units, 0) <> COALESCE(post.total_units, 0)
            OR COALESCE(pre.total_cost, 0.00) <> COALESCE(post.total_cost, 0.00)
            OR COALESCE(pre.total_list_price, 0.00) <> COALESCE(post.total_list_price, 0.00)
        )
        SELECT
            COUNT(*)::INTEGER,
            MIN(format('model=%s loc=%s status=%s pre_units=%s post_units=%s pre_cost=%s post_cost=%s',
                model_id, stock_location, status, pre_units, post_units, pre_cost, post_cost))
        INTO v_mismatch_buckets, v_mismatch_detail
        FROM diffs;

        IF v_mismatch_buckets > 0 THEN
            RAISE EXCEPTION 'POSTCHECK_ABORT: % model/branch/status buckets failed exact parity check (%). Transaction rolled back.',
                v_mismatch_buckets, v_mismatch_detail;
        END IF;

        -- 5.3 Overall summary parity verification
        SELECT
            COUNT(*)::INTEGER,
            COALESCE(SUM(COALESCE(d.quantity, 1)), 0)::INTEGER,
            COALESCE(SUM(COALESCE(d.purchase_cost, 0) * COALESCE(d.quantity, 1)), 0.00)::NUMERIC(14, 2),
            COALESCE(SUM(COALESCE(d.list_price, 0) * COALESCE(d.quantity, 1)), 0.00)::NUMERIC(14, 2)
        INTO v_post_active_rows, v_post_total_units, v_post_total_cost, v_post_total_list_price
        FROM public.mss_devices d
        WHERE COALESCE(d.is_legacy_converted, false) = false;

        IF v_post_total_units <> v_pre_total_units
        OR v_post_total_cost <> v_pre_total_cost
        OR v_post_total_list_price <> v_pre_total_list_price THEN
            RAISE EXCEPTION 'POSTCHECK_ABORT: Global totals mismatch (units % vs %, cost % vs %, list % vs %). Transaction rolled back.',
                v_pre_total_units, v_post_total_units, v_pre_total_cost, v_post_total_cost, v_pre_total_list_price, v_post_total_list_price;
        END IF;

        -- Mark migration run COMPLETED
        UPDATE public.mss_legacy_inventory_migration_runs
        SET status = 'COMPLETED',
            legacy_rows_converted = v_legacy_rows_converted,
            unit_rows_created = v_unit_rows_created,
            post_active_rows = v_post_active_rows,
            post_total_units = v_post_total_units,
            post_total_cost = v_post_total_cost,
            post_total_list_price = v_post_total_list_price,
            notes = format('Converted %s legacy aggregated rows into %s unit-level rows with 0 parity variance.',
                v_legacy_rows_converted, v_unit_rows_created),
            completed_at = timezone('utc', now())
        WHERE batch_id = v_batch_id;

        RAISE NOTICE 'Legacy conversion completed (batch_id=%): % legacy rows -> % unit rows. Total active units=% unchanged.',
            v_batch_id, v_legacy_rows_converted, v_unit_rows_created, v_post_total_units;
    END $$;

    COMMIT;

    -- ==============================================================================
    -- End of Migration B (Legacy Inventory Conversion)
    -- STATUS: NOT EXECUTED
    -- ==============================================================================
