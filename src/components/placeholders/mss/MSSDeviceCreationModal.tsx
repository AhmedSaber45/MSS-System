import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Modal } from '@/components/common/Modal';
import { Button } from '@/components/common/Button';
import { Input } from '@/components/common/Input';
import { Select } from '@/components/common/Select';
import { Alert } from '@/components/common/Alert';
import { Badge } from '@/components/common/Badge';
import { Spinner } from '@/components/common/Spinner';
import { SearchableItemSelect } from '@/components/common/SearchableItemSelect';
import { MSSModelModal } from './MSSModelModal';
import { mssInventoryService } from '@/services/mssInventoryService';
import { mssCatalogService } from '@/services/mssCatalogService';
import { useNotification } from '@/context/NotificationContext';
import { getTodayLocalDateString } from '@/lib/dateValidation';
import { formatCurrency } from '@/lib/utils';
import {
  resolveModelCostPrice,
  getDefaultDeviceFormCost,
  resolveNewDevicePricingOnModelChange,
} from '@/lib/mssPricing';
import type { MSSDevice, MSSDeviceStatus, MSSStockLocation } from '@/types/mssInventory';
import type { MSSCatalogModel } from '@/types/mssCatalog';
import { useMSSLocations } from '@/hooks/useMSSLocations';
import { Plus, Laptop, Box } from 'lucide-react';

export interface MSSDeviceCreationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (device: MSSDevice) => void;
  initialMode?: 'INDIVIDUAL' | 'BULK';
  initialModelId?: string;
  locationOptions?: MSSStockLocation[];
  zIndexClassName?: string;
}

