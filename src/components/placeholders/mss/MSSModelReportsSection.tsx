import React, { useState, useMemo, useRef, useLayoutEffect } from 'react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/common/Card';
import { Button } from '@/components/common/Button';
import { formatCurrency } from '@/lib/utils';
import { Modal } from '@/components/common/Modal';
import { Spinner } from '@/components/common/Spinner';
import {
  Eye,
  Image as ImageIcon,
  FileDown,
  Printer,
  Store,
  Hash,
  DollarSign,
  FileSpreadsheet,
} from 'lucide-react';
import { useNotification } from '@/context/NotificationContext';
import {
  buildModelReportData,
  computeModelReportTotals,
  filterAndSelectModelReportRows,
  computeDeductionSummary,
  getModelReportColumns,
  getDefaultColumnSettings,
  loadModelReportPreferences,
  loadModelReportWholesaleDiscount,
  loadModelReportShowNotes,
  saveModelReportPreferences,
  paginateModelReportRows,
  formatCellDisplayValue,
  formatSummaryCellValue,
  exportModelReportAsImages,
  exportModelReportAsPdf,
  printModelReport,
  type ModelReportColumnSettingsMap,
  MODEL_REPORT_PAGE_WIDTH,
  MODEL_REPORT_PAGE_HEIGHT,
  MODEL_REPORT_PAGE_PADDING_X,
  MODEL_REPORT_PAGE_PADDING_Y,
  MODEL_REPORT_MAX_BODY_HEIGHT,
} from '@/services/mssModelReportService';
import type { MSSCatalogModel } from '@/types/mssCatalog';
import type { MSSDevice } from '@/types/mssInventory';
import type { MSSInvoice } from '@/types/mssCommerce';
import type { SystemStore } from '@/types/mssOperational';
import type {
  ModelReportColumnDef,
  ModelReportColumnDataMode,
  ModelReportConfigurableColumnKey,
  ModelReportData,
  ModelReportRow,
} from '@/types/mssReports';

export interface MSSModelReportsSectionProps {
  models: MSSCatalogModel[];
  devices: MSSDevice[];
  invoices: MSSInvoice[];
  locations: string[];
  stores: SystemStore[];
  isLoading?: boolean;
}

interface PrintablePageSheetProps {
  id?: string;
  rows: ModelReportRow[];
  columns: ModelReportColumnDef[];
  columnSettings?: Partial<ModelReportColumnSettingsMap>;
  wholesaleDiscount?: number;
  totals?: ModelReportData['totals'];
  showSummaryRow?: boolean;
  fixedDimensions?: boolean;
  deductionSummary?: {
    grandTotalBefore: number;
    additionalDeduction: number;
    grandTotalAfter: number;
  };
  excludedModelIds?: Set<string>;
}

/**
 * Pure monochrome printable A4 Landscape sheet.
 * Starts directly with the table header (zero banner, zero logo, zero colors).
 */
