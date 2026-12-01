import type { MSSCatalogModel } from '../types/mssCatalog.ts';

/**
 * Resolves a catalog model's configured cost price without ever reinterpreting
 * legacy `default_list_price` values as cost.
 */
export function resolveModelCostPrice(
  model: Pick<MSSCatalogModel, 'default_cost_price'> | null | undefined
): number | null {
  if (!model) return null;
  const raw = model.default_cost_price;
  if (raw === null || raw === undefined) return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

/**
 * Resolves the initial unit cost form field value for a newly added device
 * belonging to the given catalog model. Never touches selling/offer price.
 */
export function getDefaultDeviceFormCost(
  model: Pick<MSSCatalogModel, 'default_cost_price'> | null | undefined
): number | '' {
  const cost = resolveModelCostPrice(model);
  return cost !== null && cost > 0 ? cost : '';
}

/**
 * Computes unit cost and offer/list price state when selecting or changing
 * a catalog model during new device creation (individual or bulk).
 * Preserves manually entered device cost and never copies model cost into
 * device selling or offer price.
 */
export function resolveNewDevicePricingOnModelChange(params: {
  selectedModel: Pick<MSSCatalogModel, 'default_cost_price'> | null | undefined;
  currentCost: number | '';
  currentListPrice: number | '';
  isCostManuallyEdited: boolean;
}): { cost: number | ''; listPrice: number | '' } {
  return {
    cost: params.isCostManuallyEdited
      ? params.currentCost
      : getDefaultDeviceFormCost(params.selectedModel),
    listPrice: params.currentListPrice,
  };
}

/**
 * Safely prepares model pricing state when opening Add/Edit Model modal so
 * pre-existing legacy `default_list_price` values are preserved without being
 * silently copied into or reinterpreted as `default_cost_price`.
 */
export function resolveModelPricingForEdit(
  model: Pick<MSSCatalogModel, 'default_cost_price' | 'default_list_price'> | null | undefined
): {
  initialCostInput: number | '';
  preservedLegacyListPrice: number;
  hasAmbiguousLegacyListPrice: boolean;
} {
  if (!model) {
    return {
      initialCostInput: '',
      preservedLegacyListPrice: 0,
      hasAmbiguousLegacyListPrice: false,
    };
  }
  const explicitCost = resolveModelCostPrice(model);
  const legacyList = Number(model.default_list_price) || 0;
  return {
    initialCostInput: explicitCost !== null ? explicitCost : '',
    preservedLegacyListPrice: legacyList,
    hasAmbiguousLegacyListPrice: explicitCost === null && legacyList > 0,
  };
}

/**
 * Resolves numeric `purchase_cost` and `list_price` for service-layer device
 * or bulk creation without ever falling back `list_price` to model prices.
 */
export function resolveNewDevicePayloadPrices(params: {
  inputCost?: number | null;
  inputListPrice?: number | null;
  model?: Pick<MSSCatalogModel, 'default_cost_price'> | null;
}): { purchaseCost: number; listPrice: number } {
  const modelCost = resolveModelCostPrice(params.model);
  const purchaseCost =
    typeof params.inputCost === 'number' && Number.isFinite(params.inputCost)
      ? params.inputCost
      : (modelCost ?? 0);
  const listPrice =
    typeof params.inputListPrice === 'number' && Number.isFinite(params.inputListPrice)
      ? params.inputListPrice
      : 0;
  return { purchaseCost, listPrice };
}

/**
 * Detects Supabase/PostgREST schema errors caused by `default_cost_price`
 * not yet existing in remote `public.mss_models`.
 */
export function isMissingDefaultCostColumnError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    msg.includes('default_cost_price') &&
    (code === 'PGRST204' || code === '42703' || msg.includes('column') || msg.includes('schema cache'))
  );
}
