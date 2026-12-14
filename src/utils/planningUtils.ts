import {
  BimesterId,
  EducacaoEspecialPlano,
  PlanningDeadline,
  PlanningDocStatus,
  PlanningDocType,
  PlanningDocument,
  PlanoAulaDevelopmentLesson,
  PlanoAulaStep,
  PrioritizedCurriculumEntry,
  PrioritizedCurriculumLesson,
  SchoolCalendarConfig,
  SchoolClass,
  Student,
  TimetableTeacherProfile,
  TimetableWorkspace,
  UserSession,
} from '../types';
import { normalizeKnowledgeAreaCode, normalizeTeacherKey } from './timetableEngine';
import { getLocalTodayStr, formatIsoDateBr, formatIsoDateShortBr } from './dateUtils';
import { getActiveAcademicYear, matchesAcademicYear } from '../lib/academicYearState';
import { getStudentDuaSummary, hasStudentDua } from './studentRiskUtils';
import { BIMESTER_LABELS, isSaebApplicableDiscipline } from './sharedCurriculumUtils';

export { BIMESTER_LABELS, isSaebApplicableDiscipline, formatIsoDateBr, formatIsoDateShortBr };

export const PLANNING_DOC_TYPE_LABELS: Record<PlanningDocType, string> = {
  plano_ensino: 'Plano de Ensino',
  plano_aula_quinzenal: 'Plano de Aula Quinzenal',
};

export const PLANNING_STATUS_META: Record<
  PlanningDocStatus,
  { label: string; textClass: string; bgClass: string; borderClass: string }
> = {
  rascunho: {
    label: 'Rascunho',
    textClass: 'text-slate-700',
    bgClass: 'bg-slate-100',
    borderClass: 'border-slate-200',
  },
  enviado: {
    label: 'Aguardando validação',
    textClass: 'text-indigo-700',
    bgClass: 'bg-indigo-50',
    borderClass: 'border-indigo-200',
  },
  ajuste_solicitado: {
    label: 'Ajuste solicitado',
    textClass: 'text-amber-800',
    bgClass: 'bg-amber-50',
    borderClass: 'border-amber-200',
  },
  validado: {
    label: 'Validado',
    textClass: 'text-emerald-700',
    bgClass: 'bg-emerald-50',
    borderClass: 'border-emerald-200',
  },
};

export function normalizeTextKey(val?: string | null): string {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ºª°]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Extrai a série base de um nome de turma. Ex.: "7º Ano A" -> "7º Ano", "1ª Série B" -> "1ª Série EM".
 */
export function extractGradeSeriesFromClassName(className?: string, gradeHint?: string): string {
  const source = (gradeHint || className || '').trim();
  if (!source) return '';
  const matchAno = source.match(/(\d+)\s*[º°]?\s*ano/i);
  if (matchAno) return `${matchAno[1]}º Ano`;
  const matchSerie = source.match(/(\d+)\s*[ª°]?\s*s[eé]rie/i);
  if (matchSerie) return `${matchSerie[1]}ª Série EM`;
  const cleaned = source.replace(/\s+[A-Z]$/i, '').trim();
  return cleaned || source;
}

export function isSameSeries(a?: string, b?: string): boolean {
  const ka = normalizeTextKey(extractGradeSeriesFromClassName(a));
  const kb = normalizeTextKey(extractGradeSeriesFromClassName(b));
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const numA = ka.match(/\d+/)?.[0];
  const numB = kb.match(/\d+/)?.[0];
  const isEmA = ka.includes('serie') || ka.includes('em');
  const isEmB = kb.includes('serie') || kb.includes('em');
  return Boolean(numA && numB && numA === numB && isEmA === isEmB);
}

function canonicalDisciplineKey(val?: string | null): string {
  const k = normalizeTextKey(val);
  if (!k) return '';
  if (k === 'lp' || k === 'portugues' || k === 'lingua portuguesa' || k.includes('lingua portuguesa') || k.includes('portugues')) {
    return 'lingua portuguesa';
  }
  if (k === 'mat' || k === 'matematica' || k.includes('matematica')) {
    return 'matematica';
  }
  if (k === 'hist' || k === 'historia' || k.includes('historia')) {
    return 'historia';
  }
  if (k === 'geo' || k === 'geografia' || k.includes('geografia')) {
    return 'geografia';
  }
  if (k === 'cien' || k === 'ciencias' || k.includes('ciencias')) {
    return 'ciencias';
  }
  if (k === 'ing' || k === 'ingles' || k === 'lingua inglesa' || k.includes('lingua inglesa') || k.includes('ingles')) {
    return 'lingua inglesa';
  }
  if (k === 'ed fisica' || k === 'educacao fisica' || k.includes('educacao fisica')) {
    return 'educacao fisica';
  }
  if (k === 'arte' || k === 'artes') {
    return 'arte';
  }
  if (k === 'bio' || k === 'biologia') {
    return 'biologia';
  }
  if (k === 'fis' || k === 'fisica') {
    return 'fisica';
  }
  if (k === 'quim' || k === 'quimica') {
    return 'quimica';
  }
  if (k === 'filo' || k === 'filosofia') {
    return 'filosofia';
  }
  if (k === 'socio' || k === 'sociologia') {
    return 'sociologia';
  }
  return k;
}

export function isSameDiscipline(a?: string, b?: string): boolean {
  const ka = canonicalDisciplineKey(a);
  const kb = canonicalDisciplineKey(b);
  if (!ka || !kb) return false;
  return ka === kb;
}

export function sortCurriculaEntries(curricula: PrioritizedCurriculumEntry[]): PrioritizedCurriculumEntry[] {
  return [...curricula].sort((a, b) => {
    const discCmp = (a.componenteCurricular || '').localeCompare(b.componenteCurricular || '', 'pt-BR');
    if (discCmp !== 0) return discCmp;
    const seriesCmp = (a.anoSerie || '').localeCompare(b.anoSerie || '', 'pt-BR', { numeric: true });
    if (seriesCmp !== 0) return seriesCmp;
    const bimCmp = (a.bimestre || '').localeCompare(b.bimestre || '', 'pt-BR');
    if (bimCmp !== 0) return bimCmp;
    return (b.anoLetivo || 0) - (a.anoLetivo || 0);
  });
}

// isSaebApplicableDiscipline re-exportada de ./sharedCurriculumUtils acima.

export interface ExternalAssessmentSummary {
  saebApplicable: boolean;
  sarespLessonsCount: number;
  saebLessonsCount: number;
  provaPaulistaLessonsCount: number;
  sarespAes: Array<{ codigo: string; descricao: string; descritor?: string }>;
  saebAes: Array<{ codigo: string; descricao: string; descritor?: string }>;
  provaPaulistaAes: Array<{ codigo: string; descricao: string; descritor?: string }>;
  hasAnyHighlight: boolean;
}

export function summarizeExternalAssessments(
  curriculum?: PrioritizedCurriculumEntry | null,
  disciplineHint?: string
): ExternalAssessmentSummary {
  const saebApplicable = isSaebApplicableDiscipline(
    disciplineHint || curriculum?.componenteCurricular
  );
  if (!curriculum) {
    return {
      saebApplicable,
      sarespLessonsCount: 0,
      saebLessonsCount: 0,
      provaPaulistaLessonsCount: 0,
      sarespAes: [],
      saebAes: [],
      provaPaulistaAes: [],
      hasAnyHighlight: false,
    };
  }

  const aulas = Array.isArray(curriculum.aulas) ? curriculum.aulas : [];
  const aes = Array.isArray(curriculum.aprendizagensEssenciais) ? curriculum.aprendizagensEssenciais : [];

  const sarespLessonsCount = aulas.filter(a => a.cobrancaSaresp || Boolean(a.descritorSaresp?.trim())).length;
  const saebLessonsCount = saebApplicable
    ? aulas.filter(a => a.cobrancaSaeb || Boolean(a.descritorSaeb?.trim())).length
    : 0;
  const provaPaulistaLessonsCount = aulas.filter(
    a => a.cobrancaProvaPaulista || Boolean(a.descritorProvaPaulista?.trim())
  ).length;

  const sarespAes = aes
    .filter(ae => ae.focoSaresp || Boolean(ae.descritorSaresp?.trim()))
    .map(ae => ({ codigo: ae.codigo, descricao: ae.descricao, descritor: ae.descritorSaresp }));

  const saebAes = saebApplicable
    ? aes
        .filter(ae => ae.focoSaeb || Boolean(ae.descritorSaeb?.trim()))
        .map(ae => ({ codigo: ae.codigo, descricao: ae.descricao, descritor: ae.descritorSaeb }))
    : [];

  const provaPaulistaAes = aes
    .filter(ae => ae.focoProvaPaulista || Boolean(ae.descritorProvaPaulista?.trim()))
    .map(ae => ({ codigo: ae.codigo, descricao: ae.descricao, descritor: ae.descritorProvaPaulista }));

  const hasAnyHighlight =
    sarespLessonsCount > 0 ||
    saebLessonsCount > 0 ||
    provaPaulistaLessonsCount > 0 ||
    sarespAes.length > 0 ||
    saebAes.length > 0 ||
    provaPaulistaAes.length > 0;

  return {
    saebApplicable,
    sarespLessonsCount,
    saebLessonsCount,
    provaPaulistaLessonsCount,
    sarespAes,
    saebAes,
    provaPaulistaAes,
    hasAnyHighlight,
  };
}

export function findMatchingCurriculum(
  curricula: PrioritizedCurriculumEntry[],
  params: {
    curriculoRefId?: string;
    bimestre: BimesterId;
    anoSerie: string;
    componenteCurricular: string;
    anoLetivo?: number;
  }
): PrioritizedCurriculumEntry | undefined {
  if (params.curriculoRefId) {
    const byId = curricula.find(c => c.id === params.curriculoRefId);
    if (byId) return byId;
  }
  const exact = curricula.find(
    c =>
      c.bimestre === params.bimestre &&
      isSameSeries(c.anoSerie, params.anoSerie) &&
      isSameDiscipline(c.componenteCurricular, params.componenteCurricular) &&
      (!params.anoLetivo || c.anoLetivo === params.anoLetivo)
  );
  if (exact) return exact;
  return curricula.find(
    c =>
      c.bimestre === params.bimestre &&
      isSameSeries(c.anoSerie, params.anoSerie) &&
      isSameDiscipline(c.componenteCurricular, params.componenteCurricular)
  );
}

// formatIsoDateBr e formatIsoDateShortBr re-exportadas de ./dateUtils acima.

export function formatIsoDateLongPt(iso?: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso || '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const months = ['jan.', 'fev.', 'mar.', 'abr.', 'mai.', 'jun.', 'jul.', 'ago.', 'set.', 'out.', 'nov.', 'dez.'];
  return `${d} de ${months[(m || 1) - 1]} de ${y}`;
}

const WEEKDAY_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

