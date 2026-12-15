import React, { useMemo, useRef, useState } from 'react';
import { toPng } from 'html-to-image';
import { jsPDF } from 'jspdf';
import { FileImage, FileText, Printer } from 'lucide-react';
import { Modal } from '@/components/common/Modal';
import { Button } from '@/components/common/Button';
import { useNotification } from '@/context/NotificationContext';
import type { Product } from '@/types/product';
import {
  getShortageFilterLabel,
  getShortageReportProducts,
  type ShortageReportFilter,
} from '@/lib/shortageReport';
import { formatEgyptDateTime } from '@/lib/invoiceDateTime';

interface ShortageReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
  activeFilter: ShortageReportFilter;
}

export const ShortageReportModal: React.FC<ShortageReportModalProps> = ({
  isOpen,
  onClose,
  products,
  activeFilter,
}) => {
  const { showNotification } = useNotification();
  const receiptRef = useRef<HTMLDivElement>(null);
  const [isExporting, setIsExporting] = useState<'image' | 'pdf' | null>(null);

  const reportItems = useMemo(
    () => getShortageReportProducts(products, activeFilter),
    [products, activeFilter]
  );

  const filterLabel = getShortageFilterLabel(activeFilter);
  const generatedAt = useMemo(() => formatEgyptDateTime(new Date().toISOString()), [isOpen, activeFilter]);

  const handleExportImage = async () => {
    if (!receiptRef.current || reportItems.length === 0) return;
    setIsExporting('image');
    try {
      const dataUrl = await toPng(receiptRef.current, {
        cacheBust: true,
        pixelRatio: 3,
        backgroundColor: '#ffffff',
      });
      const link = document.createElement('a');
      link.download = `shortage-report-${activeFilter}-${new Date().toISOString().slice(0, 10)}.png`;
      link.href = dataUrl;
      link.click();
      showNotification({
        type: 'success',
        title: 'تم حفظ الصورة',
        message: `تم تصدير قائمة نواقص المخزون (${filterLabel}) كصورة بنجاح.`,
      });
    } catch (err: any) {
      showNotification({
        type: 'error',
        title: 'فشل تصدير الصورة',
        message: err?.message || 'حدث خطأ أثناء إنشاء صورة التقرير.',
      });
    } finally {
      setIsExporting(null);
    }
  };

  const handleExportPdf = async () => {
    if (!receiptRef.current || reportItems.length === 0) return;
    setIsExporting('pdf');
    try {
      const el = receiptRef.current;
      const dataUrl = await toPng(el, {
        cacheBust: true,
        pixelRatio: 3,
        backgroundColor: '#ffffff',
      });

      // Compact 80mm thermal receipt width; height scales proportionally to content
      const pageWidthMm = 80;
      const rect = el.getBoundingClientRect();
      const aspectRatio = rect.height / Math.max(rect.width, 1);
      const pageHeightMm = Math.max(60, Math.ceil(pageWidthMm * aspectRatio) + 4);

      const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: [pageWidthMm, pageHeightMm],
      });

      pdf.addImage(dataUrl, 'PNG', 0, 2, pageWidthMm, pageWidthMm * aspectRatio);
      pdf.save(`shortage-report-${activeFilter}-${new Date().toISOString().slice(0, 10)}.pdf`);

      showNotification({
        type: 'success',
        title: 'تم حفظ ملف PDF',
        message: `تم تصدير قائمة نواقص المخزون (${filterLabel}) بصيغة PDF بنجاح.`,
      });
    } catch (err: any) {
      showNotification({
        type: 'error',
        title: 'فشل تصدير PDF',
        message: err?.message || 'حدث خطأ أثناء إنشاء ملف PDF.',
      });
    } finally {
      setIsExporting(null);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`تقرير نواقص المخزون — ${filterLabel}`}
      size="md"
    >
      <div className="space-y-4">
        {/* Filter summary & export actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-700">
          <div>
            <span className="font-bold text-slate-900">التصنيف المحدد: </span>
            <span>{filterLabel}</span>
            <span className="mx-2 text-slate-300">|</span>
            <span className="font-bold text-slate-900">عدد الأصناف: </span>
            <span className="font-mono font-bold">{reportItems.length}</span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={handleExportImage}
              disabled={reportItems.length === 0 || isExporting !== null}
            >
              <FileImage className="w-4 h-4 ml-1.5" />
              {isExporting === 'image' ? 'جاري الحفظ...' : 'حفظ كصورة'}
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={handleExportPdf}
              disabled={reportItems.length === 0 || isExporting !== null}
            >
              <FileText className="w-4 h-4 ml-1.5" />
              {isExporting === 'pdf' ? 'جاري الحفظ...' : 'حفظ PDF'}
            </Button>
          </div>
        </div>

        {/* Thermal Receipt Preview */}
        {reportItems.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500 border border-dashed border-slate-300 rounded-xl">
            لا توجد أصناف نواقص ضمن التصنيف المحدد حالياً.
          </div>
        ) : (
          <div className="flex justify-center bg-slate-100 p-4 rounded-xl border border-slate-200 max-h-[60vh] overflow-y-auto">
            <div
              ref={receiptRef}
              dir="rtl"
              className="w-[320px] bg-white text-black p-4 border border-slate-300 shadow-xs font-sans text-xs leading-relaxed"
            >
              {/* Receipt Header */}
              <div className="text-center border-b border-dashed border-black pb-2.5 mb-2.5">
                <div className="text-sm font-extrabold tracking-tight">قائمة نواقص المخزون</div>
                <div className="text-[11px] font-bold mt-0.5">الإكسسوارات</div>
                <div className="text-[11px] mt-1">التصنيف: {filterLabel}</div>
                <div className="text-[10px] text-neutral-700 mt-0.5 tabular-nums">
                  التاريخ: {generatedAt.date} — {generatedAt.time}
                </div>
              </div>

              {/* Items List */}
              <div className="divide-y divide-dashed divide-neutral-300">
                {reportItems.map((item, idx) => (
                  <div key={item.id} className="py-2 break-words">
                    <div className="font-bold text-[12px] text-black leading-snug">
                      {idx + 1}. {item.name}
                    </div>
                    <div className="flex items-center justify-between mt-1 text-[11px]">
                      <span className="font-bold text-black tabular-nums">
                        المتاح: {item.stock} قطعة
                      </span>
                      {item.code && (
                        <span className="font-mono text-[10px] text-neutral-600">
                          {item.code}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Receipt Footer */}
              <div className="border-t border-dashed border-black pt-2.5 mt-2.5 flex items-center justify-between font-bold text-xs">
                <span>إجمالي الأصناف:</span>
                <span className="font-mono tabular-nums">{reportItems.length}</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
