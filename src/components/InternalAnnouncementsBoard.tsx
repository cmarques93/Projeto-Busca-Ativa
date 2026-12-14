import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Megaphone,
  Plus,
  CheckCircle2,
  Clock,
  Users,
  X,
  RefreshCw,
  Trash2,
  Search,
  Calendar,
  ChevronDown,
  ChevronUp,
  Send,
  AlertCircle,
  Eye,
  UserCheck,
  UserX,
} from 'lucide-react';
import {
  AnnouncementAudience,
  AnnouncementCategory,
  InternalAnnouncement,
  UserAccount,
  UserSession,
} from '../types';
import {
  ANNOUNCEMENT_AUDIENCE_META,
  ANNOUNCEMENT_CATEGORY_META,
  canManageAnnouncements,
  canViewReadTracking,
  computeAnnouncementReadTracking,
  confirmAnnouncementRead,
  createSchoolAnnouncement,
  deleteSchoolAnnouncement,
  fetchSchoolAnnouncements,
  findUserReadReceipt,
  getDefaultExpirationIso,
  getTodayLocalIso,
  isAnnouncementVisibleToUser,
  readCachedAnnouncements,
  sortAnnouncementsByPriorityAndDate,
} from '../lib/announcementsService';
import { storageService } from '../data/storageService';
import { firestoreService } from '../lib/firestoreService';

interface InternalAnnouncementsBoardProps {
  schoolId: string;
  currentUser: UserSession;
  syncVersion?: number;
}

function formatBrDate(isoOrYmd?: string): string {
  if (!isoOrYmd) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrYmd)) {
    const [y, m, d] = isoOrYmd.split('-');
    return `${d}/${m}/${y}`;
  }
  const dt = new Date(isoOrYmd);
  if (Number.isNaN(dt.getTime())) return isoOrYmd;
  return dt.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function formatBrDateTime(iso?: string): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatCompactDateTime(iso?: string): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const datePart = dt.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  const timePart = dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return `${datePart} às ${timePart}`;
}

