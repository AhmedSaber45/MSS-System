export interface AccessoriesServiceItem {
  id: string;
  name: string;
  default_price: number;
  created_at: string;
  updated_at: string;
}

export interface CreateAccessoriesServiceInput {
  name: string;
  default_price: number;
}

export interface UpdateAccessoriesServiceInput {
  id: string;
  name: string;
  default_price: number;
}
