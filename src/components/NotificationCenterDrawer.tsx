import React, { useMemo, useState } from 'react';
import {
  X,
  Bell,
  BellOff,
  CheckCheck,
  Check,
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
  Volume2,
  VolumeX,
  Send,
  Clock,
  Trash2,
  Plus,
  HeartHandshake,
} from 'lucide-react';
import {
  NotificationCategory,
  NotificationPriority,
  SchoolNotification,
  SmartReminderItem,
  UserRole,
  UserSession,
} from '../types';
import {
  ALL_SCHOOL_ROLES,
  GESTAO_ADMIN_ROLES,
  dismissNotificationForUser,
  formatRelativeTimePtBr,
  isBrowserPushEnabled,
  isNotificationReadByUser,
  isNotificationSoundEnabled,
  markAllNotificationsAsRead,
  markNotificationAsRead,
  publishSchoolNotification,
  setBrowserPushEnabled,
  setNotificationSoundEnabled,
} from '../lib/notificationService';
import { snoozeReminderForToday } from '../utils/smartReminders';
import { useAcademicYear } from '../contexts/AcademicYearContext';

interface NotificationCenterDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  schoolId: string;
  currentUser: UserSession;
  notifications: SchoolNotification[];
  reminders: SmartReminderItem[];
  teacherNames: string[];
  onTriggerAction: (module: string, subTab?: string, referenceId?: string) => void;
  onRemindersChanged: () => void;
}

type FilterTabId =
  | 'todas'
  | 'nao_lidas'
  | 'lembretes'
  | 'ocorrencias'
  | 'substituicoes'
  | 'planejamento'
  | 'outros';

const CATEGORY_LABELS: Record<NotificationCategory, string> = {
  ocorrencia: 'Ocorrência',
  mediacao: 'Mediação',
  substituicao: 'Substituição',
  planejamento: 'Material / Planejamento',
  busca_ativa: 'Busca Ativa',
  portaria: 'Entradas & Saídas',
  equipamentos: 'Equipamentos',
  sintese: 'Síntese Bimestral',
  comunicado: 'Lembrete da Gestão',
  tutoria: 'Tutoria PEI',
};

const PRIORITY_TEXT: Record<NotificationPriority, { label: string; className: string }> = {
  alta: { label: 'Urgente', className: 'text-rose-700 font-semibold' },
  media: { label: 'Atenção', className: 'text-amber-700 font-semibold' },
  baixa: { label: 'Informativo', className: 'text-slate-500 font-medium' },
};

