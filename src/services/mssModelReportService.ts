import { jsPDF } from 'jspdf';
import { roundMoney } from '../lib/accounting.ts';
import { formatCurrency } from '../lib/utils.ts';
import { documentPrintService } from '../lib/documentPrintService.ts';
import { exportStorageService } from './exportStorageService.ts';
import {
  deduplicateDevicesById,
  getEffectiveDeviceQuantity,
  resolveCanonicalBranchName,
  type StoreReference,
} from './mssInventoryAggregation.ts';
import { formatArabicExportFilename, formatBrandAndModel } from './mssWholesaleExportService.ts';
import type { MSSCatalogModel } from '../types/mssCatalog.ts';
import type { MSSDevice } from '../types/mssInventory.ts';
import type { MSSInvoice } from '../types/mssCommerce.ts';
import type {
  ModelReportColumnDef,
  ModelReportData,
  ModelReportOptions,
  ModelReportRow,
} from '../types/mssReports.ts';

export const MODEL_REPORT_PAGE_WIDTH = 1123; // A4 Landscape at 96 DPI
export const MODEL_REPORT_PAGE_HEIGHT = 794; // A4 Landscape at 96 DPI
export const MODEL_REPORT_PAGE_PADDING_X = 32;
export const MODEL_REPORT_PAGE_PADDING_Y = 24;
export const MODEL_REPORT_HEADER_HEIGHT = 38;
export const MODEL_REPORT_BASE_ROW_HEIGHT = 30;
export const MODEL_REPORT_SUMMARY_ROW_HEIGHT = 34;
export const MODEL_REPORT_MAX_BODY_HEIGHT = 696; // 794 - 48 padding - 38 header - 12 safety

/**
 * Resolves the active ordered columns and redistributes widths cleanly
 * when Quantity or Price columns are hidden, keeping Notes generous for handwriting.
 */
export function getModelReportColumns(options: {
  showQuantity: boolean;
  showPrice: boolean;
}): ModelReportColumnDef[] {
  const showQuantity = options.showQuantity !== false;
  const showPrice = options.showPrice !== false;

  let widths: Record<ModelReportColumnDef['key'], number>;

  if (showQuantity && showPrice) {
    widths = {
      quantity: 6,
      model: 26,
      available: 6,
      sold: 7,
      price: 10,
      total: 13,
      notes: 32,
    };
  } else if (!showQuantity && showPrice) {
    widths = {
      quantity: 0,
      model: 28,
      available: 7,
      sold: 8,
      price: 11,
      total: 14,
      notes: 32,
    };
  } else if (showQuantity && !showPrice) {
    widths = {
      quantity: 7,
      model: 28,
      available: 7,
      sold: 8,
      price: 0,
      total: 15,
      notes: 35,
    };
  } else {
    widths = {
      quantity: 0,
      model: 30,
      available: 8,
      sold: 9,
      price: 0,
      total: 16,
      notes: 37,
    };
  }

  const cols: ModelReportColumnDef[] = [];

  if (showQuantity) {
    cols.push({
      key: 'quantity',
      header: 'الكمية',
      widthPercent: widths.quantity,
      align: 'center',
    });
  }

  cols.push({
    key: 'model',
    header: 'الموديل',
    widthPercent: widths.model,
    align: 'right',
  });

  cols.push({
    key: 'available',
    header: 'متاح',
    widthPercent: widths.available,
    align: 'center',
  });

  cols.push({
    key: 'sold',
    header: 'تم البيع',
    widthPercent: widths.sold,
    align: 'center',
  });

  if (showPrice) {
    cols.push({
      key: 'price',
      header: 'السعر',
      widthPercent: widths.price,
      align: 'center',
    });
  }

  cols.push({
    key: 'total',
    header: 'الإجمالي',
    widthPercent: widths.total,
    align: 'center',
  });

  cols.push({
    key: 'notes',
    header: 'ملاحظات',
    widthPercent: widths.notes,
    align: 'right',
  });

  return cols;
}

