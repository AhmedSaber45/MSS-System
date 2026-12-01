import React from 'react';
import { Laptop, CheckCircle, Clock, ShoppingBag, Layers, MapPin } from 'lucide-react';
import type { InventoryStats, BranchInventoryStats } from '../types/inventory';
import { formatArabicNumber } from '../lib/utils';

interface StatsBannerProps {
  stats: InventoryStats;
  branchStats?: BranchInventoryStats | null;
}

export const StatsBanner: React.FC<StatsBannerProps> = ({ stats, branchStats }) => {
  if (branchStats) {
    return (
      <section aria-label={`إحصائيات فرع ${branchStats.branchName}`} className="my-3 sm:my-5 space-y-2">
        <div className="flex items-center justify-between flex-wrap gap-2 px-1">
          <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-bold text-slate-800">
            <MapPin className="w-4 h-4 text-teal-700 shrink-0" />
            <span>إحصائيات فرع:</span>
            <span className="text-teal-900 bg-teal-50 border border-teal-200 px-2 py-0.5 rounded-md">
              {branchStats.branchName}
            </span>
          </div>
          {branchStats.reservedDevices > 0 && (
            <span className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md font-medium">
              يشمل {formatArabicNumber(branchStats.reservedDevices)} جهاز محجوز ضمن الإجمالي
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-4">
          {/* Branch: Number of Models */}
          <div
            data-testid="branch-stat-models"
            className="bg-white border border-slate-300 rounded-xl p-2.5 sm:p-4 shadow-sm flex items-center justify-between min-w-0"
          >
            <div className="min-w-0">
              <p className="text-[10px] sm:text-xs text-slate-500 font-medium truncate">عدد الموديلات</p>
              <p className="text-base sm:text-2xl font-bold text-slate-900 mt-0.5 font-mono tabular-nums">
                {formatArabicNumber(branchStats.modelsCount)}
              </p>
            </div>
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700 shrink-0">
              <Laptop className="w-3.5 h-3.5 sm:w-4.5 sm:h-4.5" />
            </div>
          </div>

          {/* Branch: Total Devices */}
          <div
            data-testid="branch-stat-total"
            className="bg-white border border-slate-300 rounded-xl p-2.5 sm:p-4 shadow-sm flex items-center justify-between min-w-0"
          >
            <div className="min-w-0">
              <p className="text-[10px] sm:text-xs text-slate-500 font-medium truncate">إجمالي الأجهزة</p>
              <p className="text-base sm:text-2xl font-bold text-slate-900 mt-0.5 font-mono tabular-nums flex items-baseline gap-1">
                <span>{formatArabicNumber(branchStats.totalDevices)}</span>
                <span className="text-[10px] sm:text-xs font-normal text-slate-500">جهاز</span>
              </p>
            </div>
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-blue-700 shrink-0">
              <Layers className="w-3.5 h-3.5 sm:w-4.5 sm:h-4.5" />
            </div>
          </div>

          {/* Branch: Available Devices */}
          <div
            data-testid="branch-stat-available"
            className="bg-white border border-slate-300 rounded-xl p-2.5 sm:p-4 shadow-sm flex items-center justify-between min-w-0"
          >
            <div className="min-w-0">
              <p className="text-[10px] sm:text-xs text-slate-500 font-medium truncate">الأجهزة المتاحة</p>
              <p className="text-base sm:text-2xl font-bold text-emerald-700 mt-0.5 font-mono tabular-nums flex items-baseline gap-1">
                <span>{formatArabicNumber(branchStats.availableDevices)}</span>
                <span className="text-[10px] sm:text-xs font-normal text-slate-500">جهاز</span>
              </p>
            </div>
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0">
              <CheckCircle className="w-3.5 h-3.5 sm:w-4.5 sm:h-4.5" />
            </div>
          </div>

          {/* Branch: Sold Devices */}
          <div
            data-testid="branch-stat-sold"
            className="bg-white border border-slate-300 rounded-xl p-2.5 sm:p-4 shadow-sm flex items-center justify-between min-w-0"
          >
            <div className="min-w-0">
              <p className="text-[10px] sm:text-xs text-slate-500 font-medium truncate">الأجهزة المباعة</p>
              <p className="text-base sm:text-2xl font-bold text-slate-900 mt-0.5 font-mono tabular-nums flex items-baseline gap-1">
                <span>{formatArabicNumber(branchStats.soldDevices)}</span>
                <span className="text-[10px] sm:text-xs font-normal text-slate-500">جهاز</span>
              </p>
            </div>
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700 shrink-0">
              <ShoppingBag className="w-3.5 h-3.5 sm:w-4.5 sm:h-4.5" />
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section aria-label="إحصائيات المخزون العامة" className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-4 my-3 sm:my-5">
      {/* Global: Models in Stock */}
      <div
        data-testid="global-stat-models"
        className="bg-white border border-slate-300 rounded-xl p-2.5 sm:p-4 shadow-sm flex items-center justify-between min-w-0"
      >
        <div className="min-w-0">
          <p className="text-[10px] sm:text-xs text-slate-500 font-medium truncate">موديلات بالمخزون</p>
          <p className="text-base sm:text-2xl font-bold text-slate-900 mt-0.5 font-mono tabular-nums">
            {formatArabicNumber(stats.totalModels)}
          </p>
        </div>
        <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700 shrink-0">
          <Laptop className="w-3.5 h-3.5 sm:w-4.5 sm:h-4.5" />
        </div>
      </div>

      {/* Global: Available Devices */}
      <div
        data-testid="global-stat-available"
        className="bg-white border border-slate-300 rounded-xl p-2.5 sm:p-4 shadow-sm flex items-center justify-between min-w-0"
      >
        <div className="min-w-0">
          <p className="text-[10px] sm:text-xs text-slate-500 font-medium truncate">أجهزة متاحة للبيع</p>
          <p className="text-base sm:text-2xl font-bold text-emerald-700 mt-0.5 font-mono tabular-nums flex items-baseline gap-1">
            <span>{formatArabicNumber(stats.availableCount)}</span>
            <span className="text-[10px] sm:text-xs font-normal text-slate-500">جهاز</span>
          </p>
        </div>
        <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0">
          <CheckCircle className="w-3.5 h-3.5 sm:w-4.5 sm:h-4.5" />
        </div>
      </div>

      {/* Global: Reserved Devices */}
      <div
        data-testid="global-stat-reserved"
        className="bg-white border border-slate-300 rounded-xl p-2.5 sm:p-4 shadow-sm flex items-center justify-between min-w-0"
      >
        <div className="min-w-0">
          <p className="text-[10px] sm:text-xs text-slate-500 font-medium truncate">أجهزة محجوزة</p>
          <p className="text-base sm:text-2xl font-bold text-amber-800 mt-0.5 font-mono tabular-nums flex items-baseline gap-1">
            <span>{formatArabicNumber(stats.reservedCount)}</span>
            <span className="text-[10px] sm:text-xs font-normal text-slate-500">جهاز</span>
          </p>
        </div>
        <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-800 shrink-0">
          <Clock className="w-3.5 h-3.5 sm:w-4.5 sm:h-4.5" />
        </div>
      </div>

      {/* Global: Sold Devices */}
      <div
        data-testid="global-stat-sold"
        className="bg-white border border-slate-300 rounded-xl p-2.5 sm:p-4 shadow-sm flex items-center justify-between min-w-0"
      >
        <div className="min-w-0">
          <p className="text-[10px] sm:text-xs text-slate-500 font-medium truncate">الأجهزة المباعة</p>
          <p className="text-base sm:text-2xl font-bold text-slate-900 mt-0.5 font-mono tabular-nums flex items-baseline gap-1">
            <span>{formatArabicNumber(stats.soldCount)}</span>
            <span className="text-[10px] sm:text-xs font-normal text-slate-500">جهاز</span>
          </p>
        </div>
        <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700 shrink-0">
          <ShoppingBag className="w-3.5 h-3.5 sm:w-4.5 sm:h-4.5" />
        </div>
      </div>
    </section>
  );
};