function parseIsoToLocalDate(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isNonSchoolDay(iso: string, calendar?: SchoolCalendarConfig | null): boolean {
  const dt = parseIsoToLocalDate(iso);
  const dow = dt.getDay();
  if (dow === 0) return true;
  if (!calendar || !Array.isArray(calendar.events)) {
    return dow === 6;
  }
  const matching = calendar.events.filter(ev => {
    const start = ev.date;
    const end = ev.endDate || ev.date;
    return iso >= start && iso <= end;
  });
  if (dow === 6) {
    return !matching.some(ev => ev.countsAsSchoolDay === true || ev.type === 'sabado_letivo');
  }
  if (matching.some(ev => ev.countsAsSchoolDay === false || ev.type === 'feriado' || ev.type === 'recesso' || ev.type === 'ferias')) {
    return true;
  }
  return false;
}

/**
 * Gera automaticamente as quinzenas de um bimestre a partir das datas do Calendário Letivo.
 */
export interface GeneratedQuinzena {
  quinzenaNumero: number;
  label: string;
  periodoInicio: string;
  periodoFim: string;
  suggestedDeadline: string;
}

export function generateBimesterQuinzenas(
  bimesterId: BimesterId,
  calendar?: SchoolCalendarConfig | null
): GeneratedQuinzena[] {
  const bim = calendar?.bimesters?.find(b => b.id === bimesterId);
  const year = calendar?.year || new Date().getFullYear();
  const defaults: Record<BimesterId, { start: string; end: string }> = {
    '1B': { start: `${year}-02-02`, end: `${year}-04-17` },
    '2B': { start: `${year}-04-22`, end: `${year}-07-03` },
    '3B': { start: `${year}-07-27`, end: `${year}-10-02` },
    '4B': { start: `${year}-10-05`, end: `${year}-12-18` },
  };
  const startIso = bim?.startDate || defaults[bimesterId].start;
  const endIso = bim?.endDate || defaults[bimesterId].end;

  const startDt = parseIsoToLocalDate(startIso);
  const endDt = parseIsoToLocalDate(endIso);
  if (isNaN(startDt.getTime()) || isNaN(endDt.getTime()) || startDt > endDt) return [];

  const result: GeneratedQuinzena[] = [];
  let cursor = new Date(startDt);
  let num = 1;

  while (cursor <= endDt && num <= 8) {
    const qStart = new Date(cursor);
    const qEnd = new Date(cursor);
    qEnd.setDate(qEnd.getDate() + 13);
    if (qEnd > endDt) {
      qEnd.setTime(endDt.getTime());
    }
    const startStr = toIsoDate(qStart);
    const endStr = toIsoDate(qEnd);
    result.push({
      quinzenaNumero: num,
      label: `${num}ª Quinzena (${formatIsoDateShortBr(startStr)} a ${formatIsoDateShortBr(endStr)})`,
      periodoInicio: startStr,
      periodoFim: endStr,
      suggestedDeadline: startStr,
    });
    cursor = new Date(qEnd);
    cursor.setDate(cursor.getDate() + 1);
    num++;
  }

  return result;
}

export interface LessonScheduleSlot {
  iso: string;
  dow: number;
  periodNumber?: number;
  periodLabel?: string;
}

export interface LessonScheduleDistributionResult {
  dates: string[];
  startIso: string;
  endIso: string;
  weeklyLessons: number;
  totalSchoolSlots: number;
  weekdaysSummary: string;
  source: 'grade_turma' | 'grade_serie' | 'matriz_curriculo' | 'padrao';
}

function getDefaultWeeklyPattern(weeklyLessons: number, preferredWeekdays: number[] = []): number[] {
  const count = Math.max(1, Math.min(10, Math.round(weeklyLessons || 2)));
  const cleanPref = Array.from(new Set(preferredWeekdays.filter(d => d >= 1 && d <= 5))).sort((a, b) => a - b);

  if (cleanPref.length > 0) {
    const slots: number[] = [];
    let idx = 0;
    while (slots.length < count) {
      slots.push(cleanPref[idx % cleanPref.length]);
      idx++;
    }
    return slots.sort((a, b) => a - b);
  }

  const presets: Record<number, number[]> = {
    1: [3],
    2: [2, 4],
    3: [1, 3, 5],
    4: [1, 2, 4, 5],
    5: [1, 2, 3, 4, 5],
    6: [1, 1, 2, 3, 4, 5],
    7: [1, 1, 2, 2, 3, 4, 5],
    8: [1, 1, 2, 2, 3, 3, 4, 5],
  };
  if (presets[count]) return presets[count];
  const slots: number[] = [];
  for (let i = 0; i < count; i++) {
    slots.push((i % 5) + 1);
  }
  return slots.sort((a, b) => a - b);
}

function formatSlotSliceLabel(slice: LessonScheduleSlot[], showPeriodWhenSingleSlot: boolean): string {
  if (slice.length === 0) return '';

  // Agrupa slots do mesmo dia (ex: aulas geminadas na mesma data)
  const byDate: Array<{ iso: string; dow: number; periods: number[] }> = [];
  for (const s of slice) {
    const last = byDate[byDate.length - 1];
    if (last && last.iso === s.iso) {
      if (s.periodNumber) last.periods.push(s.periodNumber);
    } else {
      byDate.push({
        iso: s.iso,
        dow: s.dow,
        periods: s.periodNumber ? [s.periodNumber] : [],
      });
    }
  }

  const formattedDays = byDate.map(d => {
    const base = `${formatIsoDateShortBr(d.iso)} (${WEEKDAY_SHORT[d.dow]})`;
    if (d.periods.length > 1) {
      return `${formatIsoDateShortBr(d.iso)} (${WEEKDAY_SHORT[d.dow]} · ${d.periods.length} aulas)`;
    }
    if (showPeriodWhenSingleSlot && d.periods.length === 1) {
      return `${formatIsoDateShortBr(d.iso)} (${WEEKDAY_SHORT[d.dow]} · ${d.periods[0]}ª)`;
    }
    return base;
  });

  if (formattedDays.length === 1) return formattedDays[0];
  if (formattedDays.length === 2) return `${formattedDays[0]} e ${formattedDays[1]}`;
  return `${formattedDays.slice(0, -1).join(', ')} e ${formattedDays[formattedDays.length - 1]}`;
}

interface ResolvedWeekdaySchedule {
  slotsByWeekday: Map<number, number[]>;
  weeklyLessons: number;
  weekdaysSummary: string;
  source: LessonScheduleDistributionResult['source'];
  hasDoubleLessonsOnSameDay: boolean;
}

function resolveBimesterBounds(
  bimesterId: BimesterId,
  calendar?: SchoolCalendarConfig | null,
  periodoInicio?: string,
  periodoFim?: string
): { startIso: string; endIso: string; year: number } {
  const bim = calendar?.bimesters?.find(b => b.id === bimesterId);
  const year = calendar?.year || new Date().getFullYear();
  const defaults: Record<BimesterId, { start: string; end: string }> = {
    '1B': { start: `${year}-02-02`, end: `${year}-04-17` },
    '2B': { start: `${year}-04-22`, end: `${year}-07-03` },
    '3B': { start: `${year}-07-27`, end: `${year}-10-02` },
    '4B': { start: `${year}-10-05`, end: `${year}-12-18` },
  };
  return {
    startIso: periodoInicio || bim?.startDate || defaults[bimesterId].start,
    endIso: periodoFim || bim?.endDate || defaults[bimesterId].end,
    year,
  };
}

function resolveClassWeekdaySlots(params: {
  workspace?: TimetableWorkspace | null;
  className: string;
  anoSerie?: string;
  discipline: string;
  teacherName?: string;
}): ResolvedWeekdaySchedule {
  const { workspace, className, anoSerie, discipline, teacherName } = params;
  const classKey = normalizeTextKey(className);
  const seriesRef = anoSerie || extractGradeSeriesFromClassName(className);
  const teacherKey = teacherName ? normalizeTeacherKey(teacherName) : '';

  const slotsByWeekday = new Map<number, number[]>();
  const addWeekdaySlot = (dow: number, periodNumber?: number) => {
    if (dow < 1 || dow > 5) return;
    const list = slotsByWeekday.get(dow) || [];
    list.push(periodNumber || list.length + 1);
    slotsByWeekday.set(dow, list);
  };

  let source: LessonScheduleDistributionResult['source'] = 'padrao';

  if (workspace && Array.isArray(workspace.cells) && workspace.cells.length > 0) {
    // 1) Busca exata na Grade Curricular: Turma + Disciplina + Professor
    const exactTeacherCells = workspace.cells.filter(cell => {
      if (cell.dayOfWeek < 1 || cell.dayOfWeek > 5 || cell.fixedLabel) return false;
      if (classKey && normalizeTextKey(cell.className) !== classKey) return false;
      if (!isSameDiscipline(cell.discipline, discipline)) return false;
      if (teacherKey && cell.teacherName && normalizeTeacherKey(cell.teacherName) !== teacherKey) return false;
      return true;
    });

    // 2) Se não achou com filtro do professor (ex.: diferença no nome), tenta Turma + Disciplina
    const classDiscCells =
      exactTeacherCells.length > 0
        ? exactTeacherCells
        : classKey
        ? workspace.cells.filter(cell => {
            if (cell.dayOfWeek < 1 || cell.dayOfWeek > 5 || cell.fixedLabel) return false;
            return (
              normalizeTextKey(cell.className) === classKey &&
              isSameDiscipline(cell.discipline, discipline)
            );
          })
        : [];

    if (classDiscCells.length > 0) {
      classDiscCells
        .sort((a, b) => a.dayOfWeek - b.dayOfWeek || (a.periodNumber || 0) - (b.periodNumber || 0))
        .forEach(c => addWeekdaySlot(c.dayOfWeek, c.periodNumber));
      source = 'grade_turma';
    } else if (seriesRef) {
      // 3) Se a turma específica não tem células alocadas, usa uma turma da mesma série com mesma disciplina (priorizando o mesmo professor)
      const sameSeriesCells = workspace.cells.filter(cell => {
        if (cell.dayOfWeek < 1 || cell.dayOfWeek > 5 || cell.fixedLabel) return false;
        if (!isSameSeries(cell.className, seriesRef)) return false;
        if (!isSameDiscipline(cell.discipline, discipline)) return false;
        return !teacherKey || !cell.teacherName || normalizeTeacherKey(cell.teacherName) === teacherKey;
      });
      if (sameSeriesCells.length > 0) {
        const refClassKey = normalizeTextKey(sameSeriesCells[0].className);
        sameSeriesCells
          .filter(c => normalizeTextKey(c.className) === refClassKey)
          .sort((a, b) => a.dayOfWeek - b.dayOfWeek || (a.periodNumber || 0) - (b.periodNumber || 0))
          .forEach(c => addWeekdaySlot(c.dayOfWeek, c.periodNumber));
        source = 'grade_serie';
      }
    }
  }

  // 4) Fallback via Matriz Curricular / Grade Curricular (aulas semanais cadastradas para a disciplina/série)
  if (slotsByWeekday.size === 0 && workspace) {
    let weeklyFromMatrix = 0;

    const matrixItem = (workspace.matrix || []).find(
      m =>
        (!classKey || normalizeTextKey(m.className) === classKey || isSameSeries(m.gradeSeries || m.className, seriesRef)) &&
        isSameDiscipline(m.discipline, discipline) &&
        (!teacherKey || !m.teacherName || normalizeTeacherKey(m.teacherName) === teacherKey)
    );
    if (matrixItem?.weeklyLessons) {
      weeklyFromMatrix = matrixItem.weeklyLessons;
    }

    if (!weeklyFromMatrix && seriesRef) {
      const targetYear = workspace.activeYear || getActiveAcademicYear();
      const gradeEntry = (workspace.gradeCurriculum || []).find(
        g =>
          matchesAcademicYear(g.anoLetivo, targetYear) &&
          isSameSeries(g.gradeSeries, seriesRef) &&
          isSameDiscipline(g.componenteCurricular || g.discipline, discipline)
      );
      const entryLessons = gradeEntry?.aulasSemanais ?? gradeEntry?.weeklyLessons ?? 0;
      if (entryLessons > 0) {
        weeklyFromMatrix = entryLessons;
      }
    }

    const teacherActiveDays =
      teacherKey && Array.isArray(workspace.cells)
        ? Array.from(
            new Set(
              workspace.cells
                .filter(c => c.dayOfWeek >= 1 && c.dayOfWeek <= 5 && normalizeTeacherKey(c.teacherName) === teacherKey)
                .map(c => c.dayOfWeek)
            )
          ).sort((a, b) => a - b)
        : [];

    if (weeklyFromMatrix > 0) {
      const pattern = getDefaultWeeklyPattern(weeklyFromMatrix, teacherActiveDays);
      pattern.forEach(dow => addWeekdaySlot(dow));
      source = 'matriz_curriculo';
    } else {
      const fallbackPattern = getDefaultWeeklyPattern(2, teacherActiveDays);
      fallbackPattern.forEach(dow => addWeekdaySlot(dow));
      source = 'padrao';
    }
  }

  // Caso não haja workspace algum, usa padrão de 2 aulas semanais (Ter/Qui)
  if (slotsByWeekday.size === 0) {
    getDefaultWeeklyPattern(2).forEach(dow => addWeekdaySlot(dow));
    source = 'padrao';
  }

  const sortedWeekdays = Array.from(slotsByWeekday.keys()).sort((a, b) => a - b);
  let weeklyLessons = 0;
  const weekdayLabels: string[] = [];
  for (const dow of sortedWeekdays) {
    const periods = (slotsByWeekday.get(dow) || []).sort((a, b) => a - b);
    slotsByWeekday.set(dow, periods);
    weeklyLessons += periods.length;
    weekdayLabels.push(periods.length > 1 ? `${WEEKDAY_SHORT[dow]} (${periods.length}x)` : WEEKDAY_SHORT[dow]);
  }

  const hasDoubleLessonsOnSameDay = Array.from(slotsByWeekday.values()).some(p => p.length > 1);

  return {
    slotsByWeekday,
    weeklyLessons,
    weekdaysSummary: weekdayLabels.join(', '),
    source,
    hasDoubleLessonsOnSameDay,
  };
}

function generateSchoolSlotsInRange(
  startIso: string,
  endIso: string,
  schedule: ResolvedWeekdaySchedule,
  calendar?: SchoolCalendarConfig | null
): LessonScheduleSlot[] {
  const schoolSlots: LessonScheduleSlot[] = [];
  const cur = parseIsoToLocalDate(startIso);
  const endDt = parseIsoToLocalDate(endIso);
  if (isNaN(cur.getTime()) || isNaN(endDt.getTime()) || cur > endDt) {
    return schoolSlots;
  }
  while (cur <= endDt) {
    const iso = toIsoDate(cur);
    const dow = cur.getDay();
    const dayPeriods = schedule.slotsByWeekday.get(dow);
    if (dayPeriods && dayPeriods.length > 0 && !isNonSchoolDay(iso, calendar)) {
      for (const pNum of dayPeriods) {
        schoolSlots.push({
          iso,
          dow,
          periodNumber:
            schedule.source === 'grade_turma' ||
            schedule.source === 'grade_serie' ||
            dayPeriods.length > 1
              ? pNum
              : undefined,
        });
      }
    }
    cur.setDate(cur.getDate() + 1);
  }
  return schoolSlots;
}

/**
 * Calcula automaticamente a distribuição das datas previstas de aula no Plano de Ensino cruzando:
 * 1) Período letivo do Bimestre (início/fim no Calendário Escolar ou datas customizadas), excluindo feriados/recessos/finais de semana;
 * 2) Grade Curricular da turma/professor (preservando aulas geminadas no mesmo dia e dias exatos da semana);
 * 3) Carga semanal cadastrada na Matriz Curricular / Grade por Ano/Série quando ainda não há células alocadas.
 */
export function computeLessonScheduleDistribution(params: {
  workspace?: TimetableWorkspace | null;
  calendar?: SchoolCalendarConfig | null;
  bimesterId: BimesterId;
  className: string;
  anoSerie?: string;
  discipline: string;
  teacherName?: string;
  lessonsCount: number;
  periodoInicio?: string;
  periodoFim?: string;
}): LessonScheduleDistributionResult {
  const {
    workspace,
    calendar,
    bimesterId,
    className,
    anoSerie,
    discipline,
    teacherName,
    lessonsCount,
    periodoInicio,
    periodoFim,
  } = params;

  const { startIso, endIso } = resolveBimesterBounds(bimesterId, calendar, periodoInicio, periodoFim);

  if (lessonsCount <= 0) {
    return {
      dates: [],
      startIso,
      endIso,
      weeklyLessons: 0,
      totalSchoolSlots: 0,
      weekdaysSummary: '',
      source: 'padrao',
    };
  }

  const schedule = resolveClassWeekdaySlots({
    workspace,
    className,
    anoSerie,
    discipline,
    teacherName,
  });

  const schoolSlots = generateSchoolSlotsInRange(startIso, endIso, schedule, calendar);

  if (schoolSlots.length === 0) {
    return {
      dates: Array(lessonsCount).fill(''),
      startIso,
      endIso,
      weeklyLessons: schedule.weeklyLessons,
      totalSchoolSlots: 0,
      weekdaysSummary: schedule.weekdaysSummary,
      source: schedule.source,
    };
  }

  const out: string[] = [];

  if (schoolSlots.length >= lessonsCount) {
    // Distribuição proporcional contínua cobrindo 100% do bimestre da primeira à última aula letiva
    for (let i = 0; i < lessonsCount; i++) {
      const startIdx = Math.floor((i * schoolSlots.length) / lessonsCount);
      const endIdx = Math.max(startIdx + 1, Math.floor(((i + 1) * schoolSlots.length) / lessonsCount));
      const slice = schoolSlots.slice(startIdx, endIdx);
      const showPeriod = schedule.hasDoubleLessonsOnSameDay && Boolean(slice.some(s => Boolean(s.periodNumber)));
      out.push(formatSlotSliceLabel(slice, showPeriod));
    }
  } else {
    // Mais aulas no guia do que slots individuais: distribui proporcionalmente sem deixar nenhuma aula sem data
    for (let i = 0; i < lessonsCount; i++) {
      const slotIdx = Math.min(
        schoolSlots.length - 1,
        Math.floor((i * schoolSlots.length) / lessonsCount)
      );
      const slot = schoolSlots[slotIdx];
      out.push(formatSlotSliceLabel([slot], Boolean(slot.periodNumber && schedule.hasDoubleLessonsOnSameDay)));
    }
  }

  return {
    dates: out,
    startIso,
    endIso,
    weeklyLessons: schedule.weeklyLessons,
    totalSchoolSlots: schoolSlots.length,
    weekdaysSummary: schedule.weekdaysSummary,
    source: schedule.source,
  };
}

/**
 * Calcula automaticamente as datas previstas de aula no Plano de Ensino cruzando
 * os dias da semana em que o professor leciona aquela disciplina naquela turma (Grade)
 * com os dias letivos do Bimestre (Calendário Escolar).
 */
export function suggestLessonDatesForClass(params: {
  workspace?: TimetableWorkspace | null;
  calendar?: SchoolCalendarConfig | null;
  bimesterId: BimesterId;
  className: string;
  anoSerie?: string;
  discipline: string;
  teacherName?: string;
  lessonsCount: number;
  periodoInicio?: string;
  periodoFim?: string;
}): string[] {
  return computeLessonScheduleDistribution(params).dates;
}

export interface QuinzenaScheduleResult {
  periodoData: string;
  numeroAulasPrevistas: string;
  startIso: string;
  endIso: string;
  totalSlots: number;
  weeklyLessons: number;
  weekdaysSummary: string;
  source: LessonScheduleDistributionResult['source'];
  slots: LessonScheduleSlot[];
}

/**
 * Calcula automaticamente as datas exatas de uma Quinzena para uma turma específica
 * cruzando o Calendário Letivo (descontando feriados/recessos) com a Grade Horária da turma.
 */
export function computeQuinzenaScheduleForClass(params: {
  workspace?: TimetableWorkspace | null;
  calendar?: SchoolCalendarConfig | null;
  bimesterId: BimesterId;
  quinzenaNumero: number;
  deadlines?: PlanningDeadline[];
  className: string;
  anoSerie?: string;
  discipline: string;
  teacherName?: string;
  fallbackPeriodoData?: string;
}): QuinzenaScheduleResult {
  const {
    workspace,
    calendar,
    bimesterId,
    quinzenaNumero,
    deadlines = [],
    className,
    anoSerie,
    discipline,
    teacherName,
    fallbackPeriodoData = '',
  } = params;

  const matchingDeadline = deadlines.find(
    d =>
      d.tipoDocumento === 'plano_aula_quinzenal' &&
      d.bimestre === bimesterId &&
      d.ativo !== false &&
      (d.quinzenaNumero || 1) === quinzenaNumero &&
      Boolean(d.periodoInicio && d.periodoFim)
  );
  const generatedQuinzenas = generateBimesterQuinzenas(bimesterId, calendar);
  const matchedGen =
    generatedQuinzenas.find(q => q.quinzenaNumero === quinzenaNumero) || generatedQuinzenas[0];

  const bimesterBounds = resolveBimesterBounds(bimesterId, calendar);
  const startIso = matchingDeadline?.periodoInicio || matchedGen?.periodoInicio || bimesterBounds.startIso;
  const endIso = matchingDeadline?.periodoFim || matchedGen?.periodoFim || bimesterBounds.endIso;

  const schedule = resolveClassWeekdaySlots({
    workspace,
    className,
    anoSerie,
    discipline,
    teacherName,
  });

  const slots = generateSchoolSlotsInRange(startIso, endIso, schedule, calendar);

  if (slots.length === 0) {
    const fallbackRange =
      startIso && endIso
        ? `${formatIsoDateShortBr(startIso)} a ${formatIsoDateShortBr(endIso)}`
        : fallbackPeriodoData;
    return {
      periodoData: fallbackRange,
      numeroAulasPrevistas: '',
      startIso,
      endIso,
      totalSlots: 0,
      weeklyLessons: schedule.weeklyLessons,
      weekdaysSummary: schedule.weekdaysSummary,
      source: schedule.source,
      slots: [],
    };
  }

  const distinctDatesCount = new Set(slots.map(s => s.iso)).size;
  const periodoData =
    distinctDatesCount <= 5
      ? formatSlotSliceLabel(slots, false)
      : `${formatIsoDateShortBr(slots[0].iso)} a ${formatIsoDateShortBr(slots[slots.length - 1].iso)} (${schedule.weekdaysSummary} · ${slots.length} aulas)`;

  return {
    periodoData,
    numeroAulasPrevistas: `${slots.length} aula${slots.length === 1 ? '' : 's'} prevista${slots.length === 1 ? '' : 's'} na quinzena`,
    startIso,
    endIso,
    totalSlots: slots.length,
    weeklyLessons: schedule.weeklyLessons,
    weekdaysSummary: schedule.weekdaysSummary,
    source: schedule.source,
    slots,
  };
}

/**
 * Clona um Plano de Ensino Bimestral ou Plano de Aula Quinzenal para uma turma destino,
 * copiando todos os conteúdos, habilidades, estratégias, recursos e avaliações,
 * recalculando automaticamente todas as datas previstas pela Grade × Calendário da turma destino
 * e definindo o status inicial como 'rascunho'.
 */
export function clonePlanningDocumentForTargetClass(params: {
  sourceDoc: PlanningDocument;
  targetClass: Pick<SchoolClass, 'id' | 'name' | 'grade'>;
  workspace?: TimetableWorkspace | null;
  calendar?: SchoolCalendarConfig | null;
  deadlines?: PlanningDeadline[];
  batchIndex?: number;
}): {
  clonedDoc: PlanningDocument;
  scheduleSummary: string;
} {
  const { sourceDoc, targetClass, workspace, calendar, deadlines = [], batchIndex = 0 } = params;
  const now = new Date().toISOString();
  const rand = Math.random().toString(36).slice(2, 6);
  const copy: PlanningDocument = JSON.parse(JSON.stringify(sourceDoc));

  const targetSeries =
    extractGradeSeriesFromClassName(targetClass.name, targetClass.grade) || sourceDoc.anoSerie;

  copy.id = `plan_${Date.now()}_${batchIndex}_${rand}`;
  copy.turmaId = targetClass.id || '';
  copy.turmaNome = targetClass.name;
  copy.anoSerie = targetSeries;
  copy.anoLetivo = sourceDoc.anoLetivo;
  copy.status = 'rascunho';
  copy.comentarioCoordenacao = '';
  copy.validadoPor = '';
  copy.validadoPorRole = '';
  copy.validadoEm = '';
  copy.validacaoHashSha256 = '';
  copy.validacaoCodigoCurto = '';
  copy.validacaoProtocolo = '';
  copy.enviadoEm = '';
  copy.criadoEm = now;
  copy.atualizadoEm = now;

  let scheduleSummary = '';

  if (copy.tipo === 'plano_ensino' && copy.planoEnsino) {
    const regularCount = copy.planoEnsino.linhas.filter(l => !l.isAvaliacaoMarco).length;
    const dist = computeLessonScheduleDistribution({
      workspace,
      calendar,
      bimesterId: copy.bimestre,
      className: targetClass.name,
      anoSerie: targetSeries,
      discipline: copy.componenteCurricular,
      teacherName: copy.professorNome,
      lessonsCount: Math.max(1, regularCount),
      periodoInicio: copy.planoEnsino.periodoInicio,
      periodoFim: copy.planoEnsino.periodoFim,
    });

    copy.planoEnsino.periodoInicio = dist.startIso || copy.planoEnsino.periodoInicio;
    copy.planoEnsino.periodoFim = dist.endIso || copy.planoEnsino.periodoFim;

    let idx = 0;
    copy.planoEnsino.linhas = copy.planoEnsino.linhas.map((l, rowIdx) => {
      const freshRowId = `row_${Date.now()}_${batchIndex}_${rowIdx}_${Math.random().toString(36).slice(2, 5)}`;
      if (l.isAvaliacaoMarco) {
        return { ...l, id: freshRowId, ministrada: false };
      }
      const nextDate = dist.dates[idx++] || l.dataPrevista;
      return {
        ...l,
        id: freshRowId,
        dataPrevista: nextDate,
        ministrada: false,
      };
    });

    scheduleSummary = `${dist.weekdaysSummary || 'Grade padrão'} · ${regularCount} aula(s) recalculada(s)`;
  } else if (copy.tipo === 'plano_aula_quinzenal' && copy.planoAulaQuinzenal) {
    const qInfo = computeQuinzenaScheduleForClass({
      workspace,
      calendar,
      bimesterId: copy.bimestre,
      quinzenaNumero: copy.planoAulaQuinzenal.quinzenaNumero || 1,
      deadlines,
      className: targetClass.name,
      anoSerie: targetSeries,
      discipline: copy.componenteCurricular,
      teacherName: copy.professorNome,
      fallbackPeriodoData: copy.planoAulaQuinzenal.periodoData,
    });

    copy.planoAulaQuinzenal.periodoData = qInfo.periodoData || copy.planoAulaQuinzenal.periodoData;
    if (qInfo.totalSlots > 0) {
      copy.planoAulaQuinzenal.numeroAulasPrevistas = qInfo.numeroAulasPrevistas;
    }
    copy.planoAulaQuinzenal.aulasDesenvolvimento = (
      copy.planoAulaQuinzenal.aulasDesenvolvimento || []
    ).map((aula, aIdx) => ({
      ...aula,
      id: `pa_${Date.now()}_${batchIndex}_${aIdx}_${Math.random().toString(36).slice(2, 5)}`,
      etapas: (aula.etapas || []).map((st, sIdx) => ({
        ...st,
        id: `st_${Date.now()}_${batchIndex}_${aIdx}_${sIdx}_${Math.random().toString(36).slice(2, 4)}`,
      })),
    }));

    scheduleSummary = qInfo.periodoData
      ? `${qInfo.weekdaysSummary || 'Grade'} · ${qInfo.periodoData}`
      : `${qInfo.weekdaysSummary || 'Grade padrão'}`;
  }

  return { clonedDoc: copy, scheduleSummary };
}

interface ParsedDateHint {
  iso: string;
  periodNumber?: number;
  lessonCount?: number;
}

function parseRowDateHints(
  text: string,
  referenceStartIso: string,
  referenceEndIso: string
): ParsedDateHint[] {
  const raw = String(text || '').trim();
  if (!raw) return [];

  const startYear = Number(referenceStartIso.slice(0, 4)) || new Date().getFullYear();
  const endYear = Number(referenceEndIso.slice(0, 4)) || startYear;
  const startMonth = Number(referenceStartIso.slice(5, 7)) || 1;

  const hints: ParsedDateHint[] = [];
  const regex = /(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?:\s*\(([^)]*)\))?/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(raw)) !== null) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    if (!day || !month || day < 1 || day > 31 || month < 1 || month > 12) continue;
    let year = match[3] ? Number(match[3]) : startYear;
    if (year < 100) year += 2000;
    if (!match[3] && endYear > startYear && month < startMonth) {
      year = endYear;
    }

    const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const meta = match[4] || '';
    const periodMatch = meta.match(/(\d+)\s*ª/i);
    const countMatch = meta.match(/(\d+)\s*aulas?/i);

    hints.push({
      iso,
      periodNumber: periodMatch ? Number(periodMatch[1]) : undefined,
      lessonCount: countMatch ? Number(countMatch[1]) : undefined,
    });
  }

  return hints;
}