/**
 * Pure read-only aggregation of MSS device models, physical inventory units,
 * legacy aggregate batches, and completed invoice line items.
 *
 * Guarantees:
 * - Zero mutations to inventory, models, or sales records.
 * - Consolidated view across branches without double-counting transferred units.
 * - Sold quantity and total revenue strictly derived from completed non-returned sales.
 * - Model selling price never falls back to cost price.
 */
export function buildModelReportData(params: {
  models: MSSCatalogModel[];
  devices: MSSDevice[];
  invoices: MSSInvoice[];
  stores?: StoreReference[];
  branch?: string;
}): ModelReportData {
  const { models = [], devices = [], invoices = [], stores = [], branch = 'ALL' } = params;

  const cleanDevices = deduplicateDevicesById(devices);
  const selectedBranch =
    branch && branch !== 'ALL' ? resolveCanonicalBranchName(branch, stores) : 'ALL';

  const modelMap = new Map<string, MSSCatalogModel>();
  for (const m of models) {
    if (m && m.id) {
      modelMap.set(m.id, m);
    }
  }

  // Deduplicate active (non-returned) invoices
  const seenInvoices = new Set<string>();
  const activeInvoices: MSSInvoice[] = [];
  for (const inv of invoices) {
    if (!inv || inv.is_returned) continue;
    const key = inv.id || inv.invoice_number;
    if (key && seenInvoices.has(key)) continue;
    if (key) seenInvoices.add(key);
    activeInvoices.push(inv);
  }

  // Track all unit/device IDs already accounted for by active invoices
  // so unit-level SOLD rows and converted legacy rows are never double-counted.
  const invoicedDeviceIds = new Set<string>();
  const coveredLegacySourceIds = new Set<string>();

  for (const inv of activeInvoices) {
    if (inv.device_id) {
      invoicedDeviceIds.add(inv.device_id);
      coveredLegacySourceIds.add(inv.device_id);
    }
    if (Array.isArray(inv.items)) {
      for (const it of inv.items) {
        if (it.device_id) {
          invoicedDeviceIds.add(it.device_id);
          coveredLegacySourceIds.add(it.device_id);
        }
        if (Array.isArray(it.allocated_unit_ids)) {
          for (const uid of it.allocated_unit_ids) {
            if (uid) invoicedDeviceIds.add(uid);
          }
        }
        if (Array.isArray(it.allocated_units)) {
          for (const au of it.allocated_units) {
            if (au?.device_id && (au as any).is_active !== false) {
              invoicedDeviceIds.add(au.device_id);
            }
          }
        }
      }
    }
  }

  interface ModelAccumulator {
    model_id: string;
    brand: string;
    model_name: string;
    total_quantity: number;
    available_quantity: number;
    sold_quantity: number;
    total_revenue: number;
    max_available_list_price: number;
    max_any_list_price: number;
  }

  const accMap = new Map<string, ModelAccumulator>();

  const ensureEntry = (
    modelId: string,
    fallback?: { brand?: string | null; model_name?: string | null }
  ): ModelAccumulator => {
    const existing = accMap.get(modelId);
    if (existing) return existing;

    const catalogModel = modelMap.get(modelId);
    const entry: ModelAccumulator = {
      model_id: modelId,
      brand: (catalogModel?.brand || fallback?.brand || '').trim(),
      model_name: (catalogModel?.model_name || fallback?.model_name || 'موديل غير محدد').trim(),
      total_quantity: 0,
      available_quantity: 0,
      sold_quantity: 0,
      total_revenue: 0,
      max_available_list_price: 0,
      max_any_list_price: 0,
    };
    accMap.set(modelId, entry);
    return entry;
  };

  // 1. Aggregate physical inventory units in scope
  for (const d of cleanDevices) {
    if (!d || !d.model_id) continue;
    const devBranch = resolveCanonicalBranchName(d.stock_location, stores);
    if (selectedBranch !== 'ALL' && devBranch !== selectedBranch) {
      continue;
    }

    const entry = ensureEntry(d.model_id, {
      brand: d.brand || d.model?.brand,
      model_name: d.model_name || d.model?.model_name,
    });

    const qty = getEffectiveDeviceQuantity(d);
    const listPrice = Number(d.list_price);
    const safeListPrice = Number.isFinite(listPrice) && listPrice > 0 ? listPrice : 0;

    if (safeListPrice > entry.max_any_list_price) {
      entry.max_any_list_price = safeListPrice;
    }

    if (d.status === 'AVAILABLE') {
      entry.available_quantity += qty;
      entry.total_quantity += qty;
      if (safeListPrice > entry.max_available_list_price) {
        entry.max_available_list_price = safeListPrice;
      }
    } else if (d.status === 'RESERVED' || d.status === 'MAINTENANCE' || d.status === 'RETURNED') {
      entry.total_quantity += qty;
    } else if (d.status === 'SOLD') {
      const coveredByInvoice =
        invoicedDeviceIds.has(d.id) ||
        Boolean(d.legacy_source_device_id && coveredLegacySourceIds.has(d.legacy_source_device_id));

      if (!coveredByInvoice) {
        // Historical orphan SOLD device row without an invoice record
        entry.sold_quantity += qty;
        entry.total_quantity += qty;
      }
    }
  }

  // 2. Aggregate completed non-returned sales from invoice items (source of truth)
  for (const inv of activeInvoices) {
    const items =
      Array.isArray(inv.items) && inv.items.length > 0
        ? inv.items
        : [
            {
              device_id: inv.device_id,
              model_id: inv.model_id,
              quantity: Math.max(1, Number(inv.items_count) || 1),
              actual_sale_price: Number(inv.actual_sale_price) || 0,
              source_branch: inv.source_branch || inv.selling_branch,
              brand: inv.brand,
              model_name: inv.model_name,
            },
          ];

    for (const it of items) {
      const itemBranch = resolveCanonicalBranchName(
        it.source_branch || inv.source_branch || inv.selling_branch,
        stores
      );
      if (selectedBranch !== 'ALL' && itemBranch !== selectedBranch) {
        continue;
      }

      const modelId = it.model_id || inv.model_id;
      if (!modelId) continue;

      const entry = ensureEntry(modelId, {
        brand: it.brand || inv.brand,
        model_name: it.model_name || inv.model_name,
      });

      const qty = Math.max(1, Math.floor(Number(it.quantity) || 1));
      const revenue = roundMoney(Number(it.actual_sale_price) || 0);

      entry.sold_quantity += qty;
      entry.total_quantity += qty;
      entry.total_revenue = roundMoney(entry.total_revenue + revenue);
    }
  }

  // 3. Build final normalized rows
  const rows: ModelReportRow[] = [];
  for (const entry of accMap.values()) {
    if (entry.total_quantity <= 0 && entry.available_quantity <= 0 && entry.sold_quantity <= 0) {
      continue;
    }

    const catalogModel = modelMap.get(entry.model_id);
    const modelDefaultSellingPrice = Number(catalogModel?.default_list_price);
    let sellingPrice = 0;
    if (Number.isFinite(modelDefaultSellingPrice) && modelDefaultSellingPrice > 0) {
      sellingPrice = roundMoney(modelDefaultSellingPrice);
    } else if (entry.max_available_list_price > 0) {
      sellingPrice = roundMoney(entry.max_available_list_price);
    } else if (entry.max_any_list_price > 0) {
      sellingPrice = roundMoney(entry.max_any_list_price);
    }

    const displayName = formatBrandAndModel(entry.brand, entry.model_name);

    rows.push({
      model_id: entry.model_id,
      brand: entry.brand,
      model_name: entry.model_name,
      display_name: displayName === '---' ? entry.model_name || 'موديل غير محدد' : displayName,
      total_quantity: entry.total_quantity,
      available_quantity: entry.available_quantity,
      sold_quantity: entry.sold_quantity,
      selling_price: sellingPrice,
      total_revenue: roundMoney(entry.total_revenue),
    });
  }

  rows.sort(
    (a, b) =>
      a.brand.localeCompare(b.brand, 'ar') ||
      a.model_name.localeCompare(b.model_name, 'ar') ||
      a.display_name.localeCompare(b.display_name, 'ar')
  );

  const totals = rows.reduce(
    (acc, r) => ({
      total_quantity: acc.total_quantity + r.total_quantity,
      available_quantity: acc.available_quantity + r.available_quantity,
      sold_quantity: acc.sold_quantity + r.sold_quantity,
      total_revenue: roundMoney(acc.total_revenue + r.total_revenue),
    }),
    {
      total_quantity: 0,
      available_quantity: 0,
      sold_quantity: 0,
      total_revenue: 0,
    }
  );

  return {
    branch: selectedBranch,
    generated_at: new Date().toISOString(),
    rows,
    totals,
  };
}

