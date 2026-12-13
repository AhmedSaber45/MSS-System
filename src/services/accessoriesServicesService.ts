import { invoke, isTauri } from '@tauri-apps/api/core';
import type {
  AccessoriesServiceItem,
  CreateAccessoriesServiceInput,
  UpdateAccessoriesServiceInput,
} from '../types/service.ts';
import { roundMoney } from '../lib/accounting.ts';

const SERVICES_STORAGE_KEY = 'shop_accessories_services_v1';

function getLocalServices(): AccessoriesServiceItem[] {
  try {
    const raw = localStorage.getItem(SERVICES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalServices(services: AccessoriesServiceItem[]): void {
  localStorage.setItem(SERVICES_STORAGE_KEY, JSON.stringify(services));
}

export function validateServiceInput(name: string, defaultPrice: number): {
  valid: boolean;
  cleanName: string;
  cleanPrice: number;
  error?: string;
} {
  const cleanName = (name || '').trim();
  if (!cleanName) {
    return { valid: false, cleanName: '', cleanPrice: 0, error: 'يرجى إدخال اسم الخدمة.' };
  }
  if (typeof defaultPrice !== 'number' || isNaN(defaultPrice) || !isFinite(defaultPrice) || defaultPrice < 0) {
    return { valid: false, cleanName, cleanPrice: 0, error: 'السعر الافتراضي يجب أن يكون رقماً صحيحاً غير سالب.' };
  }
  return {
    valid: true,
    cleanName,
    cleanPrice: roundMoney(defaultPrice),
  };
}

export const accessoriesServicesService = {
  async getServices(): Promise<AccessoriesServiceItem[]> {
    if (isTauri()) {
      try {
        return await invoke<AccessoriesServiceItem[]>('get_accessories_services');
      } catch (err) {
        console.warn('Tauri get_accessories_services failed, using local storage', err);
      }
    }
    return getLocalServices().sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  },

  async createService(input: CreateAccessoriesServiceInput): Promise<AccessoriesServiceItem> {
    const check = validateServiceInput(input.name, input.default_price);
    if (!check.valid) throw new Error(check.error);

    if (isTauri()) {
      try {
        return await invoke<AccessoriesServiceItem>('create_accessories_service', {
          input: { name: check.cleanName, default_price: check.cleanPrice },
        });
      } catch (err: any) {
        if (typeof err === 'string' && err.includes('مسجلة مسبقاً')) throw new Error(err);
        if (err?.message?.includes('مسجلة مسبقاً')) throw err;
        console.warn('Tauri create_accessories_service failed, using local storage', err);
      }
    }

    const existing = getLocalServices();
    if (existing.some(s => s.name.trim().toLowerCase() === check.cleanName.toLowerCase())) {
      throw new Error('اسم الخدمة مسجل مسبقاً.');
    }

    const now = new Date().toISOString();
    const created: AccessoriesServiceItem = {
      id: `srv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: check.cleanName,
      default_price: check.cleanPrice,
      created_at: now,
      updated_at: now,
    };
    existing.push(created);
    saveLocalServices(existing);
    return created;
  },

  async updateService(input: UpdateAccessoriesServiceInput): Promise<AccessoriesServiceItem> {
    const check = validateServiceInput(input.name, input.default_price);
    if (!check.valid) throw new Error(check.error);

    if (isTauri()) {
      try {
        return await invoke<AccessoriesServiceItem>('update_accessories_service', {
          input: { id: input.id, name: check.cleanName, default_price: check.cleanPrice },
        });
      } catch (err: any) {
        if (typeof err === 'string' && err.includes('مسجلة مسبقاً')) throw new Error(err);
        if (err?.message?.includes('مسجلة مسبقاً')) throw err;
        console.warn('Tauri update_accessories_service failed, using local storage', err);
      }
    }

    const existing = getLocalServices();
    const idx = existing.findIndex(s => s.id === input.id);
    if (idx === -1) throw new Error('الخدمة غير موجودة.');
    if (existing.some(s => s.id !== input.id && s.name.trim().toLowerCase() === check.cleanName.toLowerCase())) {
      throw new Error('اسم الخدمة مسجل مسبقاً.');
    }

    const updated: AccessoriesServiceItem = {
      ...existing[idx],
      name: check.cleanName,
      default_price: check.cleanPrice,
      updated_at: new Date().toISOString(),
    };
    existing[idx] = updated;
    saveLocalServices(existing);
    return updated;
  },

  async deleteService(id: string): Promise<void> {
    if (isTauri()) {
      try {
        await invoke('delete_accessories_service', { id });
        return;
      } catch (err) {
        console.warn('Tauri delete_accessories_service failed, using local storage', err);
      }
    }

    const existing = getLocalServices().filter(s => s.id !== id);
    saveLocalServices(existing);
  },
};
