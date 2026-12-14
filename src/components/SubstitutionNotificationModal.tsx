import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BookOpen,
  Calendar,
  CheckCheck,
  CheckCircle2,
  ClipboardList,
  Clock,
  Copy,
  FileText,
  Save,
  Sparkles,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  AbsentTeacherLessonPlan,
  SchoolClass,
  TimetableWorkspace,
  UserSession,
} from '../types';
import { storageService } from '../data/storageService';
import { getActiveAcademicYear, normalizeAcademicYear } from '../lib/academicYearState';
import { GESTAO_ADMIN_ROLES, publishSchoolNotification } from '../lib/notificationService';
import {
  WEEKDAYS,
  buildTeacherTimetableView,
  getWeekdayFromDateStr,
  normalizeTeacherKey,
} from '../utils/timetableEngine';
import { getLocalTodayStr } from '../utils/reportCalculator';
import {
  acknowledgeSubstitutionsInWorkspace,
  formatBrDateWithWeekday,
  formatShortTimestamp,
  getPeriodTimeRange,
  getRelativeDateBadge,
  getSubstitutionPlanForSlot,
  getSubstitutionsForSubstitute,
  isTeacherMatchingUser,
  resolveEffectiveActivityForSubstitution,
  resolveGridTeacherNameForUser,
  saveAbsentTeacherPlansInWorkspace,
} from '../utils/substitutionNotifications';

export type SubstitutionModalTab = 'notificacoes' | 'deixar_atividade';

interface SubstitutionNotificationModalProps {
  isOpen: boolean;
  onClose?: () => void;
  currentUser: UserSession;
  classes: SchoolClass[];
  schoolId?: string;
  activeAcademicYear?: number;
  readOnly?: boolean;
  yearSelectorSlot?: React.ReactNode;
  initialTab?: SubstitutionModalTab;
  lockedTab?: SubstitutionModalTab;
  embedded?: boolean;
  onWorkspaceUpdated?: () => void;
}

interface LessonDraft {
  instructions: string;
  resources: string;
}