/**
 * Estimates height of a single row in pixels so rows are never split across page boundaries.
 */
export function estimateModelReportRowHeight(
  row: ModelReportRow,
  columns: ModelReportColumnDef[]
): number {
  const modelCol = columns.find(c => c.key === 'model');
  const usableTableWidth = MODEL_REPORT_PAGE_WIDTH - MODEL_REPORT_PAGE_PADDING_X * 2;
  const modelColPx = ((modelCol?.widthPercent || 26) / 100) * usableTableWidth;
  const charsPerLine = Math.max(20, Math.floor((modelColPx - 16) / 7.8));
  const textLen = (row.display_name || '').trim().length;
  const estimatedLines = Math.max(1, Math.ceil(textLen / charsPerLine));
  return MODEL_REPORT_BASE_ROW_HEIGHT + Math.max(0, estimatedLines - 1) * 17;
}

/**
 * Splits report rows cleanly into whole-row pages using actual measured DOM row heights
 * when available (with deterministic estimation fallback for headless/Node environments).
 */
export function paginateModelReportRows(
  rows: ModelReportRow[],
  columns: ModelReportColumnDef[],
  maxBodyHeight: number = MODEL_REPORT_MAX_BODY_HEIGHT,
  measuredRowHeights?: Record<string, number>,
  summaryRowHeight: number = MODEL_REPORT_SUMMARY_ROW_HEIGHT
): ModelReportRow[][] {
  if (!rows || rows.length === 0) {
    return [];
  }

  const pages: ModelReportRow[][] = [];
  let currentPage: ModelReportRow[] = [];
  let currentHeight = 0;

  for (const row of rows) {
    const measured = measuredRowHeights?.[row.model_id];
    const rowHeight =
      typeof measured === 'number' && Number.isFinite(measured) && measured > 0
        ? measured
        : estimateModelReportRowHeight(row, columns);

    if (currentPage.length > 0 && currentHeight + rowHeight > maxBodyHeight) {
      pages.push(currentPage);
      currentPage = [row];
      currentHeight = rowHeight;
    } else {
      currentPage.push(row);
      currentHeight += rowHeight;
    }
  }

  if (currentPage.length > 0) {
    // Ensure the final summary row fits on the last page without clipping
    if (summaryRowHeight > 0 && currentHeight + summaryRowHeight > maxBodyHeight && currentPage.length > 1) {
      const lastRow = currentPage.pop()!;
      pages.push(currentPage);
      pages.push([lastRow]);
    } else {
      pages.push(currentPage);
    }
  }

  return pages;
}

