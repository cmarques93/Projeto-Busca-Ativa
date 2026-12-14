import React, { useEffect, useMemo, useState } from 'react';
import { jsPDF } from 'jspdf';
import { registrarAuditoria } from '../lib/auditService';
import {
  BookOpen,
  Calendar,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  FileDown,
  HeartHandshake,
  LayoutGrid,
  List,
  Lock,
  MapPin,
  Pencil,
  Plus,
  Repeat,
  Save,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  PrioritizedCurriculumEntry,
  SchoolCalendarEvent,
  SchoolClass,
  Student,
  TeacherAgendaCurriculumLink,
  TeacherAgendaEntry,
  TimetablePeriodDef,
  TimetableWorkspace,
  TutoriaDimensao,
  TutoriaRegistro,
  UserSession,
  canViewConfidentialTutoria,
} from '../types';
import { planningFirestoreService } from '../lib/planningFirestoreService';
import { tutoriaFirestoreService } from '../lib/tutoriaFirestoreService';
import { isStudentTutorMatch } from '../utils/scheduleUtils';
import { getLocalTodayISO } from '../utils/dateUtils';
import {
  readCalendarFromLocalStorage,
  resolveEffectiveWeekdayForDate,
} from '../utils/calendarUtils';
import {
  buildTeacherBlocksMap,
  getEffectiveSchoolPeriods,
  normalizeTeacherKey,
} from '../utils/timetableEngine';
import { getLocalTodayStr } from '../utils/reportCalculator';
import {
  BIMESTER_LABELS,
  analyzeTeacherTeamProfile,
  extractGradeSeriesFromClassName,
  formatIsoDateBr,
  isSaebApplicableDiscipline,
  isSameDiscipline,
  isSameSeries,
  normalizeTextKey,
  sortCurriculaEntries,
} from '../utils/planningUtils';
import { ModuleHeaderShell, ModuleTabItem } from './ModuleLayout';
import { InfoTooltip } from './InfoTooltip';
import { getActiveAcademicYear, matchesAcademicYear } from '../lib/academicYearState';
import { useAcademicYear } from '../contexts/AcademicYearContext';

export type TeacherAgendaTabId = 'hub' | 'minha_agenda' | 'equipe_hoje' | 'visao_semanal';

interface TeacherAgendaModuleProps {
  schoolId: string;
  schoolName?: string;
  currentUser: UserSession;
  classes?: SchoolClass[];
  students?: Student[];
  workspace?: TimetableWorkspace | null;
  calendarEvents?: SchoolCalendarEvent[];
  activeAcademicYear?: number;
  initialTab?: TeacherAgendaTabId;
  resetToHubKey?: number;
  onOpenTutoria?: () => void;
}

const WEEKDAYS = [
  { id: 1, short: 'Seg', label: 'Segunda-feira' },
  { id: 2, short: 'Ter', label: 'Terça-feira' },
  { id: 3, short: 'Qua', label: 'Quarta-feira' },
  { id: 4, short: 'Qui', label: 'Quinta-feira' },
  { id: 5, short: 'Sex', label: 'Sexta-feira' },
];

