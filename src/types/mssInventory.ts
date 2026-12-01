import type { MSSCatalogModel, MSSCategory } from './mssCatalog';

export type { MSSCatalogModel };
export type MSSModel = MSSCatalogModel;

export type MSSDeviceStatus = 'AVAILABLE' | 'RESERVED' | 'SOLD' | 'MAINTENANCE' | 'RETURNED';

export type MSSStockLocation = string;

export type MSSMovementStatus = 'COMPLETED' | 'PENDING' | 'IN_TRANSIT' | 'CANCELLED';

export interface MSSDevice {
  id: string;
  serial_number: string | null;
  is_serialized?: boolean;
  quantity?: number;
  batch_id?: string | null;
  is_legacy_converted?: boolean;
  legacy_source_device_id?: string | null;
  legacy_unit_index?: number | null;
  model_id: string;
  purchase_cost: number;
  list_price: number;
  purchase_date: string;
  physical_condition: string;
  stock_location: MSSStockLocation;
  status: MSSDeviceStatus;
  notes: string | null;
  created_at: string;
  updated_at: string;
  _synced?: boolean;

  // Joined display fields
  model?: MSSCatalogModel;
  model_name?: string;
  brand?: string;
  category?: MSSCategory;
}

export interface NewMSSDeviceInput {
  serial_number?: string | null;
  is_serialized?: boolean;
  quantity?: number;
  model_id: string;
  purchase_cost: number;
  list_price: number;
  purchase_date?: string;
  physical_condition?: string;
  stock_location: MSSStockLocation;
  status?: MSSDeviceStatus;
  notes?: string;
}

export interface UpdateMSSDeviceInput {
  serial_number?: string | null;
  is_serialized?: boolean;
  quantity?: number;
  model_id?: string;
  purchase_cost?: number;
  list_price?: number;
  purchase_date?: string;
  physical_condition?: string;
  stock_location?: MSSStockLocation;
  status?: MSSDeviceStatus;
  notes?: string;
}

export interface MSSDeviceMovement {
  id: string;
  device_id: string;
  serial_number: string | null;
  from_location: MSSStockLocation;
  to_location: MSSStockLocation;
  movement_date: string;
  movement_status: MSSMovementStatus;
  notes: string | null;
  created_at: string;

  // Joined display fields
  model_name?: string;
  brand?: string;
}

export interface TransferDeviceInput {
  device_id: string;
  to_location: MSSStockLocation;
  quantity?: number;
  notes?: string;
}

export interface MSSStockAdjustment {
  id: string;
  model_id: string;
  model_name: string;
  brand: string;
  stock_location: MSSStockLocation;
  device_id?: string | null;
  previous_quantity: number;
  new_quantity: number;
  adjustment_amount: number;
  reason?: string | null;
  actor_id?: string;
  actor_username: string;
  created_at: string;
  _synced?: boolean;
}

export interface StockAdjustmentInput {
  model_id: string;
  stock_location: MSSStockLocation;
  new_quantity: number;
  reason?: string | null;
  actor_id?: string;
  actor_username?: string;
  device_id?: string;
}

export interface NewMSSBulkStockInput {
  model_id: string;
  quantity: number;
  stock_location: MSSStockLocation;
  purchase_cost: number;
  list_price: number;
  purchase_date?: string;
  physical_condition?: string;
  notes?: string;
}

export interface AssignSerialsInput {
  stock_id: string;
  serial_numbers: string[];
  notes?: string;
}

export interface MSSModelInventorySummary {
  model_id: string;
  model_name: string;
  brand: string;
  model_code: string;
  category: string;
  branch: string;
  available_serialized: number;
  available_non_serialized: number;
  total_available: number;
  existing_units: number;
  total_units: number;
  reserved_count: number;
  sold_count: number;
  maintenance_count: number;
  devices: MSSDevice[];
  model?: MSSCatalogModel;
}

export interface MSSInventorySummary {
  total_units: number;
  available_total: number;
  available_serialized_total?: number;
  available_non_serialized_total?: number;
  available_shop1: number;
  available_shop2: number;
  location_breakdown?: Record<string, number>;
  reserved_total: number;
  sold_total: number;
  maintenance_total: number;
  returned_total: number;
  total_cost_value: number;
  total_retail_value: number;
}