export interface ShiftPlanoEnsinoResult {
  linhas: import('../types').PlanoEnsinoRow[];
  changed: boolean;
  shiftedRowsCount: number;
  overflowCount: number;
  reachedBimesterStart: boolean;
  bimesterEndIso: string;
  weekdaysSummary: string;
}

/**
 * Desloca a Data Prevista da aula na linha `startRowIdx` e de todas as aulas regulares
 * subsequentes em `+1` aula (empurrar cronograma) ou `-1` aula (puxar / reposição),
 * mantendo os conteúdos intactos e respeitando automaticamente a Grade Horária da turma
 * e feriados, recessos e dias não letivos do Calendário Letivo.
 */
export function shiftPlanoEnsinoScheduleFromRow(params: {
  linhas: import('../types').PlanoEnsinoRow[];
  startRowIdx: number;
  delta: 1 | -1;
  workspace?: TimetableWorkspace | null;
  calendar?: SchoolCalendarConfig | null;
  bimesterId: BimesterId;
  className: string;
  anoSerie?: string;
  discipline: string;
  teacherName?: string;
  periodoInicio?: string;
  periodoFim?: string;
}): ShiftPlanoEnsinoResult {
  const {
    linhas,
    startRowIdx,
    delta,
    workspace,
    calendar,
    bimesterId,
    className,
    anoSerie,
    discipline,
    teacherName,
    periodoInicio,
    periodoFim,
  } = params;

  const { startIso, endIso } = resolveBimesterBounds(bimesterId, calendar, periodoInicio, periodoFim);

  const schedule = resolveClassWeekdaySlots({
    workspace,
    className,
    anoSerie,
    discipline,
    teacherName,
  });

  // Gera todos os slots letivos do bimestre + margem estendida (+90 dias letivos) para suportar múltiplos deslocamentos +1
  const extendedEndDt = parseIsoToLocalDate(endIso);
  extendedEndDt.setDate(extendedEndDt.getDate() + 120);
  const extendedEndIso = toIsoDate(extendedEndDt);
  const extendedSlots = generateSchoolSlotsInRange(startIso, extendedEndIso, schedule, calendar);
  const bimesterSlotsCount = extendedSlots.filter(s => s.iso <= endIso).length;

  if (extendedSlots.length === 0 || startRowIdx < 0 || startRowIdx >= linhas.length) {
    return {
      linhas,
      changed: false,
      shiftedRowsCount: 0,
      overflowCount: 0,
      reachedBimesterStart: false,
      bimesterEndIso: endIso,
      weekdaysSummary: schedule.weekdaysSummary,
    };
  }

  const regularIndices = linhas
    .map((row, idx) => (!row.isAvaliacaoMarco ? idx : -1))
    .filter(idx => idx >= 0);

  const regularCount = regularIndices.length;
  const targetRegularPos = regularIndices.indexOf(startRowIdx);
  if (targetRegularPos === -1 || regularCount === 0) {
    return {
      linhas,
      changed: false,
      shiftedRowsCount: 0,
      overflowCount: 0,
      reachedBimesterStart: false,
      bimesterEndIso: endIso,
      weekdaysSummary: schedule.weekdaysSummary,
    };
  }

  const findSlotIndex = (
    hint: ParsedDateHint,
    minIdx: number
  ): number => {
    const searchFrom = Math.max(0, minIdx);
    // 1) Match exato de data + período a partir de minIdx
    if (hint.periodNumber) {
      const exactFrom = extendedSlots.findIndex(
        (s, idx) => idx >= searchFrom && s.iso === hint.iso && s.periodNumber === hint.periodNumber
      );
      if (exactFrom >= 0) return exactFrom;
      const exactAny = extendedSlots.findIndex(
        s => s.iso === hint.iso && s.periodNumber === hint.periodNumber
      );
      if (exactAny >= 0) return exactAny;
    }
    // 2) Match exato de data a partir de minIdx
    const dateFrom = extendedSlots.findIndex((s, idx) => idx >= searchFrom && s.iso === hint.iso);
    if (dateFrom >= 0) return dateFrom;
    const dateAny = extendedSlots.findIndex(s => s.iso === hint.iso);
    if (dateAny >= 0) return dateAny;
    // 3) Primeiro slot >= data informada
    const afterIdx = extendedSlots.findIndex(s => s.iso >= hint.iso);
    if (afterIdx >= 0) return afterIdx;
    return Math.max(0, extendedSlots.length - 1);
  };

  // Resolve os intervalos [slotStart, slotEnd) atuais das linhas regulares a partir de targetRegularPos
  const resolvedRanges = new Map<number, { start: number; span: number }>();
  let cursorMinIdx = 0;

  // Se houver linha regular imediatamente anterior, usa-a como referência mínima quando a linha alvo não tem data
  if (targetRegularPos > 0) {
    const prevRow = linhas[regularIndices[targetRegularPos - 1]];
    const prevHints = parseRowDateHints(prevRow.dataPrevista, startIso, endIso);
    if (prevHints.length > 0) {
      const prevStart = findSlotIndex(prevHints[0], 0);
      cursorMinIdx = prevStart;
    }
  }

  for (let rPos = targetRegularPos; rPos < regularCount; rPos++) {
    const rowIdx = regularIndices[rPos];
    const row = linhas[rowIdx];
    const hints = parseRowDateHints(row.dataPrevista, startIso, endIso);

    if (hints.length > 0) {
      const sIdx = findSlotIndex(hints[0], rPos === targetRegularPos ? 0 : cursorMinIdx);
      let span = 1;
      if (hints.length === 1) {
        if (hints[0].lessonCount && hints[0].lessonCount > 1) {
          span = hints[0].lessonCount;
        }
      } else {
        const lastHint = hints[hints.length - 1];
        const eStart = findSlotIndex(lastHint, sIdx);
        const lastExtra = lastHint.lessonCount && lastHint.lessonCount > 1 ? lastHint.lessonCount : 1;
        span = Math.max(1, eStart + lastExtra - sIdx);
      }
      resolvedRanges.set(rowIdx, { start: sIdx, span });
      cursorMinIdx = Math.min(extendedSlots.length - 1, sIdx + (hints[0].periodNumber ? 1 : span));
    } else {
      // Fallback proporcional caso a linha ainda estivesse sem data preenchida
      const baseSlots = Math.max(1, bimesterSlotsCount || extendedSlots.length);
      const fallbackStart =
        rPos === targetRegularPos
          ? Math.min(extendedSlots.length - 1, Math.floor((rPos * baseSlots) / regularCount))
          : Math.min(extendedSlots.length - 1, cursorMinIdx);
      const fallbackEnd = Math.max(
        fallbackStart + 1,
        Math.floor(((rPos + 1) * baseSlots) / regularCount)
      );
      const span = Math.max(1, Math.min(4, fallbackEnd - fallbackStart));
      resolvedRanges.set(rowIdx, { start: fallbackStart, span });
      cursorMinIdx = Math.min(extendedSlots.length - 1, fallbackStart + span);
    }
  }

  // Verifica se ao puxar -1 aula a linha inicial já está no primeiro horário letivo do bimestre
  const firstRange = resolvedRanges.get(startRowIdx);
  if (delta === -1 && firstRange && firstRange.start <= 0) {
    return {
      linhas,
      changed: false,
      shiftedRowsCount: 0,
      overflowCount: 0,
      reachedBimesterStart: true,
      bimesterEndIso: endIso,
      weekdaysSummary: schedule.weekdaysSummary,
    };
  }

  let shiftedRowsCount = 0;
  let overflowCount = 0;
  let reachedBimesterStart = false;

  const nextLinhas = linhas.map((row, idx) => {
    const range = resolvedRanges.get(idx);
    if (!range) return row;

    const desiredStart = range.start + delta;
    if (desiredStart < 0) {
      reachedBimesterStart = true;
    }
    const newStart = Math.max(0, Math.min(extendedSlots.length - 1, desiredStart));
    const newEnd = Math.min(extendedSlots.length, newStart + range.span);
    const slice = extendedSlots.slice(newStart, Math.max(newStart + 1, newEnd));
    const showPeriod =
      schedule.hasDoubleLessonsOnSameDay && slice.some(s => Boolean(s.periodNumber));
    const nextLabel = formatSlotSliceLabel(slice, showPeriod);

    if (slice.some(s => s.iso > endIso)) {
      overflowCount++;
    }
    if (nextLabel !== row.dataPrevista) {
      shiftedRowsCount++;
    }
    return {
      ...row,
      dataPrevista: nextLabel,
    };
  });

  return {
    linhas: nextLinhas,
    changed: shiftedRowsCount > 0,
    shiftedRowsCount,
    overflowCount,
    reachedBimesterStart,
    bimesterEndIso: endIso,
    weekdaysSummary: schedule.weekdaysSummary,
  };
}