/**
 * Formats Windows-safe Arabic filename containing date, branch, and optional page index.
 */
export function formatModelReportFilename(
  branch: string,
  ext: 'png' | 'pdf',
  pageNumber?: number,
  totalPages?: number
): string {
  const branchLabel = branch && branch !== 'ALL' ? branch : 'الكل';
  const baseWithDate = formatArabicExportFilename(`تقرير_اعداد_الموديلات_${branchLabel}`, ext);

  if (pageNumber !== undefined && totalPages !== undefined && totalPages > 1) {
    const baseNoExt = baseWithDate.replace(/\.(png|pdf)$/i, '');
    return `${baseNoExt}_صفحة_${pageNumber}.${ext}`;
  }

  return baseWithDate;
}

export function formatCellDisplayValue(
  row: ModelReportRow,
  key: ModelReportColumnDef['key']
): string {
  switch (key) {
    case 'quantity':
      return new Intl.NumberFormat('en-US').format(row.total_quantity);
    case 'model':
      return row.display_name;
    case 'available':
      return new Intl.NumberFormat('en-US').format(row.available_quantity);
    case 'sold':
      return new Intl.NumberFormat('en-US').format(row.sold_quantity);
    case 'price':
      return formatCurrency(row.selling_price);
    case 'total':
      return formatCurrency(row.total_revenue);
    case 'notes':
      return '';
  }
}