export const InternalAnnouncementsBoard: React.FC<InternalAnnouncementsBoardProps> = ({
  schoolId,
  currentUser,
  syncVersion = 0,
}) => {
  const isManager = canManageAnnouncements(currentUser);

  const [announcements, setAnnouncements] = useState<InternalAnnouncement[]>(() =>
    readCachedAnnouncements(schoolId)
  );
  const [schoolUsers, setSchoolUsers] = useState<UserAccount[]>(() =>
    storageService.getUsers(schoolId)
  );
  const [isLoading, setIsLoading] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<'all' | AnnouncementCategory>('all');
  const [isExpandedList, setIsExpandedList] = useState(false);
  const [isBoardCollapsed, setIsBoardCollapsed] = useState(false);
  const [expandedItemIds, setExpandedItemIds] = useState<Record<string, boolean>>({});
  const [feedbackMsg, setFeedbackMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Modal: Novo Comunicado
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [formTitle, setFormTitle] = useState('');
  const [formMessage, setFormMessage] = useState('');
  const [formCategory, setFormCategory] = useState<AnnouncementCategory>('pedagogico');
  const [formAudience, setFormAudience] = useState<AnnouncementAudience>('todos');
  const [formExpiresAt, setFormExpiresAt] = useState<string>(() => getDefaultExpirationIso(7));
  const [formError, setFormError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Modal: Acompanhamento de Leitura
  const [trackingAnnouncementId, setTrackingAnnouncementId] = useState<string | null>(null);
  const [trackingTab, setTrackingTab] = useState<'confirmed' | 'pending'>('confirmed');
  const [trackingSearch, setTrackingSearch] = useState('');

  const showToast = useCallback((type: 'success' | 'error', text: string) => {
    setFeedbackMsg({ type, text });
    window.setTimeout(() => {
      setFeedbackMsg(prev => (prev?.text === text ? null : prev));
    }, 4000);
  }, []);

  const loadBoardData = useCallback(
    async (refreshUsers = false) => {
      if (!schoolId) return;
      setIsLoading(true);
      try {
        const fetched = await fetchSchoolAnnouncements(schoolId);
        setAnnouncements(fetched);

        if (refreshUsers) {
          try {
            const remoteUsers = await firestoreService.getUsers(schoolId);
            if (remoteUsers && remoteUsers.length > 0) {
              setSchoolUsers(remoteUsers);
            } else {
              setSchoolUsers(storageService.getUsers(schoolId));
            }
          } catch {
            setSchoolUsers(storageService.getUsers(schoolId));
          }
        }
      } finally {
        setIsLoading(false);
      }
    },
    [schoolId]
  );

  // Hidratação inicial, mudança de escola ou sincronização manual (Header)
  useEffect(() => {
    setAnnouncements(readCachedAnnouncements(schoolId));
    setSchoolUsers(storageService.getUsers(schoolId));
    void loadBoardData(true);
  }, [schoolId, syncVersion, loadBoardData]);

  // Atualiza automaticamente quando a Central de Notificações recebe aviso de novo comunicado
  useEffect(() => {
    const handleNotificationEvent = (evt: Event) => {
      const custom = evt as CustomEvent<{
        schoolId?: string;
        item?: { category?: string };
      }>;
      if (
        custom.detail?.schoolId === schoolId &&
        custom.detail?.item?.category === 'comunicado'
      ) {
        void loadBoardData(false);
      }
    };
    window.addEventListener('eduscope-notification-local', handleNotificationEvent);
    return () => {
      window.removeEventListener('eduscope-notification-local', handleNotificationEvent);
    };
  }, [schoolId, loadBoardData]);

  const visibleAnnouncements = useMemo(() => {
    const active = announcements.filter(item => isAnnouncementVisibleToUser(item, currentUser));
    return sortAnnouncementsByPriorityAndDate(active);
  }, [announcements, currentUser]);

  const pendingConfirmationCount = useMemo(() => {
    return visibleAnnouncements.filter(item => !findUserReadReceipt(item, currentUser)).length;
  }, [visibleAnnouncements, currentUser]);

  const filteredAnnouncements = useMemo(() => {
    if (categoryFilter === 'all') return visibleAnnouncements;
    return visibleAnnouncements.filter(item => item.category === categoryFilter);
  }, [visibleAnnouncements, categoryFilter]);

  const displayedAnnouncements = useMemo(() => {
    if (isExpandedList || filteredAnnouncements.length <= 2) return filteredAnnouncements;
    return filteredAnnouncements.slice(0, 2);
  }, [filteredAnnouncements, isExpandedList]);

  const toggleItemExpanded = (id: string) => {
    setExpandedItemIds(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const trackingAnnouncement = useMemo(() => {
    if (!trackingAnnouncementId) return null;
    return announcements.find(a => a.id === trackingAnnouncementId) || null;
  }, [announcements, trackingAnnouncementId]);

  const trackingSummary = useMemo(() => {
    if (!trackingAnnouncement) return null;
    return computeAnnouncementReadTracking(trackingAnnouncement, schoolUsers);
  }, [trackingAnnouncement, schoolUsers]);

  const handleOpenCreateModal = () => {
    setFormTitle('');
    setFormMessage('');
    setFormCategory('pedagogico');
    setFormAudience('todos');
    setFormExpiresAt(getDefaultExpirationIso(7));
    setFormError('');
    setShowCreateModal(true);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = formTitle.trim();
    const message = formMessage.trim();
    if (!title) {
      setFormError('Informe um título para o comunicado.');
      return;
    }
    if (!message) {
      setFormError('Escreva a mensagem do comunicado.');
      return;
    }
    if (!formExpiresAt) {
      setFormError('Defina uma data de expiração.');
      return;
    }

    setIsSubmitting(true);
    setFormError('');
    try {
      const created = await createSchoolAnnouncement({
        schoolId,
        title,
        message,
        category: formCategory,
        audience: formAudience,
        expiresAt: formExpiresAt,
        author: currentUser,
      });
      setAnnouncements(prev =>
        sortAnnouncementsByPriorityAndDate([created, ...prev.filter(i => i.id !== created.id)])
      );
      setShowCreateModal(false);
      showToast('success', 'Comunicado publicado no mural e enviado à Central de Notificações.');
    } catch (err) {
      console.error('[InternalAnnouncementsBoard] Erro ao publicar comunicado:', err);
      setFormError('Não foi possível publicar o comunicado agora. Tente novamente.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmRead = async (announcement: InternalAnnouncement) => {
    setConfirmingId(announcement.id);
    try {
      const receipt = await confirmAnnouncementRead(schoolId, announcement.id, currentUser);
      setAnnouncements(prev =>
        prev.map(item => {
          if (item.id !== announcement.id) return item;
          const existing = item.receipts || [];
          return {
            ...item,
            receipts: [receipt, ...existing.filter(r => r.id !== receipt.id)],
          };
        })
      );
      showToast('success', 'Ciência registrada com sucesso.');
    } catch (err) {
      console.error('[InternalAnnouncementsBoard] Erro ao confirmar ciência:', err);
      showToast('error', 'Falha ao salvar sua confirmação. Tente novamente.');
    } finally {
      setConfirmingId(null);
    }
  };

  const handleDeleteAnnouncement = async (announcement: InternalAnnouncement) => {
    setDeletingId(announcement.id);
    try {
      await deleteSchoolAnnouncement(schoolId, announcement);
      setAnnouncements(prev => prev.filter(item => item.id !== announcement.id));
      setConfirmDeleteId(null);
      if (trackingAnnouncementId === announcement.id) {
        setTrackingAnnouncementId(null);
      }
      showToast('success', 'Comunicado removido do mural.');
    } catch (err) {
      console.error('[InternalAnnouncementsBoard] Erro ao excluir comunicado:', err);
      showToast('error', 'Não foi possível excluir o comunicado.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleOpenTrackingModal = (announcement: InternalAnnouncement) => {
    setTrackingAnnouncementId(announcement.id);
    setTrackingTab('confirmed');
    setTrackingSearch('');
    // Atualiza leituras e lista de servidores em segundo plano ao abrir
    void loadBoardData(true);
  };

  return (
    <>
      <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        {/* Cabeçalho Compacto do Mural */}
        <div className="px-3.5 py-2 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setIsBoardCollapsed(prev => !prev)}
              className="flex items-center gap-2 min-w-0 text-left group cursor-pointer"
              title={isBoardCollapsed ? 'Expandir mural de comunicados' : 'Recolher mural de comunicados'}
            >
              <div className="w-7 h-7 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center shrink-0">
                <Megaphone className="w-3.5 h-3.5" />
              </div>
              <h3 className="text-xs sm:text-sm font-bold text-slate-900 group-hover:text-indigo-700 transition-colors truncate">
                Mural de Comunicados Internos
              </h3>
              <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-slate-200/70 text-slate-700 text-[10px] font-bold tabular-nums">
                {visibleAnnouncements.length}
              </span>
            </button>

            {pendingConfirmationCount > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-800 border border-amber-200 tabular-nums">
                {pendingConfirmationCount === 1
                  ? '1 pendente de ciência'
                  : `${pendingConfirmationCount} pendentes de ciência`}
              </span>
            )}

            {/* Filtros compactos integrados na barra superior */}
            {!isBoardCollapsed && visibleAnnouncements.length > 1 && (
              <div className="hidden md:flex items-center gap-1 pl-2 ml-1 border-l border-slate-200">
                {(
                  [
                    { id: 'all', label: 'Todos', count: visibleAnnouncements.length },
                    {
                      id: 'urgente',
                      label: 'Urgente',
                      count: visibleAnnouncements.filter(a => a.category === 'urgente').length,
                    },
                    {
                      id: 'pedagogico',
                      label: 'Pedagógico',
                      count: visibleAnnouncements.filter(a => a.category === 'pedagogico').length,
                    },
                    {
                      id: 'administrativo',
                      label: 'Admin',
                      count: visibleAnnouncements.filter(a => a.category === 'administrativo').length,
                    },
                  ] as const
                ).map(tab => {
                  if (tab.id !== 'all' && tab.count === 0) return null;
                  const active = categoryFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCategoryFilter(tab.id)}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-semibold transition-colors cursor-pointer tabular-nums ${
                        active
                          ? 'bg-slate-900 text-white'
                          : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {tab.label} ({tab.count})
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadBoardData(true)}
              disabled={isLoading}
              title="Atualizar comunicados"
              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-500 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            </button>

            {isManager && (
              <button
                type="button"
                onClick={handleOpenCreateModal}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Novo Comunicado</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsBoardCollapsed(prev => !prev)}
              title={isBoardCollapsed ? 'Expandir mural' : 'Recolher mural'}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 text-[11px] font-semibold transition-colors cursor-pointer"
            >
              {isBoardCollapsed ? (
                <>
                  <ChevronDown className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Abrir</span>
                </>
              ) : (
                <>
                  <ChevronUp className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Recolher</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Toast inline de retorno */}
        {feedbackMsg && (
          <div
            className={`px-3.5 py-1.5 text-[11px] font-medium flex items-center justify-between gap-2 border-b ${
              feedbackMsg.type === 'success'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-100'
                : 'bg-rose-50 text-rose-800 border-rose-100'
            }`}
          >
            <div className="flex items-center gap-1.5">
              {feedbackMsg.type === 'success' ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{feedbackMsg.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedbackMsg(null)}
              className="text-current/70 hover:text-current cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Filtros mobile compactos */}
        {!isBoardCollapsed && visibleAnnouncements.length > 1 && (
          <div className="md:hidden px-3.5 py-1.5 border-b border-slate-100 flex flex-wrap items-center gap-1 bg-white">
            {(
              [
                { id: 'all', label: 'Todos', count: visibleAnnouncements.length },
                {
                  id: 'urgente',
                  label: 'Urgente',
                  count: visibleAnnouncements.filter(a => a.category === 'urgente').length,
                },
                {
                  id: 'pedagogico',
                  label: 'Pedagógico',
                  count: visibleAnnouncements.filter(a => a.category === 'pedagogico').length,
                },
                {
                  id: 'administrativo',
                  label: 'Admin',
                  count: visibleAnnouncements.filter(a => a.category === 'administrativo').length,
                },
              ] as const
            ).map(tab => {
              if (tab.id !== 'all' && tab.count === 0) return null;
              const active = categoryFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategoryFilter(tab.id)}
                  className={`px-2 py-0.5 rounded-md text-[10px] font-semibold transition-colors cursor-pointer tabular-nums ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
                  }`}
                >
                  {tab.label} ({tab.count})
                </button>
              );
            })}
          </div>
        )}

        {/* Corpo Compacto do Mural */}
        {!isBoardCollapsed && (
          <div>
            {filteredAnnouncements.length === 0 ? (
              <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span>
                  {categoryFilter === 'all'
                    ? 'Nenhum comunicado ativo no momento.'
                    : 'Nenhum comunicado ativo nesta categoria.'}
                </span>
                {isManager && categoryFilter === 'all' && (
                  <button
                    type="button"
                    onClick={handleOpenCreateModal}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold transition-colors cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Publicar aviso</span>
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="divide-y divide-slate-100">
                  {displayedAnnouncements.map(item => {
                    const catMeta =
                      ANNOUNCEMENT_CATEGORY_META[item.category] ||
                      ANNOUNCEMENT_CATEGORY_META.administrativo;
                    const audienceMeta =
                      ANNOUNCEMENT_AUDIENCE_META[item.audience] || ANNOUNCEMENT_AUDIENCE_META.todos;
                    const myReceipt = findUserReadReceipt(item, currentUser);
                    const showTracking = canViewReadTracking(item, currentUser);
                    const tracking = showTracking
                      ? computeAnnouncementReadTracking(item, schoolUsers)
                      : null;
                    const progressPct =
                      tracking && tracking.totalTargetCount > 0
                        ? Math.round((tracking.confirmedCount / tracking.totalTargetCount) * 100)
                        : 0;
                    const isItemExpanded = Boolean(expandedItemIds[item.id]);
                    const isLongMessage = item.message.length > 120 || item.message.includes('\n');

                    return (
                      <article
                        key={item.id}
                        className={`border-l-[3px] ${catMeta.borderClass} px-3.5 py-2.5 bg-white hover:bg-slate-50/60 transition-colors`}
                      >
                        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
                          {/* Conteúdo principal enxuto */}
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold uppercase tracking-wide shrink-0 ${catMeta.badgeClass}`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${catMeta.dotClass}`} />
                                {catMeta.label}
                              </span>

                              <h4
                                onClick={() => isLongMessage && toggleItemExpanded(item.id)}
                                className={`text-xs sm:text-sm font-bold text-slate-900 ${
                                  isLongMessage ? 'cursor-pointer hover:text-indigo-700' : ''
                                }`}
                              >
                                {item.title}
                              </h4>

                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-medium">
                                <Users className="w-2.5 h-2.5" />
                                {audienceMeta.label}
                              </span>

                              <span className="text-[11px] text-slate-400">
                                {item.createdByName} · {formatCompactDateTime(item.createdAt)} · até{' '}
                                {formatBrDate(item.expiresAt)}
                              </span>
                            </div>

                            <div className="mt-1 flex items-start gap-2">
                              <p
                                className={`text-xs text-slate-600 leading-snug ${
                                  isItemExpanded ? 'whitespace-pre-line' : 'line-clamp-1'
                                }`}
                              >
                                {item.message}
                              </p>
                              {isLongMessage && (
                                <button
                                  type="button"
                                  onClick={() => toggleItemExpanded(item.id)}
                                  className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 shrink-0 cursor-pointer"
                                >
                                  {isItemExpanded ? 'Recolher' : 'Ler mais'}
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Ações inline à direita */}
                          <div className="flex flex-wrap items-center justify-between lg:justify-end gap-1.5 shrink-0">
                            {showTracking && tracking && (
                              <button
                                type="button"
                                onClick={() => handleOpenTrackingModal(item)}
                                title="Ver quem já confirmou ciência"
                                className="group inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-50 hover:bg-indigo-50 border border-slate-200 hover:border-indigo-200 text-[11px] font-semibold text-slate-700 hover:text-indigo-700 transition-colors cursor-pointer"
                              >
                                <Eye className="w-3 h-3 text-slate-500 group-hover:text-indigo-600 shrink-0" />
                                <span className="tabular-nums">
                                  {tracking.confirmedCount}/{tracking.totalTargetCount} cientes
                                </span>
                                <span className="hidden sm:inline-flex items-center w-10 h-1.5 rounded-full bg-slate-200 overflow-hidden">
                                  <span
                                    className="h-full bg-indigo-600 rounded-full transition-all"
                                    style={{ width: `${Math.min(100, progressPct)}%` }}
                                  />
                                </span>
                              </button>
                            )}

                            {myReceipt ? (
                              <div
                                title={
                                  myReceipt.confirmedAt
                                    ? `Ciente confirmado em ${formatBrDateTime(myReceipt.confirmedAt)}`
                                    : 'Ciente confirmado'
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                <span>Ciente confirmado</span>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={confirmingId === item.id}
                                onClick={() => void handleConfirmRead(item)}
                                className="inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-60"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>
                                  {confirmingId === item.id ? 'Salvando...' : 'Li e estou ciente'}
                                </span>
                              </button>
                            )}

                            {showTracking &&
                              (confirmDeleteId === item.id ? (
                                <div className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded-lg px-1.5 py-0.5">
                                  <button
                                    type="button"
                                    disabled={deletingId === item.id}
                                    onClick={() => void handleDeleteAnnouncement(item)}
                                    className="px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                                  >
                                    {deletingId === item.id ? '...' : 'Excluir'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600 text-[10px] font-semibold hover:bg-slate-50 cursor-pointer"
                                  >
                                    Não
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(item.id)}
                                  title="Excluir comunicado"
                                  className="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              ))}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>

                {filteredAnnouncements.length > 2 && (
                  <div className="px-3.5 py-1.5 border-t border-slate-100 bg-slate-50/40 flex justify-center">
                    <button
                      type="button"
                      onClick={() => setIsExpandedList(prev => !prev)}
                      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50 transition-colors cursor-pointer"
                    >
                      {isExpandedList ? (
                        <>
                          <ChevronUp className="w-3.5 h-3.5" />
                          <span>Mostrar menos</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3.5 h-3.5" />
                          <span>Ver todos os {filteredAnnouncements.length} comunicados</span>
                        </>
                      )}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>

      {/* ===================================================================== */}
      {/* MODAL 1: PUBLICAR NOVO COMUNICADO (Gestão)                            */}
      {/* ===================================================================== */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => !isSubmitting && setShowCreateModal(false)}
        >
          <div
            className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-lg overflow-hidden animate-in fade-in zoom-in-95 duration-150"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center">
                  <Megaphone className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Novo Comunicado Interno</h3>
                  <p className="text-xs text-slate-500">
                    Será exibido no Painel Inicial com controle de ciência
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setShowCreateModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="p-5 space-y-4">
              {formError && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs font-medium text-rose-700 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Título do Comunicado <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  maxLength={160}
                  value={formTitle}
                  onChange={e => setFormTitle(e.target.value)}
                  placeholder="Ex: Reunião de Conselho de Classe — 2º Bimestre"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                  autoFocus
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Categoria
                  </label>
                  <select
                    value={formCategory}
                    onChange={e => setFormCategory(e.target.value as AnnouncementCategory)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                  >
                    <option value="urgente">Urgente</option>
                    <option value="pedagogico">Pedagógico</option>
                    <option value="administrativo">Administrativo</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Público-alvo
                  </label>
                  <select
                    value={formAudience}
                    onChange={e => setFormAudience(e.target.value as AnnouncementAudience)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                  >
                    <option value="todos">Todos</option>
                    <option value="professores">Professores</option>
                    <option value="gestao_secretaria">Gestão / Secretaria</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Expira em
                  </label>
                  <input
                    type="date"
                    min={getTodayLocalIso()}
                    value={formExpiresAt}
                    onChange={e => setFormExpiresAt(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Mensagem <span className="text-rose-500">*</span>
                </label>
                <textarea
                  rows={5}
                  maxLength={3000}
                  value={formMessage}
                  onChange={e => setFormMessage(e.target.value)}
                  placeholder="Escreva as orientações, horários, prazos ou procedimentos para a equipe..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 resize-y"
                />
                <div className="mt-1 flex justify-end text-[11px] text-slate-400 tabular-nums">
                  {formMessage.length}/3000
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{isSubmitting ? 'Publicando...' : 'Publicar Comunicado'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 2: PAINEL DE ACOMPANHAMENTO DE LEITURA                          */}
      {/* ===================================================================== */}
      {trackingAnnouncement && trackingSummary && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setTrackingAnnouncementId(null)}
        >
          <div
            className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150"
            onClick={e => e.stopPropagation()}
          >
            {/* Cabeçalho */}
            <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3 bg-slate-50/70">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${
                      ANNOUNCEMENT_CATEGORY_META[trackingAnnouncement.category].badgeClass
                    }`}
                  >
                    {ANNOUNCEMENT_CATEGORY_META[trackingAnnouncement.category].label}
                  </span>
                  <span className="text-xs text-slate-500">
                    Público: {ANNOUNCEMENT_AUDIENCE_META[trackingAnnouncement.audience].label}
                  </span>
                </div>
                <h3 className="text-base font-bold text-slate-900 mt-1.5 truncate">
                  {trackingAnnouncement.title}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Acompanhamento de ciência da equipe escolar
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTrackingAnnouncementId(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Resumo numérico e barra de progresso */}
            <div className="px-5 py-3.5 border-b border-slate-100 bg-white space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-slate-800 tabular-nums">
                  {trackingSummary.confirmedCount} de {trackingSummary.totalTargetCount} servidores
                  cientes
                </span>
                <span className="font-semibold text-indigo-700 tabular-nums">
                  {trackingSummary.totalTargetCount > 0
                    ? `${Math.round(
                        (trackingSummary.confirmedCount / trackingSummary.totalTargetCount) * 100
                      )}% concluído`
                    : '0%'}
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all duration-300"
                  style={{
                    width: `${
                      trackingSummary.totalTargetCount > 0
                        ? Math.min(
                            100,
                            Math.round(
                              (trackingSummary.confirmedCount / trackingSummary.totalTargetCount) *
                                100
                            )
                          )
                        : 0
                    }%`,
                  }}
                />
              </div>

              {/* Abas + Busca */}
              <div className="pt-1 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="inline-flex p-1 rounded-lg bg-slate-100 gap-1">
                  <button
                    type="button"
                    onClick={() => setTrackingTab('confirmed')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                      trackingTab === 'confirmed'
                        ? 'bg-white text-emerald-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    <span className="tabular-nums">
                      Cientes ({trackingSummary.confirmed.length})
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTrackingTab('pending')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                      trackingTab === 'pending'
                        ? 'bg-white text-amber-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <UserX className="w-3.5 h-3.5" />
                    <span className="tabular-nums">
                      Pendentes ({trackingSummary.pending.length})
                    </span>
                  </button>
                </div>

                <div className="relative flex-1 sm:max-w-[220px]">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={trackingSearch}
                    onChange={e => setTrackingSearch(e.target.value)}
                    placeholder="Filtrar servidor..."
                    className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                  />
                </div>
              </div>
            </div>

            {/* Lista de Servidores */}
            <div className="flex-1 overflow-y-auto p-5">
              {trackingTab === 'confirmed' ? (
                (() => {
                  const q = trackingSearch.trim().toLowerCase();
                  const list = trackingSummary.confirmed.filter(
                    person =>
                      !q ||
                      person.name.toLowerCase().includes(q) ||
                      person.roleLabel.toLowerCase().includes(q)
                  );
                  if (list.length === 0) {
                    return (
                      <div className="py-10 text-center text-xs text-slate-500">
                        {trackingSummary.confirmed.length === 0
                          ? 'Nenhum servidor confirmou ciência deste comunicado ainda.'
                          : 'Nenhum servidor encontrado com este filtro.'}
                      </div>
                    );
                  }
                  return (
                    <ul className="divide-y divide-slate-100">
                      {list.map(person => (
                        <li
                          key={person.key}
                          className="py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 truncate">
                              {person.name}
                            </p>
                            <p className="text-xs text-slate-500 truncate">{person.roleLabel}</p>
                          </div>
                          <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg shrink-0 tabular-nums">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{formatBrDateTime(person.confirmedAt)}</span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  );
                })()
              ) : (
                (() => {
                  const q = trackingSearch.trim().toLowerCase();
                  const list = trackingSummary.pending.filter(
                    person =>
                      !q ||
                      person.name.toLowerCase().includes(q) ||
                      person.roleLabel.toLowerCase().includes(q)
                  );
                  if (list.length === 0) {
                    return (
                      <div className="py-10 text-center text-xs text-emerald-700 font-medium">
                        {trackingSummary.pending.length === 0
                          ? 'Todos os servidores do público-alvo já confirmaram leitura.'
                          : 'Nenhum servidor pendente encontrado com este filtro.'}
                      </div>
                    );
                  }
                  return (
                    <ul className="divide-y divide-slate-100">
                      {list.map(person => (
                        <li
                          key={person.key}
                          className="py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 truncate">
                              {person.name}
                            </p>
                            <p className="text-xs text-slate-500 truncate">{person.roleLabel}</p>
                          </div>
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-lg shrink-0">
                            <Clock className="w-3.5 h-3.5" />
                            <span>Aguardando ciência</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  );
                })()
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between">
              <button
                type="button"
                onClick={() => void loadBoardData(true)}
                disabled={isLoading}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-indigo-700 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                <span>Atualizar lista</span>
              </button>
              <button
                type="button"
                onClick={() => setTrackingAnnouncementId(null)}
                className="px-4 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