export interface DuaTurmaProfileSummary {
  count: number;
  profileCategories: string[];
  suggestedText: string;
}

/**
 * Analisa os estudantes DUA/Inclusão da turma selecionada (respeitando o ano letivo)
 * sem expor nomes, laudos ou dados médicos, retornando apenas categorias pedagógicas
 * seguras e sugestões práticas para a Rota Pedagógica Adaptada do Plano Quinzenal.
 */
export function buildDuaTurmaProfileAndSuggestions(params: {
  students: Student[];
  classes?: SchoolClass[];
  paeePlanos?: EducacaoEspecialPlano[];
  classId?: string;
  className?: string;
  anoSerie?: string;
  anoLetivo?: number;
  discipline?: string;
  strictClassMatch?: boolean;
}): DuaTurmaProfileSummary {
  const {
    students = [],
    classes = [],
    paeePlanos = [],
    classId,
    className,
    anoSerie,
    anoLetivo,
    discipline,
    strictClassMatch = true,
  } = params;

  const activePlanosByStudentId = new Map<string, EducacaoEspecialPlano>();
  paeePlanos.forEach(p => {
    if (p.status !== 'concluido' && matchesAcademicYear(p.anoLetivo, anoLetivo)) {
      activePlanosByStudentId.set(p.studentId, p);
    }
  });

  const activeDua = students.filter(
    s =>
      s.status !== 'transferido' &&
      matchesAcademicYear(s.anoLetivo, anoLetivo) &&
      (hasStudentDua(s) || activePlanosByStudentId.has(s.id))
  );
  if (activeDua.length === 0) {
    return { count: 0, profileCategories: [], suggestedText: '' };
  }

  const targetClassId = String(classId || '').trim().toLowerCase();
  const targetClassKey = normalizeTextKey(className);
  const targetSeries = String(anoSerie || '').trim();

  let matched: Student[] = [];
  if (targetClassId || targetClassKey) {
    matched = activeDua.filter(s => {
      const sid = String(s.classId || '').trim().toLowerCase();
      const sKey = normalizeTextKey(s.className);
      return (
        (targetClassId !== '' && sid === targetClassId) ||
        (targetClassKey !== '' && sKey === targetClassKey)
      );
    });
  }

  if (matched.length === 0 && !strictClassMatch && targetSeries) {
    matched = activeDua.filter(s => {
      const clsObj = classes.find(c => c.id === s.classId || c.name === s.className);
      const stSeries = extractGradeSeriesFromClassName(s.className || '', clsObj?.grade);
      return isSameSeries(stSeries, targetSeries);
    });
  }

  if (matched.length === 0) {
    return { count: 0, profileCategories: [], suggestedText: '' };
  }

  const signals = {
    visual: false,
    fragmentacao: false,
    tempoEstendido: false,
    avaliacaoAdaptada: false,
    leituraOral: false,
    assentoPareada: false,
    paee: false,
    enriquecimento: false,
  };

  const explicitPaeeStrategies = new Set<string>();

  for (const st of matched) {
    const info = getStudentDuaSummary(st);
    const paee = activePlanosByStudentId.get(st.id);
    if (paee) {
      (paee.estrategiasDua || []).forEach(es => {
        if (es.trim()) explicitPaeeStrategies.add(es.trim());
      });
    }
    const corpus = [
      ...info.tags,
      info.needsText,
      ...(paee?.estrategiasDua || []),
      ...(paee?.apoiosAtivos || []),
      paee?.estrategiasAvaliacao || '',
    ]
      .join(' ')
      .toLowerCase();
    if (/visual|fonte|ampliad|imagem|esquema|contraste/.test(corpus)) signals.visual = true;
    if (/fragment|rotina|passo|etapa|comando|curt/.test(corpus)) signals.fragmentacao = true;
    if (/tempo estendid|tempo adicional|mais tempo|prazo/.test(corpus)) signals.tempoEstendido = true;
    if (/avalia|prova|quest[õo]es|simplificad|paread/.test(corpus)) signals.avaliacaoAdaptada = true;
    if (/leitura|oral|media[çc][ãa]o|enunciad/.test(corpus)) signals.leituraOral = true;
    if (/assento|priorit|paread|dupla|foco|aten[çc]/.test(corpus)) signals.assentoPareada = true;
    if (/paee|cuidador|aee|apoio individual|profissional|libras|assistiva/.test(corpus)) signals.paee = true;
    if (/enriquec|aprofund|altas habilidades/.test(corpus)) signals.enriquecimento = true;
  }

  const hasSpecificSignal = Object.values(signals).some(Boolean);
  if (!hasSpecificSignal) {
    // Baseline DUA universal quando há estudantes sinalizados sem etiquetas específicas cadastradas
    signals.visual = true;
    signals.fragmentacao = true;
    signals.tempoEstendido = true;
    signals.assentoPareada = true;
  }

  const categories: string[] = [];
  const bullets: string[] = [];
  const discCtx = discipline?.trim() ? ` nas aulas de ${discipline.trim()}` : '';

  if (signals.visual) {
    categories.push('Apoio visual / fonte ampliada');
    bullets.push(
      `• Apoio visual e organização gráfica: disponibilizar esquemas ilustrados, palavras-chave em destaque, mapas conceituais e material com fonte ampliada/alto contraste${discCtx}.`
    );
  }
  if (signals.fragmentacao) {
    categories.push('Fragmentação de comandos e rotina');
    bullets.push(
      '• Fragmentação de comandos e rotina visual: dividir enunciados e exercícios em etapas curtas e sequenciais, registrando previamente a sequência da aula na lousa.'
    );
  }
  if (signals.tempoEstendido || signals.avaliacaoAdaptada) {
    categories.push('Tempo estendido e flexibilização avaliativa');
    bullets.push(
      '• Tempo estendido e flexibilização avaliativa: oferecer tempo adicional na realização das atividades e avaliações, com enunciados objetivos, exemplos-modelo e possibilidade de verificação oral ou guiada.'
    );
  }
  if (signals.leituraOral) {
    categories.push('Mediação de leitura e apoio oral');
    bullets.push(
      '• Mediação de leitura e apoio oral: realizar leitura compartilhada dos textos-base e enunciados, checando a compreensão individual antes do início da prática.'
    );
  }
  if (signals.assentoPareada || bullets.length < 3) {
    categories.push('Atividade pareada e assento prioritário');
    bullets.push(
      '• Atividade pareada e posicionamento estratégico: organizar trabalho em duplas colaborativas (colega-apoio) e assento prioritário próximo ao docente/lousa para acompanhamento contínuo.'
    );
  }
  if (signals.paee) {
    categories.push('Articulação com PAEE / Apoio Escolar');
    bullets.push(
      '• Articulação com PAEE / AEE: alinhar previamente os objetivos, recursos e roteiros da quinzena com o profissional de apoio escolar para mediação durante as atividades práticas.'
    );
  }
  if (signals.enriquecimento) {
    categories.push('Enriquecimento curricular');
    bullets.push(
      '• Enriquecimento curricular: propor desafios complementares e situações-problema de aprofundamento vinculadas ao objeto de conhecimento da quinzena.'
    );
  }

  if (explicitPaeeStrategies.size > 0) {
    const stratList = Array.from(explicitPaeeStrategies);
    stratList.forEach(st => categories.push(st));
    bullets.push(
      `• Estratégias PAEE/DUA recomendadas para a turma: ${stratList.join(', ')}.`
    );
  }

  const headerLine = `Rota Pedagógica Adaptada (DUA / Inclusão — perfil pedagógico da turma ${className || anoSerie || ''}${discipline?.trim() ? ` · ${discipline.trim()}` : ''}):`.replace(/\s+\):/, '):');
  const footerNote =
    'Observação: estratégias pautadas no Desenho Universal para a Aprendizagem (DUA), preservando o sigilo de dados pessoais e médicos dos estudantes.';

  return {
    count: matched.length,
    profileCategories: Array.from(new Set(categories)),
    suggestedText: `${headerLine}\n${bullets.join('\n')}\n${footerNote}`,
  };
}

