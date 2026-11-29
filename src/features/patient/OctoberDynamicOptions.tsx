import React from 'react';
import { motion } from 'motion/react';

export interface DynamicOptionItem {
  id: string;
  label: string;
  value: string;
}

interface DynamicOptionsProps {
  options: (string | DynamicOptionItem)[];
  onSelectOption: (optionValue: string) => void;
  disabled: boolean;
  language?: string;
}

export const OctoberDynamicOptions: React.FC<DynamicOptionsProps> = ({
  options,
  onSelectOption,
  disabled,
  language = 'en',
}) => {
  if (!options || options.length === 0) {
    return null;
  }

  const isHindi = language.startsWith('hi');

  return (
    <div className="w-full my-3" id="dynamic-options-container">
      <p className="text-[11px] font-bold uppercase tracking-widest text-[#8E9790] mb-2.5 text-center sm:text-left">
        {isHindi ? 'सुझाए गए विकल्प:' : 'Suggested Options:'}
      </p>
      <div className="flex flex-wrap justify-center sm:justify-start gap-2">
        {options.map((option, idx) => {
          const label = typeof option === 'string' ? option : option.label;
          const value = typeof option === 'string' ? option : option.value || option.label;
          return (
            <motion.button
              key={`${value}-${idx}`}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.18, delay: idx * 0.03 }}
              type="button"
              disabled={disabled}
              onClick={() => onSelectOption(value)}
              className="px-4 sm:px-5 py-2 sm:py-2.5 bg-[#FAF9F6] border border-[#E8E7E0] rounded-full text-xs sm:text-sm font-medium text-[#2D312E] hover:bg-[#8BA888] hover:text-white hover:border-[#8BA888] transition-all shadow-2xs active:scale-95 disabled:opacity-50 disabled:pointer-events-none cursor-pointer"
            >
              {label}
            </motion.button>
          );
        })}
      </div>
    </div>
  );
};