function parseIsoLocal(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDaysIso(iso: string, delta: number): string {
  const dt = parseIsoLocal(iso);
  dt.setDate(dt.getDate() + delta);
  return toIsoDate(dt);
}

function getMondayOfWeek(iso: string): Date {
  const dt = parseIsoLocal(iso);
  const dow = dt.getDay(); // 0=Dom..6=Sáb
  const diff = dow === 0 ? -6 : 1 - dow;
  dt.setDate(dt.getDate() + diff);
  return dt;
}

function getWeekdayNumber(
  iso: string,
  calendarEvents?: SchoolCalendarEvent[]
): number {
  const effectiveDow = resolveEffectiveWeekdayForDate(iso, null, calendarEvents).dayOfWeek;
  return effectiveDow === 0 ? 7 : effectiveDow; // 1=Seg..5=Sex (ou dia equivalente em Sábado Letivo), 6=Sáb, 7=Dom
}

function matchesDateOrRecurrence(
  entry: TeacherAgendaEntry,
  targetIso: string,
  calendarEvents?: SchoolCalendarEvent[]
): boolean {
  if (entry.data === targetIso) return true;
  if (entry.recorrente && entry.diaSemana) {
    return entry.diaSemana === getWeekdayNumber(targetIso, calendarEvents);
  }
  return false;
}

/**
 * Vincula qualquer registro (novo ou legado com hora relógio) ao período exato da Grade de Aulas.
 */
function resolveEntryPeriod(
  entry: TeacherAgendaEntry,
  periods: TimetablePeriodDef[]
): TimetablePeriodDef | undefined {
  if (entry.periodId) {
    const byId = periods.find(p => p.id === entry.periodId);
    if (byId) return byId;
  }
  if (typeof entry.periodNumber === 'number' && entry.periodNumber > 0) {
    const byNum = periods.find(p => !p.isBreak && p.number === entry.periodNumber);
    if (byNum) return byNum;
  }
  if (entry.periodoLabel) {
    const key = normalizeTextKey(entry.periodoLabel);
    const byLabel = periods.find(p => normalizeTextKey(p.label) === key);
    if (byLabel) return byLabel;
    const numMatch = entry.periodoLabel.match(/(\d+)\s*[ªº°]?\s*aula/i);
    if (numMatch) {
      const n = Number(numMatch[1]);
      const byParsedNum = periods.find(p => !p.isBreak && p.number === n);
      if (byParsedNum) return byParsedNum;
    }
  }
  if (entry.horaInicio) {
    const byStart = periods.find(p => p.start === entry.horaInicio);
    if (byStart) return byStart;
    const byRange = periods.find(
      p => p.start && p.end && entry.horaInicio >= p.start && entry.horaInicio < p.end
    );
    if (byRange) return byRange;
  }
  return periods.find(p => !p.isBreak) || periods[0];
}

function getPeriodSortIndex(entry: TeacherAgendaEntry, periods: TimetablePeriodDef[]): number {
  const matched = resolveEntryPeriod(entry, periods);
  if (!matched) return 999;
  const idx = periods.findIndex(p => p.id === matched.id);
  return idx >= 0 ? idx : 999;
}

interface SlotScheduleContext {
  kind: 'aula' | 'substituicao' | 'bloqueio' | 'livre';
  title: string;
  subtitle?: string;
  discipline?: string;
  className?: string;
  anoSerie?: string;
}

export const TeacherAgendaModule: React.FC<TeacherAgendaModuleProps> = ({
  schoolId,
  schoolName = 'Unidade Escolar',
  currentUser,
  classes = [],
  students = [],
  workspace,
  calendarEvents,
  activeAcademicYear,
  initialTab = 'hub',
  resetToHubKey = 0,
  onOpenTutoria,
}) => {
  const effectiveCalendarEvents = useMemo(
    () =>
      calendarEvents && calendarEvents.length > 0
        ? calendarEvents
        : readCalendarFromLocalStorage(schoolId)?.events || [],
    [calendarEvents, schoolId]
  );
  const { activeYear: globalActiveYear, isArchived } = useAcademicYear();
  const effectiveYear = globalActiveYear || activeAcademicYear || getActiveAcademicYear();
  const isTeacher = currentUser.role === 'professor';
  const [activeTab, setActiveTab] = useState<TeacherAgendaTabId>(() =>
    currentUser.role === 'professor' ? 'minha_agenda' : initialTab
  );
  const [plannerLayout, setPlannerLayout] = useState<'semanal' | 'diario'>('semanal');
  const [entries, setEntries] = useState<TeacherAgendaEntry[]>(() =>
    planningFirestoreService
      .getCachedAgenda(schoolId)
      .filter(e => matchesAcademicYear(e.anoLetivo, effectiveYear))
  );
  const [curricula, setCurricula] = useState<PrioritizedCurriculumEntry[]>(() =>
    planningFirestoreService
      .getCachedCurricula(schoolId)
      .filter(c => matchesAcademicYear(c.anoLetivo, effectiveYear))
  );

  // Selected date & filters
  const [selectedDate, setSelectedDate] = useState<string>(getLocalTodayStr());
  const [staffSearch, setStaffSearch] = useState('');
  const [weeklyTeacherFilter, setWeeklyTeacherFilter] = useState<string>('all');

  // Slot Editor Modal state (orientado pela Grade de Aulas, sem hora relógio)
  const [slotModalOpen, setSlotModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formDate, setFormDate] = useState<string>(getLocalTodayStr());
  const [formPeriodId, setFormPeriodId] = useState<string>('');
  const [formDescricao, setFormDescricao] = useState('');
  const [formLocal, setFormLocal] = useState('');
  const [formRecorrente, setFormRecorrente] = useState(false);
  const [formCurriculoVinculo, setFormCurriculoVinculo] = useState<TeacherAgendaCurriculumLink | undefined>(undefined);
  const [isSaving, setIsSaving] = useState(false);
  const [formFeedback, setFormFeedback] = useState<string | null>(null);

  // Seletor opcional da Base Curricular dentro do editor do Planner
  const [showCurriculumPicker, setShowCurriculumPicker] = useState(false);
  const [selectedCurriculumId, setSelectedCurriculumId] = useState<string>('');
  const [curriculumPickerMode, setCurriculumPickerMode] = useState<'aulas' | 'aes'>('aulas');
  const [curriculumPickerFilter, setCurriculumPickerFilter] = useState<'all' | 'saresp' | 'saeb' | 'pp'>('all');
  const [curriculumSearch, setCurriculumSearch] = useState('');

  useEffect(() => {
    setActiveTab(isTeacher ? 'minha_agenda' : initialTab);
  }, [initialTab, isTeacher]);

  useEffect(() => {
    if (resetToHubKey > 0) {
      setActiveTab(isTeacher ? 'minha_agenda' : 'hub');
    }
  }, [resetToHubKey, isTeacher]);

  useEffect(() => {
    if (isTeacher && activeTab !== 'minha_agenda') {
      setActiveTab('minha_agenda');
    }
  }, [isTeacher, activeTab]);

  // Integração com Tutoria PEI (próximos retornos e registro rápido)
  const [tutoriaRegistros, setTutoriaRegistros] = useState<TutoriaRegistro[]>([]);
  const [quickTutoriaOpen, setQuickTutoriaOpen] = useState(false);
  const [quickTutoriaStudentId, setQuickTutoriaStudentId] = useState('');
  const [quickTutoriaDate, setQuickTutoriaDate] = useState<string>(getLocalTodayISO());
  const [quickTutoriaDimensao, setQuickTutoriaDimensao] = useState<TutoriaDimensao>('academica');
  const [quickTutoriaResumo, setQuickTutoriaResumo] = useState('');
  const [quickTutoriaCombinados, setQuickTutoriaCombinados] = useState('');
  const [quickTutoriaRetorno, setQuickTutoriaRetorno] = useState('');
  const [quickTutoriaSigiloso, setQuickTutoriaSigiloso] = useState(false);
  const [savingQuickTutoria, setSavingQuickTutoria] = useState(false);
  const [quickTutoriaMsg, setQuickTutoriaMsg] = useState<string | null>(null);
  const [quickTutoriaError, setQuickTutoriaError] = useState<string | null>(null);

  useEffect(() => {
    const unsubAgenda = planningFirestoreService.subscribeAgenda(schoolId, items => {
      setEntries(items.filter(e => matchesAcademicYear(e.anoLetivo, effectiveYear)));
    });
    const unsubCurricula = planningFirestoreService.subscribeCurricula(schoolId, items => {
      setCurricula(items.filter(c => matchesAcademicYear(c.anoLetivo, effectiveYear)));
    });
    const unsubTutoria = tutoriaFirestoreService.subscribeRegistros(
      schoolId,
      items => setTutoriaRegistros(items),
      effectiveYear
    );
    return () => {
      unsubAgenda();
      unsubCurricula();
      unsubTutoria();
    };
  }, [schoolId, effectiveYear]);

  const myTutorados = useMemo(() => {
    const active = students.filter(
      s => s.status !== 'transferido' && matchesAcademicYear(s.anoLetivo, effectiveYear)
    );
    return active
      .filter(s => isStudentTutorMatch(s, currentUser.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [students, effectiveYear, currentUser.name]);

  const upcomingTutoriaReturns = useMemo(() => {
    const today = getLocalTodayISO();
    const myIds = new Set(myTutorados.map(s => s.id));
    if (myIds.size === 0) return [];
    return tutoriaRegistros
      .filter(
        r =>
          Boolean(r.proximoRetorno && r.proximoRetorno >= today) &&
          canViewConfidentialTutoria(r, currentUser) &&
          (myIds.has(r.studentId) || r.tutorId === currentUser.id)
      )
      .sort((a, b) => (a.proximoRetorno || '').localeCompare(b.proximoRetorno || ''))
      .slice(0, 4);
  }, [tutoriaRegistros, myTutorados, currentUser]);

  const handleOpenQuickTutoria = (studentId?: string) => {
    const defaultId = studentId || myTutorados[0]?.id || (!isTeacher ? students[0]?.id : '') || '';
    setQuickTutoriaStudentId(defaultId);
    setQuickTutoriaDate(selectedDate || getLocalTodayISO());
    setQuickTutoriaDimensao('academica');
    setQuickTutoriaResumo('');
    setQuickTutoriaCombinados('');
    setQuickTutoriaRetorno('');
    setQuickTutoriaSigiloso(false);
    setQuickTutoriaMsg(null);
    setQuickTutoriaError(null);
    setQuickTutoriaOpen(true);
  };

  const handleSaveQuickTutoria = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isArchived) return;
    const stu = students.find(s => s.id === quickTutoriaStudentId);
    if (!stu || !quickTutoriaResumo.trim()) return;
    setSavingQuickTutoria(true);
    setQuickTutoriaError(null);
    try {
      await tutoriaFirestoreService.saveRegistro(
        schoolId,
        {
          anoLetivo: effectiveYear,
          studentId: stu.id,
          studentName: stu.name,
          classId: stu.classId,
          className: stu.className,
          tutorId: currentUser.id,
          tutorName: stu.tutor || currentUser.name,
          data: quickTutoriaDate || getLocalTodayISO(),
          dimensao: quickTutoriaDimensao,
          resumo: quickTutoriaResumo.trim(),
          combinados: quickTutoriaCombinados.trim(),
          proximoRetorno: quickTutoriaRetorno || undefined,
          sigiloso: quickTutoriaSigiloso,
        },
        currentUser
      );
      setQuickTutoriaOpen(false);
      setQuickTutoriaMsg(`Atendimento de tutoria salvo para ${stu.name}.`);
      window.setTimeout(() => setQuickTutoriaMsg(null), 3500);
    } catch (err: any) {
      setQuickTutoriaError(
        err?.message || 'Não foi possível salvar o atendimento de tutoria. Tente novamente.'
      );
    } finally {
      setSavingQuickTutoria(false);
    }
  };

  // Grade de aulas real da escola (1ª Aula, 2ª Aula, Intervalo, 3ª Aula, ..., Almoço, ..., 9ª Aula)
  const effectivePeriods = useMemo<TimetablePeriodDef[]>(
    () => getEffectiveSchoolPeriods(workspace || undefined),
    [workspace]
  );

  const teachingPeriods = useMemo(
    () => effectivePeriods.filter(p => !p.isBreak && p.number > 0),
    [effectivePeriods]
  );

  const sortedCurricula = useMemo(() => sortCurriculaEntries(curricula), [curricula]);

  // Análise integral das aulas atribuídas em Grade Curricular & Calendário Letivo > Equipe
  const myTeamAnalysis = useMemo(
    () =>
      analyzeTeacherTeamProfile({
        workspace,
        classes,
        curricula: sortedCurricula,
        user: currentUser,
      }),
    [workspace, classes, sortedCurricula, currentUser]
  );

  // Mapa de bloqueios ATPCA e Multiplica configurados em Equipe
  const teacherBlocksMap = useMemo(() => {
    if (!workspace) return new Map<string, { slots: Set<string>; reasons: Map<string, string> }>();
    return buildTeacherBlocksMap(
      workspace.teachers || [],
      workspace.atpcaRules || [],
      effectivePeriods
    );
  }, [workspace, effectivePeriods]);

  const weekDates = useMemo(() => {
    const monday = getMondayOfWeek(selectedDate);
    const list: Array<{
      id: number;
      short: string;
      label: string;
      iso: string;
      equivalentLabel?: string | null;
      isSaturdayLetivo?: boolean;
    }> = WEEKDAYS.map((w, idx) => {
      const dt = new Date(monday);
      dt.setDate(monday.getDate() + idx);
      const iso = toIsoDate(dt);
      const info = resolveEffectiveWeekdayForDate(iso, null, effectiveCalendarEvents);
      return {
        ...w,
        iso,
        equivalentLabel: info.equivalentWeekdayLabel,
        isSaturdayLetivo: false,
      };
    });

    // Inclui Sábado Letivo (ou sábado selecionado) na semana com sua grade equivalente do Calendário Letivo
    const satDt = new Date(monday);
    satDt.setDate(monday.getDate() + 5);
    const satIso = toIsoDate(satDt);
    const satInfo = resolveEffectiveWeekdayForDate(satIso, null, effectiveCalendarEvents);
    if (satInfo.isSaturdayLetivo || selectedDate === satIso) {
      list.push({
        id: satInfo.dayOfWeek,
        short: 'Sáb',
        label: satInfo.isSaturdayLetivo ? 'Sábado Letivo' : 'Sábado',
        iso: satIso,
        equivalentLabel: satInfo.equivalentWeekdayLabel,
        isSaturdayLetivo: satInfo.isSaturdayLetivo,
      });
    }
    return list;
  }, [selectedDate, effectiveCalendarEvents]);

  const activeCurriculum = useMemo(() => {
    if (sortedCurricula.length === 0) return undefined;
    if (selectedCurriculumId) {
      const found = sortedCurricula.find(c => c.id === selectedCurriculumId);
      if (found) return found;
    }
    return myTeamAnalysis.matchingCurricula[0] || sortedCurricula[0];
  }, [sortedCurricula, selectedCurriculumId, myTeamAnalysis.matchingCurricula]);

  const activeCurriculumSaeb = useMemo(
    () => isSaebApplicableDiscipline(activeCurriculum?.componenteCurricular),
    [activeCurriculum?.componenteCurricular]
  );

  // Resolve o contexto automático (Aula na Grade / Substituição / ATPCA / Multiplica / Livre) para um (dia, período)
  const getTeacherSlotContext = (
    isoDate: string,
    period: TimetablePeriodDef,
    nameKeys: Set<string>
  ): SlotScheduleContext => {
    if (period.isBreak) {
      return { kind: 'livre', title: period.label };
    }
    const dow = getWeekdayNumber(isoDate, effectiveCalendarEvents);

    // 1. Substituição confirmada para este dia e aula
    const sub = (workspace?.substitutions || []).find(
      s =>
        s.status === 'confirmada' &&
        s.date === isoDate &&
        (s.periodId === period.id || s.periodNumber === period.number) &&
        nameKeys.has(normalizeTeacherKey(s.substituteTeacherName))
    );
    if (sub) {
      return {
        kind: 'substituicao',
        title: `Substituição · ${sub.discipline}`,
        subtitle: `${sub.className} (Prof. ${sub.absentTeacherName})`,
        discipline: sub.discipline,
        className: sub.className,
        anoSerie: extractGradeSeriesFromClassName(sub.className),
      };
    }

    // 2. Aula regular alocada na Grade Curricular
    const cell = (workspace?.cells || []).find(
      c =>
        c.dayOfWeek === dow &&
        (c.periodId === period.id || (c.periodNumber > 0 && c.periodNumber === period.number)) &&
        c.teacherName &&
        nameKeys.has(normalizeTeacherKey(c.teacherName))
    );
    if (cell) {
      const disc = cell.discipline || cell.fixedLabel || 'Aula';
      return {
        kind: 'aula',
        title: `${disc} · ${cell.className}`,
        subtitle: extractGradeSeriesFromClassName(cell.className),
        discipline: disc,
        className: cell.className,
        anoSerie: extractGradeSeriesFromClassName(cell.className),
      };
    }

    // 3. Bloqueio de ATPCA ou Multiplica configurado em Equipe
    for (const nk of nameKeys) {
      const blocks = teacherBlocksMap.get(nk);
      const slotKey = `${dow}|${period.number}`;
      if (blocks?.slots.has(slotKey)) {
        return {
          kind: 'bloqueio',
          title: blocks.reasons.get(slotKey) || 'ATPCA / Multiplica',
          subtitle: 'Configurado em Equipe',
        };
      }
    }

    return {
      kind: 'livre',
      title: 'Janela / Estudo',
    };
  };

  const isMyAgendaEntry = (entry: TeacherAgendaEntry): boolean => {
    if (entry.professorId && currentUser.id && entry.professorId === currentUser.id) {
      return true;
    }
    return myTeamAnalysis.matchedNameKeys.has(normalizeTeacherKey(entry.professorNome));
  };

  // Minhas anotações para um (isoDate, periodId) específico
  const getMyEntriesForSlot = (isoDate: string, period: TimetablePeriodDef): TeacherAgendaEntry[] => {
    return entries.filter(e => {
      if (!isMyAgendaEntry(e)) return false;
      if (!matchesDateOrRecurrence(e, isoDate, effectiveCalendarEvents)) return false;
      const resolved = resolveEntryPeriod(e, effectivePeriods);
      return resolved?.id === period.id;
    });
  };

  // Todos os professores conhecidos (Equipe + Grade + Agenda)
  const allTeachersList = useMemo(() => {
    const map = new Map<string, string>();
    (workspace?.teachers || []).forEach(t => {
      const k = normalizeTeacherKey(t.name);
      if (k && !map.has(k)) map.set(k, t.name);
    });
    entries.forEach(e => {
      const k = normalizeTeacherKey(e.professorNome);
      if (k && !map.has(k)) map.set(k, e.professorNome);
    });
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [entries, workspace?.teachers]);

  // Painel da Equipe no dia selecionado (ordenado pela Grade de Aulas)
  const staffDayGroups = useMemo(() => {
    const q = staffSearch.trim().toLowerCase();
    const dayEntries = entries.filter(e =>
      matchesDateOrRecurrence(e, selectedDate, effectiveCalendarEvents)
    );
    const grouped = new Map<string, { teacherName: string; items: TeacherAgendaEntry[] }>();

    for (const e of dayEntries) {
      const key = normalizeTeacherKey(e.professorNome);
      if (!grouped.has(key)) {
        grouped.set(key, { teacherName: e.professorNome, items: [] });
      }
      grouped.get(key)!.items.push(e);
    }

    return Array.from(grouped.values())
      .map(g => ({
        ...g,
        items: g.items.sort(
          (a, b) => getPeriodSortIndex(a, effectivePeriods) - getPeriodSortIndex(b, effectivePeriods)
        ),
      }))
      .filter(g => {
        if (!q) return true;
        return (
          g.teacherName.toLowerCase().includes(q) ||
          g.items.some(
            i =>
              i.descricaoLivre.toLowerCase().includes(q) ||
              (i.periodoLabel || '').toLowerCase().includes(q) ||
              (i.local || '').toLowerCase().includes(q) ||
              (i.curriculoVinculo?.componenteCurricular || '').toLowerCase().includes(q) ||
              (i.curriculoVinculo?.anoSerie || '').toLowerCase().includes(q)
          )
        );
      })
      .sort((a, b) => a.teacherName.localeCompare(b.teacherName, 'pt-BR'));
  }, [entries, selectedDate, staffSearch, effectivePeriods, effectiveCalendarEvents]);

  const todayAllCount = useMemo(() => {
    const today = getLocalTodayStr();
    return entries.filter(e => matchesDateOrRecurrence(e, today, effectiveCalendarEvents)).length;
  }, [entries, effectiveCalendarEvents]);

  const myTodayCount = useMemo(() => {
    const today = getLocalTodayStr();
    return entries.filter(
      e =>
        isMyAgendaEntry(e) &&
        matchesDateOrRecurrence(e, today, effectiveCalendarEvents)
    ).length;
  }, [entries, myTeamAnalysis.matchedNameKeys, currentUser.id, effectiveCalendarEvents]);

  // Abre o editor do Planner para uma célula específica (Dia × Aula) ou para editar um registro
  const openSlotEditor = (params: {
    isoDate: string;
    period: TimetablePeriodDef;
    entry?: TeacherAgendaEntry;
  }) => {
    const { isoDate, period, entry } = params;
    if (isTeacher && entry && !isMyAgendaEntry(entry)) return;
    const ctx = getTeacherSlotContext(isoDate, period, myTeamAnalysis.matchedNameKeys);

    setFormDate(isoDate);
    setFormPeriodId(period.id);
    setFormFeedback(null);
    setCurriculumSearch('');
    setCurriculumPickerFilter('all');

    if (entry) {
      setEditingId(entry.id);
      setFormDescricao(entry.descricaoLivre);
      setFormLocal(entry.local || ctx.className || '');
      setFormRecorrente(Boolean(entry.recorrente));
      setFormCurriculoVinculo(entry.curriculoVinculo);
      if (entry.curriculoVinculo?.curriculoId) {
        setSelectedCurriculumId(entry.curriculoVinculo.curriculoId);
      }
      setShowCurriculumPicker(false);
    } else {
      setEditingId(null);
      setFormDescricao('');
      setFormLocal(ctx.className || '');
      setFormRecorrente(false);
      setFormCurriculoVinculo(undefined);

      // Tenta selecionar automaticamente o Guia Curricular exato para a disciplina/série desta aula da Grade
      if (ctx.discipline) {
        const matched = sortedCurricula.find(
          c =>
            isSameDiscipline(c.componenteCurricular, ctx.discipline) &&
            (!ctx.anoSerie || isSameSeries(c.anoSerie, ctx.anoSerie))
        );
        if (matched) {
          setSelectedCurriculumId(matched.id);
          setShowCurriculumPicker(true);
        } else {
          setShowCurriculumPicker(sortedCurricula.length > 0 && ctx.kind === 'aula');
        }
      } else {
        setShowCurriculumPicker(false);
      }
    }

    setSlotModalOpen(true);
  };

  const closeSlotEditor = () => {
    setSlotModalOpen(false);
    setEditingId(null);
    setFormFeedback(null);
  };

  const selectedFormPeriod = useMemo(
    () => effectivePeriods.find(p => p.id === formPeriodId) || teachingPeriods[0] || effectivePeriods[0],
    [effectivePeriods, teachingPeriods, formPeriodId]
  );

  const selectedFormSlotContext = useMemo(() => {
    if (!selectedFormPeriod) return { kind: 'livre' as const, title: 'Janela / Estudo' };
    return getTeacherSlotContext(formDate, selectedFormPeriod, myTeamAnalysis.matchedNameKeys);
  }, [formDate, selectedFormPeriod, myTeamAnalysis.matchedNameKeys, workspace, teacherBlocksMap]);

  // Insere uma aula do Currículo Priorizado no texto livre da célula do Planner
  const handlePickLessonForPlanner = (
    curriculum: PrioritizedCurriculumEntry,
    aula: PrioritizedCurriculumEntry['aulas'][number]
  ) => {
    const saebOk = isSaebApplicableDiscipline(curriculum.componenteCurricular);
    const focoSaresp = Boolean(aula.cobrancaSaresp || aula.descritorSaresp?.trim());
    const focoSaeb = saebOk && Boolean(aula.cobrancaSaeb || aula.descritorSaeb?.trim());
    const focoProvaPaulista = Boolean(aula.cobrancaProvaPaulista || aula.descritorProvaPaulista?.trim());

    const tags: string[] = [];
    if (focoSaresp) tags.push('SARESP');
    if (focoSaeb) tags.push('SAEB');
    if (focoProvaPaulista) tags.push('Prova Paulista');

    const parts: string[] = [
      `Aula ${aula.numero}: ${aula.titulo || aula.conteudo}`,
    ];
    if (aula.objetivos?.trim()) parts.push(`Objetivo: ${aula.objetivos.trim()}`);
    if (aula.habilidadePaulista?.trim()) parts.push(`Habilidade: ${aula.habilidadePaulista.trim()}`);
    if (tags.length > 0) parts.push(`[${tags.join(' · ')}]`);

    const snippet = parts.join(' — ');
    setFormDescricao(prev => (prev.trim() ? `${prev.trim()}\n${snippet}` : snippet));
    setFormCurriculoVinculo({
      curriculoId: curriculum.id,
      componenteCurricular: curriculum.componenteCurricular,
      anoSerie: curriculum.anoSerie,
      bimestre: curriculum.bimestre,
      aulaNumero: aula.numero,
      aulaTitulo: aula.titulo || aula.conteudo,
      focoSaresp,
      focoSaeb,
      focoProvaPaulista,
    });
    setFormFeedback(`Aula ${aula.numero} inserida no planner.`);
  };

  // Insere uma Aprendizagem Essencial no texto livre da célula do Planner
  const handlePickAeForPlanner = (
    curriculum: PrioritizedCurriculumEntry,
    ae: PrioritizedCurriculumEntry['aprendizagensEssenciais'][number]
  ) => {
    const saebOk = isSaebApplicableDiscipline(curriculum.componenteCurricular);
    const focoSaresp = Boolean(ae.focoSaresp || ae.descritorSaresp?.trim());
    const focoSaeb = saebOk && Boolean(ae.focoSaeb || ae.descritorSaeb?.trim());
    const focoProvaPaulista = Boolean(ae.focoProvaPaulista || ae.descritorProvaPaulista?.trim());

    const tags: string[] = [];
    if (focoSaresp) tags.push('SARESP');
    if (focoSaeb) tags.push('SAEB');
    if (focoProvaPaulista) tags.push('Prova Paulista');

    const header = `${ae.codigo ? `${ae.codigo}: ` : ''}${ae.descricao}`;
    const snippet = tags.length > 0 ? `${header} [${tags.join(' · ')}]` : header;

    setFormDescricao(prev => (prev.trim() ? `${prev.trim()}\n${snippet}` : snippet));
    setFormCurriculoVinculo({
      curriculoId: curriculum.id,
      componenteCurricular: curriculum.componenteCurricular,
      anoSerie: curriculum.anoSerie,
      bimestre: curriculum.bimestre,
      aprendizagemCodigo: ae.codigo || 'AE',
      focoSaresp,
      focoSaeb,
      focoProvaPaulista,
    });
    setFormFeedback(`${ae.codigo || 'Aprendizagem Essencial'} inserida no planner.`);
  };

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isArchived) return;
    if (!formDescricao.trim() || !selectedFormPeriod) return;

    setIsSaving(true);
    setFormFeedback(null);
    try {
      const now = new Date().toISOString();
      const existing = editingId ? entries.find(it => it.id === editingId) : undefined;
      if (isTeacher && existing && !isMyAgendaEntry(existing)) return;
      const payload: TeacherAgendaEntry = {
        id: editingId || `agdoc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        schoolId,
        anoLetivo: effectiveYear,
        professorId: currentUser.id,
        professorNome: existing?.professorNome || myTeamAnalysis.canonicalName || currentUser.name,
        data: formDate,
        diaSemana: getWeekdayNumber(formDate, effectiveCalendarEvents),
        recorrente: formRecorrente,
        periodId: selectedFormPeriod.id,
        periodNumber: selectedFormPeriod.number,
        horaInicio: selectedFormPeriod.start || '07:00',
        horaFim: selectedFormPeriod.end || undefined,
        periodoLabel: selectedFormPeriod.label,
        descricaoLivre: formDescricao.trim(),
        local: formLocal.trim() || undefined,
        ...(formCurriculoVinculo ? { curriculoVinculo: formCurriculoVinculo } : {}),
        concluido: existing?.concluido || false,
        criadoEm: existing?.criadoEm || now,
        atualizadoEm: now,
      };
      await planningFirestoreService.saveAgendaEntry(schoolId, payload);
      closeSlotEditor();
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleDone = async (entry: TeacherAgendaEntry, ev?: React.MouseEvent) => {
    if (ev) ev.stopPropagation();
    if (isArchived) return;
    if (isTeacher && !isMyAgendaEntry(entry)) return;
    await planningFirestoreService.saveAgendaEntry(schoolId, {
      ...entry,
      anoLetivo: entry.anoLetivo || effectiveYear,
      concluido: !entry.concluido,
      atualizadoEm: new Date().toISOString(),
    });
  };

  const handleDeleteEntry = async (entryId: string, ev?: React.MouseEvent) => {
    if (ev) ev.stopPropagation();
    if (isArchived) return;
    const target = entries.find(it => it.id === entryId);
    if (isTeacher && target && !isMyAgendaEntry(target)) return;
    await planningFirestoreService.deleteAgendaEntry(schoolId, entryId);
    if (editingId === entryId) {
      closeSlotEditor();
    }
  };

  // Metadados curriculares limpos (sem caixas/pílulas empilhadas)
  const renderCurriculumMetaInline = (link?: TeacherAgendaCurriculumLink) => {
    if (!link) return null;
    const saebOk = isSaebApplicableDiscipline(link.componenteCurricular);
    const focusList: string[] = [];
    if (link.focoSaresp) focusList.push('SARESP');
    if (saebOk && link.focoSaeb) focusList.push('SAEB');
    if (link.focoProvaPaulista) focusList.push('Prova Paulista');

    return (
      <div className="text-[10px] leading-snug text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-1">
        <span className="font-semibold text-emerald-700">
          {link.componenteCurricular} · {link.anoSerie}
          {link.aulaNumero ? ` · Aula ${link.aulaNumero}` : link.aprendizagemCodigo ? ` · ${link.aprendizagemCodigo}` : ''}
        </span>
        {focusList.length > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-amber-800">{focusList.join(' / ')}</span>
          </>
        )}
      </div>
    );
  };

  // Exportação do Planner em PDF no formato real: Grade de Aulas × Seg–Sex
  const handleExportPlannerPdf = (teacherFilterName?: string) => {
    void registrarAuditoria(
      'EXPORTOU_PDF',
      'agenda_docente',
      `planner_${weekDates[0].iso}`,
      `Exportação em PDF do Planner Docente (semana ${weekDates[0].iso}, escopo: ${teacherFilterName || 'equipe'}).`
    );
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const pageW = pdf.internal.pageSize.getWidth();
    const margin = 10;

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(13);
    pdf.text(`Planner Semanal por Grade de Aulas — ${schoolName}`, margin, 13);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    const scopeLabel =
      teacherFilterName && teacherFilterName !== 'all'
        ? `Docente: ${teacherFilterName}`
        : 'Toda a Equipe';
    pdf.text(
      `Semana: ${formatIsoDateBr(weekDates[0].iso)} a ${formatIsoDateBr(weekDates[weekDates.length - 1].iso)}   |   ${scopeLabel}`,
      margin,
      19
    );

    const periodColW = 24;
    const dayColW = (pageW - margin * 2 - periodColW) / Math.max(1, weekDates.length);
    const headerY = 24;
    const headerH = 8;

    // Cabeçalho da tabela
    pdf.setFillColor(241, 245, 249);
    pdf.setDrawColor(203, 213, 225);
    pdf.rect(margin, headerY, periodColW, headerH, 'FD');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.5);
    pdf.text('Aula', margin + periodColW / 2, headerY + 5.3, { align: 'center' });

    weekDates.forEach((day, idx) => {
      const x = margin + periodColW + idx * dayColW;
      pdf.setFillColor(241, 245, 249);
      pdf.rect(x, headerY, dayColW, headerH, 'FD');
      const eqSuffix = day.isSaturdayLetivo && day.equivalentLabel ? ` (${day.equivalentLabel.slice(0, 3)})` : '';
      pdf.text(`${day.short}${eqSuffix} · ${formatIsoDateBr(day.iso).slice(0, 5)}`, x + dayColW / 2, headerY + 5.3, {
        align: 'center',
      });
    });

    const rows = teachingPeriods.length > 0 ? teachingPeriods : effectivePeriods;
    const availableH = 196 - (headerY + headerH);
    const rowH = Math.max(15, Math.min(22, availableH / Math.max(1, rows.length)));

    const filterKeys = new Set<string>();
    if (teacherFilterName && teacherFilterName !== 'all') {
      filterKeys.add(normalizeTeacherKey(teacherFilterName));
      const prof = (workspace?.teachers || []).find(
        t => normalizeTeacherKey(t.name) === normalizeTeacherKey(teacherFilterName)
      );
      if (prof?.name) filterKeys.add(normalizeTeacherKey(prof.name));
    }

    let y = headerY + headerH;
    rows.forEach(period => {
      if (y + rowH > 202) return;
      pdf.setFillColor(248, 250, 252);
      pdf.rect(margin, y, periodColW, rowH, 'FD');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(8);
      pdf.text(period.label, margin + periodColW / 2, y + 6, { align: 'center' });

      weekDates.forEach((day, dIdx) => {
        const x = margin + periodColW + dIdx * dayColW;
        pdf.setFillColor(255, 255, 255);
        pdf.rect(x, y, dayColW, rowH, 'FD');

        const cellEntries = entries.filter(e => {
          if (!matchesDateOrRecurrence(e, day.iso, effectiveCalendarEvents)) return false;
          if (filterKeys.size > 0 && !filterKeys.has(normalizeTeacherKey(e.professorNome))) return false;
          const resolved = resolveEntryPeriod(e, effectivePeriods);
          return resolved?.id === period.id;
        });

        let lineY = y + 4.5;
        if (filterKeys.size > 0) {
          const ctx = getTeacherSlotContext(day.iso, period, filterKeys);
          if (ctx.kind !== 'livre') {
            pdf.setFont('helvetica', 'bold');
            pdf.setFontSize(7.2);
            const ctxLines = pdf.splitTextToSize(ctx.title, dayColW - 3).slice(0, 1);
            pdf.text(ctxLines, x + 1.5, lineY);
            lineY += 3.5;
          }
        }

        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(7);
        cellEntries.slice(0, 2).forEach(item => {
          if (lineY > y + rowH - 2) return;
          const prefix = filterKeys.size === 0 ? `${item.professorNome.split(' ')[0]}: ` : '';
          const txt = `${prefix}${item.descricaoLivre}`;
          const lines = pdf.splitTextToSize(txt, dayColW - 3).slice(0, 2);
          pdf.text(lines, x + 1.5, lineY);
          lineY += lines.length * 3.1 + 1;
        });
      });

      y += rowH;
    });

    pdf.save(`Planner_Docente_${weekDates[0].iso}.pdf`);
  };

  // Resumo limpo das atribuições analisadas de Grade Curricular & Calendário Letivo > Equipe
  const myAttributionSummaryText = useMemo(() => {
    if (myTeamAnalysis.assignments.length === 0 && myTeamAnalysis.disciplines.length === 0) {
      return '';
    }
    const byDisc = new Map<string, string[]>();
    myTeamAnalysis.assignments.forEach(a => {
      if (!byDisc.has(a.discipline)) byDisc.set(a.discipline, []);
      byDisc.get(a.discipline)!.push(a.className);
    });
    if (byDisc.size > 0) {
      return Array.from(byDisc.entries())
        .map(([disc, clsList]) => `${disc} (${clsList.join(', ')})`)
        .join(' · ');
    }
    return myTeamAnalysis.disciplines.join(' · ');
  }, [myTeamAnalysis]);

  const moduleTabs: ModuleTabItem[] = useMemo(
    () => [
      {
        id: 'minha_agenda',
        label: 'Meu Planner',
        description:
          'Planner docente organizado pela grade de aulas da escola, integrado às suas turmas atribuídas em Equipe e ao Currículo Priorizado.',
        actionLabel: 'Abrir Meu Planner',
        tone: 'indigo',
        icon: <LayoutGrid className="w-5 h-5" />,
        badge: myTodayCount > 0 ? `${myTodayCount} hoje` : undefined,
      },
      ...(!isTeacher
        ? [
            {
              id: 'equipe_hoje',
              label: 'Painel da Equipe',
              description:
                'Acompanhe por período de aula as atividades registradas pelos professores na data selecionada.',
              actionLabel: 'Ver Equipe Hoje',
              tone: 'emerald' as const,
              icon: <Users className="w-5 h-5" />,
              badge: todayAllCount > 0 ? `${todayAllCount} hoje` : undefined,
            },
            {
              id: 'visao_semanal',
              label: 'Planner da Equipe',
              description:
                'Grade semanal consolidada por aula (Segunda a Sexta) por professor ou equipe completa, com exportação em PDF.',
              actionLabel: 'Ver Semana',
              tone: 'blue' as const,
              icon: <CalendarDays className="w-5 h-5" />,
            },
          ]
        : []),
    ],
    [myTodayCount, todayAllCount, isTeacher]
  );

  // Chaves do professor selecionado na aba Visão Semanal (para exibir Grade/Equipe também lá)
  const weeklySelectedTeacherKeys = useMemo(() => {
    if (weeklyTeacherFilter === 'all') return new Set<string>();
    const analysis = analyzeTeacherTeamProfile({
      workspace,
      classes,
      curricula: sortedCurricula,
      teacherName: weeklyTeacherFilter,
    });
    return analysis.matchedNameKeys;
  }, [weeklyTeacherFilter, workspace, classes, sortedCurricula]);

  return (
    <div className="space-y-5">
      <ModuleHeaderShell
        icon={<Calendar className="w-5 h-5" />}
        title="Agenda Docente"
        helpTitle="Agenda Docente"
        helpContent="O sistema lê automaticamente suas aulas atribuídas em Grade & Calendário > Equipe (disciplinas, turmas, ATPCA e Multiplica). Clique em qualquer aula da semana para anotar livremente ou puxar conteúdos do Currículo Priorizado."
        tabs={moduleTabs}
        activeTabId={activeTab}
        onSelectTab={id => {
          if (isTeacher && id !== 'minha_agenda') {
            setActiveTab('minha_agenda');
            return;
          }
          setActiveTab(id as TeacherAgendaTabId);
        }}
      />

      {/* =================================================================== */}
      {/* ABA 1: MEU PLANNER (GRADE DE AULAS · SEMANAL OU DIÁRIO)             */}
      {/* =================================================================== */}
      {activeTab === 'minha_agenda' && (
        <div className="space-y-4">
          {/* Barra superior do Planner + Resumo das Atribuições analisadas em Equipe */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Navegação de Semana */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setSelectedDate(prev => addDaysIso(prev, -7))}
                    className="p-2 text-slate-600 hover:bg-slate-50 cursor-pointer"
                    title="Semana anterior"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="px-3 py-1.5 text-xs font-semibold text-slate-900 tabular-nums border-x border-slate-200 whitespace-nowrap">
                    {formatIsoDateBr(weekDates[0].iso).slice(0, 5)} a {formatIsoDateBr(weekDates[weekDates.length - 1].iso)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedDate(prev => addDaysIso(prev, 7))}
                    className="p-2 text-slate-600 hover:bg-slate-50 cursor-pointer"
                    title="Próxima semana"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedDate(getLocalTodayStr())}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
                >
                  Hoje
                </button>

                {/* Alternador Planner Semanal / Diário */}
                <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 border border-slate-200/80">
                  <button
                    type="button"
                    onClick={() => setPlannerLayout('semanal')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      plannerLayout === 'semanal'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" /> Semana
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlannerLayout('diario')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      plannerLayout === 'diario'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <List className="w-3.5 h-3.5" /> Dia
                  </button>
                </div>
              </div>

              {/* Ações principais */}
              <div className="flex flex-wrap items-center gap-2">
                {(myTutorados.length > 0 || onOpenTutoria) && (
                  <button
                    type="button"
                    onClick={() => handleOpenQuickTutoria()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-purple-200 bg-purple-50 hover:bg-purple-100 text-xs font-semibold text-purple-800 cursor-pointer whitespace-nowrap"
                  >
                    <HeartHandshake className="w-3.5 h-3.5" /> Tutoria
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleExportPlannerPdf(myTeamAnalysis.canonicalName || currentUser.name)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
                >
                  <FileDown className="w-3.5 h-3.5" /> PDF
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const defaultPeriod = teachingPeriods[0] || effectivePeriods[0];
                    if (defaultPeriod) {
                      openSlotEditor({ isoDate: selectedDate, period: defaultPeriod });
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" /> Nova anotação
                </button>
              </div>
            </div>

            {(upcomingTutoriaReturns.length > 0 || quickTutoriaMsg) && (
              <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <span className="inline-flex items-center gap-1 font-semibold text-purple-800">
                    <HeartHandshake className="w-3.5 h-3.5 text-purple-600" />
                    Retornos de Tutoria:
                  </span>
                  {upcomingTutoriaReturns.map(rec => (
                    <span
                      key={rec.id}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-purple-50 border border-purple-200 text-purple-900 font-medium"
                    >
                      <span>{rec.studentName.split(' ').slice(0, 2).join(' ')}</span>
                      <span className="text-purple-600 font-bold">
                        {rec.proximoRetorno ? formatIsoDateBr(rec.proximoRetorno).slice(0, 5) : ''}
                      </span>
                    </span>
                  ))}
                  {quickTutoriaMsg && (
                    <span className="text-emerald-700 font-semibold">{quickTutoriaMsg}</span>
                  )}
                </div>
                {onOpenTutoria && (
                  <button
                    type="button"
                    onClick={onOpenTutoria}
                    className="text-xs font-semibold text-purple-700 hover:text-purple-900 hover:underline cursor-pointer shrink-0"
                  >
                    Abrir Tutoria
                  </button>
                )}
              </div>
            )}

            {/* Metadados unboxed das aulas atribuídas em Grade Curricular & Calendário Letivo > Equipe */}
            <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                <span className="font-semibold text-slate-800">Atribuições (Equipe):</span>
                {myAttributionSummaryText ? (
                  <span className="text-slate-600">{myAttributionSummaryText}</span>
                ) : (
                  <span className="text-slate-400">
                    Nenhuma turma atribuída ainda.
                  </span>
                )}
                {myTeamAnalysis.areas.length > 0 && (
                  <>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span>Área {myTeamAnalysis.areas.join(', ')}</span>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2 text-slate-500 shrink-0 tabular-nums">
                <span>
                  {myTeamAnalysis.matchingCurricula.length > 0
                    ? `${myTeamAnalysis.matchingCurricula.length} guia(s) curricular(es) compatível(is)`
                    : `${sortedCurricula.length} guia(s) na Base Curricular`}
                </span>
                <InfoTooltip
                  title="Como usar o Planner"
                  content="Clique em qualquer quadrado (Dia × Aula) para anotar livremente o que vai trabalhar, marcar como concluído ou escolher uma aula do Currículo Priorizado."
                />
              </div>
            </div>
          </div>

          {/* MODO A: PLANNER SEMANAL (GRADE DE AULAS × SEG–SEX) */}
          {plannerLayout === 'semanal' && (
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse min-w-[920px] table-fixed">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/80">
                      <th className="w-28 px-3 py-3 text-left text-xs font-semibold text-slate-600 border-r border-slate-200">
                        Grade de Aulas
                      </th>
                      {weekDates.map(day => {
                        const isToday = day.iso === getLocalTodayStr();
                        return (
                          <th
                            key={day.iso}
                            className={`px-3 py-2.5 text-left border-r last:border-r-0 border-slate-200 ${
                              isToday ? 'bg-indigo-50/70' : ''
                            }`}
                          >
                            <div className="flex items-baseline justify-between gap-2">
                              <span className={`text-xs font-bold ${isToday ? 'text-indigo-700' : 'text-slate-900'}`}>
                                {day.label}
                                {day.isSaturdayLetivo && day.equivalentLabel ? (
                                  <span className="ml-1 text-[10px] font-semibold text-indigo-600">
                                    ({day.equivalentLabel.slice(0, 3)})
                                  </span>
                                ) : null}
                              </span>
                              <span
                                className={`text-[11px] tabular-nums font-semibold ${
                                  isToday ? 'text-indigo-600' : 'text-slate-400'
                                }`}
                              >
                                {formatIsoDateBr(day.iso).slice(0, 5)}
                              </span>
                            </div>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/80">
                    {effectivePeriods.map(period => {
                      if (period.isBreak) {
                        const breakEntriesCount = weekDates.reduce(
                          (acc, d) => acc + getMyEntriesForSlot(d.iso, period).length,
                          0
                        );
                        return (
                          <tr key={period.id} className="bg-slate-50/70">
                            <td className="px-3 py-1.5 border-r border-slate-200 align-middle">
                              <div className="text-[11px] font-semibold text-slate-500">{period.label}</div>
                            </td>
                            {weekDates.map(day => {
                              const slotEntries = getMyEntriesForSlot(day.iso, period);
                              return (
                                <td
                                  key={`${period.id}_${day.iso}`}
                                  onClick={() => openSlotEditor({ isoDate: day.iso, period })}
                                  className="px-2.5 py-1.5 border-r last:border-r-0 border-slate-200/80 align-top cursor-pointer hover:bg-slate-100/70 transition-colors group"
                                >
                                  {slotEntries.length > 0 ? (
                                    <div className="space-y-1">
                                      {slotEntries.map(item => (
                                        <div
                                          key={item.id}
                                          onClick={ev => {
                                            ev.stopPropagation();
                                            openSlotEditor({ isoDate: day.iso, period, entry: item });
                                          }}
                                          className="text-[11px] text-slate-700 leading-snug flex items-start gap-1.5 hover:text-indigo-700"
                                        >
                                          <button
                                            type="button"
                                            onClick={ev => handleToggleDone(item, ev)}
                                            className="mt-0.5 text-slate-400 hover:text-emerald-600 shrink-0 cursor-pointer"
                                          >
                                            {item.concluido ? (
                                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                            ) : (
                                              <Circle className="w-3.5 h-3.5" />
                                            )}
                                          </button>
                                          <span className={item.concluido ? 'line-through text-slate-400' : ''}>
                                            {item.descricaoLivre}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  ) : (
                                    <span className="text-[10px] text-slate-400 opacity-0 group-hover:opacity-100 transition-opacity">
                                      {breakEntriesCount === 0 ? '+ Anotar' : '+ Anotar'}
                                    </span>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      }

                      return (
                        <tr key={period.id} className="bg-white">
                          <td className="px-3 py-3 border-r border-slate-200 bg-slate-50/40 align-top">
                            <div className="text-xs font-bold text-slate-900">{period.label}</div>
                            {period.number > 0 && (
                              <div className="text-[10px] text-slate-400 tabular-nums mt-0.5">
                                {period.number}º tempo
                              </div>
                            )}
                          </td>

                          {weekDates.map(day => {
                            const isToday = day.iso === getLocalTodayStr();
                            const ctx = getTeacherSlotContext(day.iso, period, myTeamAnalysis.matchedNameKeys);
                            const slotEntries = getMyEntriesForSlot(day.iso, period);

                            return (
                              <td
                                key={`${period.id}_${day.iso}`}
                                onClick={() => openSlotEditor({ isoDate: day.iso, period })}
                                className={`p-2.5 border-r last:border-r-0 border-slate-200/80 align-top cursor-pointer transition-colors group ${
                                  isToday
                                    ? 'bg-indigo-50/15 hover:bg-indigo-50/35'
                                    : ctx.kind === 'substituicao'
                                    ? 'bg-amber-50/25 hover:bg-amber-50/45'
                                    : ctx.kind === 'bloqueio'
                                    ? 'bg-slate-50/50 hover:bg-slate-100/60'
                                    : 'hover:bg-slate-50/80'
                                }`}
                              >
                                <div className="min-h-[78px] flex flex-col justify-between gap-1.5">
                                  {/* Contexto automático vindo de Equipe / Grade Curricular */}
                                  <div className="space-y-1.5">
                                    <div className="flex items-start justify-between gap-1">
                                      <span
                                        className={`text-[11px] font-semibold leading-tight ${
                                          ctx.kind === 'aula'
                                            ? 'text-slate-900'
                                            : ctx.kind === 'substituicao'
                                            ? 'text-amber-800'
                                            : ctx.kind === 'bloqueio'
                                            ? 'text-indigo-700'
                                            : 'text-slate-400 font-normal'
                                        }`}
                                      >
                                        {ctx.title}
                                      </span>
                                      <Plus className="w-3.5 h-3.5 text-slate-400 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                                    </div>

                                    {/* Anotações livres do professor para esta aula */}
                                    {slotEntries.length > 0 && (
                                      <div className="space-y-1.5 pt-1 border-t border-slate-100">
                                        {slotEntries.map(item => (
                                          <div
                                            key={item.id}
                                            onClick={ev => {
                                              ev.stopPropagation();
                                              openSlotEditor({ isoDate: day.iso, period, entry: item });
                                            }}
                                            className="group/note rounded-md p-1 -mx-1 hover:bg-white transition-colors"
                                          >
                                            <div className="flex items-start gap-1.5">
                                              <button
                                                type="button"
                                                onClick={ev => handleToggleDone(item, ev)}
                                                title={item.concluido ? 'Desmarcar concluído' : 'Marcar como concluído'}
                                                className="mt-0.5 text-slate-400 hover:text-emerald-600 shrink-0 cursor-pointer"
                                              >
                                                {item.concluido ? (
                                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                                ) : (
                                                  <Circle className="w-3.5 h-3.5" />
                                                )}
                                              </button>
                                              <div className="min-w-0 flex-1">
                                                <p
                                                  className={`text-[11px] leading-snug whitespace-pre-wrap line-clamp-3 ${
                                                    item.concluido
                                                      ? 'line-through text-slate-400'
                                                      : 'text-slate-700'
                                                  }`}
                                                >
                                                  {item.descricaoLivre}
                                                </p>
                                                {renderCurriculumMetaInline(item.curriculoVinculo)}
                                                {(item.recorrente || (item.local && item.local !== ctx.className)) && (
                                                  <div className="text-[10px] text-slate-400 flex items-center gap-2 mt-0.5">
                                                    {item.recorrente && (
                                                      <span className="inline-flex items-center gap-0.5 text-indigo-600">
                                                        <Repeat className="w-2.5 h-2.5" /> Semanal
                                                      </span>
                                                    )}
                                                    {item.local && item.local !== ctx.className && (
                                                      <span className="truncate">{item.local}</span>
                                                    )}
                                                  </div>
                                                )}
                                              </div>
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>

                                  {slotEntries.length === 0 && (
                                    <span className="text-[10px] text-slate-400 opacity-0 group-hover:opacity-100 transition-opacity">
                                      Clique para planejar
                                    </span>
                                  )}
                                </div>
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* MODO B: PLANNER DO DIA (LISTA VERTICAL POR AULA DA GRADE) */}
          {plannerLayout === 'diario' && (
            <div className="space-y-3">
              {/* Seletor de dia da semana */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-white rounded-xl border border-slate-200 px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-1">
                  {weekDates.map(day => {
                    const isSelected = day.iso === selectedDate;
                    return (
                      <button
                        key={day.iso}
                        type="button"
                        onClick={() => setSelectedDate(day.iso)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer tabular-nums whitespace-nowrap ${
                          isSelected
                            ? 'bg-indigo-600 text-white'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {day.short} · {formatIsoDateBr(day.iso).slice(0, 5)}
                      </button>
                    );
                  })}
                </div>
                <input
                  type="date"
                  value={selectedDate}
                  onChange={e => setSelectedDate(e.target.value || getLocalTodayStr())}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-800"
                />
              </div>

              <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-200/80 overflow-hidden">
                {effectivePeriods.map(period => {
                  const ctx = getTeacherSlotContext(selectedDate, period, myTeamAnalysis.matchedNameKeys);
                  const slotEntries = getMyEntriesForSlot(selectedDate, period);

                  if (period.isBreak && slotEntries.length === 0) {
                    return (
                      <div
                        key={period.id}
                        className="px-4 py-2 bg-slate-50/70 flex items-center justify-between gap-3"
                      >
                        <span className="text-xs font-semibold text-slate-500">{period.label}</span>
                        <button
                          type="button"
                          onClick={() => openSlotEditor({ isoDate: selectedDate, period })}
                          className="text-[11px] font-semibold text-slate-500 hover:text-indigo-600 cursor-pointer"
                        >
                          + Anotar
                        </button>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={period.id}
                      className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-start gap-3 hover:bg-slate-50/50 transition-colors"
                    >
                      <div className="sm:w-32 shrink-0">
                        <div className="text-xs font-bold text-slate-900">{period.label}</div>
                        <div
                          className={`text-[11px] mt-0.5 ${
                            ctx.kind === 'aula'
                              ? 'text-slate-700 font-semibold'
                              : ctx.kind === 'substituicao'
                              ? 'text-amber-800 font-semibold'
                              : ctx.kind === 'bloqueio'
                              ? 'text-indigo-700 font-semibold'
                              : 'text-slate-400'
                          }`}
                        >
                          {ctx.title}
                        </div>
                      </div>

                      <div className="flex-1 min-w-0 space-y-2">
                        {slotEntries.length === 0 ? (
                          <button
                            type="button"
                            onClick={() => openSlotEditor({ isoDate: selectedDate, period })}
                            className="text-xs text-slate-400 hover:text-indigo-600 cursor-pointer text-left"
                          >
                            Nenhuma anotação registrada nesta aula · clique para planejar
                          </button>
                        ) : (
                          slotEntries.map(item => (
                            <div
                              key={item.id}
                              className="flex items-start justify-between gap-3 py-1"
                            >
                              <div className="flex items-start gap-2.5 min-w-0">
                                <button
                                  type="button"
                                  onClick={() => handleToggleDone(item)}
                                  className="mt-0.5 text-slate-400 hover:text-emerald-600 shrink-0 cursor-pointer"
                                >
                                  {item.concluido ? (
                                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                                  ) : (
                                    <Circle className="w-4 h-4" />
                                  )}
                                </button>
                                <div className="min-w-0">
                                  <p
                                    className={`text-xs leading-relaxed whitespace-pre-wrap ${
                                      item.concluido ? 'line-through text-slate-400' : 'text-slate-800 font-medium'
                                    }`}
                                  >
                                    {item.descricaoLivre}
                                  </p>
                                  {renderCurriculumMetaInline(item.curriculoVinculo)}
                                  {(item.local || item.recorrente) && (
                                    <div className="text-[11px] text-slate-500 flex items-center gap-2 mt-1">
                                      {item.local && (
                                        <span className="inline-flex items-center gap-1">
                                          <MapPin className="w-3 h-3" /> {item.local}
                                        </span>
                                      )}
                                      {item.recorrente && (
                                        <span className="inline-flex items-center gap-1 text-indigo-600 font-medium">
                                          <Repeat className="w-3 h-3" /> Repete toda semana
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => openSlotEditor({ isoDate: selectedDate, period, entry: item })}
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                                  title="Editar"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteEntry(item.id)}
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                                  title="Remover"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          ))
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => openSlotEditor({ isoDate: selectedDate, period })}
                        className="self-start px-2.5 py-1.5 rounded-lg border border-slate-200 hover:border-indigo-300 hover:text-indigo-700 text-xs font-semibold text-slate-600 cursor-pointer shrink-0 whitespace-nowrap"
                      >
                        + Anotar
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* ABA 2: PAINEL DA EQUIPE HOJE (POR GRADE DE AULAS)                   */}
      {/* =================================================================== */}
      {!isTeacher && activeTab === 'equipe_hoje' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="date"
                value={selectedDate}
                onChange={e => setSelectedDate(e.target.value || getLocalTodayStr())}
                className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900"
              />
              <button
                type="button"
                onClick={() => setSelectedDate(getLocalTodayStr())}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Hoje
              </button>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={staffSearch}
                onChange={e => setStaffSearch(e.target.value)}
                placeholder="Buscar professor, aula, disciplina ou local..."
                className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-800 w-72 focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          {staffDayGroups.length === 0 ? (
            <div className="bg-white rounded-xl border border-slate-200 p-10 text-center space-y-2">
              <Users className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-700">
                Nenhum registro da equipe para {formatIsoDateBr(selectedDate)}.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {staffDayGroups.map(group => (
                <div key={group.teacherName} className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                  <div className="px-4 py-3 bg-slate-50/80 border-b border-slate-200 flex items-center justify-between">
                    <h3 className="text-sm font-bold text-slate-900">{group.teacherName}</h3>
                    <span className="text-xs text-slate-500 tabular-nums">
                      {group.items.length} aula(s) registrada(s)
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {group.items.map(item => {
                      const periodObj = resolveEntryPeriod(item, effectivePeriods);
                      return (
                        <div key={item.id} className="px-4 py-3 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap text-xs text-slate-500">
                            <span className="font-bold text-indigo-700">
                              {periodObj?.label || item.periodoLabel || 'Aula'}
                            </span>
                            {item.local && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="inline-flex items-center gap-1">
                                  <MapPin className="w-3 h-3" /> {item.local}
                                </span>
                              </>
                            )}
                            {item.recorrente && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Semanal</span>
                              </>
                            )}
                          </div>
                          <p
                            className={`text-xs leading-relaxed whitespace-pre-wrap ${
                              item.concluido ? 'line-through text-slate-400' : 'text-slate-800'
                            }`}
                          >
                            {item.descricaoLivre}
                          </p>
                          {renderCurriculumMetaInline(item.curriculoVinculo)}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* ABA 3: PLANNER DA EQUIPE (SEMANAL POR GRADE DE AULAS)               */}
      {/* =================================================================== */}
      {!isTeacher && activeTab === 'visao_semanal' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={() => setSelectedDate(prev => addDaysIso(prev, -7))}
                  className="p-2 text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="px-3 py-1.5 text-xs font-semibold text-slate-900 tabular-nums border-x border-slate-200">
                  {formatIsoDateBr(weekDates[0].iso).slice(0, 5)} a {formatIsoDateBr(weekDates[weekDates.length - 1].iso)}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedDate(prev => addDaysIso(prev, 7))}
                  className="p-2 text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <select
                value={weeklyTeacherFilter}
                onChange={e => setWeeklyTeacherFilter(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-800 bg-white"
              >
                <option value="all">Toda a equipe ({allTeachersList.length})</option>
                {isTeacher && <option value={myTeamAnalysis.canonicalName || currentUser.name}>Somente meu planner</option>}
                {allTeachersList.map(name => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => handleExportPlannerPdf(weeklyTeacherFilter)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
            >
              <FileDown className="w-3.5 h-3.5" /> Exportar Planner (PDF)
            </button>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse min-w-[920px] table-fixed">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80">
                    <th className="w-28 px-3 py-3 text-left text-xs font-semibold text-slate-600 border-r border-slate-200">
                      Grade de Aulas
                    </th>
                    {weekDates.map(day => {
                      const isToday = day.iso === getLocalTodayStr();
                      return (
                        <th
                          key={day.iso}
                          className={`px-3 py-2.5 text-left border-r last:border-r-0 border-slate-200 ${
                            isToday ? 'bg-indigo-50/70' : ''
                          }`}
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span className={`text-xs font-bold ${isToday ? 'text-indigo-700' : 'text-slate-900'}`}>
                              {day.short}
                            </span>
                            <span className="text-[11px] tabular-nums text-slate-400">
                              {formatIsoDateBr(day.iso).slice(0, 5)}
                            </span>
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80">
                  {teachingPeriods.map(period => (
                    <tr key={period.id} className="bg-white">
                      <td className="px-3 py-3 border-r border-slate-200 bg-slate-50/40 align-top">
                        <div className="text-xs font-bold text-slate-900">{period.label}</div>
                      </td>
                      {weekDates.map(day => {
                        const slotItems = entries.filter(e => {
                          if (!matchesDateOrRecurrence(e, day.iso, effectiveCalendarEvents)) return false;
                          if (
                            weeklyTeacherFilter !== 'all' &&
                            !weeklySelectedTeacherKeys.has(normalizeTeacherKey(e.professorNome))
                          ) {
                            return false;
                          }
                          const resolved = resolveEntryPeriod(e, effectivePeriods);
                          return resolved?.id === period.id;
                        });

                        const teacherCtx =
                          weeklyTeacherFilter !== 'all'
                            ? getTeacherSlotContext(day.iso, period, weeklySelectedTeacherKeys)
                            : null;

                        return (
                          <td
                            key={`wk_${period.id}_${day.iso}`}
                            className="p-2.5 border-r last:border-r-0 border-slate-200/80 align-top"
                          >
                            <div className="min-h-[60px] space-y-1.5">
                              {teacherCtx && teacherCtx.kind !== 'livre' && (
                                <div className="text-[11px] font-semibold text-slate-700">
                                  {teacherCtx.title}
                                </div>
                              )}
                              {slotItems.length === 0 ? (
                                !teacherCtx || teacherCtx.kind === 'livre' ? (
                                  <span className="text-[11px] text-slate-300">—</span>
                                ) : null
                              ) : (
                                slotItems.map(item => (
                                  <div
                                    key={`wk_item_${item.id}`}
                                    className="text-[11px] leading-snug border-t first:border-t-0 border-slate-100 pt-1 first:pt-0"
                                  >
                                    {weeklyTeacherFilter === 'all' && (
                                      <div className="font-bold text-slate-900 truncate">
                                        {item.professorNome}
                                      </div>
                                    )}
                                    <p className="text-slate-700 whitespace-pre-wrap">{item.descricaoLivre}</p>
                                    {renderCurriculumMetaInline(item.curriculoVinculo)}
                                  </div>
                                ))
                              )}
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL DO PLANNER: ANOTAR / EDITAR UMA AULA DA GRADE                 */}
      {/* =================================================================== */}
      {slotModalOpen && selectedFormPeriod && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
          onClick={closeSlotEditor}
        >
          <div
            className="bg-white rounded-2xl border border-slate-200 w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-xl"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 sticky top-0 bg-white z-10">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  {editingId ? 'Editar anotação do Planner' : 'Planejar aula na grade'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  {(() => {
                    const info = resolveEffectiveWeekdayForDate(formDate, null, effectiveCalendarEvents);
                    if (info.isSaturdayLetivo && info.equivalentWeekdayLabel) {
                      return `Sábado Letivo (${info.equivalentWeekdayLabel})`;
                    }
                    return WEEKDAYS.find(w => w.id === info.dayOfWeek)?.label || '';
                  })()} · {formatIsoDateBr(formDate)} · {selectedFormPeriod.label}
                  {selectedFormSlotContext.kind !== 'livre' ? ` · ${selectedFormSlotContext.title}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={closeSlotEditor}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEntry} className="p-5 space-y-4">
              {/* Seleção por Dia + Aula da Grade + Local (SEM hora relógio) */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Data</label>
                  <input
                    type="date"
                    required
                    value={formDate}
                    onChange={e => setFormDate(e.target.value || getLocalTodayStr())}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Aula na Grade</label>
                  <select
                    value={selectedFormPeriod.id}
                    onChange={e => setFormPeriodId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 bg-white"
                  >
                    {effectivePeriods.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Turma / Local</label>
                  <input
                    type="text"
                    value={formLocal}
                    onChange={e => setFormLocal(e.target.value)}
                    placeholder="Ex: 7º Ano A"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-900"
                  />
                </div>
              </div>

              {/* Atalhos das turmas atribuídas em Equipe (caso o docente queira vincular rapidamente) */}
              {myTeamAnalysis.assignments.length > 0 && (
                <div className="space-y-1.5">
                  <span className="block text-xs font-semibold text-slate-600">
                    Suas turmas:
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {myTeamAnalysis.assignments.map(a => (
                      <button
                        key={a.key}
                        type="button"
                        onClick={() => {
                          setFormLocal(a.className);
                          const matched = sortedCurricula.find(
                            c =>
                              isSameDiscipline(c.componenteCurricular, a.discipline) &&
                              isSameSeries(c.anoSerie, a.anoSerie)
                          );
                          if (matched) {
                            setSelectedCurriculumId(matched.id);
                            setCurriculumPickerFilter('all');
                            setShowCurriculumPicker(true);
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50 text-xs font-medium text-slate-700 hover:text-indigo-700 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        {a.discipline} · {a.className}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Seletor opcional do Guia do Currículo Priorizado */}
              {sortedCurricula.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowCurriculumPicker(prev => !prev)}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-100/70 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                      <BookOpen className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>
                        Vincular Currículo Priorizado (opcional)
                      </span>
                    </div>
                    {showCurriculumPicker ? (
                      <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                    )}
                  </button>

                  {showCurriculumPicker && activeCurriculum && (
                    <div className="p-3.5 border-t border-slate-200 bg-white space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={activeCurriculum.id}
                          onChange={e => {
                            setSelectedCurriculumId(e.target.value);
                            setCurriculumPickerFilter('all');
                          }}
                          className="flex-1 min-w-[220px] px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 bg-white"
                        >
                          {myTeamAnalysis.matchingCurricula.length > 0 ? (
                            <>
                              <optgroup label="Compatíveis com suas aulas atribuídas (Equipe)">
                                {myTeamAnalysis.matchingCurricula.map(c => (
                                  <option key={c.id} value={c.id}>
                                    {c.componenteCurricular} · {c.anoSerie} · {BIMESTER_LABELS[c.bimestre]} ({c.anoLetivo}) — {c.aulas.length} aulas
                                  </option>
                                ))}
                              </optgroup>
                              {myTeamAnalysis.otherCurricula.length > 0 && (
                                <optgroup label="Outros guias da escola">
                                  {myTeamAnalysis.otherCurricula.map(c => (
                                    <option key={c.id} value={c.id}>
                                      {c.componenteCurricular} · {c.anoSerie} · {BIMESTER_LABELS[c.bimestre]} ({c.anoLetivo}) — {c.aulas.length} aulas
                                    </option>
                                  ))}
                                </optgroup>
                              )}
                            </>
                          ) : (
                            sortedCurricula.map(c => (
                              <option key={c.id} value={c.id}>
                                {c.componenteCurricular} · {c.anoSerie} · {BIMESTER_LABELS[c.bimestre]} ({c.anoLetivo}) — {c.aulas.length} aulas
                              </option>
                            ))
                          )}
                        </select>

                        <div className="inline-flex p-0.5 rounded-lg bg-slate-100 border border-slate-200/80 text-xs font-semibold">
                          <button
                            type="button"
                            onClick={() => setCurriculumPickerMode('aulas')}
                            className={`px-2.5 py-1 rounded-md cursor-pointer ${
                              curriculumPickerMode === 'aulas'
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-600'
                            }`}
                          >
                            Aulas ({activeCurriculum.aulas.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setCurriculumPickerMode('aes')}
                            className={`px-2.5 py-1 rounded-md cursor-pointer ${
                              curriculumPickerMode === 'aes'
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-600'
                            }`}
                          >
                            AEs ({activeCurriculum.aprendizagensEssenciais.length})
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1">
                          {(
                            [
                              { id: 'all', label: 'Todas' },
                              { id: 'saresp', label: 'SARESP' },
                              ...(activeCurriculumSaeb ? [{ id: 'saeb' as const, label: 'SAEB' }] : []),
                              { id: 'pp', label: 'Prova Paulista' },
                            ] as Array<{ id: 'all' | 'saresp' | 'saeb' | 'pp'; label: string }>
                          ).map(f => (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => setCurriculumPickerFilter(f.id)}
                              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                                curriculumPickerFilter === f.id
                                  ? 'bg-indigo-600 text-white'
                                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                              }`}
                            >
                              {f.label}
                            </button>
                          ))}
                        </div>

                        <div className="relative">
                          <Search className="w-3 h-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={curriculumSearch}
                            onChange={e => setCurriculumSearch(e.target.value)}
                            placeholder="Filtrar aula..."
                            className="pl-6 pr-2.5 py-1 rounded-md border border-slate-200 text-xs text-slate-800 w-44 focus:outline-none focus:border-indigo-500"
                          />
                        </div>
                      </div>

                      {curriculumPickerMode === 'aulas' ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-44 overflow-y-auto pr-1">
                          {activeCurriculum.aulas
                            .filter(a => {
                              if (curriculumPickerFilter === 'saresp' && !(a.cobrancaSaresp || a.descritorSaresp?.trim())) return false;
                              if (curriculumPickerFilter === 'saeb' && !(activeCurriculumSaeb && (a.cobrancaSaeb || a.descritorSaeb?.trim()))) return false;
                              if (curriculumPickerFilter === 'pp' && !(a.cobrancaProvaPaulista || a.descritorProvaPaulista?.trim())) return false;
                              const q = curriculumSearch.trim().toLowerCase();
                              if (!q) return true;
                              return (
                                (a.numero || '').toLowerCase().includes(q) ||
                                (a.titulo || '').toLowerCase().includes(q) ||
                                (a.conteudo || '').toLowerCase().includes(q) ||
                                (a.objetivos || '').toLowerCase().includes(q)
                              );
                            })
                            .map((aula, idx) => {
                              const tags: string[] = [];
                              if (aula.cobrancaSaresp || aula.descritorSaresp?.trim()) tags.push('SARESP');
                              if (activeCurriculumSaeb && (aula.cobrancaSaeb || aula.descritorSaeb?.trim())) tags.push('SAEB');
                              if (aula.cobrancaProvaPaulista || aula.descritorProvaPaulista?.trim()) tags.push('PP');
                              return (
                                <button
                                  key={`pl_aula_${aula.numero}_${idx}`}
                                  type="button"
                                  onClick={() => handlePickLessonForPlanner(activeCurriculum, aula)}
                                  className="text-left px-2.5 py-2 rounded-lg border border-slate-200 hover:border-emerald-400 hover:bg-emerald-50/40 transition-colors cursor-pointer space-y-0.5"
                                >
                                  <div className="flex items-center justify-between gap-2 text-[11px]">
                                    <span className="font-bold text-emerald-700 tabular-nums">Aula {aula.numero}</span>
                                    {tags.length > 0 && (
                                      <span className="font-semibold text-amber-800">{tags.join(' · ')}</span>
                                    )}
                                  </div>
                                  <div className="text-xs text-slate-800 line-clamp-2">
                                    {aula.titulo || aula.conteudo}
                                  </div>
                                </button>
                              );
                            })}
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-44 overflow-y-auto pr-1">
                          {activeCurriculum.aprendizagensEssenciais
                            .filter(ae => {
                              if (curriculumPickerFilter === 'saresp' && !(ae.focoSaresp || ae.descritorSaresp?.trim())) return false;
                              if (curriculumPickerFilter === 'saeb' && !(activeCurriculumSaeb && (ae.focoSaeb || ae.descritorSaeb?.trim()))) return false;
                              if (curriculumPickerFilter === 'pp' && !(ae.focoProvaPaulista || ae.descritorProvaPaulista?.trim())) return false;
                              const q = curriculumSearch.trim().toLowerCase();
                              if (!q) return true;
                              return (
                                (ae.codigo || '').toLowerCase().includes(q) ||
                                (ae.descricao || '').toLowerCase().includes(q)
                              );
                            })
                            .map((ae, idx) => {
                              const tags: string[] = [];
                              if (ae.focoSaresp || ae.descritorSaresp?.trim()) tags.push('SARESP');
                              if (activeCurriculumSaeb && (ae.focoSaeb || ae.descritorSaeb?.trim())) tags.push('SAEB');
                              return (
                                <button
                                  key={`pl_ae_${idx}`}
                                  type="button"
                                  onClick={() => handlePickAeForPlanner(activeCurriculum, ae)}
                                  className="text-left px-2.5 py-2 rounded-lg border border-slate-200 hover:border-emerald-400 hover:bg-emerald-50/40 transition-colors cursor-pointer space-y-0.5"
                                >
                                  <div className="flex items-center justify-between gap-2 text-[11px]">
                                    <span className="font-bold text-emerald-700">{ae.codigo || `AE${idx + 1}`}</span>
                                    {tags.length > 0 && (
                                      <span className="font-semibold text-amber-800">{tags.join(' · ')}</span>
                                    )}
                                  </div>
                                  <div className="text-xs text-slate-800 line-clamp-2">{ae.descricao}</div>
                                </button>
                              );
                            })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Campo de texto 100% livre */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Descrição da aula
                </label>
                <textarea
                  rows={4}
                  required
                  value={formDescricao}
                  onChange={e => setFormDescricao(e.target.value)}
                  placeholder="O que será trabalhado nesta aula..."
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-900 leading-relaxed focus:outline-none focus:border-indigo-500"
                />
                {formCurriculoVinculo && (
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-slate-600">
                    {renderCurriculumMetaInline(formCurriculoVinculo)}
                    <button
                      type="button"
                      onClick={() => setFormCurriculoVinculo(undefined)}
                      className="text-[11px] font-semibold text-slate-500 hover:text-rose-600 cursor-pointer shrink-0"
                    >
                      Remover vínculo
                    </button>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formRecorrente}
                    onChange={e => setFormRecorrente(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  <Repeat className="w-3.5 h-3.5 text-slate-400" />
                  <span>Repetir toda semana</span>
                </label>

                <div className="flex items-center gap-2">
                  {formFeedback && (
                    <span className="text-xs font-semibold text-emerald-700">{formFeedback}</span>
                  )}
                  {editingId && (
                    <button
                      type="button"
                      onClick={() => handleDeleteEntry(editingId)}
                      className="px-3 py-2 rounded-lg border border-rose-200 hover:bg-rose-50 text-rose-700 text-xs font-semibold cursor-pointer"
                    >
                      Excluir
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={closeSlotEditor}
                    className="px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={isSaving || !formDescricao.trim()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Salvar</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Modal rápido: Registrar atendimento de Tutoria a partir da Agenda Docente */}
      {quickTutoriaOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-purple-50/70 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HeartHandshake className="w-4 h-4 text-purple-600" />
                <h3 className="text-sm font-bold text-slate-900">Registrar atendimento de Tutoria</h3>
              </div>
              <button
                type="button"
                onClick={() => setQuickTutoriaOpen(false)}
                className="p-1 rounded-lg hover:bg-slate-200/70 text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveQuickTutoria} className="p-5 space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Estudante</label>
                <select
                  required
                  value={quickTutoriaStudentId}
                  onChange={e => setQuickTutoriaStudentId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-purple-500"
                >
                  <option value="">Selecione...</option>
                  {(isTeacher
                    ? myTutorados
                    : myTutorados.length > 0
                    ? myTutorados
                    : students.filter(s => s.status !== 'transferido')
                  ).map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name} — {s.className}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Data</label>
                  <input
                    type="date"
                    required
                    value={quickTutoriaDate}
                    onChange={e => setQuickTutoriaDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Dimensão</label>
                  <select
                    value={quickTutoriaDimensao}
                    onChange={e => setQuickTutoriaDimensao(e.target.value as TutoriaDimensao)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-900"
                  >
                    <option value="pessoal">Pessoal</option>
                    <option value="academica">Acadêmica</option>
                    <option value="profissional">Profissional</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Próximo retorno</label>
                  <input
                    type="date"
                    value={quickTutoriaRetorno}
                    onChange={e => setQuickTutoriaRetorno(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-900"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Resumo do atendimento</label>
                <textarea
                  rows={3}
                  required
                  value={quickTutoriaResumo}
                  onChange={e => setQuickTutoriaResumo(e.target.value)}
                  placeholder="Síntese da conversa de tutoria..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-purple-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Combinados</label>
                <input
                  type="text"
                  value={quickTutoriaCombinados}
                  onChange={e => setQuickTutoriaCombinados(e.target.value)}
                  placeholder="Acordos firmados com o estudante..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-purple-500"
                />
              </div>
              {quickTutoriaError && (
                <div className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">
                  {quickTutoriaError}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={quickTutoriaSigiloso}
                    onChange={e => setQuickTutoriaSigiloso(e.target.checked)}
                    className="rounded border-slate-300 text-purple-600"
                  />
                  <Lock className="w-3.5 h-3.5 text-amber-600" />
                  <span>Registro sigiloso</span>
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setQuickTutoriaOpen(false)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={savingQuickTutoria || !quickTutoriaStudentId || !quickTutoriaResumo.trim()}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{savingQuickTutoria ? 'Salvando...' : 'Salvar'}</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default TeacherAgendaModule;
