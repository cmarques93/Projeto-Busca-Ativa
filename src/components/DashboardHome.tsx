import React, { useState, useMemo, useEffect } from 'react';
import {
  UserCheck,
  DoorOpen,
  AlertOctagon,
  ShieldAlert,
  Tablet,
  BarChart3,
  Settings,
  ArrowRight,
  CalendarDays,
  Bell,
  ClipboardCheck,
  CalendarClock,
  Table2,
  HeartHandshake,
  Accessibility
} from 'lucide-react';
import { MainModuleType, DiarioSubTabType, BuscaAtivaSubTabType } from './Header';
import {
  SchoolClass,
  Student,
  ParentAlert,
  InterventionCase,
  UserSession,
  School as SchoolType,
  TeacherSubstitutionRecord,
  TutoriaCicloConfig,
  EducacaoEspecialPlano,
  isModuleEnabled,
  canManageEducacaoEspecial
} from '../types';
import { storageService } from '../data/storageService';
import { lerCacheOcorrencias } from '../lib/sheetsSyncService';
import { tutoriaFirestoreService } from '../lib/tutoriaFirestoreService';
import { educacaoEspecialFirestoreService } from '../lib/educacaoEspecialFirestoreService';
import { getActiveAcademicYear } from '../lib/academicYearState';
import { normalizeTeacherKey } from '../utils/timetableEngine';
import { modulePrefetch } from '../utils/modulePrefetch';
import { InternalAnnouncementsBoard } from './InternalAnnouncementsBoard';
import { isStudentTutorMatch } from '../utils/scheduleUtils';
import { hasStudentDua } from '../utils/studentRiskUtils';
import { AcademicYearSelector } from './AcademicYearSelector';

interface DashboardHomeProps {
  currentUser: UserSession;
  currentSchool?: SchoolType;
  onOpenSchoolSelector?: () => void;
  classes: SchoolClass[];
  students: Student[];
  alerts: ParentAlert[];
  interventions: InterventionCase[];
  averageAttendance?: number;
  criticalStudentsCount?: number;
  onNavigate: (
    module: MainModuleType,
    subTabDiario?: DiarioSubTabType,
    subTabBuscaAtiva?: BuscaAtivaSubTabType,
    ocorrenciasSubTab?: string
  ) => void;
  onSelectStudent: (student: Student) => void;
  onOpenStudentRegistration?: () => void;
  onOpenSeducReport?: () => void;
  onOpenFirebaseStatus?: () => void;
  onOpenSubstitutionNotifications?: (initialTab?: 'notificacoes' | 'deixar_atividade') => void;
  unreadSubstitutionsCount?: number;
  nextUpcomingSubstitution?: TeacherSubstitutionRecord | null;
  planningAlertCount?: number;
  totalAlertCenterCount?: number;
  urgentAlertCenterCount?: number;
  latestAlertPreview?: string;
  onOpenNotificationCenter?: () => void;
  activeAcademicYear?: number;
  onChangeAcademicYear?: (year: number) => void;
  syncVersion?: number;
}