export function formatSummaryCellValue(
  totals: ModelReportData['totals'],
  key: ModelReportColumnDef['key']
): string {
  switch (key) {
    case 'quantity':
      return new Intl.NumberFormat('en-US').format(totals.total_quantity);
    case 'model':
      return 'الإجمالي الكلي';
    case 'available':
      return new Intl.NumberFormat('en-US').format(totals.available_quantity);
    case 'sold':
      return new Intl.NumberFormat('en-US').format(totals.sold_quantity);
    case 'price':
      return '';
    case 'total':
      return formatCurrency(totals.total_revenue);
    case 'notes':
      return '';
  }
}

/**
 * Pure Canvas fallback renderer for Node.js / headless environments where DOM html-to-image is unavailable.
 * Produces an authentic monochrome A4 Landscape page matching the DOM preview.
 */
export function renderModelReportPageToCanvas(
  pageRows: ModelReportRow[],
  columns: ModelReportColumnDef[],
  canvasOverride?: any
): any {
  const width = MODEL_REPORT_PAGE_WIDTH;
  const height = MODEL_REPORT_PAGE_HEIGHT;
  let canvas = canvasOverride;

  if (!canvas && typeof document !== 'undefined' && document.createElement) {
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
  }

  if (!canvas) {
    // Minimal deterministic fallback binary PNG buffer wrapper for Node tests without node-canvas
    const minimalPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    return {
      toDataURL: () => `data:image/png;base64,${minimalPngBase64}`,
    };
  }

  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return canvas;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  const tableX = MODEL_REPORT_PAGE_PADDING_X;
  const tableW = width - MODEL_REPORT_PAGE_PADDING_X * 2;
  let y = MODEL_REPORT_PAGE_PADDING_Y;

  // Draw table header (white background, black text, thin clear borders)
  const headerH = MODEL_REPORT_HEADER_HEIGHT;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(tableX, y, tableW, headerH);
  ctx.strokeStyle = '#374151';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(tableX, y, tableW, headerH);

  // RTL layout: column 0 is rightmost
  let cursorRight = tableX + tableW;
  ctx.font = 'bold 14px "Cairo", "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = '#000000';
  ctx.textBaseline = 'middle';

  for (const col of columns) {
    const colW = (col.widthPercent / 100) * tableW;
    const colX = cursorRight - colW;
    ctx.strokeStyle = '#6b7280';
    ctx.lineWidth = 1;
    ctx.strokeRect(colX, y, colW, headerH);
    ctx.textAlign = 'center';
    ctx.fillText(col.header, colX + colW / 2, y + headerH / 2);
    cursorRight = colX;
  }

  y += headerH;

  // Draw data rows (alternating white and very light gray)
  ctx.font = '500 13px "Cairo", "Segoe UI", Arial, sans-serif';
  pageRows.forEach((row, idx) => {
    const rowH = estimateModelReportRowHeight(row, columns);
    const bgColor = idx % 2 === 0 ? '#ffffff' : '#f3f4f6';
    ctx.fillStyle = bgColor;
    ctx.fillRect(tableX, y, tableW, rowH);

    let rowCursorRight = tableX + tableW;
    for (const col of columns) {
      const colW = (col.widthPercent / 100) * tableW;
      const colX = rowCursorRight - colW;
      ctx.strokeStyle = '#6b7280';
      ctx.lineWidth = 1;
      ctx.strokeRect(colX, y, colW, rowH);

      const text = formatCellDisplayValue(row, col.key);
      if (col.key === 'notes') {
        // Draw subtle dotted writing guide across 92% of Notes cell width
        const guideMargin = colW * 0.04;
        const guideY = y + rowH * 0.65;
        ctx.save();
        ctx.strokeStyle = '#4b5563';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([2, 4]);
        ctx.beginPath();
        ctx.moveTo(colX + guideMargin, guideY);
        ctx.lineTo(colX + colW - guideMargin, guideY);
        ctx.stroke();
        ctx.restore();
      } else if (text) {
        ctx.fillStyle = '#111827';
        if (col.align === 'right') {
          ctx.textAlign = 'right';
          ctx.fillText(text, colX + colW - 8, y + rowH / 2);
        } else if (col.align === 'left') {
          ctx.textAlign = 'left';
          ctx.fillText(text, colX + 8, y + rowH / 2);
        } else {
          ctx.textAlign = 'center';
          ctx.fillText(text, colX + colW / 2, y + rowH / 2);
        }
      }
      rowCursorRight = colX;
    }

    y += rowH;
  });

  return canvas;
}