function renderCategoryIcon(category: NotificationCategory) {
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

const REMINDER_PRESETS = [
  {
    label: 'Envio de Planejamento / Material',
    title: 'Lembrete: envio de Planejamento Pedagógico',
    message:
      'Lembramos os professores de conferirem os prazos e enviarem o Plano de Ensino ou Plano de Aula Quinzenal no módulo Planejamento.',
    actionModule: 'planejamento',
    actionSubTab: 'meu_guia',
    actionLabel: 'Abrir Planejamento',
    target: 'professores' as const,
  },
  {
    label: 'Lançamento na Síntese Bimestral',
    title: 'Lembrete: lançamento de notas na Síntese Bimestral',
    message:
      'Por favor, concluam o lançamento das notas, faltas e confirmação da Sala do Futuro na planilha de Síntese Bimestral antes do Conselho de Classe.',
    actionModule: 'sintese_bimestral',
    actionSubTab: undefined,
    actionLabel: 'Abrir Síntese',
    target: 'professores' as const,
  },
  {
    label: 'Roteiro de Substituição',
    title: 'Lembrete: deixar roteiro de atividade para ausências',
    message:
      'Em caso de ausência prevista, lembre-se de registrar o roteiro de atividades na Central de Substituições para orientar o professor substituto.',
    actionModule: 'substituicoes',
    actionSubTab: 'deixar_atividade',
    actionLabel: 'Deixar Roteiro',
    target: 'professores' as const,
  },
  {
    label: 'Reunião / Conselho de Classe',
    title: 'Aviso: Reunião Pedagógica / Conselho de Classe',
    message:
      'Fique atento ao horário e às pautas da próxima reunião pedagógica no Calendário Letivo.',
    actionModule: 'grade_calendario',
    actionSubTab: undefined,
    actionLabel: 'Ver Calendário',
    target: 'todos' as const,
  },
];

export const NotificationCenterDrawer: React.FC<NotificationCenterDrawerProps> = ({
  isOpen,
  onClose,
  schoolId,
  currentUser,
  notifications,
  reminders,
  teacherNames,
  onTriggerAction,
  onRemindersChanged,
}) => {
  const [activeFilter, setActiveFilter] = useState<FilterTabId>('todas');
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => isNotificationSoundEnabled());
  const [browserPush, setBrowserPush] = useState<boolean>(() => isBrowserPushEnabled());
  const [isComposerOpen, setIsComposerOpen] = useState(false);

  // Composer state (Gestão / Admin)
  const [compTitle, setCompTitle] = useState('');
  const [compMessage, setCompMessage] = useState('');
  const [compTarget, setCompTarget] = useState<'todos' | 'professores' | 'aoe' | 'gestao' | 'individual'>('professores');
  const [compSpecificTeacher, setCompSpecificTeacher] = useState('');
  const [compPriority, setCompPriority] = useState<NotificationPriority>('media');
  const [compActionModule, setCompActionModule] = useState<string>('planejamento');
  const [compActionSubTab, setCompActionSubTab] = useState<string | undefined>('meu_guia');
  const [compActionLabel, setCompActionLabel] = useState<string>('Abrir Planejamento');
  const [isSending, setIsSending] = useState(false);
  const [composerFeedback, setComposerFeedback] = useState<string | null>(null);

  const { activeYear, isArchived } = useAcademicYear();
  const canBroadcast =
    !isArchived &&
    (currentUser.role === 'gestao_paac' ||
      currentUser.role === 'admin_escola' ||
      currentUser.role === 'admin' ||
      currentUser.role === 'super_admin');

  const unreadNotifications = useMemo(
    () => notifications.filter(n => !isNotificationReadByUser(n, currentUser)),
    [notifications, currentUser]
  );

  const filteredNotifications = useMemo(() => {
    if (activeFilter === 'lembretes') return [];
    return notifications.filter(n => {
      if (activeFilter === 'nao_lidas') return !isNotificationReadByUser(n, currentUser);
      if (activeFilter === 'ocorrencias') return n.category === 'ocorrencia' || n.category === 'mediacao';
      if (activeFilter === 'substituicoes') return n.category === 'substituicao';
      if (activeFilter === 'planejamento') return n.category === 'planejamento' || n.category === 'sintese';
      if (activeFilter === 'outros') {
        return (
          n.category === 'busca_ativa' ||
          n.category === 'portaria' ||
          n.category === 'equipamentos' ||
          n.category === 'comunicado'
        );
      }
      return true;
    });
  }, [notifications, activeFilter, currentUser]);

  const filteredReminders = useMemo(() => {
    if (activeFilter === 'nao_lidas') return reminders;
    if (activeFilter === 'todas' || activeFilter === 'lembretes') return reminders;
    if (activeFilter === 'ocorrencias') {
      return reminders.filter(r => r.category === 'ocorrencia' || r.category === 'mediacao');
    }
    if (activeFilter === 'substituicoes') {
      return reminders.filter(r => r.category === 'substituicao');
    }
    if (activeFilter === 'planejamento') {
      return reminders.filter(r => r.category === 'planejamento' || r.category === 'sintese');
    }
    return reminders.filter(
      r =>
        r.category !== 'ocorrencia' &&
        r.category !== 'mediacao' &&
        r.category !== 'substituicao' &&
        r.category !== 'planejamento' &&
        r.category !== 'sintese'
    );
  }, [reminders, activeFilter]);

  if (!isOpen) return null;

  const handleToggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    setNotificationSoundEnabled(next);
  };

  const handleToggleBrowserPush = async () => {
    if (browserPush) {
      setBrowserPush(false);
      setBrowserPushEnabled(false);
      return;
    }
    if (typeof window !== 'undefined' && 'Notification' in window) {
      try {
        const perm =
          window.Notification.permission === 'granted'
            ? 'granted'
            : await window.Notification.requestPermission();
        if (perm === 'granted') {
          setBrowserPush(true);
          setBrowserPushEnabled(true);
        }
      } catch {
        // Silencioso caso o navegador bloqueie permissão em iframe
      }
    }
  };

  const handleClickNotification = async (item: SchoolNotification) => {
    await markNotificationAsRead(schoolId, item, currentUser);
    if (item.actionModule) {
      onTriggerAction(item.actionModule, item.actionSubTab, item.referenceId);
      onClose();
    }
  };

  const handleClickReminder = (rem: SmartReminderItem) => {
    onTriggerAction(rem.actionModule, rem.actionSubTab);
    onClose();
  };

  const handleSnoozeReminder = (remId: string) => {
    snoozeReminderForToday(currentUser, remId);
    onRemindersChanged();
  };

  const handleSendManualReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isArchived) return;
    if (!compTitle.trim() || !compMessage.trim()) return;
    if (compTarget === 'individual' && !compSpecificTeacher.trim()) return;

    setIsSending(true);
    try {
      let targetRoles: UserRole[] | undefined;
      let targetUserNames: string[] | undefined;

      if (compTarget === 'todos') {
        targetRoles = ALL_SCHOOL_ROLES;
      } else if (compTarget === 'professores') {
        targetRoles = ['professor'];
      } else if (compTarget === 'aoe') {
        targetRoles = ['aoe'];
      } else if (compTarget === 'gestao') {
        targetRoles = GESTAO_ADMIN_ROLES;
      } else if (compTarget === 'individual') {
        targetUserNames = [compSpecificTeacher.trim()];
      }

      await publishSchoolNotification({
        schoolId,
        anoLetivo: activeYear,
        category: compActionModule === 'planejamento' ? 'planejamento' : 'comunicado',
        priority: compPriority,
        title: compTitle.trim(),
        message: compMessage.trim(),
        createdBy: currentUser.name,
        createdByRole: currentUser.role,
        targetRoles,
        targetUserNames,
        excludeActorName: compTarget === 'gestao' ? undefined : currentUser.name,
        actionModule: compActionModule || undefined,
        actionSubTab: compActionSubTab,
        actionLabel: compActionLabel || undefined,
      });

      setCompTitle('');
      setCompMessage('');
      setComposerFeedback('Lembrete enviado em tempo real.');
      window.setTimeout(() => {
        setComposerFeedback(null);
        setIsComposerOpen(false);
      }, 1800);
    } finally {
      setIsSending(false);
    }
  };

  const filterTabs: { id: FilterTabId; label: string; count?: number }[] = [
    { id: 'todas', label: 'Todos', count: notifications.length + reminders.length },
    { id: 'nao_lidas', label: 'Não lidos', count: unreadNotifications.length + reminders.length },
    { id: 'lembretes', label: 'Lembretes', count: reminders.length },
    { id: 'ocorrencias', label: 'Ocorrências' },
    { id: 'substituicoes', label: 'Substituições' },
    { id: 'planejamento', label: 'Materiais' },
    { id: 'outros', label: 'Outros' },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Central de Alertas e Lembretes"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white h-full flex flex-col border-l border-slate-200 shadow-xl"
        onClick={e => e.stopPropagation()}
      >
        {/* Cabeçalho */}
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-900 text-white shrink-0">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-indigo-300 shrink-0" />
                <h2 className="text-base font-bold tracking-tight text-white">
                  Central de Alertas
                </h2>
              </div>
              <p className="text-xs text-slate-300 mt-0.5 tabular-nums">
                Ano {activeYear} · {unreadNotifications.length} não lido(s) · {reminders.length} lembrete(s) ativo(s)
              </p>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleToggleSound}
                className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                title={soundEnabled ? 'Som de alerta ativado (clique para silenciar)' : 'Som silenciado (clique para ativar)'}
                aria-label={soundEnabled ? 'Silenciar alertas' : 'Ativar som de alertas'}
              >
                {soundEnabled ? <Volume2 className="w-4 h-4 text-emerald-400" /> : <VolumeX className="w-4 h-4 text-slate-400" />}
              </button>

              {typeof window !== 'undefined' && 'Notification' in window && (
                <button
                  type="button"
                  onClick={handleToggleBrowserPush}
                  className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                  title={
                    browserPush
                      ? 'Notificação do navegador ativa (clique para desativar)'
                      : 'Ativar notificações no navegador'
                  }
                  aria-label="Alternar notificações do navegador"
                >
                  {browserPush ? (
                    <Bell className="w-4 h-4 text-indigo-300" />
                  ) : (
                    <BellOff className="w-4 h-4 text-slate-400" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                aria-label="Fechar Central de Alertas"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Barra de ações rápidas */}
          <div className="mt-3 pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              disabled={unreadNotifications.length === 0}
              onClick={() => markAllNotificationsAsRead(schoolId, notifications, currentUser)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors whitespace-nowrap"
            >
              <CheckCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>Marcar todos como lidos</span>
            </button>

            {canBroadcast && (
              <button
                type="button"
                onClick={() => setIsComposerOpen(prev => !prev)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  isComposerOpen
                    ? 'bg-slate-700 text-white'
                    : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isComposerOpen ? 'Fechar formulário' : 'Enviar Lembrete'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Formulário de envio rápido de lembrete (Gestão / Admin) */}
        {canBroadcast && isComposerOpen && (
          <form
            onSubmit={handleSendManualReminder}
            className="p-4 bg-slate-50 border-b border-slate-200 space-y-3 shrink-0"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-900">
                Enviar Lembrete ou Aviso em Tempo Real
              </h3>
              {composerFeedback && (
                <span className="text-xs font-semibold text-emerald-700">{composerFeedback}</span>
              )}
            </div>

            {/* Modelos rápidos */}
            <div className="flex flex-wrap gap-1.5">
              {REMINDER_PRESETS.map(preset => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setCompTitle(preset.title);
                    setCompMessage(preset.message);
                    setCompTarget(preset.target);
                    setCompActionModule(preset.actionModule);
                    setCompActionSubTab(preset.actionSubTab);
                    setCompActionLabel(preset.actionLabel);
                  }}
                  className="px-2.5 py-1 rounded-md border border-slate-300 bg-white hover:bg-indigo-50 hover:border-indigo-300 text-[11px] font-semibold text-slate-700 cursor-pointer transition-colors"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Destinatários
                </label>
                <select
                  value={compTarget}
                  onChange={e => setCompTarget(e.target.value as typeof compTarget)}
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="professores">Todos os Professores</option>
                  <option value="todos">Toda a Escola (Prof, Gestão e AOE)</option>
                  <option value="aoe">AOE / Secretaria &amp; Entradas/Saídas</option>
                  <option value="gestao">Gestão / Coordenação</option>
                  <option value="individual">Professor(a) específico(a)</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Prioridade
                </label>
                <select
                  value={compPriority}
                  onChange={e => setCompPriority(e.target.value as NotificationPriority)}
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="alta">Urgente</option>
                  <option value="media">Atenção</option>
                  <option value="baixa">Informativo</option>
                </select>
              </div>
            </div>

            {compTarget === 'individual' && (
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Selecione o(a) docente
                </label>
                <select
                  value={compSpecificTeacher}
                  onChange={e => setCompSpecificTeacher(e.target.value)}
                  required
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="">Selecione um professor...</option>
                  {teacherNames.map(name => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <input
                type="text"
                value={compTitle}
                onChange={e => setCompTitle(e.target.value)}
                placeholder="Título do alerta (ex: Lembrete de envio do Plano de Ensino)"
                maxLength={180}
                required
                className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <textarea
                value={compMessage}
                onChange={e => setCompMessage(e.target.value)}
                placeholder="Mensagem objetiva com prazo ou orientação..."
                rows={2}
                maxLength={800}
                required
                className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsComposerOpen(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-200/70 cursor-pointer transition-colors"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isSending || !compTitle.trim() || !compMessage.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer transition-colors"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{isSending ? 'Enviando...' : 'Disparar Alerta'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Abas de filtro segmentadas */}
        <div className="px-4 py-2.5 border-b border-slate-200 bg-white shrink-0">
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {filterTabs.map(tab => {
              const isActive = activeFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveFilter(tab.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <span>{tab.label}</span>
                  {typeof tab.count === 'number' && tab.count > 0 && (
                    <span
                      className={`ml-1.5 tabular-nums ${
                        isActive ? 'text-slate-300' : 'text-slate-400'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Lista rolável: Lembretes ativos + Feed em tempo real */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-200/80">
          {/* Bloco 1: Lembretes inteligentes ativos */}
          {filteredReminders.length > 0 && (
            <section aria-label="Lembretes automáticos">
              <div className="px-5 py-2.5 bg-amber-50/70 border-b border-amber-200/70 flex items-center justify-between">
                <span className="text-xs font-bold text-amber-950 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-700" />
                  <span>Lembretes ativos agora</span>
                </span>
                <span className="text-xs text-amber-800 font-medium tabular-nums">
                  {filteredReminders.length} pendência(s)
                </span>
              </div>

              <div className="divide-y divide-slate-200/70">
                {filteredReminders.map(rem => {
                  const prio = PRIORITY_TEXT[rem.priority];
                  return (
                    <div
                      key={rem.id}
                      className="px-5 py-3.5 bg-amber-50/25 hover:bg-amber-50/50 transition-colors"
                    >
                      <div className="flex items-start gap-3">
                        <div className="mt-0.5">{renderCategoryIcon(rem.category)}</div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                            <span className="font-semibold text-slate-700">
                              {CATEGORY_LABELS[rem.category]}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className={prio.className}>{prio.label}</span>
                            {rem.dueLabel && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-semibold text-amber-800">{rem.dueLabel}</span>
                              </>
                            )}
                          </div>
                          <p className="text-sm font-semibold text-slate-900 mt-1 leading-snug">
                            {rem.title}
                          </p>
                          <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                            {rem.message}
                          </p>
                          <div className="mt-2.5 flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => handleClickReminder(rem)}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer transition-colors"
                            >
                              <span>{rem.actionLabel}</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSnoozeReminder(rem.id)}
                              className="text-[11px] font-medium text-slate-500 hover:text-slate-800 cursor-pointer transition-colors"
                            >
                              Ocultar hoje
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Bloco 2: Feed de alertas em tempo real */}
          {activeFilter !== 'lembretes' && (
            <section aria-label="Notificações recentes">
              <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-200/80 flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700">
                  Atualizações em tempo real
                </span>
                <span className="text-xs text-slate-500 tabular-nums">
                  {filteredNotifications.length} registro(s)
                </span>
              </div>

              {filteredNotifications.length === 0 ? (
                <div className="px-6 py-12 text-center">
                  <Bell className="w-8 h-8 text-slate-300 mx-auto mb-2.5" />
                  <p className="text-sm font-semibold text-slate-700">
                    Nenhum alerta neste filtro
                  </p>
                  <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto leading-relaxed">
                    Novas ocorrências, mediações, substituições, envios de materiais e comunicados aparecerão aqui automaticamente.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-200/70">
                  {filteredNotifications.map(item => {
                    const isRead = isNotificationReadByUser(item, currentUser);
                    const prio = PRIORITY_TEXT[item.priority] || PRIORITY_TEXT.media;

                    return (
                      <div
                        key={item.id}
                        className={`px-5 py-3.5 transition-colors ${
                          isRead ? 'bg-white hover:bg-slate-50/70' : 'bg-indigo-50/35 hover:bg-indigo-50/55'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <div className="mt-0.5">{renderCategoryIcon(item.category)}</div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500">
                              <span className="font-semibold text-slate-700">
                                {CATEGORY_LABELS[item.category] || 'Alerta'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className={prio.className}>{prio.label}</span>
                              {!isRead && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-semibold text-indigo-700">Novo</span>
                                </>
                              )}
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">
                                {formatRelativeTimePtBr(item.createdAt)}
                              </span>
                            </div>

                            <p
                              className={`text-sm mt-1 leading-snug ${
                                isRead ? 'font-medium text-slate-800' : 'font-semibold text-slate-950'
                              }`}
                            >
                              {item.title}
                            </p>
                            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                              {item.message}
                            </p>
                            <p className="text-[11px] text-slate-400 mt-1">
                              Por {item.createdBy}
                            </p>

                            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                              {item.actionModule ? (
                                <button
                                  type="button"
                                  onClick={() => handleClickNotification(item)}
                                  className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer transition-colors"
                                >
                                  <span>{item.actionLabel || 'Abrir módulo'}</span>
                                  <ArrowRight className="w-3.5 h-3.5" />
                                </button>
                              ) : (
                                <span />
                              )}

                              <div className="flex items-center gap-3">
                                {!isRead && (
                                  <button
                                    type="button"
                                    onClick={() => markNotificationAsRead(schoolId, item, currentUser)}
                                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-emerald-700 cursor-pointer transition-colors"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                    <span>Lida</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => dismissNotificationForUser(schoolId, item, currentUser)}
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-rose-600 cursor-pointer transition-colors"
                                  title="Arquivar este alerta da sua lista"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>Arquivar</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
