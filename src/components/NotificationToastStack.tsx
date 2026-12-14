import React from 'react';
import {
  X,
  AlertOctagon,
  MessageSquareText,
  CalendarClock,
  ClipboardCheck,
  ShieldAlert,
  DoorOpen,
  Tablet,
  Table2,
  Megaphone,
  ArrowRight,
  HeartHandshake,
} from 'lucide-react';
import { NotificationCategory, SchoolNotification } from '../types';

interface NotificationToastStackProps {
  toasts: SchoolNotification[];
  onDismiss: (id: string) => void;
  onOpen: (item: SchoolNotification) => void;
}

const CATEGORY_LABELS: Record<NotificationCategory, string> = {
  ocorrencia: 'Nova Ocorrência',
  mediacao: 'Mediação Registrada',
  substituicao: 'Substituição',
  planejamento: 'Planejamento / Material',
  busca_ativa: 'Busca Ativa',
  portaria: 'Entradas & Saídas',
  equipamentos: 'Equipamentos',
  sintese: 'Síntese Bimestral',
  comunicado: 'Aviso da Gestão',
  tutoria: 'Tutoria PEI',
};

function getToastIcon(category: NotificationCategory) {
  switch (category) {
    case 'ocorrencia':
      return <AlertOctagon className="w-4 h-4 text-rose-600 shrink-0" />;
    case 'mediacao':
      return <MessageSquareText className="w-4 h-4 text-emerald-600 shrink-0" />;
    case 'substituicao':
      return <CalendarClock className="w-4 h-4 text-amber-600 shrink-0" />;
    case 'planejamento':
      return <ClipboardCheck className="w-4 h-4 text-indigo-600 shrink-0" />;
    case 'busca_ativa':
      return <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0" />;
    case 'portaria':
      return <DoorOpen className="w-4 h-4 text-sky-600 shrink-0" />;
    case 'equipamentos':
      return <Tablet className="w-4 h-4 text-cyan-600 shrink-0" />;
    case 'sintese':
      return <Table2 className="w-4 h-4 text-violet-600 shrink-0" />;
    case 'tutoria':
      return <HeartHandshake className="w-4 h-4 text-purple-600 shrink-0" />;
    default:
      return <Megaphone className="w-4 h-4 text-indigo-600 shrink-0" />;
  }
}

export const NotificationToastStack: React.FC<NotificationToastStackProps> = ({
  toasts,
  onDismiss,
  onOpen,
}) => {
  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed bottom-4 right-4 z-50 flex flex-col gap-2.5 w-[calc(100vw-2rem)] max-w-sm pointer-events-none"
      aria-live="polite"
      aria-label="Novos alertas em tempo real"
    >
      {toasts.slice(0, 3).map(item => (
        <div
          key={item.id}
          className={`pointer-events-auto bg-white rounded-xl border shadow-lg p-3.5 transition-all animate-in fade-in slide-in-from-bottom-2 duration-200 ${
            item.priority === 'alta' ? 'border-rose-300' : 'border-slate-200'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5">{getToastIcon(item.category)}</div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-500">
                  {CATEGORY_LABELS[item.category] || 'Alerta'} · {item.createdBy}
                </span>
                <button
                  type="button"
                  onClick={() => onDismiss(item.id)}
                  className="p-0.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Fechar alerta"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <p className="text-xs font-bold text-slate-900 mt-0.5 leading-snug">
                {item.title}
              </p>
              <p className="text-xs text-slate-600 mt-0.5 line-clamp-2 leading-relaxed">
                {item.message}
              </p>
              {item.actionModule && (
                <button
                  type="button"
                  onClick={() => onOpen(item)}
                  className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer"
                >
                  <span>{item.actionLabel || 'Ver agora'}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
};