async function capturePageDataUrl(
  pageIndex: number,
  pageRows: ModelReportRow[],
  columns: ModelReportColumnDef[]
): Promise<string> {
  const isNodeEnv =
    typeof process !== 'undefined' &&
    Boolean(process.versions?.node) &&
    !(globalThis as any).__FORCE_BROWSER_IMAGE_CAPTURE__;

  if (!isNodeEnv && typeof document !== 'undefined') {
    const el = document.getElementById(`mss-model-report-export-page-${pageIndex}`);
    if (el) {
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }
      const { toPng } = await import('html-to-image');
      return await toPng(el, {
        quality: 1.0,
        pixelRatio: 2,
        backgroundColor: '#ffffff',
        cacheBust: true,
      });
    }
  }

  const canvas = renderModelReportPageToCanvas(pageRows, columns);
  return canvas.toDataURL('image/png', 1.0);
}

export async function exportModelReportAsImages(params: {
  pages: ModelReportRow[][];
  columns: ModelReportColumnDef[];
  branch: string;
  onProgress?: (current: number, total: number) => void;
}): Promise<{ filenames: string[]; totalPages: number; folderPath?: string }> {
  const { pages, columns, branch, onProgress } = params;
  if (!pages || pages.length === 0) {
    throw new Error('لا توجد بيانات لتصديرها كصورة.');
  }

  if (exportStorageService.isDestinationConfigured()) {
    const locRes = await exportStorageService.ensureValidStorageLocation({ interactive: true });
    if (!locRes.valid || !locRes.path) {
      throw new Error(locRes.error || 'مجلد التصدير غير متاح أو غير محدد.');
    }
  }

  const totalPages = pages.length;
  const filenames: string[] = [];
  let folderPath: string | undefined;

  for (let p = 0; p < totalPages; p++) {
    onProgress?.(p + 1, totalPages);
    const dataUrl = await capturePageDataUrl(p, pages[p], columns);
    const filename = formatModelReportFilename(branch, 'png', p + 1, totalPages);

    const saveRes = await exportStorageService.saveExportedFile({
      exportType: 'mss_model_count_reports',
      filename,
      data: dataUrl,
      mimeType: 'image/png',
    });

    if (!saveRes.success) {
      throw new Error(saveRes.error || 'تعذر حفظ صورة تقرير الموديلات.');
    }

    filenames.push(saveRes.filename);
    if (!folderPath && saveRes.folderPath) {
      folderPath = saveRes.folderPath;
    }

    if (totalPages > 1 && p < totalPages - 1 && typeof window !== 'undefined') {
      await new Promise(res => setTimeout(res, 150));
    }
  }

  return { filenames, totalPages, folderPath };
}

