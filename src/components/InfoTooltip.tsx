import React, { useState, useRef, useEffect } from 'react';
import { HelpCircle, Info, X } from 'lucide-react';

interface InfoTooltipProps {
  content: React.ReactNode;
  title?: string;
  className?: string;
  icon?: 'help' | 'info';
  size?: 'sm' | 'md';
  align?: 'auto' | 'left' | 'right' | 'center';
}

export const InfoTooltip: React.FC<InfoTooltipProps> = ({
  content,
  title,
  className = '',
  icon = 'help',
  size = 'sm',
  align = 'auto',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [computedAlign, setComputedAlign] = useState<'left' | 'right' | 'center'>('left');
  const containerRef = useRef<HTMLDivElement>(null);
  const closeTimeoutRef = useRef<number | null>(null);

  const clearCloseTimer = () => {
    if (closeTimeoutRef.current !== null) {
      window.clearTimeout(closeTimeoutRef.current);
      closeTimeoutRef.current = null;
    }
  };

  const handleMouseEnter = () => {
    clearCloseTimer();
    setIsOpen(true);
  };

  const handleMouseLeave = () => {
    clearCloseTimer();
    closeTimeoutRef.current = window.setTimeout(() => {
      setIsOpen(false);
    }, 140);
  };

  useEffect(() => {
    return () => clearCloseTimer();
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    if (align !== 'auto') {
      setComputedAlign(align);
    } else if (containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const vw = window.innerWidth || 1280;
      if (rect.left < 200) {
        setComputedAlign('left');
      } else if (vw - rect.right < 200) {
        setComputedAlign('right');
      } else {
        setComputedAlign('center');
      }
    }

    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, align]);

  const iconClass = size === 'sm' ? 'w-4 h-4' : 'w-4 h-4';
  const buttonClass =
    size === 'sm'
      ? 'p-1 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-full transition-colors cursor-pointer inline-flex items-center justify-center shrink-0'
      : 'p-1 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-full transition-colors cursor-pointer inline-flex items-center justify-center shrink-0';

  const positionClass =
    computedAlign === 'left'
      ? 'left-0'
      : computedAlign === 'right'
      ? 'right-0'
      : 'left-1/2 -translate-x-1/2';

  return (
    <div
      ref={containerRef}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      className={`relative inline-flex items-center ${className}`}
    >
      <button
        type="button"
        onClick={e => {
          e.stopPropagation();
          clearCloseTimer();
          setIsOpen(prev => !prev);
        }}
        className={buttonClass}
        title={title || 'Ajuda'}
        aria-label={title || 'Ajuda'}
        aria-expanded={isOpen}
      >
        {icon === 'info' ? <Info className={iconClass} /> : <HelpCircle className={iconClass} />}
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-modal="false"
          className={`absolute z-50 ${positionClass} top-full mt-1.5 w-72 sm:w-80 max-w-[calc(100vw-2rem)] p-3.5 bg-slate-900 text-white rounded-xl shadow-xl border border-slate-700 text-xs font-normal leading-relaxed animate-in fade-in zoom-in-95 duration-150 text-left`}
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-2 mb-1.5 pb-1.5 border-b border-slate-800">
            <span className="font-bold text-slate-100 flex items-center gap-1.5 text-[11px]">
              <HelpCircle className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span>{title || 'Como funciona'}</span>
            </span>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="text-slate-400 hover:text-white p-0.5 rounded cursor-pointer shrink-0"
              aria-label="Fechar explicação"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="text-slate-300 text-[11px] leading-relaxed">{content}</div>
        </div>
      )}
    </div>
  );
};