const ModelReportPrintableSheet: React.FC<PrintablePageSheetProps> = ({
  id,
  rows,
  columns,
  columnSettings,
  wholesaleDiscount = 0,
  totals,
  showSummaryRow = false,
  fixedDimensions = false,
  deductionSummary,
  excludedModelIds,
}) => {
  return (
    <div
      id={id}
      dir="rtl"
      style={{
        width: fixedDimensions ? `${MODEL_REPORT_PAGE_WIDTH}px` : '100%',
        minHeight: fixedDimensions ? `${MODEL_REPORT_PAGE_HEIGHT}px` : undefined,
        height: fixedDimensions ? `${MODEL_REPORT_PAGE_HEIGHT}px` : undefined,
        padding: `${MODEL_REPORT_PAGE_PADDING_Y}px ${MODEL_REPORT_PAGE_PADDING_X}px`,
        backgroundColor: '#ffffff',
        color: '#000000',
        boxSizing: 'border-box',
        fontFamily: '"Cairo", "Segoe UI", Tahoma, Arial, sans-serif',
      }}
    >
      <table
        style={{
          width: '100%',
          tableLayout: 'fixed',
          borderCollapse: 'collapse',
          backgroundColor: '#ffffff',
          direction: 'rtl',
        }}
      >
        <colgroup>
          {columns.map(col => (
            <col key={col.key} style={{ width: `${col.widthPercent}%` }} />
          ))}
        </colgroup>
        <thead>
          <tr style={{ backgroundColor: '#ffffff' }}>
            {columns.map(col => (
              <th
                key={col.key}
                style={{
                  backgroundColor: '#ffffff',
                  color: '#000000',
                  fontWeight: 700,
                  fontSize: '12.5px',
                  padding: '7px 6px',
                  border: '1px solid #374151',
                  borderBottom: '2px solid #111827',
                  textAlign: 'center',
                  verticalAlign: 'middle',
                  whiteSpace: 'nowrap',
                }}
              >
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIdx) => {
            const bgColor = rowIdx % 2 === 0 ? '#ffffff' : '#f3f4f6';
            return (
              <tr
                key={row.model_id}
                data-model-id={row.model_id}
                style={{
                  backgroundColor: bgColor,
                  opacity: excludedModelIds?.has(row.model_id) ? 0.4 : 1,
                  pageBreakInside: 'avoid',
                  breakInside: 'avoid',
                }}
              >
                {columns.map(col => {
                  const text = formatCellDisplayValue(row, col.key, columnSettings, wholesaleDiscount);
                  const textAlign =
                    col.align === 'right' ? 'right' : col.align === 'left' ? 'left' : 'center';
                  const fontWeight = col.key === 'model' || col.key === 'total' ? 600 : 500;
                  return (
                    <td
                      key={col.key}
                      dir={col.key === 'model' ? 'auto' : undefined}
                      style={{
                        backgroundColor: bgColor,
                        color: '#111827',
                        fontSize: '12px',
                        lineHeight: 1.35,
                        fontWeight,
                        padding: '5px 8px',
                        border: '1px solid #6b7280',
                        textAlign,
                        verticalAlign: 'middle',
                        whiteSpace: col.key === 'model' ? 'nowrap' : 'normal',
                        overflowWrap: col.key === 'model' ? 'normal' : 'break-word',
                        wordBreak: col.key === 'model' ? 'normal' : 'break-word',
                        fontVariantNumeric:
                          col.key === 'quantity' ||
                            col.key === 'available' ||
                            col.key === 'sold' ||
                            col.key === 'price' ||
                            col.key === 'total'
                            ? 'tabular-nums'
                            : undefined,
                      }}
                    >
                      {col.key === 'notes' ? (
                        <div
                          style={{
                            width: '92%',
                            margin: '0 auto',
                            borderBottom: '1.5px dotted #4b5563',
                            height: '14px',
                          }}
                        />
                      ) : col.key === 'model' &&
                        row.display_spec_parts &&
                        row.display_spec_parts.length > 0 &&
                        row.base_display_name ? (
                        <span dir="ltr" style={{ unicodeBidi: 'isolate', display: 'inline-block', whiteSpace: 'nowrap' }}>
                          {row.base_display_name} (
                          {row.display_spec_parts.map((part, idx) => (
                            <React.Fragment key={idx}>
                              {idx > 0 && ', '}
                              {part.isDiff ? (
                                <bdi style={{ color: '#dc2626', fontWeight: 700 }}>
                                  {part.text}
                                </bdi>
                              ) : (
                                <bdi>{part.text}</bdi>
                              )}
                            </React.Fragment>
                          ))}
                          )
                        </span>
                      ) : fixedDimensions ? (
                        text
                      ) : (
                        <span
                          className={`inline-block transition-all duration-200 ease-out motion-reduce:transition-none ${text ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-0.5'
                            }`}
                        >
                          {text}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          {showSummaryRow && totals && (
            <tr
              style={{
                backgroundColor: '#e5e7eb',
                pageBreakInside: 'avoid',
                breakInside: 'avoid',
              }}
            >
              {columns.map(col => {
                const summaryVal = formatSummaryCellValue(totals, col.key, columnSettings);
                const textAlign =
                  col.align === 'right' ? 'right' : col.align === 'left' ? 'left' : 'center';
                return (
                  <td
                    key={col.key}
                    style={{
                      backgroundColor: '#e5e7eb',
                      color: '#000000',
                      fontSize: '12.5px',
                      fontWeight: 700,
                      padding: '6px 8px',
                      border: '1px solid #374151',
                      borderTop: '2px solid #111827',
                      textAlign,
                      verticalAlign: 'middle',
                      fontVariantNumeric:
                        col.key === 'quantity' ||
                          col.key === 'available' ||
                          col.key === 'sold' ||
                          col.key === 'total'
                          ? 'tabular-nums'
                          : undefined,
                    }}
                  >
                    {summaryVal}
                  </td>
                );
              })}
            </tr>
          )}
        </tbody>
      </table>
      {showSummaryRow && deductionSummary && (
        <div
          dir="rtl"
          style={{
            marginTop: '8px',
            padding: '6px 10px',
            border: '1px solid #374151',
            backgroundColor: '#f8fafc',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: '12px',
            fontWeight: 700,
            color: '#111827',
          }}
        >
          <span>الإجمالي قبل الخصم: {formatCurrency(deductionSummary.grandTotalBefore)}</span>
          <span>خصم من الإجمالي: {formatCurrency(deductionSummary.additionalDeduction)}</span>
          <span>الإجمالي بعد الخصم: {formatCurrency(deductionSummary.grandTotalAfter)}</span>
        </div>
      )}
    </div>
  );
};

interface PreviewWithRailProps extends PrintablePageSheetProps {
  excludedModelIds: Set<string>;
  onToggleModel: (modelId: string, checked: boolean) => void;
}

const ModelReportPreviewWithRail: React.FC<PreviewWithRailProps> = ({
  rows,
  excludedModelIds,
  onToggleModel,
  ...sheetProps
}) => {
  const sheetWrapperRef = useRef<HTMLDivElement>(null);
  const [rowPositions, setRowPositions] = useState<Array<{ id: string; top: number; height: number }>>([]);

  useLayoutEffect(() => {
    const wrapper = sheetWrapperRef.current;
    if (!wrapper) return;

    const measure = () => {
      const wrapperRect = wrapper.getBoundingClientRect();
      const trs = wrapper.querySelectorAll<HTMLTableRowElement>('tbody tr[data-model-id]');
      const next: Array<{ id: string; top: number; height: number }> = [];
      trs.forEach(tr => {
        const id = tr.dataset.modelId;
        if (!id) return;
        const rect = tr.getBoundingClientRect();
        next.push({
          id,
          top: rect.top - wrapperRect.top,
          height: rect.height,
        });
      });
      setRowPositions(next);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [rows, sheetProps.columns, sheetProps.columnSettings, sheetProps.wholesaleDiscount]);

  return (
    <div className="border border-slate-300 rounded-xl overflow-x-auto bg-white shadow-2xs">
      <div className="min-w-[856px] flex items-start" dir="rtl">
        <div
          className="print:hidden relative shrink-0 w-9 select-none bg-slate-50/70 border-l border-slate-200 self-stretch"
          aria-label="تحديد الموديلات المضمنة في التقرير"
        >
          {rowPositions.map(pos => {
            const isChecked = !excludedModelIds.has(pos.id);
            const row = rows.find(r => r.model_id === pos.id);
            return (
              <label
                key={pos.id}
                style={{ top: `${pos.top}px`, height: `${pos.height}px` }}
                className="absolute inset-x-0 flex items-center justify-center cursor-pointer hover:bg-slate-100/80 transition-colors"
                title={row ? `${isChecked ? 'استبعاد' : 'تضمين'} ${row.display_name}` : undefined}
              >
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={e => onToggleModel(pos.id, e.target.checked)}
                  aria-label={row ? `تضمين ${row.display_name}` : 'تضمين الموديل'}
                  className="w-3.5 h-3.5 rounded border-slate-300 text-slate-900 cursor-pointer"
                />
              </label>
            );
          })}
        </div>
        <div ref={sheetWrapperRef} className="flex-1 min-w-[820px]">
          <ModelReportPrintableSheet
            rows={rows}
            excludedModelIds={excludedModelIds}
            {...sheetProps}
          />
        </div>
      </div>
    </div>
  );
};

export const MSSModelReportsSection: React.FC<MSSModelReportsSectionProps> = ({
  models,
  devices,
  invoices,
  locations,
  stores,
  isLoading = false,
}) => {
  const { showNotification } = useNotification();

  // Filter controls state
  const [selectedBranch, setSelectedBranch] = useState<string>('ALL');
  const [columnSettings, setColumnSettings] = useState<ModelReportColumnSettingsMap>(() =>
    loadModelReportPreferences()
  );
  const [showNotes, setShowNotes] = useState<boolean>(() => loadModelReportShowNotes());
  const [wholesaleDiscount, setWholesaleDiscount] = useState<number>(() =>
    loadModelReportWholesaleDiscount()
  );
  const [discountInput, setDiscountInput] = useState<string>(() => {
    const saved = loadModelReportWholesaleDiscount();
    return saved > 0 ? String(saved) : '';
  });
  const [discountError, setDiscountError] = useState<string | null>(null);

  const toggleColumnVisibility = (key: ModelReportConfigurableColumnKey) => {
    setColumnSettings(prev => {
      const next = {
        ...prev,
        [key]: { ...prev[key], visible: !prev[key].visible },
      };
      saveModelReportPreferences(next, undefined, wholesaleDiscount);
      return next;
    });
  };

  const setColumnDataMode = (
    key: ModelReportConfigurableColumnKey,
    dataMode: ModelReportColumnDataMode
  ) => {
    setColumnSettings(prev => {
      const next = {
        ...prev,
        [key]: { ...prev[key], dataMode },
      };
      saveModelReportPreferences(next, undefined, wholesaleDiscount);
      return next;
    });
  };

  const handleDiscountInputChange = (raw: string) => {
    setDiscountInput(raw);
    const trimmed = raw.trim();
    if (trimmed === '') {
      setDiscountError(null);
      setWholesaleDiscount(0);
      saveModelReportPreferences(columnSettings, undefined, 0);
      return;
    }
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 0) {
      setDiscountError('يرجى إدخال قيمة خصم صحيحة غير سالبة.');
      return;
    }
    setDiscountError(null);
    setWholesaleDiscount(num);
    saveModelReportPreferences(columnSettings, undefined, num);
  };

  const [availableOnly, setAvailableOnly] = useState<boolean>(false);
  const [excludedModelIds, setExcludedModelIds] = useState<Set<string>>(() => new Set());
  const [additionalDeductionInput, setAdditionalDeductionInput] = useState<string>('0');

  // Preview modal & export states
  const [isPreviewModalOpen, setIsPreviewModalOpen] = useState<boolean>(false);
  const [isExportingImages, setIsExportingImages] = useState<boolean>(false);
  const [isExportingPdf, setIsExportingPdf] = useState<boolean>(false);
  const [isPrinting, setIsPrinting] = useState<boolean>(false);
  const [exportProgress, setExportProgress] = useState<{
    type: 'png' | 'pdf';
    current: number;
    total: number;
  } | null>(null);

  // Build read-only aggregated report data
  const reportData = useMemo(() => {
    return buildModelReportData({
      models,
      devices,
      invoices,
      stores,
      branch: selectedBranch,
    });
  }, [models, devices, invoices, stores, selectedBranch]);

  const toggleNotesVisibility = () => {
    setShowNotes(prev => {
      const next = !prev;
      saveModelReportPreferences(columnSettings, undefined, wholesaleDiscount, next);
      return next;
    });
  };

  const activeColumns = useMemo(() => {
    return getModelReportColumns({ columns: columnSettings, showNotes });
  }, [columnSettings, showNotes]);

  // Measure actual rendered row heights in an offscreen table with identical A4 width & styles
  const measureBodyRef = useRef<HTMLTableSectionElement | null>(null);
  const [measuredHeights, setMeasuredHeights] = useState<Record<string, number>>({});

  useLayoutEffect(() => {
    const tbody = measureBodyRef.current;
    if (!tbody || reportData.rows.length === 0) {
      setMeasuredHeights({});
      return;
    }
    const nextHeights: Record<string, number> = {};
    const rowEls = tbody.querySelectorAll<HTMLTableRowElement>('tr[data-model-id]');
    rowEls.forEach(tr => {
      const id = tr.getAttribute('data-model-id');
      if (id) {
        const h = tr.getBoundingClientRect().height;
        if (h > 0) nextHeights[id] = h;
      }
    });
    setMeasuredHeights(nextHeights);
  }, [reportData.rows, activeColumns]);

  const filteredReportRows = useMemo(
    () =>
      filterAndSelectModelReportRows(reportData.rows, {
        availableOnly,
        excludedIds: excludedModelIds,
      }),
    [reportData.rows, availableOnly, excludedModelIds]
  );

  const effectiveTotals = useMemo(
    () => computeModelReportTotals(filteredReportRows, wholesaleDiscount),
    [filteredReportRows, wholesaleDiscount]
  );

  const deductionSummary = useMemo(
    () =>
      computeDeductionSummary(
        effectiveTotals.total_revenue,
        additionalDeductionInput.trim() === '' ? 0 : Number(additionalDeductionInput)
      ),
    [effectiveTotals.total_revenue, additionalDeductionInput]
  );

  const availableRows = useMemo(
    () => reportData.rows.filter(r => !availableOnly || r.available_quantity > 0),
    [reportData.rows, availableOnly]
  );

  const previewPages = useMemo(
    () =>
      paginateModelReportRows(
        availableRows,
        activeColumns,
        MODEL_REPORT_MAX_BODY_HEIGHT,
        measuredHeights
      ),
    [availableRows, activeColumns, measuredHeights]
  );

  const pages = useMemo(() => {
    return paginateModelReportRows(
      filteredReportRows,
      activeColumns,
      MODEL_REPORT_MAX_BODY_HEIGHT,
      measuredHeights
    );
  }, [filteredReportRows, activeColumns, measuredHeights]);

  const hasRows = filteredReportRows.length > 0;
  const isBusy = isExportingImages || isExportingPdf || isPrinting;

  const handleExportImages = async () => {
    if (!hasRows || isBusy) return;
    setIsExportingImages(true);
    setExportProgress({ type: 'png', current: 1, total: pages.length });
    try {
      await new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );
      const res = await exportModelReportAsImages({
        pages,
        columns: activeColumns,
        branch: selectedBranch,
        columnSettings,
        wholesaleDiscount,
        onProgress: (curr, total) => setExportProgress({ type: 'png', current: curr, total }),
      });
      showNotification({
        type: 'success',
        title: 'تم حفظ الصور بنجاح',
        message:
          res.totalPages > 1
            ? `تم حفظ ${res.totalPages} صفحات بصيغة PNG داخل مجلد تقرير اعداد الموديلات.`
            : `تم حفظ الصورة (${res.filenames[0]}) بنجاح.`,
      });
    } catch (err: any) {
      showNotification({
        type: 'error',
        title: 'فشل حفظ التقرير كصورة',
        message: err?.message || 'تعذر حفظ تقرير الموديلات كصورة.',
      });
    } finally {
      setIsExportingImages(false);
      setExportProgress(null);
    }
  };

  const handleExportPdf = async () => {
    if (!hasRows || isBusy) return;
    setIsExportingPdf(true);
    setExportProgress({ type: 'pdf', current: 1, total: pages.length });
    try {
      await new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );
      const res = await exportModelReportAsPdf({
        pages,
        columns: activeColumns,
        branch: selectedBranch,
        columnSettings,
        wholesaleDiscount,
        onProgress: (curr, total) => setExportProgress({ type: 'pdf', current: curr, total }),
      });
      showNotification({
        type: 'success',
        title: 'تم حفظ ملف PDF بنجاح',
        message: `تم إنشاء وحفظ ملف (${res.filename}) بعدد ${res.pageCount} ${res.pageCount === 1 ? 'صفحة' : 'صفحات'
          }.`,
      });
    } catch (err: any) {
      showNotification({
        type: 'error',
        title: 'فشل حفظ ملف PDF',
        message: err?.message || 'تعذر إنشاء أو حفظ ملف PDF.',
      });
    } finally {
      setIsExportingPdf(false);
      setExportProgress(null);
    }
  };

  const handlePrint = async () => {
    if (!hasRows || isBusy) return;
    setIsPrinting(true);
    try {
      await printModelReport({
        pages,
        columns: activeColumns,
        branch: selectedBranch,
        totals: effectiveTotals,
        columnSettings,
        wholesaleDiscount,
      });
    } catch (err: any) {
      showNotification({
        type: 'error',
        title: 'فشل طباعة التقرير',
        message: err?.message || 'تعذر بدء طباعة التقرير.',
      });
    } finally {
      setIsPrinting(false);
    }
  };

  return (
    <div className="space-y-6" dir="rtl">
      {/* Controls & Action Bar Card */}
      <Card className="bg-white border-slate-300 shadow-2xs">
        <CardHeader className="py-3.5 px-5 bg-slate-50 border-b border-slate-200">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <FileSpreadsheet className="w-5 h-5 text-slate-800" />
              <CardTitle className="text-base font-bold text-slate-900">
                تقارير موديلات الاجهزة
              </CardTitle>
              <span className="text-xs font-mono bg-slate-200/70 text-slate-700 px-2 py-0.5 rounded-md font-bold">
                {filteredReportRows.length} موديل • {pages.length} {pages.length === 1 ? 'صفحة' : 'صفحات'}
              </span>
            </div>

            {/* Required 4 Actions */}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsPreviewModalOpen(true)}
                disabled={!hasRows || isLoading}
                leftIcon={<Eye className="w-4 h-4 text-slate-700" />}
                className="font-bold border-slate-300 text-slate-800 hover:bg-slate-100"
              >
                معاينة
              </Button>

              <Button
                variant="outline"
                size="sm"
                onClick={handleExportImages}
                disabled={!hasRows || isLoading || isBusy}
                isLoading={isExportingImages}
                leftIcon={<ImageIcon className="w-4 h-4 text-slate-700" />}
                className="font-bold border-slate-300 text-slate-800 hover:bg-slate-100"
              >
                حفظ كصورة
              </Button>

              <Button
                variant="outline"
                size="sm"
                onClick={handleExportPdf}
                disabled={!hasRows || isLoading || isBusy}
                isLoading={isExportingPdf}
                leftIcon={<FileDown className="w-4 h-4 text-slate-700" />}
                className="font-bold border-slate-300 text-slate-800 hover:bg-slate-100"
              >
                حفظ PDF
              </Button>

              <Button
                variant="primary"
                size="sm"
                onClick={handlePrint}
                disabled={!hasRows || isLoading || isBusy}
                isLoading={isPrinting}
                leftIcon={<Printer className="w-4 h-4" />}
                className="font-bold bg-slate-900 hover:bg-slate-800 text-white"
              >
                طباعة
              </Button>
            </div>
          </div>
        </CardHeader>

        {/* Available-Only Filter, Additional Deduction & Row Selection */}
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <label className="inline-flex items-center gap-2 text-sm font-bold text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={availableOnly}
                onChange={e => setAvailableOnly(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              <span>عرض المتاح فقط</span>
            </label>

            <div className="flex flex-wrap items-center gap-3">
              <label className="text-xs font-bold text-slate-700">خصم من الإجمالي:</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={additionalDeductionInput}
                onChange={e => setAdditionalDeductionInput(e.target.value)}
                className="w-32 px-2.5 py-1.5 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
                placeholder="0"
              />
              <div className="flex items-center gap-3 text-xs">
                <span className="text-slate-600">
                  الإجمالي قبل الخصم:{' '}
                  <strong className="font-mono text-slate-900">
                    {formatCurrency(deductionSummary.grandTotalBefore)}
                  </strong>
                </span>
                <span className="text-slate-300">|</span>
                <span className="text-slate-600">
                  الإجمالي بعد الخصم:{' '}
                  <strong className="font-mono text-emerald-800">
                    {formatCurrency(deductionSummary.grandTotalAfter)}
                  </strong>
                </span>
              </div>
            </div>
          </div>

          {!deductionSummary.isValid && deductionSummary.error && (
            <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-1.5">
              {deductionSummary.error}
            </div>
          )}
        </div>

        <CardContent className="p-5 space-y-4">
          {/* Filters Grid */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-4 bg-slate-50 rounded-xl border border-slate-200">
            {/* Branch Selector */}
            <div className="p-3 bg-white rounded-lg border border-slate-200 flex flex-col justify-between">
              <label
                htmlFor="model-report-branch-select"
                className="text-xs font-bold text-slate-900 flex items-center gap-1.5 mb-1.5"
              >
                <Store className="w-4 h-4 text-slate-700" />
                <span>الفرع:</span>
              </label>
              <select
                id="model-report-branch-select"
                value={selectedBranch}
                onChange={e => setSelectedBranch(e.target.value)}
                aria-label="تحديد الفرع لتقرير موديلات الاجهزة"
                className="w-full text-xs font-semibold px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 focus:ring-2 focus:ring-slate-500 cursor-pointer"
              >
                <option value="ALL">الكل</option>
                {locations.map(loc => (
                  <option key={loc} value={loc}>
                    {loc}
                  </option>
                ))}
              </select>
            </div>

            {/* Compact Independent Column Visibility & Data Controls */}
            <div className="md:col-span-2 bg-white rounded-lg border border-slate-200 p-3">
              <div className="text-xs font-bold text-slate-700 mb-2">
                إعدادات الأعمدة (الإظهار ومحتوى الخانات)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {(
                  [
                    { key: 'quantity', label: 'الكمية' },
                    { key: 'available', label: 'متاح' },
                    { key: 'sold', label: 'تم البيع' },
                    { key: 'cost_price', label: 'سعر التكلفة' },
                    { key: 'price', label: 'السعر القطاعي' },
                    { key: 'wholesale_price', label: 'سعر الجملة' },
                    { key: 'total', label: 'الإجمالي' },
                  ] as const
                ).map(col => {
                  const cfg = columnSettings[col.key];
                  return (
                    <div
                      key={col.key}
                      className="flex flex-col gap-2 px-2.5 py-1.5 rounded border border-slate-200 bg-slate-50/50"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={cfg.visible}
                            onChange={() => toggleColumnVisibility(col.key)}
                            className="w-3.5 h-3.5 text-slate-900 rounded border-slate-300 focus:ring-slate-500 cursor-pointer"
                          />
                          <span className="text-xs font-bold text-slate-900">{col.label}</span>
                        </label>
                        <select
                          value={cfg.dataMode}
                          disabled={!cfg.visible}
                          onChange={e =>
                            setColumnDataMode(col.key, e.target.value as ModelReportColumnDataMode)
                          }
                          className="text-[11px] font-semibold px-1.5 py-1 rounded border border-slate-300 bg-white text-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <option value="blank">فارغ</option>
                          <option value="data">عرض البيانات</option>
                        </select>
                      </div>
                      {col.key === 'wholesale_price' &&
                        cfg.visible &&
                        cfg.dataMode === 'data' && (
                          <div className="pt-1.5 border-t border-slate-200 transition-all duration-200 ease-out motion-reduce:transition-none">
                            <div className="flex items-center justify-between gap-2">
                              <label className="text-[11px] font-bold text-slate-700">
                                قيمة الخصم من سعر القطاعي (ج.م):
                              </label>
                              <input
                                type="number"
                                min="0"
                                step="any"
                                value={discountInput}
                                onChange={e => handleDiscountInputChange(e.target.value)}
                                placeholder="0"
                                className="w-24 text-xs font-semibold px-2 py-1 rounded border border-slate-300 bg-white text-slate-900 focus:ring-2 focus:ring-slate-500"
                              />
                            </div>
                            {discountError && (
                              <div className="mt-1 text-[11px] font-semibold text-red-600">
                                {discountError}
                              </div>
                            )}
                            {!discountError &&
                              reportData.rows.some(
                                r => r.selling_price > 0 && wholesaleDiscount > r.selling_price
                              ) && (
                                <div className="mt-1 text-[11px] font-semibold text-amber-700">
                                  تنبيه: قيمة الخصم أكبر من سعر القطاعي لبعض الموديلات.
                                </div>
                              )}
                          </div>
                        )}
                    </div>
                  );
                })}
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-slate-200 bg-slate-50/50">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={showNotes}
                      onChange={toggleNotesVisibility}
                      className="w-3.5 h-3.5 text-slate-900 rounded border-slate-300 focus:ring-slate-500 cursor-pointer"
                    />
                    <span className="text-xs font-bold text-slate-900">الملاحظات</span>
                  </label>
                  <span className="text-[11px] font-semibold text-slate-500">
                    {showNotes ? 'ظاهر' : 'مخفي'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {exportProgress && (
            <div className="p-3 bg-slate-100 border border-slate-300 rounded-lg text-xs font-bold text-slate-800 flex items-center gap-2">
              <Spinner size="sm" />
              <span>
                {exportProgress.type === 'png'
                  ? `جارٍ تجهيز وحفظ الصورة (${exportProgress.current} من ${exportProgress.total})...`
                  : `جارٍ تجهيز ملف PDF (${exportProgress.current} من ${exportProgress.total})...`}
              </span>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Live Printable Monochrome Paginated Preview */}
      {isLoading ? (
        <Card className="p-12 text-center bg-white border-slate-300">
          <Spinner size="lg" className="mx-auto mb-3" />
          <p className="text-sm font-semibold text-slate-600">
            جارٍ تحميل وتجميع بيانات تقارير الموديلات...
          </p>
        </Card>
      ) : !hasRows ? (
        <Card className="p-12 text-center bg-white border-slate-300">
          <FileSpreadsheet className="w-10 h-10 text-slate-400 mx-auto mb-2" />
          <p className="text-sm font-bold text-slate-800">
            لا توجد موديلات مسجلة لهذا الفرع حالياً
          </p>
          <p className="text-xs text-slate-500 mt-1">
            جرب اختيار &quot;الكل&quot; أو فرع آخر لعرض جدول الموديلات.
          </p>
        </Card>
      ) : (
        <div className="space-y-5">
          {previewPages.map((pageRows, pageIdx) => (
            <div key={pageIdx} className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-600 px-1">
                <span className="font-semibold">
                  معاينة الطباعة — صفحة {pageIdx + 1} من {previewPages.length}
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  {selectedBranch === 'ALL' ? 'الكل' : selectedBranch} ({pageRows.length} موديل)
                </span>
              </div>
              <ModelReportPreviewWithRail
                rows={pageRows}
                columns={activeColumns}
                columnSettings={columnSettings}
                wholesaleDiscount={wholesaleDiscount}
                totals={effectiveTotals}
                showSummaryRow={pageIdx === previewPages.length - 1}
                deductionSummary={deductionSummary}
                excludedModelIds={excludedModelIds}
                onToggleModel={(modelId, checked) => {
                  setExcludedModelIds(prev => {
                    const next = new Set(prev);
                    if (checked) {
                      next.delete(modelId);
                    } else {
                      next.add(modelId);
                    }
                    return next;
                  });
                }}
              />
            </div>
          ))}
        </div>
      )}

      {/* Full Print Preview Modal */}
      <Modal
        isOpen={isPreviewModalOpen}
        onClose={() => setIsPreviewModalOpen(false)}
        title={`معاينة تقرير موديلات الاجهزة — ${selectedBranch === 'ALL' ? 'الكل' : selectedBranch}`}
        subtitle={`إجمالي ${reportData.rows.length} موديل موزعة على ${pages.length} ${pages.length === 1 ? 'صفحة' : 'صفحات'
          } جاهزة للطباعة بالأبيض والأسود`}
        size="full"
        footer={
          <div className="flex flex-wrap items-center justify-between w-full gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setIsPreviewModalOpen(false)}
              className="border-slate-300 font-semibold"
            >
              إغلاق
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={handleExportImages}
                disabled={!hasRows || isBusy}
                isLoading={isExportingImages}
                leftIcon={<ImageIcon className="w-4 h-4" />}
                className="border-slate-300 font-bold"
              >
                حفظ كصورة
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleExportPdf}
                disabled={!hasRows || isBusy}
                isLoading={isExportingPdf}
                leftIcon={<FileDown className="w-4 h-4" />}
                className="border-slate-300 font-bold"
              >
                حفظ PDF
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={handlePrint}
                disabled={!hasRows || isBusy}
                isLoading={isPrinting}
                leftIcon={<Printer className="w-4 h-4" />}
                className="bg-slate-900 hover:bg-slate-800 text-white font-bold"
              >
                طباعة
              </Button>
            </div>
          </div>
        }
      >
        <div className="space-y-6 bg-slate-100 p-4 rounded-xl">
          {pages.map((pageRows, pageIdx) => (
            <div key={pageIdx} className="space-y-1.5">
              <div className="text-xs font-bold text-slate-600 px-1">
                صفحة {pageIdx + 1} من {pages.length}
              </div>
              <div className="bg-white border border-slate-300 shadow-sm overflow-x-auto">
                <div className="min-w-[900px]">
                  <ModelReportPrintableSheet
                    rows={pageRows}
                    columns={activeColumns}
                    columnSettings={columnSettings}
                    wholesaleDiscount={wholesaleDiscount}
                    totals={effectiveTotals}
                    showSummaryRow={pageIdx === pages.length - 1}
                    deductionSummary={deductionSummary}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      </Modal>

      {/* Hidden Offscreen Row-Height Measurement Table (exact A4 printable width) */}
      <div
        aria-hidden="true"
        style={{
          position: 'fixed',
          left: '-99999px',
          top: 0,
          pointerEvents: 'none',
          zIndex: -9999,
          width: `${MODEL_REPORT_PAGE_WIDTH - MODEL_REPORT_PAGE_PADDING_X * 2}px`,
          visibility: 'hidden',
        }}
      >
        <table
          dir="rtl"
          style={{
            width: '100%',
            tableLayout: 'fixed',
            borderCollapse: 'collapse',
            fontFamily: '"Cairo", "Segoe UI", Tahoma, Arial, sans-serif',
          }}
        >
          <colgroup>
            {activeColumns.map(col => (
              <col key={col.key} style={{ width: `${col.widthPercent}%` }} />
            ))}
          </colgroup>
          <tbody ref={measureBodyRef}>
            {reportData.rows.map(row => (
              <tr key={row.model_id} data-model-id={row.model_id}>
                {activeColumns.map(col => (
                  <td
                    key={col.key}
                    dir={col.key === 'model' ? 'auto' : undefined}
                    style={{
                      fontSize: '12px',
                      lineHeight: 1.35,
                      fontWeight: col.key === 'model' || col.key === 'total' ? 600 : 500,
                      padding: '5px 8px',
                      border: '1px solid #6b7280',
                      whiteSpace: 'normal',
                      overflowWrap: 'break-word',
                      wordBreak: 'break-word',
                    }}
                  >
                    {col.key === 'notes' ? (
                      <div style={{ width: '92%', margin: '0 auto', borderBottom: '1.5px dotted #4b5563', height: '14px' }} />
                    ) : (
                      formatCellDisplayValue(row, col.key, columnSettings, wholesaleDiscount)
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Hidden Full-Resolution Fixed A4 Landscape Export Pages */}
      <div
        aria-hidden="true"
        style={{
          position: 'fixed',
          left: '-99999px',
          top: 0,
          pointerEvents: 'none',
          zIndex: -9999,
          width: `${MODEL_REPORT_PAGE_WIDTH}px`,
        }}
      >
        {pages.map((pageRows, pageIdx) => (
          <ModelReportPrintableSheet
            key={pageIdx}
            id={`mss-model-report-export-page-${pageIdx}`}
            rows={pageRows}
            columns={activeColumns}
            columnSettings={columnSettings}
            wholesaleDiscount={wholesaleDiscount}
            totals={effectiveTotals}
            showSummaryRow={pageIdx === pages.length - 1}
            deductionSummary={deductionSummary}
            fixedDimensions
          />
        ))}
      </div>
    </div>
  );
};