export const DashboardHome: React.FC<DashboardHomeProps> = React.memo(({
  currentUser,
  currentSchool,
  classes,
  students,
  onNavigate,
  onOpenSubstitutionNotifications,
  unreadSubstitutionsCount = 0,
  nextUpcomingSubstitution = null,
  planningAlertCount = 0,
  totalAlertCenterCount = 0,
  urgentAlertCenterCount = 0,
  latestAlertPreview,
  onOpenNotificationCenter,
  activeAcademicYear,
  onChangeAcademicYear,
  syncVersion = 0,
}) => {
  const isAdmin = currentUser.role === 'admin' || currentUser.role === 'admin_escola' || currentUser.role === 'super_admin';
  const isGestao = currentUser.role === 'gestao_paac';
  const isAOE = currentUser.role === 'aoe';
  const isProfessor = currentUser.role === 'professor';

  // Permissões de Módulos liberados para a Escola Atual
  const hasDiario = isModuleEnabled(currentSchool, 'diario');
  const hasPortaria = isModuleEnabled(currentSchool, 'portaria');
  const hasBuscaAtiva = isModuleEnabled(currentSchool, 'busca_ativa');
  const hasOcorrencias = isModuleEnabled(currentSchool, 'ocorrencias');
  const hasTablets = isModuleEnabled(currentSchool, 'tablets');
  const hasGradeCalendario = isModuleEnabled(currentSchool, 'grade_calendario');
  const hasPlanejamento = isModuleEnabled(currentSchool, 'planejamento');
  const hasAgendaDocente = isModuleEnabled(currentSchool, 'agenda_docente');
  const hasSinteseBimestral = isModuleEnabled(currentSchool, 'sintese_bimestral');
  const hasTutoria = isModuleEnabled(currentSchool, 'tutoria');
  const hasEducacaoEspecial = isModuleEnabled(currentSchool, 'educacao_especial');
  const hasRelatorios = isModuleEnabled(currentSchool, 'relatorios');

  // Contagem compacta de tutorados do usuário e cobertura de tutoria da escola
  const myTutoradosCount = useMemo(
    () =>
      students.filter(
        s => s.status !== 'transferido' && s.status !== 'concluinte' && isStudentTutorMatch(s, currentUser.name)
      ).length,
    [students, currentUser.name]
  );

  const studentsWithTutorCount = useMemo(
    () =>
      students.filter(
        s =>
          s.status !== 'transferido' &&
          s.status !== 'concluinte' &&
          Boolean((s.tutor || '').trim()) &&
          (s.tutor || '').trim().toLowerCase() !== 'sem tutor'
      ).length,
    [students]
  );

  // Status do ciclo do Dia da Escolha de Tutores para o indicador compacto do card
  const effectiveYear = activeAcademicYear || getActiveAcademicYear();
  const activeSchoolIdForTutoria =
    currentSchool?.id || currentUser.schoolId || storageService.getActiveSchoolId();
  const [tutoriaCiclo, setTutoriaCiclo] = useState<TutoriaCicloConfig>(() =>
    tutoriaFirestoreService.getCachedCiclo(activeSchoolIdForTutoria, effectiveYear)
  );

  useEffect(() => {
    if (!hasTutoria) return;
    const unsub = tutoriaFirestoreService.subscribeCiclo(
      activeSchoolIdForTutoria,
      effectiveYear,
      cfg => setTutoriaCiclo(cfg)
    );
    return () => unsub();
  }, [hasTutoria, activeSchoolIdForTutoria, effectiveYear]);

  const renderTutoriaCardBadge = (preferPersonalCount: boolean) => {
    if (!isProfessor && tutoriaCiclo.status === 'aberto_para_escolha') {
      return (
        <span className="px-2 py-0.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold whitespace-nowrap">
          Escolha aberta
        </span>
      );
    }
    if (!isProfessor && tutoriaCiclo.status === 'em_auditoria') {
      return (
        <span className="px-2 py-0.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-bold whitespace-nowrap">
          Em auditoria
        </span>
      );
    }
    return (
      <span className="text-xs font-semibold text-purple-700 tabular-nums">
        {preferPersonalCount || myTutoradosCount > 0
          ? `${myTutoradosCount} ${myTutoradosCount === 1 ? 'tutorado' : 'tutorados'}`
          : `${studentsWithTutorCount} vinculados`}
      </span>
    );
  };

  // Indicador compacto do módulo Educação Especial (planos PAEE ativos / estudantes DUA)
  const canViewConfidentialPaee = useMemo(
    () => canManageEducacaoEspecial(currentUser),
    [currentUser]
  );

  const [paeePlanos, setPaeePlanos] = useState<EducacaoEspecialPlano[]>(() =>
    educacaoEspecialFirestoreService.getCachedPlanos(
      activeSchoolIdForTutoria,
      effectiveYear,
      canManageEducacaoEspecial(currentUser)
    )
  );

  useEffect(() => {
    if (!hasEducacaoEspecial) return;
    const unsub = educacaoEspecialFirestoreService.subscribePlanos(
      activeSchoolIdForTutoria,
      effectiveYear,
      list => setPaeePlanos(list),
      canViewConfidentialPaee
    );
    return () => unsub();
  }, [hasEducacaoEspecial, activeSchoolIdForTutoria, effectiveYear, canViewConfidentialPaee]);

  const teacherScopedClassIds = useMemo(() => {
    if (!isProfessor || canViewConfidentialPaee) return null;
    try {
      const sId = currentSchool?.id || currentUser.schoolId || storageService.getActiveSchoolId();
      const ws = storageService.getTimetableWorkspace(sId, effectiveYear);
      const schedules = storageService.getTeacherSchedules(sId) || [];
      const keys = new Set<string>();
      const mainKey = normalizeTeacherKey(currentUser.name);
      if (mainKey) keys.add(mainKey);

      const matchesName = (candidate?: string): boolean => {
        const key = normalizeTeacherKey(candidate || '');
        if (!key || keys.size === 0) return false;
        if (keys.has(key)) return true;
        for (const tk of keys) {
          if (tk.length >= 4 && (key.includes(tk) || tk.includes(key))) return true;
        }
        return false;
      };

      const matchedTeacher = (ws?.teachers || []).find(
        t =>
          (currentUser.id && (t.userId === currentUser.id || t.id === currentUser.id)) ||
          matchesName(t.name)
      );
      if (matchedTeacher?.name) {
        const k = normalizeTeacherKey(matchedTeacher.name);
        if (k) keys.add(k);
      }

      const rawClassIds = new Set<string>();
      const rawClassNames = new Set<string>();

      (ws?.matrix || []).forEach(m => {
        if (matchesName(m.teacherName)) {
          if (m.classId) rawClassIds.add(m.classId);
          if (m.className) rawClassNames.add(m.className.trim().toLowerCase());
        }
      });
      (ws?.cells || []).forEach(cell => {
        if (matchesName(cell.teacherName)) {
          if (cell.classId) rawClassIds.add(cell.classId);
          if (cell.className) rawClassNames.add(cell.className.trim().toLowerCase());
        }
      });
      schedules.forEach(slot => {
        const byId = Boolean(currentUser.id && slot.teacherId === currentUser.id);
        if (byId || matchesName(slot.teacherName)) {
          if (slot.classId) rawClassIds.add(slot.classId);
          if (slot.className) rawClassNames.add(slot.className.trim().toLowerCase());
        }
      });

      const resolved = new Set<string>();
      classes.forEach(c => {
        if (rawClassIds.has(c.id) || rawClassNames.has(c.name.trim().toLowerCase())) {
          resolved.add(c.id);
        }
      });
      return resolved;
    } catch {
      return new Set<string>();
    }
  }, [
    isProfessor,
    canViewConfidentialPaee,
    currentSchool?.id,
    currentUser.schoolId,
    currentUser.id,
    currentUser.name,
    classes,
    effectiveYear,
    syncVersion,
  ]);

  const scopedStudentIdsForEducacaoEspecial = useMemo(() => {
    if (!teacherScopedClassIds) return null;
    const allowed = new Set<string>();
    students.forEach(s => {
      if (s.status !== 'transferido' && teacherScopedClassIds.has(s.classId)) {
        allowed.add(s.id);
      }
    });
    return allowed;
  }, [teacherScopedClassIds, students]);

  const duaStudentsCount = useMemo(() => {
    const ids = new Set<string>();
    students.forEach(s => {
      if (s.status === 'transferido') return;
      if (teacherScopedClassIds && !teacherScopedClassIds.has(s.classId)) return;
      if (hasStudentDua(s)) ids.add(s.id);
    });
    paeePlanos.forEach(p => {
      if (
        scopedStudentIdsForEducacaoEspecial &&
        !scopedStudentIdsForEducacaoEspecial.has(p.studentId) &&
        !(teacherScopedClassIds && teacherScopedClassIds.has(p.classId))
      ) {
        return;
      }
      ids.add(p.studentId);
    });
    return ids.size;
  }, [students, paeePlanos, teacherScopedClassIds, scopedStudentIdsForEducacaoEspecial]);

  const activePaeePlansCount = useMemo(
    () =>
      paeePlanos.filter(p => {
        if (p.status === 'concluido') return false;
        if (!teacherScopedClassIds) return true;
        return (
          Boolean(scopedStudentIdsForEducacaoEspecial?.has(p.studentId)) ||
          teacherScopedClassIds.has(p.classId)
        );
      }).length,
    [paeePlanos, teacherScopedClassIds, scopedStudentIdsForEducacaoEspecial]
  );

  const renderEducacaoEspecialBadge = () => (
    <span className="text-xs font-semibold text-violet-700 tabular-nums whitespace-nowrap">
      {!canViewConfidentialPaee && isProfessor
        ? `${duaStudentsCount} ${duaStudentsCount === 1 ? 'acompanhado' : 'acompanhados'}`
        : activePaeePlansCount > 0
        ? `${activePaeePlansCount} ${activePaeePlansCount === 1 ? 'PAEE ativo' : 'PAEE ativos'}`
        : `${duaStudentsCount} ${duaStudentsCount === 1 ? 'acompanhado' : 'acompanhados'}`}
    </span>
  );

  // Contagem dinâmica de ocorrências pendentes de mediação para a Gestão (por ano letivo)
  const ocorrenciasSemMediacao = useMemo(() => {
    try {
      const sId = currentSchool?.id || currentUser.schoolId || storageService.getActiveSchoolId();
      const cached = lerCacheOcorrencias(sId, effectiveYear);
      if (cached && Array.isArray(cached.registros)) {
        return cached.registros.filter((r: any) => !r.mediacao || !String(r.mediacao).trim()).length;
      }
    } catch {}
    return 0;
  }, [currentSchool?.id, currentUser.schoolId, effectiveYear, syncVersion]);

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Saudação limpa e direta + Chave de Ano Letivo sincronizada */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-slate-200/80">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">
            Olá, {currentUser.name}
          </h2>
          {(isAdmin || isGestao || isAOE) && (
            <p className="text-xs text-slate-500 font-medium tabular-nums">
              {classes.length} {classes.length === 1 ? 'turma' : 'turmas'} · {students.length} {students.length === 1 ? 'estudante' : 'estudantes'}
            </p>
          )}
        </div>

        {onChangeAcademicYear && (
          <AcademicYearSelector
            activeYear={effectiveYear}
            onChangeYear={onChangeAcademicYear}
            school={currentSchool}
            currentUser={currentUser}
            theme="light"
            compact
            label="Ano Letivo"
          />
        )}
      </div>

      {/* Faixa compacta de Alertas & Lembretes Pendentes */}
      {totalAlertCenterCount > 0 && onOpenNotificationCenter && (
        <div
          className={`rounded-xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            urgentAlertCenterCount > 0
              ? 'bg-rose-50/70 border-rose-200'
              : 'bg-indigo-50/60 border-indigo-200'
          }`}
        >
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div
              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                urgentAlertCenterCount > 0
                  ? 'bg-rose-600 text-white'
                  : 'bg-indigo-600 text-white'
              }`}
            >
              <Bell className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900 tabular-nums">
                {totalAlertCenterCount === 1
                  ? '1 alerta pendente'
                  : `${totalAlertCenterCount} alertas pendentes`}
                {urgentAlertCenterCount > 0 && (
                  <span className="text-rose-700 font-semibold">
                    {' '}· {urgentAlertCenterCount} urgente(s)
                  </span>
                )}
              </p>
              {latestAlertPreview && (
                <p className="text-xs text-slate-600 truncate mt-0.5">
                  {latestAlertPreview}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenNotificationCenter}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <span>Ver alertas</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Mural de Comunicados Internos integrado ao Painel Inicial */}
      <InternalAnnouncementsBoard
        schoolId={currentSchool?.id || currentUser.schoolId || storageService.getActiveSchoolId()}
        currentUser={currentUser}
        syncVersion={syncVersion}
      />

      {/* ========================================================================= */}
      {/* A. PERFIL: PROFESSOR                                                      */}
      {/* ========================================================================= */}
      {isProfessor && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
          {hasDiario && (
            <button
              type="button"
              onClick={() => onNavigate('diario', 'ausencias')}
              onMouseEnter={modulePrefetch.ausencias}
              onFocus={modulePrefetch.ausencias}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-indigo-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center group-hover:bg-indigo-600 group-hover:text-white transition-colors">
                  <UserCheck className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-indigo-700 transition-colors">
                  Ausências do Dia
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Consulte rapidamente quem está ausente, chegou atrasado, saiu mais cedo (Entradas &amp; Saídas) ou possui atestado médico ativo hoje.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-indigo-600">
                <span>Consultar Ausências</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasOcorrencias && (
            <button
              type="button"
              onClick={() => onNavigate('ocorrencias', undefined, undefined, 'hub')}
              onMouseEnter={modulePrefetch.ocorrencias}
              onFocus={modulePrefetch.ocorrencias}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-amber-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center group-hover:bg-amber-600 group-hover:text-white transition-colors">
                  <AlertOctagon className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-amber-700 transition-colors">
                  Ocorrências Escolares
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Nova Ocorrência, Meus Registros, Devolutivas da Gestão e acompanhamento de Tutorados.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-amber-700">
                <span>Abrir Ocorrências</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasTablets && (
            <button
              type="button"
              onClick={() => onNavigate('tablets')}
              onMouseEnter={modulePrefetch.tablets}
              onFocus={modulePrefetch.tablets}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-sky-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-sky-50 border border-sky-200 text-sky-700 flex items-center justify-center group-hover:bg-sky-600 group-hover:text-white transition-colors">
                  <Tablet className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-sky-700 transition-colors">
                  Equipamentos
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Reserve equipamentos escolares por tipo e horário na grade semanal.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-sky-700">
                <span>Abrir Grade</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasTutoria && (
            <button
              type="button"
              onClick={() => onNavigate('tutoria')}
              onMouseEnter={modulePrefetch.tutoria}
              onFocus={modulePrefetch.tutoria}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-purple-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="w-11 h-11 rounded-xl bg-purple-50 border border-purple-200 text-purple-700 flex items-center justify-center group-hover:bg-purple-600 group-hover:text-white transition-colors">
                    <HeartHandshake className="w-5 h-5" />
                  </div>
                  {renderTutoriaCardBadge(true)}
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-purple-700 transition-colors">
                  Tutoria
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Meus tutorados, Projeto de Vida, atendimentos individuais e acolhimento conjunto.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-purple-700">
                <span>Abrir Tutoria</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasEducacaoEspecial && (
            <button
              type="button"
              onClick={() => onNavigate('educacao_especial')}
              onMouseEnter={modulePrefetch.educacao_especial}
              onFocus={modulePrefetch.educacao_especial}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-violet-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="w-11 h-11 rounded-xl bg-violet-50 border border-violet-200 text-violet-700 flex items-center justify-center group-hover:bg-violet-600 group-hover:text-white transition-colors">
                    <Accessibility className="w-5 h-5" />
                  </div>
                  {renderEducacaoEspecialBadge()}
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-violet-700 transition-colors">
                  Educação Especial
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  {currentUser.isAeeSpecialist
                    ? 'Planos PAEE, diário AEE, devolutivas com famílias e Guia DUA das turmas.'
                    : 'Guia DUA com adaptações pedagógicas e avaliativas práticas para suas turmas.'}
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-violet-700">
                <span>{currentUser.isAeeSpecialist ? 'Abrir Educação Especial' : 'Abrir Guia DUA'}</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasGradeCalendario && (
            <button
              type="button"
              onClick={() => onNavigate('grade_calendario')}
              onMouseEnter={modulePrefetch.grade_calendario}
              onFocus={modulePrefetch.grade_calendario}
              className={`group text-left bg-white rounded-2xl border p-5 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between ${
                unreadSubstitutionsCount > 0
                  ? 'border-amber-400 hover:border-amber-500'
                  : 'border-slate-200 hover:border-teal-400'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="w-11 h-11 rounded-xl bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center group-hover:bg-teal-600 group-hover:text-white transition-colors">
                    <CalendarDays className="w-5 h-5" />
                  </div>
                  {unreadSubstitutionsCount > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-rose-600 text-white text-[11px] font-black tabular-nums">
                      {unreadSubstitutionsCount} subst.
                    </span>
                  )}
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-teal-700 transition-colors">
                  Grade &amp; Calendário
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Meu Horário, substituições, roteiros de ausência, Horário Multiplica e calendário letivo.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-teal-700">
                <span>Consultar Grade</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasPlanejamento && (
            <button
              type="button"
              onClick={() => onNavigate('planejamento')}
              onMouseEnter={modulePrefetch.planejamento}
              onFocus={modulePrefetch.planejamento}
              className={`group text-left bg-white rounded-2xl border p-5 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between ${
                planningAlertCount > 0 ? 'border-rose-300 hover:border-rose-400' : 'border-slate-200 hover:border-indigo-400'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center group-hover:bg-indigo-600 group-hover:text-white transition-colors">
                    <ClipboardCheck className="w-5 h-5" />
                  </div>
                  {planningAlertCount > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-rose-600 text-white text-[11px] font-black tabular-nums">
                      {planningAlertCount} pend.
                    </span>
                  )}
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-indigo-700 transition-colors">
                  Planejamento
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Plano de Ensino e Planos de Aula quinzenais com pré-preenchimento do Currículo Priorizado.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-indigo-700">
                <span>Abrir Planejamento</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasAgendaDocente && (
            <button
              type="button"
              onClick={() => onNavigate('agenda_docente')}
              onMouseEnter={modulePrefetch.agenda_docente}
              onFocus={modulePrefetch.agenda_docente}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-emerald-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                  <CalendarClock className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-emerald-700 transition-colors">
                  Agenda Docente
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Registre livremente suas funções, projetos, atendimentos e rotina diária na escola.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-emerald-700">
                <span>Abrir Agenda</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasSinteseBimestral && (
            <button
              type="button"
              onClick={() => onNavigate('sintese_bimestral')}
              onMouseEnter={modulePrefetch.sintese_bimestral}
              onFocus={modulePrefetch.sintese_bimestral}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-blue-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center group-hover:bg-blue-600 group-hover:text-white transition-colors">
                  <Table2 className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-blue-700 transition-colors">
                  Síntese Bimestral
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Planilha colaborativa de médias bimestrais por turma, conferência da Sala do Futuro e notas do Conselho.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-blue-700">
                <span>Lançar Médias</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

        </div>
      )}

      {/* ========================================================================= */}
      {/* B. PERFIL: GESTÃO / PAAC                                                  */}
      {/* ========================================================================= */}
      {isGestao && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
          {(hasDiario || hasPortaria) && (
            <button
              type="button"
              onClick={() => onNavigate('diario', 'hub')}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-indigo-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center group-hover:bg-indigo-600 group-hover:text-white transition-colors">
                  <UserCheck className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-indigo-700 transition-colors">
                  Frequência Diária &amp; Entradas/Saídas
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Frequência Diária por Turma, Entradas &amp; Saídas e Ausências do Dia.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-indigo-600">
                <span>Acessar Módulo</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasBuscaAtiva && (
            <button
              type="button"
              onClick={() => onNavigate('busca_ativa', undefined, 'hub')}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-rose-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 flex items-center justify-center group-hover:bg-rose-600 group-hover:text-white transition-colors">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-rose-700 transition-colors">
                  Busca Ativa Escolar
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Ausências &amp; Comunicados às famílias e Casos de Busca Ativa com acionamento de medidas legais.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-rose-700">
                <span>Acessar Busca Ativa</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasOcorrencias && (
            <button
              type="button"
              onClick={() => onNavigate('ocorrencias', undefined, undefined, 'hub')}
              onMouseEnter={modulePrefetch.ocorrencias}
              onFocus={modulePrefetch.ocorrencias}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-amber-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center group-hover:bg-amber-600 group-hover:text-white transition-colors">
                    <AlertOctagon className="w-5 h-5" />
                  </div>
                  {ocorrenciasSemMediacao > 0 && (
                    <span className="text-xs font-semibold text-amber-700 tabular-nums">
                      {ocorrenciasSemMediacao} {ocorrenciasSemMediacao === 1 ? 'pendente' : 'pendentes'}
                    </span>
                  )}
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-amber-700 transition-colors">
                  Ocorrências &amp; Mediação
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Triagem disciplinar, mediação escolar, registro de parecer da gestão e tratativas com famílias.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-amber-700">
                <span>Abrir Ocorrências</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasTablets && (
            <button
              type="button"
              onClick={() => onNavigate('tablets')}
              onMouseEnter={modulePrefetch.tablets}
              onFocus={modulePrefetch.tablets}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-sky-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-sky-50 border border-sky-200 text-sky-700 flex items-center justify-center group-hover:bg-sky-600 group-hover:text-white transition-colors">
                  <Tablet className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-sky-700 transition-colors">
                  Equipamentos
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Grade semanal de reservas por tipo, retirada/devolução e relato de avarias.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-sky-700">
                <span>Ver Grade</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasRelatorios && (
            <button
              type="button"
              onClick={() => onNavigate('relatorios')}
              onMouseEnter={modulePrefetch.relatorios}
              onFocus={modulePrefetch.relatorios}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-emerald-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                  <BarChart3 className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-emerald-700 transition-colors">
                  Relatórios
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Relatório Executivo, Conviva SP, frequências, busca ativa, ocorrências, equipamentos e entradas e saídas.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-emerald-700">
                <span>Consultar Relatórios</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasGradeCalendario && (
            <button
              type="button"
              onClick={() => onNavigate('grade_calendario')}
              onMouseEnter={modulePrefetch.grade_calendario}
              onFocus={modulePrefetch.grade_calendario}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-teal-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center group-hover:bg-teal-600 group-hover:text-white transition-colors">
                  <CalendarDays className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-teal-700 transition-colors">
                  Grade &amp; Calendário
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Critérios anuais, distribuição automática, ajuste manual, substituições, roteiro AOE e calendário escolar.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-teal-700">
                <span>Abrir Grade &amp; Calendário</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasPlanejamento && (
            <button
              type="button"
              onClick={() => onNavigate('planejamento')}
              onMouseEnter={modulePrefetch.planejamento}
              onFocus={modulePrefetch.planejamento}
              className={`group text-left bg-white rounded-2xl border p-5 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between ${
                planningAlertCount > 0 ? 'border-rose-300 hover:border-rose-400' : 'border-slate-200 hover:border-indigo-400'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center group-hover:bg-indigo-600 group-hover:text-white transition-colors">
                    <ClipboardCheck className="w-5 h-5" />
                  </div>
                  {planningAlertCount > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-rose-600 text-white text-[11px] font-black tabular-nums">
                      {planningAlertCount} alerta(s)
                    </span>
                  )}
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-indigo-700 transition-colors">
                  Planejamento
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Acompanhe prazos, alertas de atraso docente, validação de Planos de Ensino, Guias e Planos Quinzenais.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-indigo-700">
                <span>Acompanhar Planejamentos</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasAgendaDocente && (
            <button
              type="button"
              onClick={() => onNavigate('agenda_docente')}
              onMouseEnter={modulePrefetch.agenda_docente}
              onFocus={modulePrefetch.agenda_docente}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-emerald-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                  <CalendarClock className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-emerald-700 transition-colors">
                  Agenda Docente
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Acompanhe o painel da equipe e a visão semanal das funções registradas pelos professores.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-emerald-700">
                <span>Ver Agenda da Equipe</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasSinteseBimestral && (
            <button
              type="button"
              onClick={() => onNavigate('sintese_bimestral')}
              onMouseEnter={modulePrefetch.sintese_bimestral}
              onFocus={modulePrefetch.sintese_bimestral}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-blue-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center group-hover:bg-blue-600 group-hover:text-white transition-colors">
                  <Table2 className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-blue-700 transition-colors">
                  Síntese Bimestral
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Planilha compartilhada na nuvem, controle de lançamento na Sala do Futuro, Conselho de Classe e Espelho SED.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-blue-700">
                <span>Abrir Síntese</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasTutoria && (
            <button
              type="button"
              onClick={() => onNavigate('tutoria')}
              onMouseEnter={modulePrefetch.tutoria}
              onFocus={modulePrefetch.tutoria}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-purple-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="w-11 h-11 rounded-xl bg-purple-50 border border-purple-200 text-purple-700 flex items-center justify-center group-hover:bg-purple-600 group-hover:text-white transition-colors">
                    <HeartHandshake className="w-5 h-5" />
                  </div>
                  {renderTutoriaCardBadge(false)}
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-purple-700 transition-colors">
                  Tutoria
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Acompanhamento de tutorados, Projeto de Vida, atendimentos e mediação conjunta.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-purple-700">
                <span>Abrir Tutoria</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasEducacaoEspecial && (
            <button
              type="button"
              onClick={() => onNavigate('educacao_especial')}
              onMouseEnter={modulePrefetch.educacao_especial}
              onFocus={modulePrefetch.educacao_especial}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-violet-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="w-11 h-11 rounded-xl bg-violet-50 border border-violet-200 text-violet-700 flex items-center justify-center group-hover:bg-violet-600 group-hover:text-white transition-colors">
                    <Accessibility className="w-5 h-5" />
                  </div>
                  {renderEducacaoEspecialBadge()}
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-violet-700 transition-colors">
                  Educação Especial
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Inclusão, planos PAEE, atendimentos AEE, devolutivas e Guia DUA por turma.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-violet-700">
                <span>Abrir Educação Especial</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* C. PERFIL: AOE (ORGANIZAÇÃO ESCOLAR / ENTRADAS & SAÍDAS)                  */}
      {/* ========================================================================= */}
      {isAOE && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {hasPortaria && (
            <button
              type="button"
              onClick={() => onNavigate('diario', 'portaria')}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-blue-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center group-hover:bg-blue-600 group-hover:text-white transition-colors">
                  <DoorOpen className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-blue-700 transition-colors">
                  Entradas &amp; Saídas
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Registrar entrada de alunos atrasados e saídas antecipadas autorizadas pelos responsáveis.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-blue-700">
                <span>Abrir Entradas &amp; Saídas</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasDiario && (
            <button
              type="button"
              onClick={() => onNavigate('diario', 'chamada')}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-indigo-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center group-hover:bg-indigo-600 group-hover:text-white transition-colors">
                  <UserCheck className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-indigo-700 transition-colors">
                  Frequência Diária
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Verificar presenças e faltas do dia para averiguação de estudantes em trânsito no pátio.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-indigo-600">
                <span>Abrir Frequência</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {hasGradeCalendario && (
            <button
              type="button"
              onClick={() => onNavigate('grade_calendario')}
              className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-teal-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="w-11 h-11 rounded-xl bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center group-hover:bg-teal-600 group-hover:text-white transition-colors">
                  <CalendarDays className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-base text-slate-900 mt-4 group-hover:text-teal-700 transition-colors">
                  Grade &amp; Roteiro AOE
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Horários por turma e professor, prancheta de trocas de sala, roteiro dinâmico AOE e calendário escolar.
                </p>
              </div>
              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-teal-700">
                <span>Abrir Roteiro &amp; Grade</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* D. PERFIL: ADMINISTRADOR MASTER & ESCOLAR                                 */}
      {/* ========================================================================= */}
      {isAdmin && (
        <div className="space-y-4">
          {/* Card Destaque: Gerenciador Central do Sistema */}
          <button
            type="button"
            onClick={() => onNavigate('system_manager')}
            onMouseEnter={modulePrefetch.system_manager}
            onFocus={modulePrefetch.system_manager}
            className="group w-full text-left bg-linear-to-r from-slate-900 via-indigo-950 to-slate-900 rounded-2xl p-6 text-white shadow-sm border border-slate-800 hover:border-indigo-400 transition-all cursor-pointer flex flex-col md:flex-row items-start md:items-center justify-between gap-5"
          >
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-xl bg-indigo-500/20 border border-indigo-400/30 text-indigo-300 flex items-center justify-center group-hover:bg-indigo-600 group-hover:text-white transition-colors shrink-0">
                <Settings className="w-6 h-6" />
              </div>
              <div>
                <p className="text-xs font-semibold text-indigo-300">
                  Administração · Configurações, Backup &amp; Alertas
                </p>
                <h3 className="text-lg sm:text-xl font-bold text-white mt-0.5 group-hover:text-indigo-200 transition-colors">
                  Gerenciador Central
                </h3>
                <p className="text-xs text-slate-300 max-w-2xl mt-1 leading-relaxed">
                  Cadastre e gerencie Unidades Escolares, Turmas, Estudantes, Equipamentos, Currículo Priorizado, Servidores &amp; Acessos, Auditoria LGPD e Backup.
                </p>
              </div>
            </div>
            <div className="shrink-0 flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 group-hover:bg-indigo-500 text-white font-semibold text-xs transition-colors whitespace-nowrap">
              <span>Abrir Gerenciador</span>
              <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
            </div>
          </button>

          {/* Grid dos Módulos Principais Liberados */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
            {(hasDiario || hasPortaria) && (
              <button
                type="button"
                onClick={() => onNavigate('diario', 'hub')}
                className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-indigo-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
              >
                <div>
                  <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center group-hover:bg-indigo-600 group-hover:text-white transition-colors">
                    <UserCheck className="w-5 h-5" />
                  </div>
                  <h4 className="font-bold text-base text-slate-900 mt-4 group-hover:text-indigo-700 transition-colors">
                    Frequência Diária &amp; Entradas/Saídas
                  </h4>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Frequência Diária por Turma, Entradas &amp; Saídas e Ausências do Dia.
                  </p>
                </div>
                <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-indigo-600">
                  <span>Acessar Módulo</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            )}

            {hasBuscaAtiva && (
              <button
                type="button"
                onClick={() => onNavigate('busca_ativa', undefined, 'hub')}
                className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-rose-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
              >
                <div>
                  <div className="w-11 h-11 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 flex items-center justify-center group-hover:bg-rose-600 group-hover:text-white transition-colors">
                    <ShieldAlert className="w-5 h-5" />
                  </div>
                  <h4 className="font-bold text-base text-slate-900 mt-4 group-hover:text-rose-700 transition-colors">
                    Busca Ativa Escolar
                  </h4>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Ausências &amp; Comunicados às famílias e casos de Busca Ativa com acionamento de medidas legais.
                  </p>
                </div>
                <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-rose-700">
                  <span>Acessar Busca Ativa</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            )}

            {hasOcorrencias && (
              <button
                type="button"
                onClick={() => onNavigate('ocorrencias', undefined, undefined, 'hub')}
                onMouseEnter={modulePrefetch.ocorrencias}
                onFocus={modulePrefetch.ocorrencias}
                className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-amber-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center group-hover:bg-amber-600 group-hover:text-white transition-colors">
                      <AlertOctagon className="w-5 h-5" />
                    </div>
                    {ocorrenciasSemMediacao > 0 && (
                      <span className="text-xs font-semibold text-amber-700 tabular-nums">
                        {ocorrenciasSemMediacao} {ocorrenciasSemMediacao === 1 ? 'pendente' : 'pendentes'}
                      </span>
                    )}
                  </div>
                  <h4 className="font-bold text-base text-slate-900 mt-4 group-hover:text-amber-700 transition-colors">
                    Ocorrências &amp; Mediação
                  </h4>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Registro disciplinar, mediação da gestão e tratativas com as famílias.
                  </p>
                </div>
                <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-amber-700">
                  <span>Abrir Ocorrências</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            )}

            {hasTablets && (
              <button
                type="button"
                onClick={() => onNavigate('tablets')}
                onMouseEnter={modulePrefetch.tablets}
                onFocus={modulePrefetch.tablets}
                className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-sky-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
              >
                <div>
                  <div className="w-11 h-11 rounded-xl bg-sky-50 border border-sky-200 text-sky-700 flex items-center justify-center group-hover:bg-sky-600 group-hover:text-white transition-colors">
                    <Tablet className="w-5 h-5" />
                  </div>
                  <h4 className="font-bold text-base text-slate-900 mt-4 group-hover:text-sky-700 transition-colors">
                    Equipamentos
                  </h4>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Grade semanal de reservas por tipo, retirada/devolução e relato de avarias.
                  </p>
                </div>
                <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-sky-700">
                  <span>Ver Grade</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            )}

            {hasRelatorios && (
              <button
                type="button"
                onClick={() => onNavigate('relatorios')}
                onMouseEnter={modulePrefetch.relatorios}
                onFocus={modulePrefetch.relatorios}
                className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-emerald-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
              >
                <div>
                  <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                    <BarChart3 className="w-5 h-5" />
                  </div>
                  <h4 className="font-bold text-base text-slate-900 mt-4 group-hover:text-emerald-700 transition-colors">
                    Relatórios
                  </h4>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Relatório Executivo, Conviva SP, frequências, ocorrências, equipamentos e entradas e saídas.
                  </p>
                </div>
                <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-emerald-700">
                  <span>Abrir Relatórios</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            )}

            {hasGradeCalendario && (
              <button
                type="button"
                onClick={() => onNavigate('grade_calendario')}
                onMouseEnter={modulePrefetch.grade_calendario}
                onFocus={modulePrefetch.grade_calendario}
                className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-teal-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
              >
                <div>
                  <div className="w-11 h-11 rounded-xl bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center group-hover:bg-teal-600 group-hover:text-white transition-colors">
                    <CalendarDays className="w-5 h-5" />
                  </div>
                  <h4 className="font-bold text-base text-slate-900 mt-4 group-hover:text-teal-700 transition-colors">
                    Grade &amp; Calendário
                  </h4>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Critérios anuais, distribuição de aulas, ajuste manual, substituições e calendário letivo.
                  </p>
                </div>
                <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-teal-700">
                  <span>Abrir Módulo</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            )}

            {hasPlanejamento && (
              <button
                type="button"
                onClick={() => onNavigate('planejamento')}
                onMouseEnter={modulePrefetch.planejamento}
                onFocus={modulePrefetch.planejamento}
                className={`group text-left bg-white rounded-2xl border p-5 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between ${
                  planningAlertCount > 0 ? 'border-rose-300 hover:border-rose-400' : 'border-slate-200 hover:border-indigo-400'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center group-hover:bg-indigo-600 group-hover:text-white transition-colors">
                      <ClipboardCheck className="w-5 h-5" />
                    </div>
                    {planningAlertCount > 0 && (
                      <span className="px-2 py-0.5 rounded-lg bg-rose-600 text-white text-[11px] font-black tabular-nums">
                        {planningAlertCount} alerta(s)
                      </span>
                    )}
                  </div>
                  <h4 className="font-bold text-base text-slate-900 mt-4 group-hover:text-indigo-700 transition-colors">
                    Planejamento
                  </h4>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Prazos, atrasos docentes, Planos de Ensino e Planos Quinzenais.
                  </p>
                </div>
                <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-indigo-700">
                  <span>Abrir Planejamento</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            )}

            {hasAgendaDocente && (
              <button
                type="button"
                onClick={() => onNavigate('agenda_docente')}
                onMouseEnter={modulePrefetch.agenda_docente}
                onFocus={modulePrefetch.agenda_docente}
                className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-emerald-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
              >
                <div>
                  <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                    <CalendarClock className="w-5 h-5" />
                  </div>
                  <h4 className="font-bold text-base text-slate-900 mt-4 group-hover:text-emerald-700 transition-colors">
                    Agenda Docente
                  </h4>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Registro livre das atividades diárias e visão semanal consolidada da equipe docente.
                  </p>
                </div>
                <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-emerald-700">
                  <span>Abrir Agenda</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            )}

            {hasSinteseBimestral && (
              <button
                type="button"
                onClick={() => onNavigate('sintese_bimestral')}
                onMouseEnter={modulePrefetch.sintese_bimestral}
                onFocus={modulePrefetch.sintese_bimestral}
                className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-blue-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
              >
                <div>
                  <div className="w-11 h-11 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center group-hover:bg-blue-600 group-hover:text-white transition-colors">
                    <Table2 className="w-5 h-5" />
                  </div>
                  <h4 className="font-bold text-base text-slate-900 mt-4 group-hover:text-blue-700 transition-colors">
                    Síntese Bimestral
                  </h4>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Planilha colaborativa de médias bimestrais, conferência Sala do Futuro, Conselho de Classe e Espelho SED.
                  </p>
                </div>
                <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-blue-700">
                  <span>Abrir Síntese</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            )}

            {hasTutoria && (
              <button
                type="button"
                onClick={() => onNavigate('tutoria')}
                onMouseEnter={modulePrefetch.tutoria}
                onFocus={modulePrefetch.tutoria}
                className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-purple-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="w-11 h-11 rounded-xl bg-purple-50 border border-purple-200 text-purple-700 flex items-center justify-center group-hover:bg-purple-600 group-hover:text-white transition-colors">
                      <HeartHandshake className="w-5 h-5" />
                    </div>
                    {renderTutoriaCardBadge(false)}
                  </div>
                  <h4 className="font-bold text-base text-slate-900 mt-4 group-hover:text-purple-700 transition-colors">
                    Tutoria
                  </h4>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Acompanhamento de tutorados, Projeto de Vida, atendimentos e ficha oficial PEI.
                  </p>
                </div>
                <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-purple-700">
                  <span>Abrir Tutoria</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            )}

            {hasEducacaoEspecial && (
              <button
                type="button"
                onClick={() => onNavigate('educacao_especial')}
                onMouseEnter={modulePrefetch.educacao_especial}
                onFocus={modulePrefetch.educacao_especial}
                className="group text-left bg-white rounded-2xl border border-slate-200 p-5 hover:border-violet-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="w-11 h-11 rounded-xl bg-violet-50 border border-violet-200 text-violet-700 flex items-center justify-center group-hover:bg-violet-600 group-hover:text-white transition-colors">
                      <Accessibility className="w-5 h-5" />
                    </div>
                    {renderEducacaoEspecialBadge()}
                  </div>
                  <h4 className="font-bold text-base text-slate-900 mt-4 group-hover:text-violet-700 transition-colors">
                    Educação Especial
                  </h4>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Inclusão, planos PAEE, atendimentos AEE, devolutivas e Guia DUA por turma.
                  </p>
                </div>
                <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-violet-700">
                  <span>Abrir Educação Especial</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
