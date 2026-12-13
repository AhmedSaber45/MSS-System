import React, { useState } from 'react';
import { Modal } from '@/components/common/Modal';
import { Input } from '@/components/common/Input';
import { Button } from '@/components/common/Button';
import { accessoriesServicesService } from '@/services/accessoriesServicesService.ts';
import type { AccessoriesServiceItem } from '@/types/service.ts';
import { formatCurrency } from '@/lib/utils';
import { Plus, Edit3, Trash2, Check, X } from 'lucide-react';

interface ServicesManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  services: AccessoriesServiceItem[];
  onServicesChanged: () => Promise<void> | void;
}

export const ServicesManagementModal: React.FC<ServicesManagementModalProps> = ({
  isOpen,
  onClose,
  services,
  onServicesChanged,
}) => {
  const [newName, setNewName] = useState('');
  const [newPrice, setNewPrice] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const parsedPrice = parseFloat(newPrice);
    if (isNaN(parsedPrice) || parsedPrice < 0) {
      setError('يرجى إدخال سعر افتراضي صحيح غير سالب.');
      return;
    }
    setIsSaving(true);
    try {
      await accessoriesServicesService.createService({
        name: newName,
        default_price: parsedPrice,
      });
      setNewName('');
      setNewPrice('');
      await onServicesChanged();
    } catch (err: any) {
      setError(err?.message || 'تعذر إضافة الخدمة.');
    } finally {
      setIsSaving(false);
    }
  };

  const startEdit = (srv: AccessoriesServiceItem) => {
    setEditingId(srv.id);
    setEditName(srv.name);
    setEditPrice(String(srv.default_price));
    setError('');
  };

  const handleSaveEdit = async (id: string) => {
    setError('');
    const parsedPrice = parseFloat(editPrice);
    if (isNaN(parsedPrice) || parsedPrice < 0) {
      setError('يرجى إدخال سعر افتراضي صحيح غير سالب.');
      return;
    }
    setIsSaving(true);
    try {
      await accessoriesServicesService.updateService({
        id,
        name: editName,
        default_price: parsedPrice,
      });
      setEditingId(null);
      await onServicesChanged();
    } catch (err: any) {
      setError(err?.message || 'تعذر تعديل الخدمة.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setError('');
    setIsSaving(true);
    try {
      await accessoriesServicesService.deleteService(id);
      if (editingId === id) setEditingId(null);
      await onServicesChanged();
    } catch (err: any) {
      setError(err?.message || 'تعذر حذف الخدمة.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="إدارة الخدمات"
      subtitle="حفظ وتعديل الخدمات المتكررة وأسعارها الافتراضية"
      size="lg"
    >
      <div className="space-y-4" dir="rtl">
        {error && (
          <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs font-bold text-rose-800">
            {error}
          </div>
        )}

        <form onSubmit={handleAdd} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end p-3 bg-slate-50 rounded-lg border border-slate-200">
          <div className="sm:col-span-6">
            <label className="text-xs font-bold text-slate-600 mb-1 block">اسم الخدمة</label>
            <Input
              value={newName}
              onChange={e => setNewName(e.target.value)}
              placeholder="مثال: تصوير مستندات أو تأريج سلك نت"
            />
          </div>
          <div className="sm:col-span-3">
            <label className="text-xs font-bold text-slate-600 mb-1 block">السعر الافتراضي</label>
            <Input
              type="number"
              min="0"
              step="0.01"
              value={newPrice}
              onChange={e => setNewPrice(e.target.value)}
              placeholder="0"
              isMonospace
            />
          </div>
          <div className="sm:col-span-3">
            <Button
              type="submit"
              variant="primary"
              disabled={isSaving}
              className="w-full"
              leftIcon={<Plus className="w-4 h-4" />}
            >
              إضافة خدمة
            </Button>
          </div>
        </form>

        <div className="border border-slate-200 rounded-lg divide-y divide-slate-200 max-h-80 overflow-y-auto">
          {services.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">
              لا توجد خدمات محفوظة بعد. يمكنك إضافة خدمة جديدة من الأعلى.
            </div>
          ) : (
            services.map(srv => (
              <div key={srv.id} className="p-3 flex items-center justify-between gap-3 bg-white">
                {editingId === srv.id ? (
                  <div className="flex-1 grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                    <div className="sm:col-span-6">
                      <Input
                        value={editName}
                        onChange={e => setEditName(e.target.value)}
                        placeholder="اسم الخدمة"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        value={editPrice}
                        onChange={e => setEditPrice(e.target.value)}
                        isMonospace
                      />
                    </div>
                    <div className="sm:col-span-3 flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        onClick={() => handleSaveEdit(srv.id)}
                        disabled={isSaving}
                        leftIcon={<Check className="w-3.5 h-3.5" />}
                      >
                        حفظ
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setEditingId(null)}
                        leftIcon={<X className="w-3.5 h-3.5" />}
                      >
                        إلغاء
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 text-sm truncate">{srv.name}</p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums">
                        السعر الافتراضي: {formatCurrency(srv.default_price)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => startEdit(srv)}
                        leftIcon={<Edit3 className="w-3.5 h-3.5" />}
                      >
                        تعديل
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => handleDelete(srv.id)}
                        disabled={isSaving}
                        leftIcon={<Trash2 className="w-3.5 h-3.5 text-rose-600" />}
                      >
                        حذف
                      </Button>
                    </div>
                  </>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
};
