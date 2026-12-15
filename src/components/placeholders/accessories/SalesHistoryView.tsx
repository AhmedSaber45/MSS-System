import React, { useState, useEffect, useCallback } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { Card, CardContent } from '@/components/common/Card';
import { Table } from '@/components/common/Table';
import { Input } from '@/components/common/Input';
import { Button } from '@/components/common/Button';
import { Modal } from '@/components/common/Modal';
import { Spinner } from '@/components/common/Spinner';
import { PrintableInvoice } from '@/components/sales/PrintableInvoice.tsx';
import { salesService } from '@/services/salesService.ts';
import { useNotification } from '@/context/NotificationContext';
import { formatCurrency } from '@/lib/utils';
import {
  SalesDatePreset,
  getLocalTodayYYYYMMDD,
  getPresetDateRange,
  clampCustomDateRange,
} from '@/lib/salesDateFilters';
import type { AccessoriesSaleHistoryRecord, Invoice, InvoiceItem } from '@/types/sale.ts';
import { Receipt, Calendar, X, History } from 'lucide-react';

export const SalesHistoryView: React.FC = () => {
  const { showNotification } = useNotification();
  const [records, setRecords] = useState<AccessoriesSaleHistoryRecord[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const todayStr = getLocalTodayYYYYMMDD();
  const [datePreset, setDatePreset] = useState<SalesDatePreset>('today');
  const [startDate, setStartDate] = useState<string>(() => getPresetDateRange('today').startDate);
  const [endDate, setEndDate] = useState<string>(() => getPresetDateRange('today').endDate);

  // Invoice preview modal state
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [selectedItems, setSelectedItems] = useState<InvoiceItem[]>([]);
  const [isLoadingInvoice, setIsLoadingInvoice] = useState<boolean>(false);
  const [printFormat, setPrintFormat] = useState<'a4' | 'thermal'>('a4');

  const loadHistory = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await salesService.getSalesHistory({
        startDate: startDate || undefined,
        endDate: endDate || undefined,
      });
      setRecords(data);
    } catch (err: any) {
      showNotification({
        type: 'error',
        title: 'خطأ في تحميل سجل المبيعات',
        message: err?.message || 'تعذر تحميل سجل مبيعات الإكسسوارات',
      });
    } finally {
      setIsLoading(false);
    }
  }, [startDate, endDate, showNotification]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const handleSelectPreset = (preset: SalesDatePreset) => {
    setDatePreset(preset);
    if (preset === 'all') {
      setStartDate('');
      setEndDate('');
      return;
    }
    if (preset === 'custom') {
      return;
    }
    const range = getPresetDateRange(preset);
    setStartDate(range.startDate);
    setEndDate(range.endDate);
  };

  const handleClearFilters = () => {
    setDatePreset('all');
    setStartDate('');
    setEndDate('');
  };

  const handleOpenInvoice = async (invoiceId: string) => {
    setIsLoadingInvoice(true);
    try {
      const [allInvoices, items] = await Promise.all([
        salesService.getInvoices({}),
        salesService.getInvoiceItems(invoiceId),
      ]);
      const inv = allInvoices.find(i => i.id === invoiceId) || null;
      if (!inv) {
        showNotification({
          type: 'error',
          title: 'تعذر فتح الفاتورة',
          message: 'لم يتم العثور على الفاتورة المطلوبة',
        });
        return;
      }
      setSelectedInvoice(inv);
      setSelectedItems(items);
    } catch (err: any) {
      showNotification({
        type: 'error',
        title: 'خطأ في جلب الفاتورة',
        message: err?.message || 'تعذر تحميل تفاصيل الفاتورة',
      });
    } finally {
      setIsLoadingInvoice(false);
    }
  };

  const columns = [
    {
      key: 'product_name',
      header: 'الصنف',
      render: (rec: AccessoriesSaleHistoryRecord) => (
        <span className="font-bold text-slate-900 text-sm">{rec.product_name}</span>
      ),
    },
    {
      key: 'sale_date',
      header: 'تاريخ البيع',
      render: (rec: AccessoriesSaleHistoryRecord) => (
        <span className="font-mono text-slate-700 text-xs font-medium tabular-nums" dir="ltr">
          {rec.sale_date}
        </span>
      ),
    },
    {
      key: 'sale_time',
      header: 'وقت البيع',
      render: (rec: AccessoriesSaleHistoryRecord) => (
        <span className="font-mono text-slate-700 text-xs font-medium tabular-nums" dir="ltr">
          {rec.sale_time}
        </span>
      ),
    },
    {
      key: 'selling_price',
      header: 'سعر البيع',
      render: (rec: AccessoriesSaleHistoryRecord) => (
        <span className="font-mono font-bold text-slate-900 text-sm tabular-nums">
          {formatCurrency(rec.selling_price)}
        </span>
      ),
    },
    {
      key: 'cost_price',
      header: 'سعر التكلفة',
      render: (rec: AccessoriesSaleHistoryRecord) => (
        <span className="font-mono font-medium text-slate-600 text-sm tabular-nums">
          {formatCurrency(rec.cost_price)}
        </span>
      ),
    },
    {
      key: 'invoice_number',
      header: 'رقم الفاتورة',
      render: (rec: AccessoriesSaleHistoryRecord) => (
        <button
          type="button"
          onClick={() => handleOpenInvoice(rec.invoice_id)}
          className="font-mono text-sm font-bold text-slate-900 hover:text-blue-700 hover:underline flex items-center gap-1.5 tabular-nums cursor-pointer"
        >
          <Receipt className="w-3.5 h-3.5 text-slate-500" />
          <span>{rec.invoice_number}</span>
        </button>
      ),
    },
  ];

  const hasFilters = Boolean(startDate || endDate);

  return (
    <div className="space-y-6">
      <PageHeader
        title="سجل مبيعات الإكسسوارات"
        subtitle="تفاصيل كل قطعة مباعة مع التاريخ والوقت وسعر البيع والتكلفة"
      />

      <Card>
        <CardContent className="p-4 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'today', label: 'اليوم' },
                { id: 'yesterday', label: 'أمس' },
                { id: 'this_week', label: 'هذا الأسبوع' },
                { id: 'this_month', label: 'هذا الشهر' },
                { id: 'custom', label: 'فترة مخصصة' },
              ] as const
            ).map(opt => (
              <Button
                key={opt.id}
                variant={datePreset === opt.id ? 'primary' : 'outline'}
                size="sm"
                onClick={() => handleSelectPreset(opt.id)}
              >
                {opt.label}
              </Button>
            ))}
          </div>

          <div className="flex flex-wrap items-end gap-4">
            <div className="w-48">
              <label className="text-xs font-bold text-slate-600 mb-1.5 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5" />
                <span>من تاريخ</span>
              </label>
              <Input
                type="date"
                value={startDate}
                max={endDate || todayStr}
                onChange={e => {
                  setDatePreset('custom');
                  const clamped = clampCustomDateRange(e.target.value, endDate, todayStr);
                  setStartDate(clamped.startDate);
                  setEndDate(clamped.endDate);
                }}
              />
            </div>

            <div className="w-48">
              <label className="text-xs font-bold text-slate-600 mb-1.5 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5" />
                <span>إلى تاريخ</span>
              </label>
              <Input
                type="date"
                value={endDate}
                max={todayStr}
                onChange={e => {
                  setDatePreset('custom');
                  const clamped = clampCustomDateRange(startDate, e.target.value, todayStr);
                  setStartDate(clamped.startDate);
                  setEndDate(clamped.endDate);
                }}
              />
            </div>

            {hasFilters && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleClearFilters}
                leftIcon={<X className="w-4 h-4" />}
              >
                مسح الفلتر
              </Button>
            )}

            <div className="mr-auto text-xs font-bold text-slate-600">
              إجمالي القطع المعروضة: <span className="font-mono text-slate-900">{records.length}</span>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-12 flex flex-col items-center justify-center">
              <Spinner size="md" />
              <p className="text-sm font-medium text-slate-600 mt-2.5">
                جارٍ تحميل سجل المبيعات...
              </p>
            </div>
          ) : records.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-sm font-bold text-slate-700">
                لا توجد مبيعات مطابقة لنطاق التاريخ المحدد
              </p>
              {hasFilters && (
                <p className="text-xs text-slate-500 mt-1">
                  جرّب مسح الفلتر أو اختيار نطاق تاريخ مختلف
                </p>
              )}
            </div>
          ) : (
            <Table
              data={records}
              columns={columns}
              keyExtractor={(rec: AccessoriesSaleHistoryRecord) => rec.id}
            />
          )}
        </CardContent>
      </Card>

      {selectedInvoice && (
        <Modal
          isOpen={!!selectedInvoice}
          onClose={() => setSelectedInvoice(null)}
          title={`الفاتورة: ${selectedInvoice.invoice_number}`}
          subtitle={`التاريخ: ${selectedInvoice.invoice_date} • العميل: ${selectedInvoice.customer_name || 'عميل نقدي'}`}
          size="xl"
        >
          {isLoadingInvoice ? (
            <div className="p-12 flex flex-col items-center justify-center">
              <Spinner size="md" />
              <p className="text-sm font-medium text-slate-600 mt-2.5">
                جارٍ جلب تفاصيل الفاتورة...
              </p>
            </div>
          ) : (
            <>
              {selectedInvoice.notes && selectedInvoice.notes.trim() && (
                <div className="mb-4 p-3 rounded-lg bg-slate-50 border border-slate-200 text-right" dir="rtl">
                  <p className="text-xs font-bold text-slate-600 mb-1">ملاحظات الفاتورة:</p>
                  <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                    {selectedInvoice.notes}
                  </p>
                </div>
              )}
              <PrintableInvoice
                invoice={selectedInvoice}
                items={selectedItems}
                format={printFormat}
                onFormatChange={setPrintFormat}
              />
            </>
          )}
        </Modal>
      )}
    </div>
  );
};