export async function exportModelReportAsPdf(params: {
  pages: ModelReportRow[][];
  columns: ModelReportColumnDef[];
  branch: string;
  onProgress?: (current: number, total: number) => void;
}): Promise<{ filename: string; pageCount: number; buffer: Uint8Array; folderPath?: string }> {
  const { pages, columns, branch, onProgress } = params;
  if (!pages || pages.length === 0) {
    throw new Error('لا توجد بيانات لتصديرها كملف PDF.');
  }

  if (exportStorageService.isDestinationConfigured()) {
    const locRes = await exportStorageService.ensureValidStorageLocation({ interactive: true });
    if (!locRes.valid || !locRes.path) {
      throw new Error(locRes.error || 'مجلد التصدير غير متاح أو غير محدد.');
    }
  }

  const totalPages = pages.length;
  const pdf = new jsPDF({
    orientation: 'landscape',
    unit: 'px',
    format: [MODEL_REPORT_PAGE_WIDTH, MODEL_REPORT_PAGE_HEIGHT],
    hotfixes: ['px_scaling'],
  });

  for (let p = 0; p < totalPages; p++) {
    onProgress?.(p + 1, totalPages);
    const pageDataUrl = await capturePageDataUrl(p, pages[p], columns);

    if (p > 0) {
      pdf.addPage([MODEL_REPORT_PAGE_WIDTH, MODEL_REPORT_PAGE_HEIGHT], 'landscape');
    }

    pdf.addImage(
      pageDataUrl,
      'PNG',
      0,
      0,
      MODEL_REPORT_PAGE_WIDTH,
      MODEL_REPORT_PAGE_HEIGHT,
      undefined,
      'FAST'
    );
  }

  const rawBuffer = pdf.output('arraybuffer');
  const buffer = new Uint8Array(rawBuffer);
  const targetFilename = formatModelReportFilename(branch, 'pdf');

  const saveRes = await exportStorageService.saveExportedFile({
    exportType: 'mss_model_count_reports',
    filename: targetFilename,
    data: buffer,
    mimeType: 'application/pdf',
  });

  if (!saveRes.success) {
    throw new Error(saveRes.error || 'تعذر حفظ ملف PDF لتقرير الموديلات.');
  }

  return {
    filename: saveRes.filename,
    pageCount: totalPages,
    buffer,
    folderPath: saveRes.folderPath,
  };
}