export const SubstitutionNotificationModal: React.FC<SubstitutionNotificationModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  classes,
  schoolId,
  activeAcademicYear,
  readOnly = false,
  yearSelectorSlot,
  initialTab = 'notificacoes',
  lockedTab,
  embedded = false,
  onWorkspaceUpdated,
}) => {
  const effectiveSchoolId = schoolId || currentUser.schoolId || storageService.getActiveSchoolId();
  const effectiveYear = normalizeAcademicYear(activeAcademicYear ?? getActiveAcademicYear());
  const isManager =
    currentUser.role === 'admin' ||
    currentUser.role === 'admin_escola' ||
    currentUser.role === 'super_admin' ||
    currentUser.role === 'gestao_paac';

  const [activeTab, setActiveTab] = useState<SubstitutionModalTab>(lockedTab || initialTab);
  const [workspace, setWorkspace] = useState<TimetableWorkspace>(() =>
    storageService.getTimetableWorkspace(effectiveSchoolId, effectiveYear)
  );
  const [selectedAbsenceDate, setSelectedAbsenceDate] = useState<string>(() => getLocalTodayStr());
  const [selectedTeacherName, setSelectedTeacherName] = useState<string>('');
  const [draftsBySlot, setDraftsBySlot] = useState<Record<string, LessonDraft>>({});
  const [bulkInstructions, setBulkInstructions] = useState<string>('');
  const [bulkResources, setBulkResources] = useState<string>('');
  const [feedback, setFeedback] = useState<{ text: string; type: 'success' | 'info' } | null>(null);
  const [showPastSubstitutions, setShowPastSubstitutions] = useState<boolean>(false);

  const todayYmd = getLocalTodayStr();

  useEffect(() => {
    setActiveTab(lockedTab || initialTab);
  }, [lockedTab, initialTab, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    setWorkspace(storageService.getTimetableWorkspace(effectiveSchoolId, effectiveYear));
    const handleSync = () => {
      setWorkspace(storageService.getTimetableWorkspace(effectiveSchoolId, effectiveYear));
    };
    window.addEventListener('sigaescola-data-synced', handleSync);
    return () => window.removeEventListener('sigaescola-data-synced', handleSync);
  }, [isOpen, effectiveSchoolId, effectiveYear]);

  const teacherGrid = useMemo(
    () => buildTeacherTimetableView(workspace, classes),
    [workspace, classes]
  );

  const matchedOwnTeacherName = useMemo(
    () => resolveGridTeacherNameForUser(currentUser, workspace, classes),
    [currentUser, workspace, classes]
  );

  const lastUserIdentityRef = useRef<string>('');
  const currentUserIdentity = `${currentUser.id || ''}|${currentUser.email || ''}|${currentUser.name || ''}|${currentUser.role || ''}`;

  // Define e atualiza o professor padrão da aba "Deixar Atividade" sempre que o usuário logado/simulado mudar
  useEffect(() => {
    if (!isOpen) return;
    const userChanged = lastUserIdentityRef.current !== currentUserIdentity;
    if (
      !userChanged &&
      selectedTeacherName &&
      teacherGrid.teachers.some(t => t.teacherName === selectedTeacherName)
    ) {
      return;
    }
    lastUserIdentityRef.current = currentUserIdentity;
    const ownInGrid = teacherGrid.teachers.find(t =>
      isTeacherMatchingUser(t.teacherName, currentUser, workspace)
    );
    if (ownInGrid) {
      setSelectedTeacherName(ownInGrid.teacherName);
    } else if (teacherGrid.teachers.length > 0 && isManager) {
      setSelectedTeacherName(teacherGrid.teachers[0].teacherName);
    } else {
      setSelectedTeacherName(matchedOwnTeacherName || currentUser.name);
    }
  }, [isOpen, currentUserIdentity, teacherGrid.teachers, currentUser, workspace, isManager, matchedOwnTeacherName, selectedTeacherName]);

  const mySubstitutions = useMemo(
    () => getSubstitutionsForSubstitute(workspace, currentUser, todayYmd),
    [workspace, currentUser, todayYmd]
  );

  const upcomingSubstitutions = useMemo(
    () => mySubstitutions.filter(s => s.date >= todayYmd),
    [mySubstitutions, todayYmd]
  );

  const pastSubstitutions = useMemo(
    () => mySubstitutions.filter(s => s.date < todayYmd),
    [mySubstitutions, todayYmd]
  );

  const unreadUpcomingIds = useMemo(
    () => upcomingSubstitutions.filter(s => !s.acknowledgedBySubstituteAt).map(s => s.id),
    [upcomingSubstitutions]
  );

  // Aulas do professor selecionado na data escolhida (extraídas da Grade por Professor)
  const absenceDayOfWeek = useMemo(
    () => getWeekdayFromDateStr(selectedAbsenceDate),
    [selectedAbsenceDate]
  );
  const absenceWeekdayObj = useMemo(
    () => WEEKDAYS.find(w => w.id === absenceDayOfWeek) || null,
    [absenceDayOfWeek]
  );

  const lessonsOnAbsenceDate = useMemo(() => {
    if (absenceDayOfWeek < 1 || absenceDayOfWeek > 5 || !selectedTeacherName) return [];
    const targetKey = normalizeTeacherKey(selectedTeacherName);
    const teacherEntry = teacherGrid.teachers.find(
      t =>
        t.teacherKey === targetKey ||
        normalizeTeacherKey(t.teacherName) === targetKey
    );
    if (!teacherEntry) return [];

    const lessons: Array<{
      slotKey: string;
      periodId: string;
      periodNumber: number;
      periodLabel: string;
      timeRange: string;
      classId: string;
      className: string;
      discipline: string;
      scheduledSubstitute?: string;
      scheduledSubId?: string;
    }> = [];

    const teachingPeriods =
      teacherGrid.teachingPeriods ||
      (workspace.periods || []).filter(p => !p.isBreak && p.number > 0);
    for (const p of teachingPeriods) {
      const slot = teacherEntry.slotsByDay[absenceDayOfWeek]?.[p.id];
      if (!slot || slot.status !== 'em_aula' || slot.lessons.length === 0) continue;
      for (const lesson of slot.lessons) {
        const scheduled = (workspace.substitutions || []).find(
          s =>
            s.status === 'confirmada' &&
            s.date === selectedAbsenceDate &&
            s.periodId === p.id &&
            s.classId === lesson.classId
        );
        lessons.push({
          slotKey: `${p.id}__${lesson.classId}`,
          periodId: p.id,
          periodNumber: p.number,
          periodLabel: p.label,
          timeRange: p.start && p.end ? `${p.start}–${p.end}` : '',
          classId: lesson.classId,
          className: lesson.className,
          discipline: lesson.discipline,
          scheduledSubstitute: scheduled?.substituteTeacherName,
          scheduledSubId: scheduled?.id,
        });
      }
    }

    return lessons.sort((a, b) => a.periodNumber - b.periodNumber);
  }, [absenceDayOfWeek, selectedTeacherName, teacherGrid, workspace.substitutions, selectedAbsenceDate]);

  // Hidrata os rascunhos com roteiros já salvos para a data e professor escolhidos
  useEffect(() => {
    const nextDrafts: Record<string, LessonDraft> = {};
    for (const lesson of lessonsOnAbsenceDate) {
      const existingPlan = getSubstitutionPlanForSlot(
        workspace,
        selectedAbsenceDate,
        lesson.periodId,
        lesson.classId
      );
      const existingSub = (workspace.substitutions || []).find(
        s =>
          s.status === 'confirmada' &&
          s.date === selectedAbsenceDate &&
          s.periodId === lesson.periodId &&
          s.classId === lesson.classId
      );
      nextDrafts[lesson.slotKey] = {
        instructions:
          existingPlan?.activityInstructions ||
          existingSub?.activityInstructions ||
          '',
        resources:
          existingPlan?.activityResources ||
          existingSub?.activityResources ||
          '',
      };
    }
    setDraftsBySlot(nextDrafts);
  }, [lessonsOnAbsenceDate, workspace, selectedAbsenceDate]);

  // Próximos roteiros já registrados pelo professor selecionado
  const savedPlansForSelectedTeacher = useMemo(() => {
    if (!selectedTeacherName) return [];
    const targetKey = normalizeTeacherKey(selectedTeacherName);
    return (workspace.substitutionPlans || [])
      .filter(p => normalizeTeacherKey(p.teacherName) === targetKey && p.date >= todayYmd)
      .sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        return a.periodNumber - b.periodNumber;
      });
  }, [workspace.substitutionPlans, selectedTeacherName, todayYmd]);

  const showTempFeedback = (text: string, type: 'success' | 'info' = 'success') => {
    setFeedback({ text, type });
    setTimeout(() => setFeedback(null), 5000);
  };

  const handleAcknowledge = (ids: string[]) => {
    if (readOnly || ids.length === 0) return;
    const updated = acknowledgeSubstitutionsInWorkspace(
      { ...workspace, activeYear: effectiveYear },
      ids,
      effectiveSchoolId
    );
    setWorkspace(updated);
    onWorkspaceUpdated?.();
    showTempFeedback(
      ids.length === 1
        ? 'Ciência registrada! A gestão já consegue visualizar sua confirmação.'
        : `Ciência registrada em ${ids.length} substituições!`
    );
  };

  const handleApplyBulkToAllLessons = () => {
    if (readOnly) return;
    if (!bulkInstructions.trim() && !bulkResources.trim()) return;
    const next: Record<string, LessonDraft> = {};
    for (const lesson of lessonsOnAbsenceDate) {
      next[lesson.slotKey] = {
        instructions: bulkInstructions.trim() || draftsBySlot[lesson.slotKey]?.instructions || '',
        resources: bulkResources.trim() || draftsBySlot[lesson.slotKey]?.resources || '',
      };
    }
    setDraftsBySlot(next);
    showTempFeedback('Roteiro aplicado em todas as aulas listadas. Clique em "Salvar Roteiro" para confirmar.', 'info');
  };

  const handleSaveLessonPlans = () => {
    if (readOnly || lessonsOnAbsenceDate.length === 0) return;
    const nowIso = new Date().toISOString();
    const plansToSave: AbsentTeacherLessonPlan[] = lessonsOnAbsenceDate.map(lesson => {
      const draft = draftsBySlot[lesson.slotKey] || { instructions: '', resources: '' };
      return {
        id: `plan_${selectedAbsenceDate}_${lesson.periodId}_${lesson.classId}`,
        date: selectedAbsenceDate,
        dayOfWeek: absenceDayOfWeek,
        periodId: lesson.periodId,
        periodNumber: lesson.periodNumber,
        periodLabel: lesson.periodLabel,
        classId: lesson.classId,
        className: lesson.className,
        discipline: lesson.discipline,
        teacherName: selectedTeacherName,
        activityInstructions: draft.instructions.trim(),
        activityResources: draft.resources.trim() || undefined,
        updatedBy: currentUser.name,
        updatedAt: nowIso,
      };
    });

    const filledCount = plansToSave.filter(
      p => p.activityInstructions.length > 0 || Boolean(p.activityResources)
    ).length;

    const updated = saveAbsentTeacherPlansInWorkspace(workspace, plansToSave, effectiveSchoolId);
    setWorkspace(updated);
    onWorkspaceUpdated?.();

    if (filledCount > 0 && effectiveSchoolId) {
      const assignedSubs: string[] = Array.from(
        new Set<string>(
          lessonsOnAbsenceDate
            .map(l => l.scheduledSubstitute)
            .filter((n): n is string => Boolean(n && n.trim()))
        )
      );
      publishSchoolNotification({
        schoolId: effectiveSchoolId,
        category: 'substituicao',
        priority: 'media',
        title: `Roteiro de atividade salvo por ${selectedTeacherName} (${formatBrDateWithWeekday(selectedAbsenceDate)})`,
        message: `${filledCount} aula(s) com atividade registrada para orientação na substituição.`,
        createdBy: currentUser.name,
        createdByRole: currentUser.role,
        targetRoles: GESTAO_ADMIN_ROLES,
        targetUserNames: assignedSubs.length > 0 ? assignedSubs : undefined,
        excludeActorName: currentUser.name,
        actionModule: 'substituicoes',
        actionSubTab: 'notificacoes',
        actionLabel: 'Ver Roteiro',
      });
    }

    showTempFeedback(
      filledCount > 0
        ? `Roteiro salvo para ${filledCount} aula(s) de ${formatBrDateWithWeekday(selectedAbsenceDate)}! O professor substituto verá as orientações automaticamente.`
        : `Roteiros da data ${formatBrDateWithWeekday(selectedAbsenceDate)} atualizados.`
    );
  };

  if (!isOpen && !embedded) return null;

  const canSelectAnyTeacher =
    isManager ||
    !teacherGrid.teachers.some(t => isTeacherMatchingUser(t.teacherName, currentUser, workspace));

  const effectiveTab: SubstitutionModalTab = lockedTab || activeTab;

  const panelContent = (
    <div
      className={
        embedded
          ? 'bg-white rounded-2xl w-full flex flex-col border border-slate-200 shadow-xs overflow-hidden'
          : 'bg-white rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150'
      }
    >
      {/* Cabeçalho */}
      {embedded ? (
        <div className="px-5 py-3.5 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center shrink-0">
              {effectiveTab === 'deixar_atividade' ? (
                <ClipboardList className="w-4 h-4" />
              ) : (
                <Bell className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-extrabold tracking-tight text-slate-900">
                {effectiveTab === 'deixar_atividade'
                  ? 'Roteiro de Substituições'
                  : 'Minhas Substituições'}
              </h3>
              <p className="text-xs text-slate-500 truncate">
                {effectiveTab === 'deixar_atividade'
                  ? `${currentUser.name} · Registre ou consulte atividades para substituição`
                  : `${currentUser.name} · Aulas escaladas e atividades deixadas`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {yearSelectorSlot}
            {!readOnly && effectiveTab === 'notificacoes' && unreadUpcomingIds.length > 1 && (
              <button
                type="button"
                onClick={() => handleAcknowledge(unreadUpcomingIds)}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>Confirmar ciência de todas ({unreadUpcomingIds.length})</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="px-5 py-4 bg-linear-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-400/40 text-indigo-200 flex items-center justify-center shrink-0">
              <Bell className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-extrabold tracking-tight text-white">
                Substituições &amp; Roteiros de Aula
              </h3>
              <p className="text-xs text-indigo-200/90 truncate">
                {currentUser.name} · Notificações de substituição e atividades para ausência
              </p>
            </div>
          </div>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 hover:text-white transition-colors cursor-pointer"
              aria-label="Fechar central de substituições"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>
      )}

      {/* Seletor de Abas (oculto quando lockedTab estiver ativo) */}
      {!lockedTab && (
        <div className="px-5 pt-3.5 pb-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="grid grid-cols-2 gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setActiveTab('notificacoes')}
              className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-2 transition-all cursor-pointer ${
                effectiveTab === 'notificacoes'
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                  : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/40'
              }`}
            >
              <Bell className="w-4 h-4 shrink-0" />
              <span>Minhas Substituições</span>
              {unreadUpcomingIds.length > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-black tabular-nums ${
                    effectiveTab === 'notificacoes'
                      ? 'bg-white text-indigo-700'
                      : 'bg-rose-600 text-white'
                  }`}
                >
                  {unreadUpcomingIds.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('deixar_atividade')}
              className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-2 transition-all cursor-pointer ${
                effectiveTab === 'deixar_atividade'
                  ? 'bg-teal-600 text-white border-teal-600 shadow-xs'
                  : 'bg-white text-slate-700 border-slate-200 hover:border-teal-300 hover:bg-teal-50/40'
              }`}
            >
              <ClipboardList className="w-4 h-4 shrink-0" />
              <span>Deixar Atividade (Ausência)</span>
            </button>
          </div>

          {effectiveTab === 'notificacoes' && unreadUpcomingIds.length > 1 && (
            <button
              type="button"
              onClick={() => handleAcknowledge(unreadUpcomingIds)}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>Confirmar ciência de todas ({unreadUpcomingIds.length})</span>
            </button>
          )}
        </div>
      )}

      {/* Feedback Toast */}
      {feedback && (
        <div
          className={`mx-5 mt-3 p-3 rounded-xl border text-xs font-bold flex items-center gap-2 shrink-0 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-indigo-50 border-indigo-200 text-indigo-900'
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Conteúdo Scrollável */}
      <div className={embedded ? 'p-5 space-y-4' : 'flex-1 overflow-y-auto p-5 space-y-4'}>
          {/* =============================================================== */}
          {/* ABA 1: NOTIFICAÇÕES DE SUBSTITUIÇÃO PARA O PROFESSOR ESCALADO   */}
          {/* =============================================================== */}
          {activeTab === 'notificacoes' && (
            <>
              {upcomingSubstitutions.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 p-8 text-center space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                    <UserCheck className="w-6 h-6" />
                  </div>
                  <p className="text-sm font-bold text-slate-800">
                    Nenhuma substituição agendada para hoje ou próximos dias
                  </p>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    Quando a gestão escalar você para substituir algum colega, a notificação aparecerá automaticamente aqui com o dia, aula, turma e a atividade deixada pelo professor ausente.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-600">
                      Substituições Escaladas ({upcomingSubstitutions.length})
                    </h4>
                    <span className="text-[11px] font-semibold text-slate-500">
                      {unreadUpcomingIds.length > 0
                        ? `${unreadUpcomingIds.length} aguardando sua ciência`
                        : 'Todas confirmadas'}
                    </span>
                  </div>

                  {upcomingSubstitutions.map(sub => {
                    const relBadge = getRelativeDateBadge(sub.date, todayYmd);
                    const timeRange = getPeriodTimeRange(workspace, sub.periodId, sub.periodNumber);
                    const activity = resolveEffectiveActivityForSubstitution(sub, workspace);
                    const isUnread = !sub.acknowledgedBySubstituteAt;

                    return (
                      <div
                        key={sub.id}
                        className={`rounded-2xl border p-4 transition-all space-y-3 ${
                          isUnread
                            ? 'bg-indigo-50/50 border-indigo-300 shadow-xs'
                            : 'bg-white border-slate-200'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              {relBadge && (
                                <span
                                  className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase ${
                                    relBadge === 'HOJE'
                                      ? 'bg-rose-600 text-white'
                                      : 'bg-amber-500 text-white'
                                  }`}
                                >
                                  {relBadge}
                                </span>
                              )}
                              <span className="inline-flex items-center gap-1 text-xs font-black text-slate-900">
                                <Calendar className="w-3.5 h-3.5 text-indigo-600" />
                                <span>{formatBrDateWithWeekday(sub.date)}</span>
                              </span>
                              <span className="text-slate-300">·</span>
                              <span className="inline-flex items-center gap-1 text-xs font-black text-indigo-700">
                                <Clock className="w-3.5 h-3.5" />
                                <span>
                                  {sub.periodLabel}
                                  {timeRange ? ` (${timeRange})` : ''}
                                </span>
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-xs font-black">
                                <Users className="w-3.5 h-3.5" />
                                <span>Turma: {sub.className}</span>
                              </span>
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 text-xs font-bold">
                                <BookOpen className="w-3.5 h-3.5 text-slate-500" />
                                <span>{sub.discipline}</span>
                              </span>
                              <span className="text-xs text-slate-600">
                                Substituindo: <strong className="text-slate-900">{sub.absentTeacherName}</strong>
                                {sub.reason ? ` (${sub.reason})` : ''}
                              </span>
                            </div>
                          </div>

                          <div className="shrink-0">
                            {isUnread ? (
                              <button
                                type="button"
                                onClick={() => handleAcknowledge([sub.id])}
                                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center gap-1.5 shadow-xs cursor-pointer transition-colors"
                              >
                                <CheckCircle2 className="w-4 h-4" />
                                <span>Confirmar Ciência</span>
                              </button>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                <span>
                                  Ciente em {formatShortTimestamp(sub.acknowledgedBySubstituteAt)}
                                </span>
                              </span>
                            )}
                          </div>
                        </div>

                        {/* O que trabalhar na substituição */}
                        <div
                          className={`rounded-xl border p-3.5 space-y-1.5 ${
                            activity.instructions || activity.resources
                              ? 'bg-amber-50/80 border-amber-200'
                              : 'bg-slate-50 border-slate-200'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-black uppercase tracking-wide text-slate-800 flex items-center gap-1.5">
                              <FileText className="w-3.5 h-3.5 text-amber-600" />
                              <span>O que trabalhar nesta substituição</span>
                            </span>
                            {activity.updatedBy && (
                              <span className="text-[10px] font-semibold text-slate-500">
                                Informado por {activity.updatedBy}
                                {activity.updatedAt ? ` · ${formatShortTimestamp(activity.updatedAt)}` : ''}
                              </span>
                            )}
                          </div>

                          {activity.instructions ? (
                            <p className="text-xs text-slate-800 leading-relaxed whitespace-pre-line font-medium">
                              {activity.instructions}
                            </p>
                          ) : (
                            <p className="text-xs text-slate-500 italic">
                              O professor ausente ainda não registrou um roteiro específico para esta aula. Caso necessário, consulte a coordenação pedagógica.
                            </p>
                          )}

                          {activity.resources && (
                            <div className="pt-1.5 mt-1.5 border-t border-amber-200/70 text-xs text-amber-950">
                              <span className="font-bold">Material / Plataforma: </span>
                              <span>{activity.resources}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Histórico de substituições anteriores */}
              {pastSubstitutions.length > 0 && (
                <div className="pt-2 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setShowPastSubstitutions(prev => !prev)}
                    className="text-xs font-bold text-slate-600 hover:text-indigo-700 cursor-pointer flex items-center gap-1.5"
                  >
                    <span>
                      {showPastSubstitutions ? 'Ocultar' : 'Ver'} substituições anteriores ({pastSubstitutions.length})
                    </span>
                  </button>

                  {showPastSubstitutions && (
                    <div className="mt-3 space-y-2">
                      {pastSubstitutions.slice(0, 15).map(sub => {
                        const activity = resolveEffectiveActivityForSubstitution(sub, workspace);
                        return (
                          <div
                            key={sub.id}
                            className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs flex flex-wrap items-center justify-between gap-2"
                          >
                            <div className="space-y-0.5">
                              <p className="font-bold text-slate-800">
                                {formatBrDateWithWeekday(sub.date)} · {sub.periodLabel} ·{' '}
                                <span className="text-indigo-700">{sub.className}</span> ({sub.discipline})
                              </p>
                              <p className="text-[11px] text-slate-500">
                                Substituindo {sub.absentTeacherName}
                                {activity.instructions ? ` — ${activity.instructions}` : ''}
                              </p>
                            </div>
                            <span className="text-[10px] font-bold text-slate-500">
                              {sub.acknowledgedBySubstituteAt ? 'Ciente ✓' : 'Concluída'}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* =============================================================== */}
          {/* ABA 2: PROFESSOR AUSENTE DEIXA ATIVIDADE PARA A SUBSTITUIÇÃO    */}
          {/* =============================================================== */}
          {activeTab === 'deixar_atividade' && (
            <div className="space-y-4">
              {/* Seleção de Data e Professor */}
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-black uppercase text-slate-700 mb-1">
                    Data da Ausência *
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      value={selectedAbsenceDate}
                      onChange={e => setSelectedAbsenceDate(e.target.value)}
                      className="flex-1 px-3 py-2 text-xs font-bold border border-slate-300 rounded-xl bg-white text-slate-900"
                    />
                    {absenceWeekdayObj ? (
                      <span className="px-2.5 py-2 rounded-xl bg-teal-50 border border-teal-200 text-teal-800 text-xs font-bold whitespace-nowrap">
                        {absenceWeekdayObj.label}
                      </span>
                    ) : (
                      <span className="px-2.5 py-2 rounded-xl bg-amber-100 text-amber-900 text-xs font-bold whitespace-nowrap">
                        Fim de semana
                      </span>
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-black uppercase text-slate-700 mb-1">
                    Professor(a) Ausente
                  </label>
                  {canSelectAnyTeacher && teacherGrid.teachers.length > 0 ? (
                    <select
                      value={selectedTeacherName}
                      onChange={e => setSelectedTeacherName(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-bold border border-slate-300 rounded-xl bg-white text-slate-900"
                    >
                      {teacherGrid.teachers.map(t => (
                        <option key={t.teacherKey} value={t.teacherName}>
                          {t.teacherName} ({t.disciplines.slice(0, 2).join(', ') || 'Docente'})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="px-3 py-2 text-xs font-bold border border-slate-200 rounded-xl bg-white text-slate-800">
                      {selectedTeacherName || currentUser.name}
                    </div>
                  )}
                </div>
              </div>

              {absenceDayOfWeek < 1 || absenceDayOfWeek > 5 ? (
                <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-6 text-center text-xs text-amber-900 font-semibold">
                  A data selecionada cai em um fim de semana. Escolha um dia útil (Segunda a Sexta-feira) para carregar as suas aulas da grade horária.
                </div>
              ) : lessonsOnAbsenceDate.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center space-y-1.5">
                  <p className="text-xs font-bold text-slate-700">
                    Nenhuma aula encontrada na Grade por Professor para {selectedTeacherName} em {absenceWeekdayObj?.label}.
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Verifique se escolheu o dia correto ou se o seu nome está vinculado na aba Grade por Professor.
                  </p>
                </div>
              ) : (
                <>
                  {/* Atalho: aplicar mesmo roteiro para todas as aulas do dia */}
                  <div className="rounded-2xl border border-teal-200 bg-teal-50/60 p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-black text-teal-950 flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-teal-600" />
                        <span>Preenchimento rápido para todas as {lessonsOnAbsenceDate.length} aula(s) do dia (opcional)</span>
                      </span>
                      <button
                        type="button"
                        onClick={handleApplyBulkToAllLessons}
                        disabled={!bulkInstructions.trim() && !bulkResources.trim()}
                        className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-40 text-white text-[11px] font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>Aplicar em todas as aulas</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={bulkInstructions}
                        onChange={e => setBulkInstructions(e.target.value)}
                        placeholder="Atividade geral (ex: Realizar tarefa da semana na Sala do Futuro)"
                        className="px-3 py-2 text-xs border border-teal-200 rounded-xl bg-white text-slate-800"
                      />
                      <input
                        type="text"
                        value={bulkResources}
                        onChange={e => setBulkResources(e.target.value)}
                        placeholder="Material / Local (ex: Folha impressa na coordenação / Livro pág. 30)"
                        className="px-3 py-2 text-xs border border-teal-200 rounded-xl bg-white text-slate-800"
                      />
                    </div>
                  </div>

                  {/* Lista de aulas do dia */}
                  <div className="space-y-3">
                    {lessonsOnAbsenceDate.map(lesson => {
                      const draft = draftsBySlot[lesson.slotKey] || { instructions: '', resources: '' };
                      return (
                        <div
                          key={lesson.slotKey}
                          className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2.5 shadow-2xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-xs font-black">
                                {lesson.periodLabel}
                              </span>
                              {lesson.timeRange && (
                                <span className="text-[11px] font-mono font-semibold text-slate-500">
                                  {lesson.timeRange}
                                </span>
                              )}
                              <span className="px-2.5 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs font-black">
                                {lesson.className}
                              </span>
                              <span className="text-xs font-bold text-slate-700">
                                {lesson.discipline}
                              </span>
                            </div>

                            {lesson.scheduledSubstitute ? (
                              <span className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold">
                                Substituto escalado: {lesson.scheduledSubstitute}
                              </span>
                            ) : (
                              <span className="text-[11px] font-semibold text-slate-400">
                                Aguardando escala da gestão
                              </span>
                            )}
                          </div>

                          <div className="space-y-2">
                            <div>
                              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                O que é para ser trabalhado nesta aula:
                              </label>
                              <textarea
                                rows={2}
                                value={draft.instructions}
                                onChange={e =>
                                  setDraftsBySlot(prev => ({
                                    ...prev,
                                    [lesson.slotKey]: {
                                      ...draft,
                                      instructions: e.target.value,
                                    },
                                  }))
                                }
                                placeholder="Descreva o conteúdo, exercícios, leitura ou atividade que o substituto deve aplicar com a turma..."
                                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-500"
                              />
                            </div>

                            <div>
                              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                                Material de apoio / páginas / plataforma / link (opcional):
                              </label>
                              <input
                                type="text"
                                value={draft.resources}
                                onChange={e =>
                                  setDraftsBySlot(prev => ({
                                    ...prev,
                                    [lesson.slotKey]: {
                                      ...draft,
                                      resources: e.target.value,
                                    },
                                  }))
                                }
                                placeholder="Ex: Caderno do Aluno págs. 18-20, Alura/Sala do Futuro ou atividade na mesa da coordenação"
                                className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Botão Salvar */}
                  <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={handleSaveLessonPlans}
                      className="px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-black flex items-center gap-2 shadow-sm cursor-pointer transition-colors"
                    >
                      <Save className="w-4 h-4" />
                      <span>Salvar Roteiro para Substituição</span>
                    </button>
                  </div>
                </>
              )}

              {/* Resumo de roteiros futuros já salvos */}
              {savedPlansForSelectedTeacher.length > 0 && (
                <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-2">
                  <p className="text-[11px] font-black uppercase tracking-wider text-slate-600">
                    Roteiros já cadastrados para {selectedTeacherName} ({savedPlansForSelectedTeacher.length})
                  </p>
                  <div className="space-y-1.5">
                    {savedPlansForSelectedTeacher.map(plan => (
                      <button
                        key={plan.id}
                        type="button"
                        onClick={() => setSelectedAbsenceDate(plan.date)}
                        className="w-full text-left px-3 py-2 rounded-xl bg-white border border-slate-200 hover:border-teal-300 text-xs flex flex-wrap items-center justify-between gap-2 cursor-pointer transition-colors"
                      >
                        <div className="min-w-0">
                          <span className="font-black text-slate-800">
                            {formatBrDateWithWeekday(plan.date)} · {plan.periodLabel} · {plan.className}
                          </span>
                          <p className="text-[11px] text-slate-600 truncate mt-0.5">
                            {plan.activityInstructions}
                          </p>
                        </div>
                        <span className="text-[10px] font-bold text-teal-700 shrink-0">
                          Editar
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
      </div>
    </div>
  );

  if (embedded) {
    return panelContent;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
      {panelContent}
    </div>
  );
};
