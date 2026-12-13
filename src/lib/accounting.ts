/**
 * Centralized Accounting Engine & Financial Formulas
 * Follows standard accrual and sales accounting principles:
 * - Gross Sales: Total value of completed sales before deducting customer returns
 * - Total Returns: Total approved/completed refund amount
 * - Net Sales = Gross Sales - Total Returns
 * - Original COGS: Cost of goods sold based on historical cost snapshots
 * - Reversed COGS: Cost of goods returned that are restored to sellable inventory (RESTOCKED/AVAILABLE)
 * - Net COGS = Original COGS - Reversed COGS (Damaged/non-sellable returns do not reverse COGS)
 * - Net Profit / Gross Profit = Net Sales - Net COGS - Expenses
 * - Profit Margin % = (Gross Profit / Net Sales) * 100
 */

/**
 * Clean floating point rounding to 2 decimal places
 */
export function roundMoney(amount: number): number {
  if (isNaN(amount) || !isFinite(amount)) return 0;
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

/**
 * Calculate Net Sales from Gross Sales and Total Approved Returns
 * Formula: Net Sales = Gross Sales - Total Returns
 */
export function calculateNetSales(grossSales: number, totalReturns: number): number {
  const gross = roundMoney(grossSales);
  const returns = roundMoney(totalReturns);
  return Math.max(0, roundMoney(gross - returns));
}

export interface InvoiceCostItemInput {
  quantity: number;
  costPrice: number;
}

export interface InvoiceCostSummary {
  totalCost: number;
  finalTotal: number;
  isBelowCost: boolean;
  lossAmount: number;
}

/**
 * Calculate total cost of invoice items and whether the final selling total
 * falls strictly below the total cost (Final Invoice Total < Total Cost).
 */
export function calculateInvoiceCostSummary(
  items: InvoiceCostItemInput[],
  finalTotal: number
): InvoiceCostSummary {
  const totalCost = roundMoney(
    items.reduce((sum, item) => sum + Math.max(0, item.quantity || 0) * Math.max(0, item.costPrice || 0), 0)
  );
  const roundedFinalTotal = roundMoney(Math.max(0, finalTotal || 0));
  const isBelowCost = roundedFinalTotal < totalCost;
  const lossAmount = isBelowCost ? roundMoney(totalCost - roundedFinalTotal) : 0;

  return {
    totalCost,
    finalTotal: roundedFinalTotal,
    isBelowCost,
    lossAmount,
  };
}

export interface TwoLevelCostItemInput {
  id: string;
  name: string;
  quantity: number;
  lineTotal: number;
  costPrice: number;
}

export interface LineCostWarning {
  id: string;
  name: string;
  lineTotal: number;
  allocatedDiscount: number;
  effectiveSellingAmount: number;
  lineCost: number;
  isBelowCost: boolean;
  lossAmount: number;
}

export interface TwoLevelCostWarnings {
  totalCost: number;
  finalTotal: number;
  isInvoiceBelowCost: boolean;
  invoiceLossAmount: number;
  lineWarnings: LineCostWarning[];
}

/**
 * Calculate invoice-level and per-product below-cost warnings with exact
 * proportional allocation of the invoice-level discount.
 */
export function calculateTwoLevelCostWarnings(
  items: TwoLevelCostItemInput[],
  invoiceDiscount: number
): TwoLevelCostWarnings {
  const cleanDiscount = roundMoney(Math.max(0, invoiceDiscount || 0));
  const sumLineTotals = roundMoney(
    items.reduce((sum, item) => sum + Math.max(0, item.lineTotal || 0), 0)
  );
  const effectiveInvoiceDiscount = Math.min(cleanDiscount, sumLineTotals);

  const lineWarnings: LineCostWarning[] = items.map(item => ({
    id: item.id,
    name: item.name,
    lineTotal: roundMoney(Math.max(0, item.lineTotal || 0)),
    allocatedDiscount: 0,
    effectiveSellingAmount: roundMoney(Math.max(0, item.lineTotal || 0)),
    lineCost: roundMoney(Math.max(0, item.quantity || 0) * Math.max(0, item.costPrice || 0)),
    isBelowCost: false,
    lossAmount: 0,
  }));

  if (effectiveInvoiceDiscount > 0 && sumLineTotals > 0) {
    let allocatedSumCents = 0;
    const totalDiscountCents = Math.round(effectiveInvoiceDiscount * 100);
    let lastEligibleIdx = -1;

    for (let i = 0; i < lineWarnings.length; i++) {
      if (lineWarnings[i].lineTotal > 0) {
        lastEligibleIdx = i;
      }
    }

    for (let i = 0; i < lineWarnings.length; i++) {
      const lw = lineWarnings[i];
      if (lw.lineTotal <= 0) continue;

      let shareCents: number;
      if (i === lastEligibleIdx) {
        shareCents = totalDiscountCents - allocatedSumCents;
      } else {
        shareCents = Math.round((lw.lineTotal / sumLineTotals) * totalDiscountCents);
        allocatedSumCents += shareCents;
      }

      lw.allocatedDiscount = roundMoney(shareCents / 100);
      lw.effectiveSellingAmount = roundMoney(Math.max(0, lw.lineTotal - lw.allocatedDiscount));
    }
  }

  for (const lw of lineWarnings) {
    lw.isBelowCost = lw.effectiveSellingAmount < lw.lineCost;
    lw.lossAmount = lw.isBelowCost ? roundMoney(lw.lineCost - lw.effectiveSellingAmount) : 0;
  }

  const totalCost = roundMoney(lineWarnings.reduce((sum, lw) => sum + lw.lineCost, 0));
  const finalTotal = roundMoney(Math.max(0, sumLineTotals - effectiveInvoiceDiscount));
  const isInvoiceBelowCost = finalTotal < totalCost;
  const invoiceLossAmount = isInvoiceBelowCost ? roundMoney(totalCost - finalTotal) : 0;

  return {
    totalCost,
    finalTotal,
    isInvoiceBelowCost,
    invoiceLossAmount,
    lineWarnings,
  };
}

/**
 * Calculate Net COGS from Original COGS and Reversed COGS for sellable returned items
 * Formula: Net COGS = Original COGS - Reversed COGS
 * (Damaged returns have Reversed COGS = 0, so their cost remains in Net COGS)
 */
export function calculateNetCogs(originalCogs: number, reversedCogs: number): number {
  const orig = roundMoney(originalCogs);
  const rev = roundMoney(reversedCogs);
  return Math.max(0, roundMoney(orig - rev));
}

/**
 * Calculate Gross Profit / Net Profit before operating expenses
 * Formula: Net Profit = Net Sales - Net COGS - Expenses
 */
export function calculateGrossProfit(
  netSales: number,
  netCogs: number,
  expenses: number = 0
): number {
  const sales = roundMoney(netSales);
  const cogs = roundMoney(netCogs);
  const exp = roundMoney(expenses);
  return roundMoney(sales - cogs - exp);
}

/**
 * Calculate Profit Margin Percentage based on Net Sales
 * Formula: (Gross Profit / Net Sales) * 100
 */
export function calculateProfitMarginPercent(
  grossProfit: number,
  netSales: number,
  fallbackGrossSales?: number
): number {
  const profit = roundMoney(grossProfit);
  const revenueBasis = roundMoney(netSales > 0 ? netSales : fallbackGrossSales || 0);
  if (revenueBasis <= 0) return 0;
  return roundMoney((profit / revenueBasis) * 100);
}

/**
 * Comprehensive Financial Calculation Model Result
 */
export interface AccountingMetrics {
  grossSales: number;
  totalReturns: number;
  netSales: number;
  originalCogs: number;
  reversedCogs: number;
  netCogs: number;
  grossProfit: number;
  profitMarginPercent: number;
}

/**
 * Compute full accounting metrics from raw components
 */
export function computeAccountingMetrics(params: {
  grossSales: number;
  totalReturns: number;
  originalCogs: number;
  reversedCogs: number;
  expenses?: number;
}): AccountingMetrics {
  const grossSales = roundMoney(params.grossSales);
  const totalReturns = roundMoney(params.totalReturns);
  const netSales = calculateNetSales(grossSales, totalReturns);

  const originalCogs = roundMoney(params.originalCogs);
  const reversedCogs = roundMoney(params.reversedCogs);
  const netCogs = calculateNetCogs(originalCogs, reversedCogs);

  const grossProfit = calculateGrossProfit(netSales, netCogs, params.expenses || 0);
  const profitMarginPercent = calculateProfitMarginPercent(grossProfit, netSales, grossSales);

  return {
    grossSales,
    totalReturns,
    netSales,
    originalCogs,
    reversedCogs,
    netCogs,
    grossProfit,
    profitMarginPercent,
  };
}