function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildModelReportPrintHtml(params: {
  pages: ModelReportRow[][];
  columns: ModelReportColumnDef[];
  totals?: ModelReportData['totals'];
}): string {
  const { pages, columns, totals } = params;

  const colgroup = columns
    .map(c => `<col style="width: ${c.widthPercent}%;" />`)
    .join('');

  const thead = `
    <thead>
      <tr>
        ${columns
          .map(
            c =>
              `<th style="background:#ffffff;color:#000000;font-weight:700;font-size:12.5px;padding:7px 6px;border:1px solid #374151;border-bottom:2px solid #111827;text-align:center;vertical-align:middle;">${escapeHtml(c.header)}</th>`
          )
          .join('')}
      </tr>
    </thead>
  `;

  const pagesHtml = pages
    .map((pageRows, pageIdx) => {
      const tbodyRows = pageRows
        .map((row, rowIdx) => {
          const bg = rowIdx % 2 === 0 ? '#ffffff' : '#f3f4f6';
          const cells = columns
            .map(col => {
              const val = formatCellDisplayValue(row, col.key);
              const textAlign = col.align === 'right' ? 'right' : col.align === 'left' ? 'left' : 'center';
              const fontWeight = col.key === 'model' || col.key === 'total' ? '600' : '500';
              const extraDir = col.key === 'model' ? 'dir="auto"' : '';
              const cellInner =
                col.key === 'notes'
                  ? '<div style="width:92%;margin:0 auto;border-bottom:1.5px dotted #4b5563;height:14px;"></div>'
                  : escapeHtml(val);
              return `<td ${extraDir} style="background:${bg};color:#111827;font-size:12px;line-height:1.35;font-weight:${fontWeight};padding:5px 8px;border:1px solid #6b7280;text-align:${textAlign};vertical-align:middle;min-height:30px;white-space:normal;overflow-wrap:break-word;word-break:break-word;">${cellInner}</td>`;
            })
            .join('');
          return `<tr style="background:${bg};page-break-inside:avoid;break-inside:avoid;">${cells}</tr>`;
        })
        .join('');

      const isLast = pageIdx === pages.length - 1;
      const summaryRowHtml =
        isLast && totals
          ? `<tr style="background:#e5e7eb;page-break-inside:avoid;break-inside:avoid;">
              ${columns
                .map(col => {
                  const val = formatSummaryCellValue(totals, col.key);
                  const textAlign =
                    col.align === 'right' ? 'right' : col.align === 'left' ? 'left' : 'center';
                  return `<td style="background:#e5e7eb;color:#000000;font-size:12.5px;font-weight:700;padding:6px 8px;border:1px solid #374151;border-top:2px solid #111827;text-align:${textAlign};vertical-align:middle;">${escapeHtml(val)}</td>`;
                })
                .join('')}
            </tr>`
          : '';

      return `
        <div class="model-report-print-page" style="width:100%;background:#ffffff;page-break-after:${isLast ? 'auto' : 'always'};break-after:${isLast ? 'auto' : 'page'};">
          <table style="width:100%;table-layout:fixed;border-collapse:collapse;direction:rtl;background:#ffffff;">
            <colgroup>${colgroup}</colgroup>
            ${thead}
            <tbody>${tbodyRows}${summaryRowHtml}</tbody>
          </table>
        </div>
      `;
    })
    .join('');

  return `
    <style>
      @media print {
        @page {
          size: A4 landscape;
          margin: 8mm 10mm;
        }
        .model-report-print-page {
          width: 100% !important;
          max-width: 100% !important;
          margin: 0 !important;
          padding: 0 !important;
        }
        table {
          width: 100% !important;
          table-layout: fixed !important;
          border-collapse: collapse !important;
        }
        thead {
          display: table-header-group !important;
        }
        tr {
          page-break-inside: avoid !important;
          break-inside: avoid !important;
        }
      }
    </style>
    ${pagesHtml}
  `;
}

export async function printModelReport(params: {
  pages: ModelReportRow[][];
  columns: ModelReportColumnDef[];
  branch: string;
  totals?: ModelReportData['totals'];
}): Promise<void> {
  const { pages, columns, branch, totals } = params;
  if (!pages || pages.length === 0) {
    throw new Error('لا توجد بيانات للطباعة.');
  }

  const title = formatModelReportFilename(branch, 'pdf').replace(/\.pdf$/i, '');
  const html = buildModelReportPrintHtml({ pages, columns, totals });

  await documentPrintService.printHtml(html, {
    title,
    format: 'report',
    orientation: 'landscape',
    exportType: 'mss_model_count_reports',
  });
}

export function getModelReportDefaultOptions(): ModelReportOptions {
  return {
    branch: 'ALL',
    showQuantity: true,
    showPrice: true,
  };
}
