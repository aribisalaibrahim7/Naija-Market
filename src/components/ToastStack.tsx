import React from 'react';
import { X } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';

export const ToastStack: React.FC = () => {
  const { toasts, dismissToast } = useApp();
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2.5rem)] pointer-events-none"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto flex items-start justify-between gap-3 px-4 py-3 text-sm border bg-white text-[#171614] ${
            t.tone === 'error'
              ? 'border-[#B91C1C]/40'
              : t.tone === 'success'
              ? 'border-[#0B4F3A]/40'
              : 'border-[#D6D1C7]'
          }`}
        >
          <div className="leading-snug">
            <span
              className={`font-medium mr-1.5 ${
                t.tone === 'error'
                  ? 'text-[#B91C1C]'
                  : t.tone === 'success'
                  ? 'text-[#0B4F3A]'
                  : 'text-[#57534E]'
              }`}
            >
              {t.tone === 'error' ? 'Notice:' : t.tone === 'success' ? 'Done:' : 'Info:'}
            </span>
            {t.text}
          </div>
          <button
            type="button"
            onClick={() => dismissToast(t.id)}
            aria-label="Dismiss notification"
            className="text-[#78716C] hover:text-[#171614] p-0.5 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ))}
    </div>
  );
};
