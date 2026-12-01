import { supabase } from '../lib/supabase.ts';
import { desktopAuthService } from './desktopAuthService.ts';
import { generateUUID, safeStorage } from '../lib/utils.ts';
import { isMissingUnitSchemaError } from '../lib/mssUnitInventory.ts';
import type {
  OutboxOperation,
  SyncOperationType,
  MSSConflict,
  SyncStateSummary,
  ConflictType,
  ConflictResolutionStatus,
  MSSSyncResult,
} from '../types/mssSync.ts';
import type { MSSStockLocation } from '../types/mssInventory.ts';

const MSS_OUTBOX_CACHE_KEY = 'shop_mss_outbox_queue_v1';
const MSS_CONFLICTS_CACHE_KEY = 'shop_mss_conflicts_v1';
const MSS_SYNC_STATE_KEY = 'shop_mss_sync_state_v1';

export function isMissingNotesColumnError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  return (
    code === 'PGRST204' ||
    code === '42703' ||
    (msg.includes('notes') && (msg.includes('column') || msg.includes('schema cache')))
  );
}

function getLocalDevices(): any[] {
  try {
    const raw = safeStorage.getItem('shop_mss_devices_cache_v1');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function getLocalInvoices(): any[] {
  try {
    const raw = safeStorage.getItem('shop_mss_invoices_cache_v1');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

let isSyncRunning = false;
let syncQueued = false;
let lastSyncResult: MSSSyncResult = {
  synced: 0,
  conflicts: 0,
  failed: 0,
  totalPending: 0,
  status: 'NO_PENDING',
  message: '',
};

function getCachedOutbox(): OutboxOperation[] {
  try {
    const raw = safeStorage.getItem(MSS_OUTBOX_CACHE_KEY);
    if (!raw) {
      safeStorage.setItem(MSS_OUTBOX_CACHE_KEY, JSON.stringify([]));
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCachedOutbox(outbox: OutboxOperation[]): void {
  safeStorage.setItem(MSS_OUTBOX_CACHE_KEY, JSON.stringify(outbox));
}

function getCachedConflicts(): MSSConflict[] {
  try {
    const raw = safeStorage.getItem(MSS_CONFLICTS_CACHE_KEY);
    if (!raw) {
      safeStorage.setItem(MSS_CONFLICTS_CACHE_KEY, JSON.stringify([]));
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCachedConflicts(conflicts: MSSConflict[]): void {
  safeStorage.setItem(MSS_CONFLICTS_CACHE_KEY, JSON.stringify(conflicts));
}

export const mssSyncService = {
  /**
   * Queue a local business operation into the Outbox with a stable UUID
   */
  async queueOperation(
    type: SyncOperationType,
    payload: any,
    description: string,
    branch: MSSStockLocation
  ): Promise<OutboxOperation> {
    const uuid = generateUUID();
    const now = new Date().toISOString();

    const op: OutboxOperation = {
      uuid,
      type,
      branch,
      payload,
      description,
      client_timestamp: now,
      status: 'PENDING',
      retries: 0,
      last_error: null,
    };

    const outbox = getCachedOutbox();
    outbox.unshift(op);
    saveCachedOutbox(outbox);

    // Attempt automatic background sync if online
    this.syncOutbox().catch(err => {
      console.warn('Background sync deferred (offline/error):', err.message);
    });

    return op;
  },

  /**
   * Fetch all outbox operations (sorted latest first)
   */
  async getOutbox(): Promise<OutboxOperation[]> {
    const outbox = getCachedOutbox();
    const conflicts = getCachedConflicts();

    // Ensure every conflict is permanently represented in the outbox (Rule 10 & 25)
    let updated = false;
    for (const c of conflicts) {
      if (!outbox.some(o => o.uuid === c.operation_uuid)) {
        outbox.unshift({
          uuid: c.operation_uuid,
          type: (c.conflict_type === 'DOUBLE_SALE'
            ? 'SALE_CREATE'
            : c.conflict_type === 'DOUBLE_RESERVATION'
            ? 'RESERVATION_CREATE'
            : 'DEVICE_TRANSFER'),
          branch: c.branch,
          payload: c.local_payload,
          description: c.conflict_description,
          client_timestamp: c.created_at,
          status: 'CONFLICT',
          retries: 0,
          conflict_id: c.id,
        });
        updated = true;
      }
    }
    if (updated) {
      saveCachedOutbox(outbox);
    }
    return outbox;
  },

  /**
   * Fetch pending or failed operations
   */
  async getPendingOperations(): Promise<OutboxOperation[]> {
    const outbox = getCachedOutbox();
    return outbox.filter(op => op.status === 'PENDING' || op.status === 'FAILED');
  },

  /**
   * Fetch all recorded conflicts
   */
  async getConflicts(): Promise<MSSConflict[]> {
    let conflicts: MSSConflict[] = [];
    let isCloudFetched = false;

    try {
      const { data, error } = await supabase
        .from('mss_conflicts')
        .select('*')
        .order('created_at', { ascending: false });

      if (!error && Array.isArray(data)) {
        const cloudConflicts = data.map((row: any) => ({
          id: row.id,
          operation_uuid: row.operation_uuid,
          device_id: row.device_id,
          serial_number: row.serial_number,
          branch: row.branch,
          conflict_type: row.conflict_type,
          conflict_description: row.conflict_description,
          local_payload: row.local_payload,
          remote_state: row.remote_state,
          resolution_status: row.resolution_status,
          resolution_notes: row.resolution_notes,
          resolved_by: row.resolved_by,
          resolved_at: row.resolved_at,
          created_at: row.created_at,
        }));
        const cached = getCachedConflicts();
        const localOnly = cached.filter(
          lc => !cloudConflicts.some(cc => cc.operation_uuid === lc.operation_uuid)
        );
        conflicts = [...localOnly, ...cloudConflicts];
        saveCachedConflicts(conflicts);
        isCloudFetched = true;
      }
    } catch (err) {
      console.warn('Supabase fetch conflicts failed, using cache:', err);
    }

    if (!isCloudFetched) {
      conflicts = getCachedConflicts();
    }

    return conflicts;
  },

  /**
   * Check connection to Supabase
   */
  async checkConnectivity(): Promise<boolean> {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' && !navigator.onLine) {
        return false;
      }
      // Simple lightweight probe to Supabase PostgREST
      const { error } = await supabase.from('mss_models').select('id').limit(1);
      return !error;
    } catch {
      return false;
    }
  },

  /**
   * Synchronize the Outbox queue with Supabase:
   * - Serialized to prevent concurrent overlapping executions
   * - Enforces Idempotency by Operation UUID
   * - Detects Conflicts (e.g. Double Sales / Double Reservations during offline disconnections)
   * - Never silently discards conflicting transactions (Rule 10 & 25)
   * - Handles retries with backoff
   */
  async syncOutbox(): Promise<MSSSyncResult> {
    if (isSyncRunning) {
      syncQueued = true;
      while (isSyncRunning) {
        await new Promise(r => setTimeout(r, 50));
      }
      return lastSyncResult;
    }

    isSyncRunning = true;
    try {
      let result = await this._executeSync();
      while (syncQueued) {
        syncQueued = false;
        const extra = await this._executeSync();
        result = {
          synced: result.synced + extra.synced,
          conflicts: result.conflicts + extra.conflicts,
          failed: result.failed + extra.failed,
          totalPending: extra.totalPending,
          status: extra.status,
          message: extra.message,
        };
      }
      lastSyncResult = result;
      return result;
    } finally {
      isSyncRunning = false;
    }
  },

  async _executeSync(): Promise<MSSSyncResult> {
    // Phase 3 Auth Guard: When a session is active, verify user has MSS permission before cloud sync
    const currentSession = await desktopAuthService.loadSecureSession();
    if (
      currentSession &&
      currentSession.user.allowedModules !== 'mss' &&
      currentSession.user.allowedModules !== 'both'
    ) {
      // Preserve pending outbox records safely without syncing
      return {
        synced: 0,
        conflicts: 0,
        failed: 0,
        totalPending: 0,
        status: 'AUTH_BLOCKED',
        message: 'تم حظر المزامنة: الحساب الحالي لا يمتلك صلاحية الوصول لموديل Compu MSS.',
      };
    }

    const isOnline = await this.checkConnectivity();
    if (!isOnline) {
      const outbox = getCachedOutbox();
      const pendingCount = outbox.filter(op => op.status === 'PENDING' || op.status === 'FAILED').length;
      return {
        synced: 0,
        conflicts: 0,
        failed: 0,
        totalPending: pendingCount,
        status: 'OFFLINE',
        message: 'تعذر الاتصال بالخادم السحابي أو شبكة الإنترنت. العمليات محفوظة في صندوق العمليات المعلقة بأمان.',
      };
    }

    // Pre-sync: push any pending models and pending devices to satisfy FK dependencies
    try {
      const { mssCatalogService } = await import('./mssCatalogService.ts');
      await mssCatalogService.syncPendingModels();
    } catch (e) {
      console.warn('Pre-sync pending models warning:', e);
    }
    try {
      const { mssInventoryService } = await import('./mssInventoryService.ts');
      await mssInventoryService.syncPendingDevices();
    } catch (e) {
      console.warn('Pre-sync pending devices warning:', e);
    }

    const outbox = getCachedOutbox();
    const pendingOps = outbox.filter(op => op.status === 'PENDING' || op.status === 'FAILED');

    if (pendingOps.length === 0) {
      return {
        synced: 0,
        conflicts: 0,
        failed: 0,
        totalPending: 0,
        status: 'NO_PENDING',
        message: 'لا توجد عمليات معلقة بانتظار المزامنة حالياً. جميع البيانات متطابقة مع السحابة.',
      };
    }

    let syncedCount = 0;
    let conflictCount = 0;
    let failedCount = 0;

    for (const op of pendingOps) {
      op.status = 'SYNCING';
      saveCachedOutbox(outbox);

      try {
        // 1. Idempotency Check: check if operation_uuid already exists in cloud mss_sync_log
        const { data: existingSync } = await supabase
          .from('mss_sync_log')
          .select('id, status')
          .eq('operation_uuid', op.uuid)
          .maybeSingle();

        if (existingSync) {
          // Already synchronized previously! (Idempotent replay)
          op.status = 'SYNCED';
          op.synced_at = new Date().toISOString();
          op.last_error = null;
          syncedCount++;
          continue;
        }

        // 2. Process Operation with Conflict Detection
        let detectedConflict: { type: ConflictType; description: string; remoteState?: any } | null = null;

        if (op.type === 'SALE_CREATE') {
          const serial = op.payload.serial_number;
          if (serial) {
            // Check remote device state in Supabase
            let remoteDev: any = null;
            try {
              const { data } = await supabase
                .from('mss_devices')
                .select('*')
                .eq('serial_number', serial)
                .maybeSingle();
              remoteDev = data;
            } catch {
              // ignore
            }

            if (!remoteDev) {
              const localDevs = getLocalDevices();
              remoteDev = localDevs.find((d: any) => d.serial_number === serial);
            }

            // Check if sold by a different invoice (remote or local)
            let existingInv: any = null;
            try {
              const { data } = await supabase
                .from('mss_invoices')
                .select('id, invoice_number, selling_branch, sale_date')
                .eq('serial_number', serial)
                .maybeSingle();
              existingInv = data;
            } catch {
              // ignore
            }

            if (!existingInv) {
              const localInvs = getLocalInvoices();
              existingInv = localInvs.find((inv: any) => inv.serial_number === serial);
            }

            if (existingInv && existingInv.invoice_number !== op.payload.invoice_number) {
              // CRITICAL CONFLICT: Both shops sold the same unit while disconnected!
              detectedConflict = {
                type: 'DOUBLE_SALE',
                description: `تعارض بيع مزدوج: تم بيع الجهاز بالسيريال (${serial}) مسبقاً في (${existingInv.selling_branch || 'الفرع'}) بفاتورة رقم (${existingInv.invoice_number}) أثناء انقطاع الاتصال.`,
                remoteState: existingInv,
              };
            } else if (remoteDev && remoteDev.status === 'SOLD' && (!existingInv || existingInv.invoice_number !== op.payload.invoice_number)) {
              detectedConflict = {
                type: 'DOUBLE_SALE',
                description: `تعارض بيع مزدوج: الجهاز بالسيريال (${serial}) مسجل كمباع مسبقاً في قاعدة البيانات.`,
                remoteState: remoteDev,
              };
            } else if (op.branch) {
              let branchDev: any = null;
              try {
                const { data } = await supabase
                  .from('mss_devices')
                  .select('id, stock_location, status')
                  .eq('serial_number', serial)
                  .maybeSingle();
                branchDev = data;
              } catch {
                // ignore
              }
              if (branchDev && branchDev.stock_location !== op.branch) {
                detectedConflict = {
                  type: 'STALE_STOCK_TRANSFER',
                  description: `تعارض بيع لجهاز تم نقله: الجهاز بالسيريال (${serial}) تم نقله إدارياً إلى موقع (${branchDev.stock_location}) بينما تمت محاولة بيعه من (${op.branch}) أوفلاين.`,
                  remoteState: branchDev,
                };
              }
            }
          }
        } else if (op.type === 'RESERVATION_CREATE') {
          const serial = op.payload.serial_number;
          if (serial) {
            let remoteDev: any = null;
            try {
              const { data } = await supabase
                .from('mss_devices')
                .select('*')
                .eq('serial_number', serial)
                .maybeSingle();
              remoteDev = data;
            } catch {
              // ignore
            }

            if (!remoteDev) {
              const localDevs = getLocalDevices();
              remoteDev = localDevs.find((d: any) => d.serial_number === serial);
            }

            if (remoteDev && (remoteDev.status === 'SOLD' || remoteDev.status === 'RESERVED')) {
              detectedConflict = {
                type: 'DOUBLE_RESERVATION',
                description: `تعارض حجز: الجهاز بالسيريال (${serial}) محجوز أو مباع بالفعل في السحابة بحالة (${remoteDev.status}).`,
                remoteState: remoteDev,
              };
            } else if (remoteDev && op.branch && remoteDev.stock_location !== op.branch) {
              detectedConflict = {
                type: 'STALE_STOCK_TRANSFER',
                description: `تعارض حجز لجهاز تم نقله: الجهاز بالسيريال (${serial}) تم نقله إدارياً إلى (${remoteDev.stock_location}) بينما تمت محاولة حجزه من (${op.branch}).`,
                remoteState: remoteDev,
              };
            }
          }
        } else if (op.type === 'DEVICE_TRANSFER') {
          const serial = op.payload.serial_number;
          if (serial) {
            let remoteDev: any = null;
            try {
              const { data } = await supabase
                .from('mss_devices')
                .select('*')
                .eq('serial_number', serial)
                .maybeSingle();
              remoteDev = data;
            } catch {
              // ignore
            }

            if (!remoteDev) {
              const localDevs = getLocalDevices();
              remoteDev = localDevs.find((d: any) => d.serial_number === serial);
            }

            if (remoteDev && remoteDev.status === 'SOLD') {
              detectedConflict = {
                type: 'STALE_STOCK_TRANSFER',
                description: `تعارض نقل مخزون قديم: الجهاز بالسيريال (${serial}) تم بيعه بالفعل في الفرع الآخر ولا يمكن نقله.`,
                remoteState: remoteDev,
              };
            } else if (remoteDev && op.payload.from_location && remoteDev.stock_location !== op.payload.from_location) {
              detectedConflict = {
                type: 'STALE_STOCK_TRANSFER',
                description: `تعارض نقل مخزون: موقع الجهاز بالسيريال (${serial}) في السحابة هو (${remoteDev.stock_location}) وليس (${op.payload.from_location}).`,
                remoteState: remoteDev,
              };
            }
          }
        }

        // 3. Handle Detected Conflict or Apply Synchronized Operation
        if (detectedConflict) {
          // Rule 10 & 25: Never silently discard conflicting operations!
          const conflictId = 'cnf-' + Math.random().toString(36).substring(2, 9);
          const newConflict: MSSConflict = {
            id: conflictId,
            operation_uuid: op.uuid,
            serial_number: op.payload.serial_number || 'UNKNOWN',
            branch: op.branch,
            conflict_type: detectedConflict.type,
            conflict_description: detectedConflict.description,
            local_payload: op.payload,
            remote_state: detectedConflict.remoteState,
            resolution_status: 'PENDING',
            created_at: new Date().toISOString(),
          };

          // Save conflict in Supabase and local cache
          try {
            await supabase.from('mss_sync_log').insert({
              operation_uuid: op.uuid,
              operation_type: op.type,
              branch: op.branch,
              payload: op.payload,
              client_timestamp: op.client_timestamp,
              status: 'CONFLICT',
              conflict_reason: detectedConflict.description,
            });

            await supabase.from('mss_conflicts').insert({
              operation_uuid: op.uuid,
              serial_number: newConflict.serial_number,
              branch: newConflict.branch,
              conflict_type: newConflict.conflict_type,
              conflict_description: newConflict.conflict_description,
              local_payload: newConflict.local_payload,
              remote_state: newConflict.remote_state,
              resolution_status: 'PENDING',
            });
          } catch (err) {
            console.warn('Failed to insert conflict remotely:', err);
          }

          const conflicts = getCachedConflicts();
          conflicts.unshift(newConflict);
          saveCachedConflicts(conflicts);

          op.status = 'CONFLICT';
          op.conflict_id = conflictId;
          conflictCount++;
        } else {
          // No Conflict: Apply to cloud tables if applicable
          if (op.type === 'DEVICE_ADD' && op.payload) {
            const unitsList =
              Array.isArray(op.payload.units) && op.payload.units.length > 0
                ? op.payload.units
                : op.payload.id && op.payload.model_id
                ? [op.payload]
                : [];

            if (unitsList.length > 0) {
              const upsertRows = unitsList
                .filter((u: any) => u && u.id && u.model_id)
                .map((u: any) => ({
                  id: u.id,
                  serial_number: u.serial_number || null,
                  is_serialized: u.is_serialized !== undefined ? Boolean(u.is_serialized) : Boolean(u.serial_number),
                  quantity: u.quantity && u.quantity > 0 ? Number(u.quantity) : 1,
                  ...(u.batch_id ? { batch_id: u.batch_id } : {}),
                  model_id: u.model_id,
                  purchase_cost: u.purchase_cost,
                  list_price: u.list_price,
                  purchase_date: u.purchase_date,
                  physical_condition: u.physical_condition,
                  stock_location: u.stock_location,
                  status: u.status || 'AVAILABLE',
                  notes: u.notes || null,
                }));

              if (upsertRows.length > 0) {
                let { error: devErr } = await supabase
                  .from('mss_devices')
                  .upsert(upsertRows, { onConflict: 'id' });

                if (devErr && isMissingUnitSchemaError(devErr)) {
                  const fallbackRows = upsertRows.map(({ batch_id: _b, ...rest }: any) => rest);
                  const retry = await supabase.from('mss_devices').upsert(fallbackRows, { onConflict: 'id' });
                  devErr = retry.error;
                }

                if (devErr) {
                  console.error('DEVICE_ADD sync failed:', devErr);
                  throw new Error(`فشلت مزامنة إضافة الوحدات: ${devErr.message}`);
                }
              }
            }
          } else if (op.type === 'DEVICE_TRANSFER' && op.payload) {
            const mov = op.payload;
            const unitIds: string[] =
              Array.isArray(mov.transferred_unit_ids) && mov.transferred_unit_ids.length > 0
                ? mov.transferred_unit_ids
                : mov && mov.device_id
                ? [mov.device_id]
                : [];

            if (unitIds.length > 0 && mov.to_location) {
              for (const uid of unitIds) {
                const { error: trErr } = await supabase.from('mss_devices').update({
                  stock_location: mov.to_location,
                  updated_at: mov.movement_date || new Date().toISOString(),
                }).eq('id', uid);

                if (trErr) {
                  console.error('DEVICE_TRANSFER sync failed:', trErr);
                  throw new Error(`فشلت مزامنة نقل الجهاز: ${trErr.message}`);
                }
              }

              if (mov.id) {
                await supabase.from('mss_device_movements').upsert({
                  id: mov.id,
                  device_id: mov.device_id || unitIds[0],
                  serial_number: mov.serial_number || null,
                  from_location: mov.from_location,
                  to_location: mov.to_location,
                  movement_date: mov.movement_date,
                  movement_status: mov.movement_status || 'COMPLETED',
                  notes: mov.notes || null,
                }, { onConflict: 'id' });
              }
            }
          } else if (op.type === 'SALE_CREATE' && op.payload) {
            const inv = op.payload;
            if (inv && (inv.id || inv.invoice_number)) {
              const isUUID = (str?: string | null) => Boolean(str && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str));

              // 1. Check if invoice already exists in Supabase (idempotency reconciliation)
              let existingRemoteInv: any = null;
              try {
                if (isUUID(inv.id)) {
                  const { data: byId } = await supabase
                    .from('mss_invoices')
                    .select('id, invoice_number')
                    .eq('id', inv.id)
                    .maybeSingle();

                  if (byId) {
                    existingRemoteInv = byId;
                  }
                }
                if (!existingRemoteInv && inv.invoice_number) {
                  const { data: byNum } = await supabase
                    .from('mss_invoices')
                    .select('id, invoice_number')
                    .eq('invoice_number', inv.invoice_number)
                    .maybeSingle();
                  existingRemoteInv = byNum;
                }
              } catch (checkErr) {
                console.warn('Check remote invoice warning:', checkErr);
              }

              const alreadyExistedInCloudBeforeSync = Boolean(existingRemoteInv);

              // 2. If invoice does NOT exist in cloud, insert it with correct schema columns
              if (!existingRemoteInv) {
                const hasValidUuid = isUUID(inv.id);
                const invoicePayload: any = {
                  ...(hasValidUuid ? { id: inv.id } : {}),
                  invoice_number: inv.invoice_number,
                  device_id: isUUID(inv.device_id) ? inv.device_id : null,
                  model_id: inv.model_id,
                  serial_number: inv.serial_number || null,
                  selling_branch: inv.selling_branch,
                  source_branch: inv.source_branch,
                  list_price_snapshot: inv.list_price_snapshot,
                  discount_amount: inv.discount_amount || 0,
                  actual_sale_price: inv.actual_sale_price,
                  cost_snapshot: inv.cost_snapshot || 0,
                  gross_profit: inv.gross_profit || 0,
                  customer_name: inv.customer_name || 'عميل نقدي',
                  customer_phone: inv.customer_phone || null,
                  warranty_period: inv.warranty_period || (inv.warranty_period_months ? `${inv.warranty_period_months} شهور` : 'ضمان شهر كامل'),
                  sale_date: inv.sale_date,
                  notes: inv.notes || null,
                  is_returned: Boolean(inv.is_returned),
                  payment_type: inv.payment_type === 'DEFERRED' ? 'DEFERRED' : 'FULL',
                  payment_status: inv.payment_status || 'PAID',
                  paid_amount: inv.paid_amount !== undefined ? inv.paid_amount : inv.actual_sale_price,
                  remaining_balance: inv.remaining_balance !== undefined ? inv.remaining_balance : 0,
                  due_date: inv.due_date || null,
                  installments_count: inv.installments_count || 0,
                  subtotal: inv.subtotal !== undefined ? inv.subtotal : (inv.actual_sale_price || 0),
                  items_count: inv.items_count !== undefined ? inv.items_count : (Array.isArray(inv.items) && inv.items.length > 0 ? inv.items.reduce((s: number, it: any) => s + (it.quantity || 1), 0) : 1),
                };

                const { data: insertedInv, error: invErr } = await supabase
                  .from('mss_invoices')
                  .upsert(invoicePayload, { onConflict: hasValidUuid ? 'id' : 'invoice_number' })
                  .select('id, invoice_number')
                  .maybeSingle();

                if (invErr) {
                  console.error('SALE_CREATE sync failed:', invErr);
                  throw new Error(`فشلت مزامنة فاتورة البيع (${inv.invoice_number}): ${invErr.message}`);
                }
                if (insertedInv) {
                  existingRemoteInv = insertedInv;
                }
              }

              // 3. Ensure line items are stored in mss_invoice_items if present
              const targetInvId = existingRemoteInv?.id || (isUUID(inv.id) ? inv.id : null);
              if (targetInvId && inv.items && Array.isArray(inv.items) && inv.items.length > 0) {
                try {
                  const { data: existingItems } = await supabase
                    .from('mss_invoice_items')
                    .select('id')
                    .eq('invoice_id', targetInvId);

                  if (!existingItems || existingItems.length === 0) {
                    const itemRowsWithNotes = inv.items.map((it: any) => ({
                      ...(isUUID(it.id) ? { id: it.id } : {}),
                      invoice_id: targetInvId,
                      device_id: isUUID(it.device_id) ? it.device_id : null,
                      model_id: it.model_id,
                      serial_number: it.serial_number || null,
                      quantity: it.quantity || 1,
                      list_price_snapshot: it.list_price_snapshot,
                      unit_price: it.unit_price,
                      discount_amount: it.discount_amount || 0,
                      actual_sale_price: it.actual_sale_price,
                      cost_snapshot: it.cost_snapshot || 0,
                      gross_profit: it.gross_profit || 0,
                      source_branch: it.source_branch,
                      notes: typeof it.notes === 'string' && it.notes.trim() ? it.notes.trim() : null,
                    }));

                    let { error: syncItemsErr } = await supabase
                      .from('mss_invoice_items')
                      .insert(itemRowsWithNotes);

                    if (syncItemsErr && isMissingNotesColumnError(syncItemsErr)) {
                      console.warn('mss_invoice_items.notes column missing remotely during sync; retrying without notes column');
                      const fallbackRows = itemRowsWithNotes.map(({ notes: _n, ...rest }: any) => rest);
                      const retryRes = await supabase.from('mss_invoice_items').insert(fallbackRows);
                      syncItemsErr = retryRes.error;
                    }

                    if (syncItemsErr) {
                      console.error('CRITICAL: Sync mss_invoice_items insert failed:', syncItemsErr);
                    }
                  }

                  // Persist unit-to-invoice-item links cleanly & idempotently
                  const linkPayloads: any[] = [];
                  for (const it of inv.items) {
                    if (!isUUID(it.id)) continue;
                    const unitSnapshots =
                      Array.isArray(it.allocated_units) && it.allocated_units.length > 0
                        ? it.allocated_units
                        : Array.isArray(it.allocated_unit_ids)
                        ? it.allocated_unit_ids.map((uid: string) => ({
                            device_id: uid,
                            unit_cost: Math.round(((Number(it.cost_snapshot) || 0) / Math.max(1, it.quantity || 1)) * 100) / 100,
                            unit_list_price: Number(it.unit_price) || 0,
                          }))
                        : [];

                    for (const u of unitSnapshots) {
                      if (isUUID(u.device_id)) {
                        linkPayloads.push({
                          invoice_item_id: it.id,
                          invoice_id: targetInvId,
                          device_id: u.device_id,
                          model_id: it.model_id,
                          unit_cost: Number(u.unit_cost) || 0,
                          unit_list_price: Number(u.unit_list_price) || 0,
                          is_active: !Boolean(inv.is_returned),
                        });
                      }
                    }
                  }
                  if (linkPayloads.length > 0) {
                    const { error: linkErr } = await supabase
                      .from('mss_invoice_item_units')
                      .upsert(linkPayloads, { onConflict: 'invoice_item_id,device_id' });
                    if (linkErr && !isMissingUnitSchemaError(linkErr)) {
                      console.warn('Sync mss_invoice_item_units warning:', linkErr.message);
                    }
                  }
                } catch (itemsErr) {
                  console.warn('Sync invoice items warning:', itemsErr);
                }
              }

              // 4. Synchronize remote inventory quantities/status safely & idempotently
              if (inv._inventory_deducted_remote !== true) {
                const unitEntriesToSync: Array<{
                  device_id: string;
                  quantity: number;
                  is_serialized?: boolean;
                  is_unit_allocated: boolean;
                }> = [];

                if (Array.isArray(inv.items) && inv.items.length > 0) {
                  for (const it of inv.items) {
                    if (Array.isArray(it?.allocated_unit_ids) && it.allocated_unit_ids.length > 0) {
                      for (const uid of it.allocated_unit_ids) {
                        if (isUUID(uid)) {
                          unitEntriesToSync.push({
                            device_id: uid,
                            quantity: 1,
                            is_serialized: Boolean(it.is_serialized),
                            is_unit_allocated: true,
                          });
                        }
                      }
                    } else if (it?.device_id && isUUID(it.device_id)) {
                      unitEntriesToSync.push({
                        device_id: it.device_id,
                        quantity: Math.max(1, Math.floor(Number(it.quantity) || 1)),
                        is_serialized: it.is_serialized,
                        is_unit_allocated: false,
                      });
                    }
                  }
                } else if (inv.device_id && isUUID(inv.device_id)) {
                  unitEntriesToSync.push({
                    device_id: inv.device_id,
                    quantity: Math.max(1, Math.floor(Number(inv.items_count) || 1)),
                    is_serialized: Boolean(inv.serial_number),
                    is_unit_allocated: false,
                  });
                }

                if (!inv._deducted_remote_map || typeof inv._deducted_remote_map !== 'object') {
                  inv._deducted_remote_map = {};
                }

                for (const item of unitEntriesToSync) {
                  if (inv._deducted_remote_map[item.device_id] === true) {
                    continue;
                  }

                  const { data: remoteDev, error: fetchDevErr } = await supabase
                    .from('mss_devices')
                    .select('id, is_serialized, serial_number, quantity, status')
                    .eq('id', item.device_id)
                    .maybeSingle();

                  if (fetchDevErr) {
                    throw new Error(`تعذر التحقق من رصيد الجهاز (${item.device_id}) أثناء المزامنة: ${fetchDevErr.message}`);
                  }

                  if (!remoteDev) {
                    inv._deducted_remote_map[item.device_id] = true;
                    saveCachedOutbox(outbox);
                    continue;
                  }

                  const isSerialized = Boolean(remoteDev.is_serialized && remoteDev.serial_number);

                  // Legacy outbox safety: if invoice was already created online prior to sync and item is multi-qty legacy lot
                  if (
                    !item.is_unit_allocated &&
                    alreadyExistedInCloudBeforeSync &&
                    inv._deducted_remote_map[item.device_id] === undefined &&
                    !isSerialized &&
                    Number(remoteDev.quantity || 1) > 1
                  ) {
                    inv._deducted_remote_map[item.device_id] = true;
                    saveCachedOutbox(outbox);
                    continue;
                  }

                  if (isSerialized || item.is_unit_allocated || Number(remoteDev.quantity || 1) <= 1) {
                    if (remoteDev.status !== 'SOLD') {
                      const { error: devErr } = await supabase
                        .from('mss_devices')
                        .update({
                          status: 'SOLD',
                          quantity: 1,
                          updated_at: new Date().toISOString(),
                        })
                        .eq('id', item.device_id);
                      if (devErr) {
                        throw new Error(`فشل تحديث حالة الوحدة المباعة أثناء المزامنة: ${devErr.message}`);
                      }
                    }
                  } else if (remoteDev.status !== 'SOLD') {
                    const currentRemoteQty =
                      remoteDev.quantity !== undefined && remoteDev.quantity !== null
                        ? Math.max(0, Number(remoteDev.quantity) || 0)
                        : 1;
                    const soldQty = Math.max(1, Math.floor(Number(item.quantity) || 1));
                    const remainingQty = currentRemoteQty - soldQty;

                    const updatePayload =
                      remainingQty > 0
                        ? {
                            quantity: remainingQty,
                            status: 'AVAILABLE',
                            updated_at: new Date().toISOString(),
                          }
                        : {
                            status: 'SOLD',
                            quantity: Math.max(1, currentRemoteQty || soldQty),
                            updated_at: new Date().toISOString(),
                          };

                    const { error: bulkErr } = await supabase
                      .from('mss_devices')
                      .update(updatePayload)
                      .eq('id', item.device_id);

                    if (bulkErr) {
                      throw new Error(`فشل خصم كمية المخزون المجمع أثناء المزامنة: ${bulkErr.message}`);
                    }
                  }

                  inv._deducted_remote_map[item.device_id] = true;
                  saveCachedOutbox(outbox);
                }

                inv._inventory_deducted_remote = true;
                saveCachedOutbox(outbox);
              }
            }
          } else if (op.type === 'PAYMENT_RECORD' && op.payload?.payment) {
            const p = op.payload.payment;
            try {
              await supabase.from('mss_payments').insert({
                id: p.id,
                invoice_id: p.invoice_id,
                amount: p.amount,
                payment_date: p.payment_date,
                payment_method: p.payment_method,
                notes: p.notes,
                recorded_by: p.recorded_by,
                is_reversal: false,
              });
              if (op.payload.balances && op.payload.invoice_id) {
                await supabase.from('mss_invoices').update({
                  paid_amount: op.payload.balances.paidAmount,
                  remaining_balance: op.payload.balances.remainingBalance,
                  payment_status: op.payload.balances.paymentStatus,
                }).eq('id', op.payload.invoice_id);
              }
            } catch (err) {
              console.warn('Sync PAYMENT_RECORD to Supabase warning:', err);
            }
          } else if (op.type === 'PAYMENT_REVERSE' && op.payload?.reversal) {
            const r = op.payload.reversal;
            try {
              await supabase.from('mss_payments').insert({
                id: r.id,
                invoice_id: r.invoice_id,
                amount: r.amount,
                payment_date: r.payment_date,
                payment_method: r.payment_method,
                notes: r.notes,
                recorded_by: r.recorded_by,
                is_reversal: true,
                reversal_of_id: r.reversal_of_id,
                reversal_reason: r.reversal_reason,
              });
              if (op.payload.balances && op.payload.invoice_id) {
                await supabase.from('mss_invoices').update({
                  paid_amount: op.payload.balances.paidAmount,
                  remaining_balance: op.payload.balances.remainingBalance,
                  payment_status: op.payload.balances.paymentStatus,
                }).eq('id', op.payload.invoice_id);
              }
            } catch (err) {
              console.warn('Sync PAYMENT_REVERSE to Supabase warning:', err);
            }
          } else if (op.type === 'INSTALLMENT_SCHEDULE_UPDATE' && op.payload?.schedules) {
            try {
              await supabase.from('mss_installment_schedules').delete().eq('invoice_id', op.payload.invoice_id);
              for (const sch of op.payload.schedules) {
                await supabase.from('mss_installment_schedules').insert({
                  id: sch.id,
                  invoice_id: sch.invoice_id,
                  installment_number: sch.installment_number,
                  due_date: sch.due_date,
                  expected_amount: sch.expected_amount,
                  notes: sch.notes,
                });
              }
              if (op.payload.due_date !== undefined && op.payload.invoice_id) {
                await supabase.from('mss_invoices').update({
                  due_date: op.payload.due_date,
                  installments_count: op.payload.installments_count,
                }).eq('id', op.payload.invoice_id);
              }
            } catch (err) {
              console.warn('Sync INSTALLMENT_SCHEDULE_UPDATE warning:', err);
            }
          } else if (op.type === 'EXPENSE_CREATE' && op.payload) {
            const exp = op.payload;
            try {
              await supabase.from('mss_expenses').upsert({
                id: exp.id,
                title: exp.title,
                category: exp.category,
                amount: exp.amount,
                branch: exp.branch,
                expense_date: exp.expense_date,
                payment_source: exp.payment_source,
                payment_method: exp.payment_method,
                description: exp.description,
                created_by: exp.created_by,
                created_at: exp.created_at,
                updated_at: exp.updated_at,
              }, { onConflict: 'id' });
            } catch (err) {
              console.warn('Sync EXPENSE_CREATE warning:', err);
            }
          } else if (op.type === 'EXPENSE_UPDATE' && op.payload) {
            const exp = op.payload;
            try {
              await supabase.from('mss_expenses').update({
                title: exp.title,
                category: exp.category,
                amount: exp.amount,
                branch: exp.branch,
                expense_date: exp.expense_date,
                payment_source: exp.payment_source,
                payment_method: exp.payment_method,
                description: exp.description,
                updated_at: exp.updated_at,
              }).eq('id', exp.id);
            } catch (err) {
              console.warn('Sync EXPENSE_UPDATE warning:', err);
            }
          } else if (op.type === 'EXPENSE_DELETE' && op.payload?.id) {
            try {
              await supabase.from('mss_expenses').delete().eq('id', op.payload.id);
            } catch (err) {
              console.warn('Sync EXPENSE_DELETE warning:', err);
            }
          }

          // Log to mss_sync_log
          try {
            await supabase.from('mss_sync_log').insert({
              operation_uuid: op.uuid,
              operation_type: op.type,
              branch: op.branch,
              payload: op.payload,
              client_timestamp: op.client_timestamp,
              status: 'SYNCED',
            });
          } catch {
            // ignore
          }

          op.status = 'SYNCED';
          op.synced_at = new Date().toISOString();
          op.last_error = null;
          syncedCount++;
        }
      } catch (err: any) {
        console.error(`Failed to sync operation ${op.uuid}:`, err);
        op.retries = (op.retries || 0) + 1;
        op.last_error = err.message || 'خطأ أثناء المزامنة';
        op.status = op.retries >= 5 ? 'FAILED' : 'PENDING';
        failedCount++;
      }

      saveCachedOutbox(outbox);
    }

    // Save final state
    saveCachedOutbox(outbox);
    localStorage.setItem(MSS_SYNC_STATE_KEY, new Date().toISOString());

    let finalStatus: MSSSyncResult['status'] = 'SUCCESS';
    let finalMsg = '';

    if (failedCount > 0 && syncedCount === 0) {
      finalStatus = 'FAILED';
      finalMsg = `فشلت مزامنة (${failedCount}) عملية. تفاصيل الأخطاء مسجلة في قائمة العمليات المعلقة.`;
    } else if (failedCount > 0 && syncedCount > 0) {
      finalStatus = 'PARTIAL_FAILURE';
      finalMsg = `تمت مزامنة (${syncedCount}) عملية بنجاح، بينما تعذر إكمال (${failedCount}) عملية ورُصد (${conflictCount}) تعارض.`;
    } else if (conflictCount > 0) {
      finalStatus = 'CONFLICTS';
      finalMsg = `تمت مزامنة (${syncedCount}) عملية ورصد (${conflictCount}) تعارض يتطلب مراجعة وتسوية الإدارة.`;
    } else {
      finalStatus = 'SUCCESS';
      finalMsg = `تمت مزامنة جميع العمليات بنجاح (${syncedCount} عملية).`;
    }

    return {
      synced: syncedCount,
      conflicts: conflictCount,
      failed: failedCount,
      totalPending: pendingOps.length,
      status: finalStatus,
      message: finalMsg,
    };
  },

  /**
   * Manual Conflict Resolution Workflow (Rule 10 & 25)
   */
  async resolveConflict(
    conflictId: string,
    resolution: ConflictResolutionStatus,
    notes?: string,
    resolvedBy: string = 'مدير النظام'
  ): Promise<void> {
    const conflicts = getCachedConflicts();
    const index = conflicts.findIndex(c => c.id === conflictId);
    if (index < 0) throw new Error('التعارض غير موجود');

    const conflict = conflicts[index];
    const now = new Date().toISOString();

    conflict.resolution_status = resolution;
    conflict.resolution_notes = notes || `تمت التسوية بنجاح: ${resolution}`;
    conflict.resolved_by = resolvedBy;
    conflict.resolved_at = now;

    // Try remote update
    try {
      await supabase
        .from('mss_conflicts')
        .update({
          resolution_status: resolution,
          resolution_notes: conflict.resolution_notes,
          resolved_by: resolvedBy,
          resolved_at: now,
        })
        .eq('operation_uuid', conflict.operation_uuid);

      await supabase
        .from('mss_sync_log')
        .update({ status: 'RESOLVED' })
        .eq('operation_uuid', conflict.operation_uuid);
    } catch (err) {
      console.warn('Supabase resolve conflict failed:', err);
    }

    conflicts[index] = conflict;
    saveCachedConflicts(conflicts);

    // Update outbox operation status
    const outbox = getCachedOutbox();
    const op = outbox.find(o => o.uuid === conflict.operation_uuid);
    if (op) {
      op.status = 'SYNCED';
      op.synced_at = now;
      saveCachedOutbox(outbox);
    }
  },

  /**
   * Get live synchronization state summary
   */
  async getSyncSummary(): Promise<SyncStateSummary> {
    const isOnline = await this.checkConnectivity();
    const outbox = getCachedOutbox();
    const conflicts = getCachedConflicts();

    const pending_count = outbox.filter(o => o.status === 'PENDING' || o.status === 'SYNCING').length;
    const synced_count = outbox.filter(o => o.status === 'SYNCED').length;
    const conflict_count = conflicts.filter(c => c.resolution_status === 'PENDING').length;
    const failed_count = outbox.filter(o => o.status === 'FAILED').length;
    const last_sync_time = localStorage.getItem(MSS_SYNC_STATE_KEY) || null;

    return {
      is_online: isOnline,
      pending_count,
      synced_count,
      conflict_count,
      failed_count,
      last_sync_time,
    };
  },
};
