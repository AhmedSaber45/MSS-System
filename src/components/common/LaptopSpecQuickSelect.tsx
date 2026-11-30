import React from 'react';
import {
  LaptopSpecFieldKind,
  LAPTOP_SPEC_QUICK_OPTIONS,
} from '@/config/laptopSpecs';

export type { LaptopSpecFieldKind };
export { LAPTOP_SPEC_QUICK_OPTIONS };

export interface LaptopSpecQuickSelectProps {
  specType: LaptopSpecFieldKind;
  value?: string | null;
  onSelect: (value: string) => void;
  className?: string;
}

/**
 * Reusable compact quick-select pills placed directly beneath laptop specification inputs.
 * Clicking an option inserts it into the controlled input while keeping it freely editable.
 */
export const LaptopSpecQuickSelect: React.FC<LaptopSpecQuickSelectProps> = ({
  specType,
  value,
  onSelect,
  className = '',
}) => {
  const options = LAPTOP_SPEC_QUICK_OPTIONS[specType];
  const normalizedCurrent = (value || '').trim().toUpperCase();

  return (
    <div
      className={`flex flex-wrap items-center gap-1 mt-1.5 ${className}`}
      dir="ltr"
      role="group"
      aria-label={`Quick select ${specType}`}
    >
      {options.map(option => {
        const isSelected = normalizedCurrent === option.toUpperCase();
        return (
          <button
            key={option}
            type="button"
            onClick={() => onSelect(option)}
            aria-pressed={isSelected}
            className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold font-mono transition-colors cursor-pointer ${
              isSelected
                ? 'bg-blue-50 border-blue-400 text-blue-800'
                : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-800'
            }`}
          >
            {option}
          </button>
        );
      })}
    </div>
  );
};