export const MSSDeviceCreationModal: React.FC<MSSDeviceCreationModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  initialMode = 'BULK',
  initialModelId,
  locationOptions,
  zIndexClassName,
}) => {
  const { locations: dynamicLocations } = useMSSLocations();
  const availableLocations = locationOptions && locationOptions.length > 0
    ? locationOptions
    : dynamicLocations;
  const { showNotification } = useNotification();
  const [catalogModels, setCatalogModels] = useState<MSSCatalogModel[]>([]);
  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const prevIsOpenRef = React.useRef(false);
  const isCostManuallyEditedRef = React.useRef(false);

  // Form State: Default to BULK mode
  const [stockRegistrationMode, setStockRegistrationMode] = useState<'INDIVIDUAL' | 'BULK'>(initialMode);
  const [formSerial, setFormSerial] = useState('');
  const [formQuantity, setFormQuantity] = useState<number | ''>(1);
  const [formModelId, setFormModelId] = useState('');
  const [formCost, setFormCost] = useState<number | ''>('');
  const [formListPrice, setFormListPrice] = useState<number | ''>('');
  const [formPurchaseDate, setFormPurchaseDate] = useState(getTodayLocalDateString());
  const [formCondition, setFormCondition] = useState('فرز أول ممتاز');
  const [formLocation, setFormLocation] = useState<MSSStockLocation>(availableLocations[0] || '');
  const [formStatus, setFormStatus] = useState<MSSDeviceStatus>('AVAILABLE');
  const [formNotes, setFormNotes] = useState('');
  const [formError, setFormError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Child Add Model Modal State (Stacked on top)
  const [isAddModelOpen, setIsAddModelOpen] = useState(false);

  // Fetch confirmed models list strictly from Supabase
  const loadCatalogModels = useCallback(async () => {
    setIsLoadingModels(true);
    setFormError('');
    try {
      const models = await mssCatalogService.getConfirmedModels();
      setCatalogModels(models);
      if (models.length === 0) {
        setFormError('لا توجد موديلات معتمدة في قاعدة البيانات السحابية حالياً. يرجى إضافة موديل للكتالوج أولاً.');
      }
      return models;
    } catch (err: any) {
      console.error('Failed to load confirmed catalog models from Supabase:', err);
      setCatalogModels([]);
      setFormError(err.message || 'تعذر التحقق من كتالوج الموديلات السحابي. يرجى التأكد من اتصال الإنترنت.');
      return [];
    } finally {
      setIsLoadingModels(false);
    }
  }, []);

  // Initialize form state ONLY when modal transitions from closed to open
  useEffect(() => {
    if (isOpen && !prevIsOpenRef.current) {
      isCostManuallyEditedRef.current = false;
      setStockRegistrationMode(initialMode);
      setFormSerial('');
      setFormQuantity(1);
      setFormCost('');
      setFormListPrice('');
      setFormPurchaseDate(getTodayLocalDateString());
      setFormCondition('فرز أول ممتاز');
      setFormLocation(availableLocations[0] || '');
      setFormStatus('AVAILABLE');
      setFormNotes('');
      setFormError('');

      loadCatalogModels().then(models => {
        if (initialModelId) {
          setFormModelId(initialModelId);
          const m = models.find(x => x.id === initialModelId);
          if (!isCostManuallyEditedRef.current) {
            setFormCost(getDefaultDeviceFormCost(m));
          }
        } else if (models.length > 0) {
          setFormModelId(models[0].id);
          if (!isCostManuallyEditedRef.current) {
            setFormCost(getDefaultDeviceFormCost(models[0]));
          }
        } else {
          setFormModelId('');
          if (!isCostManuallyEditedRef.current) {
            setFormCost('');
          }
        }
      });
    }
    prevIsOpenRef.current = isOpen;
  }, [isOpen, initialMode, initialModelId, locationOptions, loadCatalogModels]);

  // Memoized currently selected model
  const selectedModel = useMemo(() => {
    if (!formModelId) return null;
    return catalogModels.find(m => m.id === formModelId) || null;
  }, [formModelId, catalogModels]);

  // When model selection changes, populate Cost Price from model defaults (unless user customized cost).
  // Selling/offer price remains strictly independent and is never populated from model cost.
  const handleModelChange = (modelId: string) => {
    setFormModelId(modelId);
    const m = catalogModels.find(x => x.id === modelId);
    const resolved = resolveNewDevicePricingOnModelChange({
      selectedModel: m,
      currentCost: formCost,
      currentListPrice: formListPrice,
      isCostManuallyEdited: isCostManuallyEditedRef.current,
    });
    setFormCost(resolved.cost);
  };

  // Callback when a new model is created from the child modal
  const handleModelCreated = async (newModel: MSSCatalogModel) => {
    // 1. Close child modal only
    setIsAddModelOpen(false);

    // 2. Refresh models list immediately
    await loadCatalogModels();

    // 3. Automatically select the newly created model and populate Cost Price (never Offer/Selling price)
    setFormModelId(newModel.id);
    const resolved = resolveNewDevicePricingOnModelChange({
      selectedModel: newModel,
      currentCost: formCost,
      currentListPrice: formListPrice,
      isCostManuallyEdited: isCostManuallyEditedRef.current,
    });
    setFormCost(resolved.cost);

    // 4. Show success notification
    showNotification({
      type: 'success',
      title: 'تم اختيار الموديل الجديد تلقائياً',
      message: `تم تحديد الموديل (${newModel.brand} ${newModel.model_name}) لمتابعة تسجيل الجهاز`,
    });
  };

  // Submit Add Device / Bulk Stock
  const handleSaveAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (!formModelId || !catalogModels.some(m => m.id === formModelId)) {
      setFormError('يرجى اختيار موديل معتمد من الكتالوج السحابي أو إضافة موديل جديد أولاً');
      return;
    }
    const costNum = Number(formCost) || 0;
    const listPriceNum = Number(formListPrice) || 0;

    if (costNum < 0) {
      setFormError('سعر التكلفة لا يمكن أن يكون سالباً');
      return;
    }
    if (formListPrice === '') {
      setFormError('يرجى إدخال سعر العرض للوحدة');
      return;
    }
    if (listPriceNum < 0) {
      setFormError('سعر العرض لا يمكن أن يكون سالباً');
      return;
    }

    setIsSubmitting(true);
    setFormError('');
    try {
      let createdDevice: MSSDevice;

      if (stockRegistrationMode === 'BULK') {
        const qty = Math.floor(Number(formQuantity) || 0);
        if (qty <= 0) {
          setFormError('يرجى إدخال كمية صحيحة أكبر من صفر');
          setIsSubmitting(false);
          return;
        }

        createdDevice = await mssInventoryService.createBulkStock({
          model_id: formModelId,
          quantity: qty,
          purchase_cost: Number(formCost) || 0,
          list_price: Number(formListPrice) || 0,
          purchase_date: formPurchaseDate,
          physical_condition: formCondition.trim() || 'فرز أول ممتاز',
          stock_location: formLocation,
          notes: formNotes.trim() || undefined,
        });

        if (createdDevice._synced) {
          showNotification({
            type: 'success',
            title: 'تم تسجيل المخزون بنجاح',
            message: `تم إضافة (${qty}) وحدات غير مسلسلة في (${formLocation}) ومزامنتها مع السحابة.`,
          });
        } else {
          showNotification({
            type: 'info',
            title: 'تم حفظ المخزون محلياً (بانتظار المزامنة)',
            message: `تم حفظ (${qty}) وحدات غير مسلسلة في (${formLocation}) محلياً، وسيتم المزامنة تلقائياً عند استقرار الاتصال.`,
          });
        }
      } else {
        // Individual device (serial optional)
        createdDevice = await mssInventoryService.createDevice({
          serial_number: formSerial.trim() || null,
          model_id: formModelId,
          purchase_cost: Number(formCost) || 0,
          list_price: Number(formListPrice) || 0,
          purchase_date: formPurchaseDate,
          physical_condition: formCondition.trim() || 'فرز أول ممتاز',
          stock_location: formLocation,
          status: formStatus,
          notes: formNotes.trim() || undefined,
        });

        if (createdDevice._synced) {
          showNotification({
            type: 'success',
            title: 'تم تسجيل الجهاز بنجاح',
            message: formSerial.trim()
              ? `تم إضافة الجهاز بالسيريال (${formSerial.trim().toUpperCase()}) إلى مخزون ${formLocation} وحفظه في السحابة.`
              : `تم إضافة جهاز (بدون سيريال) إلى مخزون ${formLocation} وحفظه في السحابة.`,
          });
        } else {
          showNotification({
            type: 'info',
            title: 'تم حفظ الجهاز محلياً (بانتظار المزامنة)',
            message: formSerial.trim()
              ? `تم حفظ الجهاز بالسيريال (${formSerial.trim().toUpperCase()}) محلياً، وسيتم مزامنته تلقائياً مع السحابة عند توفر الاتصال.`
              : `تم حفظ الجهاز محلياً، وسيتم مزامنته تلقائياً مع السحابة عند توفر الاتصال.`,
          });
        }
      }

      onSuccess?.(createdDevice);
      onClose();
    } catch (err: any) {
      setFormError(err.message || 'فشلت عملية حفظ الجهاز في المخزون');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={() => !isSubmitting && onClose()}
        title={stockRegistrationMode === 'BULK' ? 'إضافة مخزون مجمع بدون سيريال' : 'تسجيل جهاز جديد في المخزون'}
        subtitle={
          stockRegistrationMode === 'BULK'
            ? 'تسجيل دفعة أجهزة بالكمية والموديل مباشرة بدون سيريالات'
            : 'تسجيل جهاز فردي مع إمكانية إدخال السيريال أو تركه فارغاً'
        }
        size="lg"
        zIndexClassName={zIndexClassName}
        footer={
          <div className="flex items-center justify-between w-full">
            <Button
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={isSubmitting}
            >
              إلغاء
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleSaveAdd}
              disabled={isSubmitting}
              leftIcon={isSubmitting ? <Spinner size="sm" /> : <Plus className="w-4 h-4" />}
            >
              {isSubmitting
                ? 'جاري الحفظ...'
                : stockRegistrationMode === 'BULK'
                  ? `تسجيل الدفعة (${formQuantity} أجهزة)`
                  : 'تسجيل الجهاز'}
            </Button>
          </div>
        }
      >
        <form onSubmit={handleSaveAdd} className="space-y-4 text-xs">
          {formError && (
            <Alert type="danger" title="خطأ في البيانات" message={formError} />
          )}

          {/* Mode Switcher */}
          <div className="flex items-center gap-2 p-1.5 bg-slate-100 rounded-xl border border-slate-300">
            <button
              type="button"
              onClick={() => setStockRegistrationMode('INDIVIDUAL')}
              className={`flex-1 py-2 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${stockRegistrationMode === 'INDIVIDUAL'
                  ? 'bg-white text-slate-900 shadow-subtle border border-slate-300'
                  : 'text-slate-600 hover:text-slate-900'
                }`}
            >
              <Laptop className="w-4 h-4" />
              <span>جهاز فردي (سيريال اختياري)</span>
            </button>
            <button
              type="button"
              onClick={() => setStockRegistrationMode('BULK')}
              className={`flex-1 py-2 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${stockRegistrationMode === 'BULK'
                  ? 'bg-white text-slate-900 shadow-subtle border border-slate-300'
                  : 'text-slate-600 hover:text-slate-900'
                }`}
            >
              <Box className="w-4 h-4" />
              <span>كمية مجمعة بدون سيريال (بالعدد)</span>
            </button>
          </div>

          {/* Model Selection with Direct Add Model Button */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-bold text-slate-700">
                اختيار الموديل من الكتالوج <span className="text-rose-500">*</span>
              </label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsAddModelOpen(true)}
                leftIcon={<Plus className="w-3.5 h-3.5 text-blue-600" />}
                className="text-[11px] text-blue-600 border-blue-200 hover:bg-blue-50 py-0.5 px-2.5 h-6 font-bold"
              >
                إضافة موديل جديد
              </Button>
            </div>

            <SearchableItemSelect<MSSCatalogModel>
              items={catalogModels}
              selectedId={formModelId}
              onSelect={m => handleModelChange(m.id)}
              getKey={m => m.id}
              getSearchableText={m =>
                `${m.brand} ${m.model_name} ${(m as any).model_code || ''} ${m.category} ${m.processor || ''} ${m.gpu || ''}`
              }
              placeholder="ابحث بالماركة، اسم الموديل، كود الموديل أو المواصفات..."
              emptyMessage={isLoadingModels ? "جاري تحميل الموديلات..." : "لا توجد موديلات مطابقة في الكتالوج"}
              maxHeight="max-h-40"
              renderItem={m => (
                <div className="flex items-center justify-between gap-2">
                  <div className="truncate">
                    <span className="font-bold text-slate-900">{m.brand} {m.model_name}</span>
                    {(m as any).model_code && (
                      <span className="font-mono text-[10px] text-slate-500 ml-1.5 bg-slate-100 px-1 rounded border border-slate-200">
                        {(m as any).model_code}
                      </span>
                    )}
                    <p className="text-[10px] text-slate-500 truncate">
                      {[m.processor, m.gpu, m.ram, m.storage].filter(Boolean).join(' • ')}
                    </p>
                  </div>
                  <Badge variant="default" size="sm">{m.category}</Badge>
                </div>
              )}
            />
          </div>

          {/* Complete Model Specifications Display */}
          {selectedModel ? (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
              <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-slate-900 text-xs">{selectedModel.brand} {selectedModel.model_name}</span>
                  <Badge variant="default" size="sm">{selectedModel.category}</Badge>
                </div>
                <div className="text-left">
                  <span className="text-[10px] text-slate-500 block">سعر التكلفة الافتراضي</span>
                  <span className="font-mono font-bold text-slate-900 text-xs">
                    {(() => {
                      const costVal = resolveModelCostPrice(selectedModel);
                      return costVal !== null && costVal > 0
                        ? formatCurrency(costVal)
                        : <span className="text-slate-400 font-normal italic">غير محدد</span>;
                    })()}
                  </span>
                </div>
              </div>

              {/* Specifications Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <div className="bg-white p-2 rounded-lg border border-slate-200/80 shadow-2xs">
                  <span className="text-[10px] text-slate-500 block font-medium">المعالج (CPU)</span>
                  <span className="text-xs font-semibold text-slate-800 break-words">
                    {selectedModel.processor?.trim() || <span className="text-slate-400 font-normal italic">غير محدد</span>}
                  </span>
                </div>

                <div className="bg-white p-2 rounded-lg border border-slate-200/80 shadow-2xs">
                  <span className="text-[10px] text-slate-500 block font-medium">كارت الشاشة (GPU)</span>
                  <span className="text-xs font-semibold text-slate-800 break-words">
                    {selectedModel.gpu?.trim() || <span className="text-slate-400 font-normal italic">غير محدد</span>}
                  </span>
                </div>

                <div className="bg-white p-2 rounded-lg border border-slate-200/80 shadow-2xs">
                  <span className="text-[10px] text-slate-500 block font-medium">الذاكرة (RAM)</span>
                  <span className="text-xs font-semibold text-slate-800 break-words">
                    {selectedModel.ram?.trim() || <span className="text-slate-400 font-normal italic">غير محدد</span>}
                  </span>
                </div>

                <div className="bg-white p-2 rounded-lg border border-slate-200/80 shadow-2xs">
                  <span className="text-[10px] text-slate-500 block font-medium">التخزين (SSD/HDD)</span>
                  <span className="text-xs font-semibold text-slate-800 break-words">
                    {selectedModel.storage?.trim() || <span className="text-slate-400 font-normal italic">غير محدد</span>}
                  </span>
                </div>

                <div className="bg-white p-2 rounded-lg border border-slate-200/80 shadow-2xs">
                  <span className="text-[10px] text-slate-500 block font-medium">الشاشة والعرض</span>
                  <span className="text-xs font-semibold text-slate-800 break-words">
                    {selectedModel.screen_size?.trim() || <span className="text-slate-400 font-normal italic">غير محدد</span>}
                  </span>
                </div>

                <div className="bg-white p-2 rounded-lg border border-slate-200/80 shadow-2xs">
                  <span className="text-[10px] text-slate-500 block font-medium">الفئة</span>
                  <span className="text-xs font-semibold text-slate-800">
                    {selectedModel.category || <span className="text-slate-400 font-normal italic">غير محدد</span>}
                  </span>
                </div>
              </div>

              {/* Model Notes / Remarks */}
              <div className="bg-white p-2.5 rounded-lg border border-slate-200/80 shadow-2xs">
                <span className="text-[10px] text-slate-500 block font-medium mb-1">
                  ملاحظات ومواصفات إضافية للموديل
                </span>
                <p className="text-xs text-slate-700 whitespace-pre-wrap leading-relaxed">
                  {selectedModel.specifications?.trim() || (
                    <span className="text-slate-400 font-normal italic">لا توجد ملاحظات إضافية مسجلة لهذا الموديل</span>
                  )}
                </p>
              </div>
            </div>
          ) : (
            <div className="p-3 bg-slate-50 border border-dashed border-slate-300 rounded-xl text-center text-slate-500 text-xs">
              يرجى اختيار موديل من الكتالوج لعرض مواصفاته وسعر تكلفته تلقائياً
            </div>
          )}

          {/* Serial Number (Individual Mode) or Quantity (Bulk Mode) */}
          {stockRegistrationMode === 'INDIVIDUAL' ? (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                السيريال نمبر <span className="text-slate-400 font-normal">(اختياري)</span>
              </label>
              <Input
                placeholder="اكتب السيريال (مثال: PF1K892-LEN) أو اتركه فارغاً..."
                value={formSerial}
                onChange={e => setFormSerial(e.target.value.toUpperCase())}
                helperText="يمكنك حفظ الجهاز بدون سيريال الآن وتعيين السيريال لاحقاً"
              />
            </div>
          ) : (
            <div className="p-3 bg-amber-50/80 rounded-xl border border-amber-200 space-y-1.5">
              <label className="block text-xs font-bold text-amber-900 mb-1">
                الكمية الإجمالية للدفعة (عدد الأجهزة) <span className="text-rose-500">*</span>
              </label>
              <Input
                type="number"
                min="1"
                step="1"
                value={formQuantity}
                onChange={e => setFormQuantity(e.target.value === '' ? '' : Math.max(1, parseInt(e.target.value) || 1))}
                placeholder="1"
                required
              />
              <p className="text-[11px] text-amber-700 leading-relaxed">
                سيتم حفظ هذه الكمية في المخزون المتاح بدون سيريالات، ويمكن تحويل أي عدد منها إلى أجهزة مسلسلة لاحقاً بزر &quot;تعيين سيريال&quot;.
              </p>
            </div>
          )}

          {/* Stock Location */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              مكان التخزين / الفرع <span className="text-rose-500">*</span>
            </label>
            <Select
              value={formLocation}
              onChange={e => setFormLocation(e.target.value as MSSStockLocation)}
              options={availableLocations.map(loc => ({
                value: loc,
                label: loc,
              }))}
              required
            />
          </div>

          {/* Financials & Purchase Date */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                سعر التكلفة للوحدة (EGP) <span className="text-rose-500">*</span>
              </label>
              <Input
                type="number"
                min="0"
                step="50"
                value={formCost}
                placeholder="0.00"
                onChange={e => {
                  const val = e.target.value;
                  isCostManuallyEditedRef.current = val !== '';
                  setFormCost(val === '' ? '' : Number(val));
                }}
                required
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                سعر العرض للوحدة (EGP) <span className="text-rose-500">*</span>
              </label>
              <Input
                type="number"
                min="0"
                step="50"
                value={formListPrice}
                placeholder="0.00"
                onChange={e => setFormListPrice(e.target.value === '' ? '' : Number(e.target.value))}
                required
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                تاريخ الشراء / الاستلام
              </label>
              <Input
                type="date"
                max={getTodayLocalDateString()}
                value={formPurchaseDate}
                onChange={e => setFormPurchaseDate(e.target.value)}
              />
            </div>
          </div>

          {/* Condition and Status */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                الحالة الفنية
              </label>
              <Select
                value={formCondition}
                onChange={e => setFormCondition(e.target.value)}
                options={[
                  { value: 'فرز أول ممتاز', label: 'فرز أول ممتاز ' },
                  { value: 'فرز ثانٍ', label: 'فرز ثانٍ ' },
                  { value: 'يحتاج صيانة ', label: 'يحتاج صيانة / مراجعة' },
                ]}
              />
            </div>

            {stockRegistrationMode === 'INDIVIDUAL' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  حالة الجهاز في المخزون
                </label>
                <Select
                  value={formStatus}
                  onChange={e => setFormStatus(e.target.value as MSSDeviceStatus)}
                  options={[
                    { value: 'AVAILABLE', label: 'متاح للبيع' },
                    { value: 'RESERVED', label: 'محجوز' },
                    { value: 'MAINTENANCE', label: 'تحت الصيانة والفحص' },
                  ]}
                />
              </div>
            )}
          </div>

          {/* Notes */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              ملاحظات إضافية
            </label>
            <textarea
              className="w-full px-3 py-2 text-xs border border-slate-200/80 rounded-lg focus:outline-none focus:border-slate-400 transition-colors"
              rows={2}
              placeholder="مثال: صحة البطارية 96%، كيبورد مضيئة، شاحن أصلي..."
              value={formNotes}
              onChange={e => setFormNotes(e.target.value)}
            />
          </div>
        </form>
      </Modal>

      {/* Secondary Stacking Modal: Add New Model directly from Add Device */}
      <MSSModelModal
        isOpen={isAddModelOpen}
        onClose={() => setIsAddModelOpen(false)}
        onSuccess={handleModelCreated}
        zIndexClassName="z-[60]"
      />
    </>
  );
};