/**
 * Monta automaticamente todas as linhas do Plano de Ensino a partir de um Guia do Currículo Priorizado,
 * preenchendo datas distribuídas pela Grade/Calendário, conteúdo, estratégias iniciais, recursos,
 * avaliação e sinalizações de SARESP / SAEB (LP e Mat) / Prova Paulista.
 */
export function buildPlanoEnsinoRowsFromCurriculum(params: {
  curriculum: PrioritizedCurriculumEntry;
  workspace?: TimetableWorkspace | null;
  calendar?: SchoolCalendarConfig | null;
  bimesterId: BimesterId;
  className: string;
  teacherName?: string;
  periodoInicio?: string;
  periodoFim?: string;
}): {
  rows: import('../types').PlanoEnsinoRow[];
  distribution: LessonScheduleDistributionResult;
} {
  const { curriculum, workspace, calendar, bimesterId, className, teacherName, periodoInicio, periodoFim } = params;
  const saebApplicable = isSaebApplicableDiscipline(curriculum.componenteCurricular);

  const distribution = computeLessonScheduleDistribution({
    workspace,
    calendar,
    bimesterId,
    className: className || curriculum.anoSerie,
    anoSerie: curriculum.anoSerie,
    discipline: curriculum.componenteCurricular,
    teacherName,
    lessonsCount: curriculum.aulas.length,
    periodoInicio,
    periodoFim,
  });

  const rows: import('../types').PlanoEnsinoRow[] = curriculum.aulas.map((aula, idx) => {
    const focoSaresp = Boolean(aula.cobrancaSaresp || aula.descritorSaresp?.trim());
    const focoSaeb = saebApplicable && Boolean(aula.cobrancaSaeb || aula.descritorSaeb?.trim());
    const focoProvaPaulista = Boolean(aula.cobrancaProvaPaulista || aula.descritorProvaPaulista?.trim());

    const descParts: string[] = [];
    if (aula.descritorSaresp?.trim()) descParts.push(`SARESP: ${aula.descritorSaresp.trim()}`);
    else if (focoSaresp) descParts.push('Foco SARESP');
    if (focoSaeb && aula.descritorSaeb?.trim()) descParts.push(`SAEB: ${aula.descritorSaeb.trim()}`);
    else if (focoSaeb) descParts.push('Foco SAEB');
    if (aula.descritorProvaPaulista?.trim()) descParts.push(`Prova Paulista: ${aula.descritorProvaPaulista.trim()}`);
    else if (focoProvaPaulista) descParts.push('Foco Prova Paulista');

    const contentBase =
      aula.titulo && aula.conteudo && aula.titulo !== aula.conteudo
        ? `${aula.titulo} — ${aula.conteudo}`
        : aula.conteudo || aula.titulo;
    const conteudo = aula.habilidadePaulista?.trim()
      ? `${contentBase}\n(${aula.habilidadePaulista.trim()})`
      : contentBase;

    const md = aula.materialDigital;

    const focusTags: string[] = [];
    if (focoSaresp) focusTags.push('SARESP');
    if (focoSaeb) focusTags.push('SAEB');
    if (focoProvaPaulista) focusTags.push('Prova Paulista');

    let estrategiasDidaticas: string;
    if (md) {
      const stratParts: string[] = [];
      if (md.tecnicasAtivas.length > 0) {
        stratParts.push(`Metodologias ativas (${md.tecnicasAtivas.slice(0, 3).join(', ')})`);
      }
      if (md.paraComecar) {
        stratParts.push(`Sensibilização ("Para começar"): ${md.paraComecar.slice(0, 145)}${md.paraComecar.length > 145 ? '…' : ''}`);
      } else {
        stratParts.push(`Exposição dialogada sobre "${aula.titulo || md.tituloSlide || aula.conteudo}"`);
      }
      if (md.conducaoProfessor.length > 0) {
        const firstDin = md.conducaoProfessor[0].dinamica;
        stratParts.push(`Mediação docente: ${firstDin.slice(0, 150)}${firstDin.length > 150 ? '…' : ''}`);
      }
      if (md.naPratica) {
        stratParts.push(`Aplicação ("Na prática"): ${md.naPratica.slice(0, 130)}${md.naPratica.length > 130 ? '…' : ''}`);
      }
      if (focusTags.length > 0) {
        stratParts.push(`Resolução comentada de questões no padrão ${focusTags.join('/')}.`);
      }
      estrategiasDidaticas = stratParts.join(' · ');
    } else {
      const estrategiaBase = `Exposição dialogada e mediação ativa sobre "${aula.titulo || aula.conteudo}", com leitura orientada, atividades práticas em sala e sistematização coletiva.`;
      estrategiasDidaticas =
        focusTags.length > 0
          ? `${estrategiaBase} Resolução comentada de questões no formato ${focusTags.join('/')}.`
          : estrategiaBase;
    }

    const recursoParts: string[] = [];
    if (md) {
      recursoParts.push(`Material Digital SEDUC-SP (Aula ${aula.numero || String(idx + 1).padStart(2, '0')})`);
      if (md.videos.length > 0) {
        recursoParts.push(
          `Vídeo(s): ${md.videos
            .slice(0, 2)
            .map(v => `"${v.titulo}"`)
            .join('; ')}`
        );
      }
      if (md.livroReferencias.length > 0) {
        recursoParts.push(md.livroReferencias[0]);
      }
    }
    if (aula.recursosSugeridos?.trim()) recursoParts.push(aula.recursosSugeridos.trim());
    if (aula.livroEstudanteRef?.trim() && !recursoParts.some(r => r.includes(aula.livroEstudanteRef!.trim()))) {
      recursoParts.push(aula.livroEstudanteRef.trim());
    }
    const recursosPedagogicos =
      Array.from(new Set(recursoParts)).join(' · ') ||
      (focusTags.length > 0
        ? `Material Digital SEDUC-SP, Livro do Estudante, lousa e itens de revisão (${focusTags.join('/')}).`
        : 'Material Digital SEDUC-SP, Livro do Estudante e lousa.');

    const avaliacaoParts: string[] = [];
    if (md?.naPratica) {
      avaliacaoParts.push(`Atividade "Na Prática": ${md.naPratica.slice(0, 165)}${md.naPratica.length > 165 ? '…' : ''}`);
    } else if (md?.pauseResponda && md.pauseResponda.length > 0) {
      avaliacaoParts.push(`Checagem "Pause e Responda": ${md.pauseResponda[0].slice(0, 145)}${md.pauseResponda[0].length > 145 ? '…' : ''}`);
    } else if (aula.objetivos) {
      avaliacaoParts.push(`Verificação do objetivo: ${aula.objetivos}`);
    } else {
      avaliacaoParts.push('Observação da participação, registros no caderno e atividades dirigidas.');
    }
    if (md?.encerramento) {
      avaliacaoParts.push(`Encerramento/Caderno: ${md.encerramento.slice(0, 125)}${md.encerramento.length > 125 ? '…' : ''}`);
    }
    if (md?.trilhaExercicios) {
      avaliacaoParts.push(`Trilha de exercícios: ${md.trilhaExercicios.slice(0, 120)}${md.trilhaExercicios.length > 120 ? '…' : ''}`);
    }
    if (descParts.length > 0) avaliacaoParts.push(descParts.join(' | '));

    return {
      id: `row_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
      aulaNumero: aula.numero || String(idx + 1).padStart(2, '0'),
      isAvaliacaoMarco: false,
      dataPrevista: distribution.dates[idx] || '',
      conteudo,
      estrategiasDidaticas,
      recursosPedagogicos,
      avaliacao: avaliacaoParts.join('\n'),
      ministrada: false,
      focoSaresp,
      focoSaeb,
      focoProvaPaulista,
      descritorAvaliacaoExterna: descParts.join(' | '),
    };
  });

  return { rows, distribution };
}


/**
 * Monta automaticamente as 5 etapas oficiais do Plano de Aula Quinzenal (modelo SEDUC-SP /
 * EE Prof. Arlindo Silvestre) para 1 aula do currículo, usando 100% os dados locais do
 * Material Digital quando anexado (ou o Guia do Currículo Priorizado como fallback).
 */
export function buildPlanoAulaLessonFromCurriculum(
  lesson: PrioritizedCurriculumLesson,
  saebApplicable: boolean
): PlanoAulaDevelopmentLesson {
  const md = lesson.materialDigital;
  const num = lesson.numero || '01';
  const titulo = lesson.titulo || md?.tituloSlide || `Aula ${num}`;
  const objetivo =
    lesson.objetivos?.trim() ||
    (md?.objetivosSlide?.length ? md.objetivosSlide.join(' ') : '') ||
    `Compreender e aplicar os conceitos centrais de "${titulo}".`;

  const focoTags: string[] = [];
  if (lesson.cobrancaSaresp || lesson.descritorSaresp?.trim()) {
    focoTags.push(`SARESP${lesson.descritorSaresp?.trim() ? ` (${lesson.descritorSaresp.trim()})` : ''}`);
  }
  if (saebApplicable && (lesson.cobrancaSaeb || lesson.descritorSaeb?.trim())) {
    focoTags.push(`SAEB${lesson.descritorSaeb?.trim() ? ` (${lesson.descritorSaeb.trim()})` : ''}`);
  }
  if (lesson.cobrancaProvaPaulista || lesson.descritorProvaPaulista?.trim()) {
    focoTags.push(`Prova Paulista${lesson.descritorProvaPaulista?.trim() ? ` (${lesson.descritorProvaPaulista.trim()})` : ''}`);
  }

  const pickConducao = (regex: RegExp, fallbackIdx?: number) => {
    if (!md?.conducaoProfessor?.length) return undefined;
    const hit = md.conducaoProfessor.find(c => regex.test(c.slides) || regex.test(c.dinamica));
    if (hit) return hit;
    return fallbackIdx !== undefined ? md.conducaoProfessor[fallbackIdx] : undefined;
  };

  const condSlide3 = pickConducao(/slide\s*3\b/i, 0);
  const condMeio1 = pickConducao(/slides?\s*(?:4|5|6|7|8)\b/i, 1);
  const condMeio2 = pickConducao(/slides?\s*(?:9|10|11|12|13|14|15|16|17|18)\b/i, 2);
  const condPratica = pickConducao(/na\s+pr[aá]tica|slides?\s*(?:19|20)\b/i);
  const condFinal = pickConducao(/encerramento|slide\s*(?:21|22)\b/i);

  const techTag = md?.tecnicasAtivas?.length ? ` [${md.tecnicasAtivas.slice(0, 2).join(' · ')}]` : '';

  // Etapa 1: Sensibilização (5 min)
  const etapa1Bullets: string[] = [];
  if (md?.paraComecar) {
    etapa1Bullets.push(
      `• Acolhimento e atividade "Para começar"${techTag}: ${md.paraComecar} (Grupo 1: Identificar / Grupo 2: Relacionar).`
    );
  } else {
    etapa1Bullets.push(
      `• Acolhimento, apresentação do tema "${titulo}" e ativação de conhecimentos prévios com pergunta disparadora na lousa (Grupo 1: Identificar / Grupo 2: Relacionar).`
    );
  }
  if (condSlide3?.dinamica) {
    etapa1Bullets.push(`• Condução docente (${condSlide3.slides}): ${condSlide3.dinamica}`);
  }

  // Etapa 2: Conflito Cognitivo e Problematização (15 min)
  const etapa2Bullets: string[] = [];
  if (md?.videos && md.videos.length > 0) {
    const v = md.videos[0];
    etapa2Bullets.push(
      `• Exibição comentada do vídeo "${v.titulo}"${v.url ? ` (${v.url})` : ''}${v.orientacao ? ` — ${v.orientacao}` : ''} (Grupo 3: Analisar).`
    );
  }
  if (md?.focoConteudoResumo && md.focoConteudoResumo.length > 0) {
    etapa2Bullets.push(
      `• Exploração inicial de "Foco no conteúdo": ${md.focoConteudoResumo.slice(0, 2).join(' | ')}`
    );
  } else {
    etapa2Bullets.push(
      `• Problematização guiada a partir do Material Digital SEDUC-SP e Livro do Estudante sobre "${lesson.conteudo || titulo}" (Grupo 3: Analisar).`
    );
  }
  if (condMeio1?.dinamica) {
    etapa2Bullets.push(`• Mediação (${condMeio1.slides}): ${condMeio1.dinamica}`);
  }

  // Etapa 3: Mediação e Aprofundamento (15 min)
  const etapa3Bullets: string[] = [];
  if (md?.videos && md.videos.length > 1) {
    const v2 = md.videos[1];
    etapa3Bullets.push(
      `• Aprofundamento audiovisual: "${v2.titulo}"${v2.url ? ` (${v2.url})` : ''}.`
    );
  }
  if (md?.focoConteudoResumo && md.focoConteudoResumo.length > 2) {
    etapa3Bullets.push(
      `• Sistematização dos conceitos centrais: ${md.focoConteudoResumo.slice(2, 4).join(' | ')}`
    );
  } else {
    etapa3Bullets.push(
      `• Leitura orientada e síntese conceitual direcionada ao objetivo: ${objetivo}`
    );
  }
  if (md?.pauseResponda && md.pauseResponda.length > 0) {
    etapa3Bullets.push(`• Checagem formativa ("Pause e Responda"): ${md.pauseResponda[0]}`);
  }
  if (condMeio2?.dinamica && condMeio2 !== condMeio1) {
    etapa3Bullets.push(`• Condução docente (${condMeio2.slides}): ${condMeio2.dinamica}`);
  }

  // Etapa 4: Consolidação e Aplicação Prática (10 min)
  const etapa4Bullets: string[] = [];
  if (md?.naPratica) {
    etapa4Bullets.push(`• Atividade "Na Prática"${techTag}: ${md.naPratica}`);
  } else {
    etapa4Bullets.push(
      `• Resolução guiada de atividade prática em duplas produtivas com circulação e mediação docente.`
    );
  }
  if (condPratica?.dinamica) {
    etapa4Bullets.push(`• Correção coletiva e foco (${condPratica.slides}): ${condPratica.dinamica}`);
  } else {
    etapa4Bullets.push(
      `• Correção coletiva dialogada destacando raciocínios e justificativas com base nas evidências trabalhadas.`
    );
  }
  if (focoTags.length > 0) {
    etapa4Bullets.push(`• Conexão com avaliações externas: prática orientada para ${focoTags.join(' · ')}.`);
  }

  // Etapa 5: Encerramento (5 min)
  const etapa5Bullets: string[] = [];
  if (md?.encerramento) {
    etapa5Bullets.push(`• Síntese de "Encerramento": ${md.encerramento}`);
  } else if (md?.resumo) {
    etapa5Bullets.push(`• Síntese coletiva ("Resumo"): ${md.resumo}`);
  } else {
    etapa5Bullets.push(
      `• Registro síntese no caderno e checagem rápida de compreensão (bilhete de saída ou rodada oral).`
    );
  }
  if (condFinal?.dinamica && condFinal !== condPratica) {
    etapa5Bullets.push(`• Fechamento docente (${condFinal.slides}): ${condFinal.dinamica}`);
  }
  if (md?.trilhaExercicios) {
    etapa5Bullets.push(`• Trilha de exercícios (estudo autônomo / tarefa): ${md.trilhaExercicios}`);
  }

  const etapas: PlanoAulaStep[] = [
    {
      id: `st1_${Date.now()}_${num}`,
      titulo: '1. Etapa de Sensibilização',
      tempoSugerido: condSlide3?.tempo || '5 minutos',
      topicos: etapa1Bullets.join('\n'),
    },
    {
      id: `st2_${Date.now()}_${num}`,
      titulo: '2. Etapa de Conflito Cognitivo e Problematização',
      tempoSugerido: condMeio1?.tempo || '15 minutos',
      topicos: etapa2Bullets.join('\n'),
    },
    {
      id: `st3_${Date.now()}_${num}`,
      titulo: '3. Etapa de Mediação e Aprofundamento',
      tempoSugerido: condMeio2?.tempo || '15 minutos',
      topicos: etapa3Bullets.join('\n'),
    },
    {
      id: `st4_${Date.now()}_${num}`,
      titulo: '4. Etapa de Consolidação e Aplicação Prática',
      tempoSugerido: condPratica?.tempo || '10 minutos',
      topicos: etapa4Bullets.join('\n'),
    },
    {
      id: `st5_${Date.now()}_${num}`,
      titulo: '5. Etapa de Encerramento',
      tempoSugerido: condFinal?.tempo || '5 minutos',
      topicos: etapa5Bullets.join('\n'),
    },
  ];

  return {
    id: `pa_${Date.now()}_${num}_${Math.random().toString(36).slice(2, 5)}`,
    aulaNumero: num,
    titulo,
    objetivos: objetivo,
    cobrancaSaresp: Boolean(lesson.cobrancaSaresp || lesson.descritorSaresp?.trim()),
    descritorSaresp: lesson.descritorSaresp || '',
    cobrancaSaeb: saebApplicable && Boolean(lesson.cobrancaSaeb || lesson.descritorSaeb?.trim()),
    descritorSaeb: saebApplicable ? lesson.descritorSaeb || '' : '',
    cobrancaProvaPaulista: Boolean(lesson.cobrancaProvaPaulista || lesson.descritorProvaPaulista?.trim()),
    descritorProvaPaulista: lesson.descritorProvaPaulista || '',
    habilidadePaulista: lesson.habilidadePaulista || md?.habilidade || '',
    etapas,
  };
}

/**
 * Monta localmente Estratégias (A, B, C, D), Avaliação e Rota Pedagógica Adaptada (DUA)
 * para um Plano de Aula Quinzenal a partir das aulas selecionadas e seus Materiais Digitais.
 */
export function buildPlanoAulaSummaryFromLessons(
  selectedCurriculumLessons: PrioritizedCurriculumLesson[],
  componenteCurricular: string,
  anoSerie: string,
  saebApplicable: boolean
): {
  estrategias: string;
  avaliacao: string;
  adaptacaoCurricular: string;
} {
  const mdLessons = selectedCurriculumLessons.filter(l => Boolean(l.materialDigital));
  const techniques = Array.from(
    new Set(mdLessons.flatMap(l => l.materialDigital?.tecnicasAtivas || []))
  );
  const videos = mdLessons.flatMap(l => l.materialDigital?.videos || []).slice(0, 3);
  const naPraticaList = mdLessons
    .filter(l => Boolean(l.materialDigital?.naPratica))
    .map(l => `Aula ${l.numero}: ${l.materialDigital!.naPratica!.slice(0, 120)}…`);
  const trilhaList = mdLessons
    .filter(l => Boolean(l.materialDigital?.trilhaExercicios))
    .map(l => `Aula ${l.numero}: ${l.materialDigital!.trilhaExercicios!.slice(0, 110)}`);

  const hasSaresp = selectedCurriculumLessons.some(l => l.cobrancaSaresp || l.descritorSaresp?.trim());
  const hasSaeb = saebApplicable && selectedCurriculumLessons.some(l => l.cobrancaSaeb || l.descritorSaeb?.trim());
  const hasPp = selectedCurriculumLessons.some(l => l.cobrancaProvaPaulista || l.descritorProvaPaulista?.trim());
  const extTags = [hasSaresp ? 'SARESP' : '', hasSaeb ? 'SAEB' : '', hasPp ? 'Prova Paulista' : ''].filter(Boolean);
  const titlesSummary = selectedCurriculumLessons
    .slice(0, 4)
    .map(l => `Aula ${l.numero} (${l.titulo || l.conteudo})`)
    .join('; ');

  const estrategias = [
    `A) Sensibilização e ativação de conhecimentos prévios: acolhimento da turma em ${componenteCurricular} (${anoSerie}), retomada dialogada via seção "Para começar"${techniques.length > 0 ? ` com dinâmicas ativas (${techniques.slice(0, 3).join(', ')})` : ''} e perguntas graduadas por complexidade cognitiva (Grupo 1: Identificar; Grupo 2: Relacionar; Grupo 3: Analisar).`,
    `B) Problematização e exploração guiada: leitura compartilhada dos slides do Material Digital SEDUC-SP e do Livro do Estudante sobre ${titlesSummary || componenteCurricular}${videos.length > 0 ? `, articulada à análise comentada de vídeo(s) como "${videos[0].titulo}"` : ''}.`,
    `C) Mediação ativa e prática colaborativa: checagens formativas ("Pause e Responda") e execução em duplas ou grupos produtivos das atividades "Na Prática", com circulação docente e devolutiva imediata.`,
    `D) Consolidação e sistematização: correção coletiva na lousa, registro síntese no caderno ("Encerramento"/"Resumo")${trilhaList.length > 0 ? ', indicação da Trilha de Exercícios' : ''}${extTags.length > 0 ? ` e prática de questões no padrão ${extTags.join('/')}` : ''}.`,
  ].join('\n');

  const avaliacaoParts = [
    `Avaliação formativa e contínua ao longo das ${selectedCurriculumLessons.length} aula(s) previstas, observando a participação nas discussões, os registros organizados no caderno e o desempenho nas checagens em sala.`,
  ];
  if (naPraticaList.length > 0) {
    avaliacaoParts.push(`Verificação prática vinculada ao Material Digital — ${naPraticaList.slice(0, 3).join(' | ')}`);
  }
  if (trilhaList.length > 0) {
    avaliacaoParts.push(`Acompanhamento de estudo autônomo (Trilha de Exercícios): ${trilhaList.slice(0, 2).join(' | ')}`);
  }
  if (extTags.length > 0) {
    avaliacaoParts.push(`Atenção prioritária aos descritores e habilidades avaliadas em ${extTags.join(', ')}, com recuperação contínua para estudantes com defasagem.`);
  }
  const avaliacao = avaliacaoParts.join('\n');

  const adaptacaoCurricular = [
    `Rota Pedagógica Adaptada (DUA — ${componenteCurricular} · ${anoSerie}):`,
    `• Acesso e apresentação: disponibilizar comandos curtos e fracionados passo a passo para ${titlesSummary || 'as atividades da quinzena'}, destacando palavras-chave, esquemas visuais e sínteses na lousa${videos.length > 0 ? ' (com legendas/pausas comentadas durante a exibição dos vídeos)' : ''}.`,
    `• Mediação e agrupamento produtivo: organizar duplas colaborativas com colega-tutor nas atividades "Pause e Responda" e "Na Prática", iniciando por tarefas de identificação direta (Grupo 1) antes de avançar para relações e análises (Grupos 2 e 3).`,
    `• Múltiplas formas de expressão e registro: flexibilizar o tempo de entrega e aceitar respostas orais mediadas, mapas mentais, quadros comparativos guiados ou questões objetivas estruturadas de menor extensão.`,
  ].join('\n');

  return { estrategias, avaliacao, adaptacaoCurricular };
}

/**
 * Gerador pedagógico estruturado baseado diretamente nos dados do Currículo Priorizado.
 * Garante funcionamento contínuo do "Rascunho Assistido" mesmo sem créditos de IA.
 */
export function buildDeterministicPlanningDraft(
  docType: PlanningDocType,
  contexto: Record<string, any>
): Record<string, any> {
  const componente = String(contexto.componenteCurricular || 'componente curricular').trim();
  const serie = String(contexto.anoSerie || contexto.turmaNome || 'turma').trim();
  const bimestre = String(contexto.bimestre || 'bimestre').trim();


  if (docType === 'plano_aula_quinzenal') {
    const aulas: Array<Record<string, any>> = Array.isArray(contexto.aulas) ? contexto.aulas : [];
    const hasSaresp = aulas.some(a => a.cobrancaSaresp || a.descritorSaresp);
    const hasSaeb = aulas.some(a => a.cobrancaSaeb || a.descritorSaeb);
    const hasPp = aulas.some(a => a.cobrancaProvaPaulista || a.descritorProvaPaulista);
    const extTags = [hasSaresp ? 'SARESP' : '', hasSaeb ? 'SAEB' : '', hasPp ? 'Prova Paulista' : ''].filter(Boolean);

    return {
      estrategias: [
        `A) Sensibilização e levantamento de conhecimentos prévios: acolhimento da turma, apresentação dos objetivos da quinzena em ${componente} (${serie}) e retomada dialogada de conceitos anteriores.`,
        `B) Problematização e análise guiada: leitura compartilhada e exploração orientada do Material Digital SEDUC-SP e Livro do Estudante com perguntas disparadoras.`,
        `C) Mediação ativa e prática colaborativa: resolução de exercícios e situações-problema em duplas/grupos com intervenção docente focada nas dúvidas recorrentes.`,
        `D) Consolidação e verificação: socialização das respostas, registro síntese no caderno${extTags.length > 0 ? ` e resolução comentada de questões no padrão ${extTags.join('/')}` : ''}.`,
      ].join('\n'),
      avaliacao: `Verificação formativa contínua durante a mediação em sala, conferência dos registros no caderno e resolução de atividades práticas vinculadas aos objetivos das ${aulas.length} aula(s) previstas${extTags.length > 0 ? `, com atenção especial às habilidades avaliadas em ${extTags.join(', ')}` : ''}.`,
      adaptacaoCurricular: `Rota Pedagógica Adaptada: disponibilizar comandos curtos e objetivos passo a passo, apoio visual (esquemas, mapas mentais e palavras-chave destacadas na lousa), agrupamento produtivo com colega monitor, tempo flexibilizado para registros e verificação oral ou por questões estruturadas de menor extensão.`,
      etapasPorAula: aulas.map((a, idx) => {
        const num = String(a.aulaNumero || idx + 1);
        const titulo = String(a.titulo || `Aula ${num}`).trim();
        const objetivo = String(a.objetivos || `consolidar os conceitos centrais de ${titulo}`).trim();
        const focoAula = [
          a.cobrancaSaresp || a.descritorSaresp ? `SARESP${a.descritorSaresp ? ` (${a.descritorSaresp})` : ''}` : '',
          a.cobrancaSaeb || a.descritorSaeb ? `SAEB${a.descritorSaeb ? ` (${a.descritorSaeb})` : ''}` : '',
          a.cobrancaProvaPaulista || a.descritorProvaPaulista ? `Prova Paulista${a.descritorProvaPaulista ? ` (${a.descritorProvaPaulista})` : ''}` : '',
        ].filter(Boolean);

        return {
          aulaNumero: num,
          etapas: [
            {
              titulo: '1. Etapa de Sensibilização',
              tempoSugerido: '5 minutos',
              topicos: `• Acolhimento e apresentação do tema "${titulo}".\n• Pergunta disparadora na lousa para ativar conhecimentos prévios da turma.`,
            },
            {
              titulo: '2. Problematização e Análise',
              tempoSugerido: '15 minutos',
              topicos: `• Leitura orientada e análise dos conceitos centrais no Material Digital / Livro do Estudante.\n• Destaque das ideias-chave voltadas para: ${objetivo}.`,
            },
            {
              titulo: '3. Mediação e Prática Orientada',
              tempoSugerido: '15 minutos',
              topicos: `• Resolução guiada de atividade prática em duplas produtivas com circulação docente.\n• Intervenção pontual nas dificuldades identificadas${focoAula.length > 0 ? ` com foco em ${focoAula.join(' · ')}` : ''}.`,
            },
            {
              titulo: '4. Consolidação e Verificação',
              tempoSugerido: '10 minutos',
              topicos: `• Correção coletiva dialogada e registro síntese no caderno.\n• Checagem rápida de compreensão (bilhete de saída ou pergunta oral de fechamento).`,
            },
          ],
        };
      }),
    };
  }

  // Plano de Ensino
  const aulas: Array<Record<string, any>> = Array.isArray(contexto.aulas) ? contexto.aulas : [];
  return {
    sugestoes: aulas.map((a, idx) => {
      const num = String(a.aulaNumero || String(idx + 1).padStart(2, '0'));
      const rawConteudo = String(a.conteudo || `Aula ${num}`).split('\n')[0].trim();
      const shortTopic = rawConteudo.length > 110 ? `${rawConteudo.slice(0, 107)}...` : rawConteudo;
      const focoList = [
        a.focoSaresp ? 'SARESP' : '',
        a.focoSaeb ? 'SAEB' : '',
        a.focoProvaPaulista ? 'Prova Paulista' : '',
      ].filter(Boolean);

      return {
        aulaNumero: num,
        estrategiasDidaticas:
          focoList.length > 0
            ? `Aula dialogada com problematização inicial sobre "${shortTopic}", leitura orientada e prática dirigida com itens no formato ${focoList.join('/')}.`
            : `Aula dialogada e problematização sobre "${shortTopic}", seguida de leitura orientada, atividade prática em duplas e sistematização coletiva na lousa.`,
        recursosPedagogicos:
          String(a.recursosPedagogicos || '').trim() ||
          (focoList.length > 0
            ? `Material Digital SEDUC-SP, Livro do Estudante, lousa e banco de questões (${focoList.join('/')}).`
            : 'Material Digital SEDUC-SP, Livro do Estudante, caderno e lousa.'),
        avaliacao:
          String(a.avaliacao || '').trim() ||
          `Verificação formativa da participação, registros no caderno e resolução das atividades propostas sobre "${shortTopic}"${focoList.length > 0 ? ` (${focoList.join(' / ')})` : ''}.`,
      };
    }),
  };
}

// =========================================================================
// MOTOR DE ATRIBUIÇÕES DOCENTES & ALERTAS DE ATRASO PARA A COORDENAÇÃO
// =========================================================================

export interface TeacherAssignment {
  key: string;
  teacherName: string;
  classId: string;
  className: string;
  anoSerie: string;
  discipline: string;
  weeklyLessons?: number;
}

export interface TeacherTeamAnalysis {
  profile?: TimetableTeacherProfile;
  canonicalName: string;
  matchedNameKeys: Set<string>;
  areas: string[];
  disciplines: string[];
  assignments: TeacherAssignment[];
  assignedSeries: string[];
  assignedClassNames: string[];
  matchingCurricula: PrioritizedCurriculumEntry[];
  exactAssignedCurriculaIds: Set<string>;
  otherCurricula: PrioritizedCurriculumEntry[];
  hasTeamAttribution: boolean;
}

/**
 * Extrai automaticamente todas as combinações únicas (Professor × Turma × Disciplina)
 * da Grade Curricular / Equipe (workspace.matrix + workspace.cells).
 */
export function extractTeacherAssignments(
  workspace?: TimetableWorkspace | null,
  classes?: SchoolClass[]
): TeacherAssignment[] {
  const map = new Map<string, TeacherAssignment>();

  const register = (
    teacherName?: string,
    classId?: string,
    className?: string,
    discipline?: string,
    gradeHint?: string,
    weeklyLessons?: number
  ) => {
    const tName = String(teacherName || '').trim();
    const cName = String(className || '').trim();
    const disc = String(discipline || '').trim();
    if (!tName || !cName || !disc) return;
    if (normalizeTextKey(disc).includes('intervalo') || normalizeTextKey(disc).includes('almoco')) return;
    const key = `${normalizeTeacherKey(tName)}|${normalizeTextKey(cName)}|${normalizeTextKey(disc)}`;
    const existing = map.get(key);
    if (!existing) {
      const matchedClass = classes?.find(
        c => c.id === classId || normalizeTextKey(c.name) === normalizeTextKey(cName)
      );
      map.set(key, {
        key,
        teacherName: tName,
        classId: matchedClass?.id || classId || cName,
        className: matchedClass?.name || cName,
        anoSerie: extractGradeSeriesFromClassName(matchedClass?.name || cName, gradeHint || matchedClass?.grade),
        discipline: disc,
        weeklyLessons: weeklyLessons || 0,
      });
    } else if (weeklyLessons && (!existing.weeklyLessons || weeklyLessons > existing.weeklyLessons)) {
      existing.weeklyLessons = weeklyLessons;
    }
  };

  if (workspace) {
    for (const item of workspace.matrix || []) {
      register(item.teacherName, item.classId, item.className, item.discipline, item.gradeSeries, item.weeklyLessons);
    }
    const cellCounts = new Map<string, number>();
    for (const cell of workspace.cells || []) {
      if (cell.teacherName && cell.discipline && !cell.fixedLabel) {
        const ck = `${normalizeTeacherKey(cell.teacherName)}|${normalizeTextKey(cell.className)}|${normalizeTextKey(cell.discipline)}`;
        cellCounts.set(ck, (cellCounts.get(ck) || 0) + 1);
      }
    }
    for (const cell of workspace.cells || []) {
      if (cell.teacherName && cell.discipline && !cell.fixedLabel) {
        const ck = `${normalizeTeacherKey(cell.teacherName)}|${normalizeTextKey(cell.className)}|${normalizeTextKey(cell.discipline)}`;
        register(cell.teacherName, cell.classId, cell.className, cell.discipline, undefined, cellCounts.get(ck) || 1);
      }
    }
  }

  return Array.from(map.values()).sort((a, b) =>
    a.teacherName.localeCompare(b.teacherName, 'pt-BR') ||
    a.className.localeCompare(b.className, 'pt-BR', { numeric: true }) ||
    a.discipline.localeCompare(b.discipline, 'pt-BR')
  );
}

/**
 * Analisa integralmente o cadastro e as aulas atribuídas ao docente em
 * Grade Curricular & Calendário Letivo > Equipe (perfil docente, áreas, disciplinas,
 * turmas atribuídas na matriz, aulas na grade e compatibilidade com a Base Curricular).
 */
export function analyzeTeacherTeamProfile(params: {
  workspace?: TimetableWorkspace | null;
  classes?: SchoolClass[];
  curricula?: PrioritizedCurriculumEntry[];
  user?: UserSession | null;
  teacherName?: string;
  teacherId?: string;
}): TeacherTeamAnalysis {
  const { workspace, classes = [], curricula = [], user, teacherName, teacherId } = params;
  const targetName = (teacherName || user?.name || '').trim();
  const targetNameKey = normalizeTeacherKey(targetName);
  const resolvedUserId = teacherId || user?.id;

  const profile = (workspace?.teachers || []).find(p => {
    if (resolvedUserId && (p.userId === resolvedUserId || p.id === resolvedUserId)) return true;
    if (targetNameKey && normalizeTeacherKey(p.name) === targetNameKey) return true;
    return false;
  });

  const canonicalName = profile?.name?.trim() || targetName;
  const matchedNameKeys = new Set<string>();
  if (targetNameKey) matchedNameKeys.add(targetNameKey);
  if (profile?.name) {
    const pk = normalizeTeacherKey(profile.name);
    if (pk) matchedNameKeys.add(pk);
  }

  const areas = Array.from(
    new Set(
      [...(profile?.areas || []), profile?.area || '']
        .map(a => normalizeKnowledgeAreaCode(a))
        .filter(Boolean)
    )
  );

  const allAssignments = extractTeacherAssignments(workspace, classes);
  const assignments = allAssignments.filter(a => matchedNameKeys.has(normalizeTeacherKey(a.teacherName)));

  const discMap = new Map<string, string>();
  const addDisc = (raw?: string) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    const k = canonicalDisciplineKey(clean);
    if (k && !discMap.has(k)) discMap.set(k, clean);
  };
  (profile?.disciplines || []).forEach(addDisc);
  assignments.forEach(a => addDisc(a.discipline));
  const disciplines = Array.from(discMap.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));

  const assignedClassNames = Array.from(new Set(assignments.map(a => a.className))).sort((a, b) =>
    a.localeCompare(b, 'pt-BR', { numeric: true })
  );
  const assignedSeries = Array.from(new Set(assignments.map(a => a.anoSerie).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b, 'pt-BR', { numeric: true })
  );

  const sortedCurricula = sortCurriculaEntries(curricula);
  const exactMatched: PrioritizedCurriculumEntry[] = [];
  const disciplineMatched: PrioritizedCurriculumEntry[] = [];
  const exactAssignedCurriculaIds = new Set<string>();
  const otherCurricula: PrioritizedCurriculumEntry[] = [];

  for (const c of sortedCurricula) {
    const matchesExactPair = assignments.some(
      a => isSameDiscipline(a.discipline, c.componenteCurricular) && isSameSeries(a.anoSerie, c.anoSerie)
    );
    const matchesTeacherDiscipline = disciplines.some(d => isSameDiscipline(d, c.componenteCurricular));

    if (matchesExactPair) {
      exactAssignedCurriculaIds.add(c.id);
      exactMatched.push(c);
    } else if (matchesTeacherDiscipline) {
      disciplineMatched.push(c);
    } else {
      otherCurricula.push(c);
    }
  }

  // Todos os guias das matérias que o professor leciona (segundo Equipe & Docentes + Grade),
  // priorizando primeiro os que coincidem exatamente com as séries atribuídas
  const matchingCurricula = [...exactMatched, ...disciplineMatched];

  return {
    profile,
    canonicalName,
    matchedNameKeys,
    areas,
    disciplines,
    assignments,
    assignedSeries,
    assignedClassNames,
    matchingCurricula,
    exactAssignedCurriculaIds,
    otherCurricula,
    hasTeamAttribution: Boolean(profile || assignments.length > 0 || disciplines.length > 0),
  };
}

export type ComplianceState =
  | 'atrasado'
  | 'vence_em_breve'
  | 'pendente'
  | 'aguardando_validacao'
  | 'ajuste_solicitado'
  | 'validado';

export interface PlanningComplianceItem {
  id: string;
  deadline: PlanningDeadline;
  teacherName: string;
  className: string;
  anoSerie: string;
  discipline: string;
  document?: PlanningDocument;
  state: ComplianceState;
  daysOverdue: number; // > 0 se atrasado
  daysUntilDue: number; // >= 0 se ainda no prazo
}

export interface PlanningComplianceSummary {
  items: PlanningComplianceItem[];
  overdueCount: number;
  dueSoonCount: number;
  awaitingReviewCount: number;
  adjustmentRequestedCount: number;
  validatedCount: number;
  overdueTeachersCount: number;
}

export function diffDaysIso(fromIso: string, toIso: string): number {
  const a = parseIsoToLocalDate(fromIso);
  const b = parseIsoToLocalDate(toIso);
  return Math.round((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24));
}

export function computePlanningCompliance(params: {
  deadlines: PlanningDeadline[];
  documents: PlanningDocument[];
  assignments: TeacherAssignment[];
  todayIso?: string;
  filterTeacherUser?: UserSession | null;
  filterTeacherKeys?: Set<string> | null;
}): PlanningComplianceSummary {
  const { deadlines, documents, assignments, filterTeacherUser, filterTeacherKeys } = params;
  const today = params.todayIso || getLocalTodayStr();
  const activeDeadlines = deadlines.filter(
    d => d.ativo !== false && (d.tipoDocumento as string) !== 'guia_aprendizagem'
  );
  const activeDocuments = documents.filter(d => (d.tipo as string) !== 'guia_aprendizagem');

  const activeTeacherKeys = new Set<string>();
  if (filterTeacherUser?.name) {
    const k = normalizeTeacherKey(filterTeacherUser.name);
    if (k) activeTeacherKeys.add(k);
  }
  if (filterTeacherKeys) {
    filterTeacherKeys.forEach(k => {
      if (k) activeTeacherKeys.add(k);
    });
  }

  const filteredAssignments =
    activeTeacherKeys.size > 0
      ? assignments.filter(a => activeTeacherKeys.has(normalizeTeacherKey(a.teacherName)))
      : assignments;

  const items: PlanningComplianceItem[] = [];

  for (const deadline of activeDeadlines) {
    const scopedTargets: Array<{ teacherName: string; className: string; anoSerie: string; discipline: string; key: string }> = [];
    const seen = new Set<string>();

    for (const a of filteredAssignments) {
      const targetKey = a.key;
      if (seen.has(targetKey)) continue;
      seen.add(targetKey);
      scopedTargets.push({
        teacherName: a.teacherName,
        className: a.className,
        anoSerie: a.anoSerie,
        discipline: a.discipline,
        key: targetKey,
      });
    }

    for (const target of scopedTargets) {
      const matchedDoc = activeDocuments.find(doc => {
        if (doc.tipo !== deadline.tipoDocumento) return false;
        if (doc.bimestre !== deadline.bimestre) return false;
        if (normalizeTeacherKey(doc.professorNome) !== normalizeTeacherKey(target.teacherName)) return false;
        if (!isSameDiscipline(doc.componenteCurricular, target.discipline)) return false;
        if (normalizeTextKey(doc.turmaNome) !== normalizeTextKey(target.className)) return false;
        if (deadline.tipoDocumento === 'plano_aula_quinzenal' && deadline.quinzenaNumero) {
          if (doc.prazoId && doc.prazoId === deadline.id) return true;
          return doc.planoAulaQuinzenal?.quinzenaNumero === deadline.quinzenaNumero;
        }
        return true;
      });

      const daysDelta = diffDaysIso(today, deadline.dataLimiteEntrega);
      let state: ComplianceState = 'pendente';

      if (matchedDoc) {
        if (matchedDoc.status === 'validado') {
          state = 'validado';
        } else if (matchedDoc.status === 'enviado') {
          state = 'aguardando_validacao';
        } else if (matchedDoc.status === 'ajuste_solicitado') {
          state = 'ajuste_solicitado';
        } else {
          // rascunho ainda não enviado conta como atrasado se prazo venceu
          state = daysDelta < 0 ? 'atrasado' : daysDelta <= 3 ? 'vence_em_breve' : 'pendente';
        }
      } else {
        state = daysDelta < 0 ? 'atrasado' : daysDelta <= 3 ? 'vence_em_breve' : 'pendente';
      }

      items.push({
        id: `${deadline.id}__${target.key}`,
        deadline,
        teacherName: target.teacherName,
        className: target.className,
        anoSerie: target.anoSerie,
        discipline: target.discipline,
        document: matchedDoc,
        state,
        daysOverdue: daysDelta < 0 ? Math.abs(daysDelta) : 0,
        daysUntilDue: daysDelta >= 0 ? daysDelta : 0,
      });
    }
  }

  // Inclui também documentos avulsos que estejam em "enviado" ou "ajuste_solicitado" mesmo se não houver prazo cadastrado
  for (const doc of documents) {
    if (activeTeacherKeys.size > 0 && !activeTeacherKeys.has(normalizeTeacherKey(doc.professorNome))) continue;
    const alreadyMapped = items.some(it => it.document?.id === doc.id);
    if (!alreadyMapped && (doc.status === 'enviado' || doc.status === 'ajuste_solicitado')) {
      items.push({
        id: `doc_avulso__${doc.id}`,
        deadline: {
          id: doc.prazoId || `avulso_${doc.id}`,
          schoolId: doc.schoolId,
          anoLetivo: doc.anoLetivo,
          bimestre: doc.bimestre,
          tipoDocumento: doc.tipo,
          titulo: `${PLANNING_DOC_TYPE_LABELS[doc.tipo]} · ${BIMESTER_LABELS[doc.bimestre]}`,
          dataLimiteEntrega: today,
          ativo: true,
          atualizadoEm: doc.atualizadoEm,
        },
        teacherName: doc.professorNome,
        className: doc.turmaNome || doc.anoSerie,
        anoSerie: doc.anoSerie,
        discipline: doc.componenteCurricular,
        document: doc,
        state: doc.status === 'enviado' ? 'aguardando_validacao' : 'ajuste_solicitado',
        daysOverdue: 0,
        daysUntilDue: 0,
      });
    }
  }

  const overdueItems = items.filter(i => i.state === 'atrasado');
  const overdueTeachers = new Set(overdueItems.map(i => normalizeTeacherKey(i.teacherName)));

  return {
    items,
    overdueCount: overdueItems.length,
    dueSoonCount: items.filter(i => i.state === 'vence_em_breve').length,
    awaitingReviewCount: items.filter(i => i.state === 'aguardando_validacao').length,
    adjustmentRequestedCount: items.filter(i => i.state === 'ajuste_solicitado').length,
    validatedCount: items.filter(i => i.state === 'validado').length,
    overdueTeachersCount: overdueTeachers.size,
  };
}
