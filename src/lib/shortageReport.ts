import type { Product } from '@/types/product';

export type ShortageReportFilter = 'low_and_out' | 'low_stock' | 'out_of_stock';

export function isShortageFilter(status: string): status is ShortageReportFilter {
  return status === 'low_and_out' || status === 'low_stock' || status === 'out_of_stock';
}

export function getShortageFilterLabel(filter: ShortageReportFilter): string {
  switch (filter) {
    case 'low_and_out':
      return 'كافة النواقص';
    case 'low_stock':
      return 'المخزون المنخفض';
    case 'out_of_stock':
      return 'المنعدم تماماً';
  }
}

/**
 * Returns the exact list of products for the thermal shortage report
 * based on the active inventory filter, excluding any product marked
 * with `exclude_from_shortage`.
 */
export function getShortageReportProducts(
  products: Product[],
  filter: ShortageReportFilter
): Product[] {
  const eligible = products.filter(p => !p.exclude_from_shortage);

  let filtered: Product[];
  if (filter === 'out_of_stock') {
    filtered = eligible.filter(p => p.stock === 0);
  } else if (filter === 'low_stock') {
    filtered = eligible.filter(p => p.stock > 0 && p.stock <= p.low_stock_threshold);
  } else {
    filtered = eligible.filter(p => p.stock <= p.low_stock_threshold);
  }

  return [...filtered].sort((a, b) => {
    if (a.stock !== b.stock) {
      return a.stock - b.stock;
    }
    return a.name.localeCompare(b.name, 'ar');
  });
}
