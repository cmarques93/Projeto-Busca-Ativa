import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import {
  AttendanceRecord,
  BimesterDisciplineMeta,
  BimesterGradeCell,
  BimesterId,
  BimesterSynthesisSheet,
  CouncilGradeAdjustment,
  GradeSpecialCode,
  SchoolCalendarConfig,
  SchoolClass,
  Student,
  SynthesisAreaGroup,
  TimetableWorkspace,
} from '../types';
import { normalizeTextKey } from './planningUtils';
import { getActiveAcademicYear, matchesAcademicYear } from '../lib/academicYearState';
import { registrarAuditoria } from '../lib/auditService';
import {
  BIMESTER_LABELS,
  inferSynthesisDisciplineArea as inferDisciplineArea,
  normalizeDisciplineFirestoreKey as normalizeDisciplineKey,
  normalizeNameForMatch,
} from './sharedCurriculumUtils';

export { BIMESTER_LABELS, inferDisciplineArea, normalizeDisciplineKey, normalizeNameForMatch };

function normalizeSeriesKey(raw: string): string {
  return normalizeTextKey(raw)
    .replace(/º|°|ª/g, '')
    .replace(/\b(ano|serie|do|da|de|ensino|fundamental|medio|ef|em|turma)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const BIMESTER_SHORT: Record<BimesterId, string> = {
  '1B': '1º Bim',
  '2B': '2º Bim',
  '3B': '3º Bim',
  '4B': '4º Bim',
};

export const AREA_ORDER: SynthesisAreaGroup[] = [
  'Linguagens',
  'Matemática e Ciências da Natureza',
  'Humanas',
  'Parte Diversificada',
];

export const AREA_STYLES: Record<
  SynthesisAreaGroup,
  { headerBg: string; headerText: string; subBg: string; border: string; pdfRgb: [number, number, number] }
> = {
  Linguagens: {
    headerBg: 'bg-orange-100/90',
    headerText: 'text-orange-950',
    subBg: 'bg-orange-50/70',
    border: 'border-orange-200',
    pdfRgb: [253, 232, 215],
  },
  'Matemática e Ciências da Natureza': {
    headerBg: 'bg-emerald-100/90',
    headerText: 'text-emerald-950',
    subBg: 'bg-emerald-50/70',
    border: 'border-emerald-200',
    pdfRgb: [217, 240, 224],
  },
  Humanas: {
    headerBg: 'bg-sky-100/90',
    headerText: 'text-sky-950',
    subBg: 'bg-sky-50/70',
    border: 'border-sky-200',
    pdfRgb: [219, 234, 254],
  },
  'Parte Diversificada': {
    headerBg: 'bg-violet-100/90',
    headerText: 'text-violet-950',
    subBg: 'bg-violet-50/70',
    border: 'border-violet-200',
    pdfRgb: [237, 226, 250],
  },
};

export const SPECIAL_GRADE_CODES: { code: GradeSpecialCode; label: string; description: string }[] = [
  { code: 'ET', label: 'ET', description: 'Engajamento Total (EMA / Eletivas)' },
  { code: 'EP', label: 'EP', description: 'Engajamento Parcial' },
  { code: 'ES', label: 'ES', description: 'Engajamento Satisfatório' },
  { code: 'EN', label: 'EN', description: 'Engajamento Insuficiente' },
  { code: 'NC', label: 'NC', description: 'Não Compareceu / Sem Nota' },
  { code: 'TR', label: 'TR', description: 'Transferido' },
  { code: 'RE', label: 'RE', description: 'Remanejado' },
  { code: 'ND', label: 'ND', description: 'Dispensado / Não Aplicável' },
];

export const COUNCIL_REFERRAL_OPTIONS = [
  'Nivelamento',
  'Recuperação Contínua',
  'Acompanhamento de Tutoria',
  'Convocação de Responsável',
  'Adaptação Curricular / AEE',
  'Encaminhado à Busca Ativa',
  'Elogio / Destaque Acadêmico',
];

const DEFAULT_BASE_DISCIPLINES: { nome: string; area: SynthesisAreaGroup }[] = [
  { nome: 'Português', area: 'Linguagens' },
  { nome: 'Red. e Leitura', area: 'Linguagens' },
  { nome: 'Inglês', area: 'Linguagens' },
  { nome: 'Ed. Física', area: 'Linguagens' },
  { nome: 'EMA', area: 'Linguagens' },
  { nome: 'Arte', area: 'Linguagens' },
  { nome: 'Matemática', area: 'Matemática e Ciências da Natureza' },
  { nome: 'Ciências', area: 'Matemática e Ciências da Natureza' },
  { nome: 'Pr. Exp.', area: 'Matemática e Ciências da Natureza' },
  { nome: 'História', area: 'Humanas' },
  { nome: 'Geografia', area: 'Humanas' },
  { nome: 'Projeto de Vida', area: 'Parte Diversificada' },
  { nome: 'Robótica', area: 'Parte Diversificada' },
  { nome: 'Tecnologia', area: 'Parte Diversificada' },
  { nome: 'OE - LP', area: 'Parte Diversificada' },
  { nome: 'OE - Mat', area: 'Parte Diversificada' },
  { nome: 'Eletiva', area: 'Parte Diversificada' },
];

// inferDisciplineArea, normalizeDisciplineKey e normalizeNameForMatch re-exportadas de ./sharedCurriculumUtils.

export function normalizeRaForMatch(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/^0+/, '');
}

/**
 * Interpreta entrada de nota (0..10 com vírgula ou ponto, ou código especial ET/EP/ES/EN/NC/TR/RE/ND),
 * preservando faltas e AC existentes quando fornecidos.
 */
export function parseGradeInput(
  raw: string,
  updatedBy?: string,
  existingCell?: BimesterGradeCell | null
): BimesterGradeCell {
  const trimmed = String(raw ?? '').trim().toUpperCase();
  const now = new Date().toISOString();
  const baseExtras = {
    faltas: existingCell?.faltas ?? null,
    ac: existingCell?.ac ?? null,
    recuperacao: existingCell?.recuperacao,
    atualizadoPor: updatedBy,
    atualizadoEm: now,
  };

  if (!trimmed || trimmed === '-' || trimmed === '—') {
    return {
      ...baseExtras,
      valor: '',
      notaNumerica: null,
      codigoEspecial: null,
    };
  }

  // Conceitos PEI (EMA / Eletivas) e códigos especiais da Rede Estadual SP / Sala do Futuro
  if (trimmed === 'ET') return { ...baseExtras, valor: 'ET', notaNumerica: null, codigoEspecial: 'ET' };
  if (trimmed === 'EP') return { ...baseExtras, valor: 'EP', notaNumerica: null, codigoEspecial: 'EP' };
  if (trimmed === 'ES') return { ...baseExtras, valor: 'ES', notaNumerica: null, codigoEspecial: 'ES' };
  if (trimmed === 'EN') return { ...baseExtras, valor: 'EN', notaNumerica: null, codigoEspecial: 'EN' };
  if (trimmed === 'NC' || trimmed === 'S/N' || trimmed === 'SN' || trimmed === 'AUS' || trimmed === 'AUSENTE') {
    return { ...baseExtras, valor: 'NC', notaNumerica: null, codigoEspecial: 'NC' };
  }
  if (trimmed === 'TR' || trimmed === 'TRANSF' || trimmed === 'TRANSFERIDO') {
    return { ...baseExtras, valor: 'TR', notaNumerica: null, codigoEspecial: 'TR' };
  }
  if (trimmed === 'RE' || trimmed === 'REM' || trimmed === 'REMANEJADO') {
    return { ...baseExtras, valor: 'RE', notaNumerica: null, codigoEspecial: 'RE' };
  }
  if (trimmed === 'ND' || trimmed === 'DISP' || trimmed === 'DISPENSADO' || trimmed === 'N/A' || trimmed === 'NA') {
    return { ...baseExtras, valor: 'ND', notaNumerica: null, codigoEspecial: 'ND' };
  }

  const numericStr = trimmed.replace(',', '.').replace(/[^0-9.\-]/g, '');
  const parsed = Number.parseFloat(numericStr);
  if (!Number.isFinite(parsed)) {
    return { ...baseExtras, valor: '', notaNumerica: null, codigoEspecial: null };
  }

  const clamped = Math.max(0, Math.min(10, Math.round(parsed * 10) / 10));
  const formatted = Number.isInteger(clamped) ? String(clamped) : clamped.toFixed(1);

  return {
    ...baseExtras,
    valor: formatted,
    notaNumerica: clamped,
    codigoEspecial: null,
  };
}

/**
 * Valida entrada de nota de 0 a 10 (aceitando vírgula ou ponto) ou código oficial (ET, EP, ES, EN, NC, TR, RE, ND).
 * Retorna erro explícito caso o valor esteja fora da faixa [0, 10] ou em formato inválido.
 */
export function validateGradeInput(raw: string): { valid: boolean; error?: string } {
  const trimmed = String(raw ?? '').trim().toUpperCase();
  if (!trimmed || trimmed === '-' || trimmed === '—') {
    return { valid: true };
  }
  const allowedCodes = new Set([
    'ET', 'EP', 'ES', 'EN', 'NC', 'S/N', 'SN', 'AUS', 'AUSENTE',
    'TR', 'TRANSF', 'TRANSFERIDO', 'RE', 'REM', 'REMANEJADO',
    'ND', 'DISP', 'DISPENSADO', 'N/A', 'NA',
  ]);
  if (allowedCodes.has(trimmed)) {
    return { valid: true };
  }
  if (!/^-?\d+(?:[.,]\d+)?$/.test(trimmed)) {
    return {
      valid: false,
      error: 'Nota inválida: informe um número de 0 a 10 (com vírgula ou ponto) ou conceito oficial (ET, EP, ES, EN, NC).',
    };
  }
  const parsed = Number.parseFloat(trimmed.replace(',', '.'));
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10) {
    return {
      valid: false,
      error: 'Nota fora da faixa permitida: digite um valor entre 0 e 10.',
    };
  }
  return { valid: true };
}

export type GradeVisualTier = 'below' | 'borderline' | 'satisfactory' | 'none';

/**
 * Classifica visualmente a nota em 3 faixas:
 * - below: vermelho suave (< mediaCorte, ex: < 5,0)
 * - borderline: âmbar (entre mediaCorte e mediaCorte + 0,9, ex: 5,0 a 5,9)
 * - satisfactory: verde/neutro (>= mediaCorte + 1,0, ex: >= 6,0)
 */
export function getGradeVisualTier(
  notaNumerica: number | null | undefined,
  mediaCorte = 5
): GradeVisualTier {
  if (typeof notaNumerica !== 'number' || !Number.isFinite(notaNumerica)) {
    return 'none';
  }
  if (notaNumerica < mediaCorte) return 'below';
  const borderlineCeiling = Math.min(10, mediaCorte + 1);
  if (notaNumerica < borderlineCeiling) return 'borderline';
  return 'satisfactory';
}

export interface StudentAoeBimesterAttendance {
  aoeFaltas: number;
  aoePresencas: number;
  aoeDiasRegistrados: number;
  diasLetivosBase: number;
  faltasCompensadas: number;
  faltasLiquidas: number;
  pctFaltasLiquidas: number;
  pctFrequenciaLiquida: number;
  alertaFrequencia: boolean; // true quando faltas líquidas > 25%
  hasAoeData: boolean;
}

/**
 * Resolve o intervalo de datas [startDate, endDate] do bimestre selecionado,
 * usando o Calendário Escolar configurado ou faixas padrão do ano letivo.
 */
export function resolveBimesterDateRange(
  year: number,
  bimester: BimesterId,
  calendar?: SchoolCalendarConfig | null
): { startDate: string; endDate: string } {
  const configured = calendar?.bimesters?.find(b => b.id === bimester && b.startDate && b.endDate);
  if (configured && configured.startDate.startsWith(String(year))) {
    return { startDate: configured.startDate, endDate: configured.endDate };
  }
  if (bimester === '1B') return { startDate: `${year}-01-01`, endDate: `${year}-04-30` };
  if (bimester === '2B') return { startDate: `${year}-05-01`, endDate: `${year}-07-31` };
  if (bimester === '3B') return { startDate: `${year}-08-01`, endDate: `${year}-10-15` };
  return { startDate: `${year}-10-16`, endDate: `${year}-12-31` };
}

/**
 * Estima a quantidade de dias letivos no bimestre a partir do intervalo de datas (Seg–Sex),
 * usada como base de fallback caso a turma ainda tenha poucos dias de chamada registrados pela AOE.
 */
export function estimateBimesterSchoolDays(startDate: string, endDate: string): number {
  const start = new Date(`${startDate}T12:00:00`);
  const end = new Date(`${endDate}T12:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return 50;
  }
  let weekdays = 0;
  const cursor = new Date(start);
  while (cursor <= end) {
    const day = cursor.getDay();
    if (day >= 1 && day <= 5) weekdays += 1;
    cursor.setDate(cursor.getDate() + 1);
  }
  return Math.max(20, Math.min(60, weekdays));
}

/**
 * Consolida a frequência registrada pela AOE para um estudante no bimestre selecionado,
 * aplicando as "Faltas Compensadas" e sinalizando alerta visual se as faltas líquidas ultrapassarem 25%.
 */
export function computeStudentAoeBimesterAttendance(params: {
  student: Student;
  records: AttendanceRecord[];
  classDistinctDaysCount: number;
  estimatedSchoolDays: number;
  faltasCompensadas?: number | null;
}): StudentAoeBimesterAttendance {
  const { student, records, classDistinctDaysCount, estimatedSchoolDays } = params;
  const safeCompensadas = Math.max(0, Math.floor(Number(params.faltasCompensadas) || 0));

  // Deduplica por data (mantendo o registro mais recente daquele dia)
  const byDate = new Map<string, AttendanceRecord>();
  for (const rec of records) {
    if (!rec.date) continue;
    const prev = byDate.get(rec.date);
    if (!prev || (rec.recordedAt || rec.createdAt || '') >= (prev.recordedAt || prev.createdAt || '')) {
      byDate.set(rec.date, rec);
    }
  }

  let aoeFaltas = 0;
  let aoePresencas = 0;
  for (const rec of byDate.values()) {
    const isAbsentStatus =
      rec.status === 'falta_injustificada' ||
      (rec.status === 'falta_justificada' && rec.isCountedAsAbsence !== false) ||
      (rec.status === 'atestado_medico' && rec.isCountedAsAbsence === true);
    if (isAbsentStatus) {
      aoeFaltas += 1;
    } else if (rec.status === 'presente' || rec.status === 'atraso') {
      aoePresencas += 1;
    }
  }

  const studentLoggedDays = byDate.size;
  const hasAoeData = studentLoggedDays > 0 || classDistinctDaysCount > 0;

  let diasLetivosBase: number;
  if (hasAoeData) {
    diasLetivosBase = Math.max(studentLoggedDays, classDistinctDaysCount, aoeFaltas, 1);
  } else if (typeof student.totalSchoolDays === 'number' && student.totalSchoolDays > 0) {
    // Fallback suave quando ainda não há lançamentos diários AOE no bimestre
    diasLetivosBase = Math.max(1, Math.round(student.totalSchoolDays));
  } else {
    diasLetivosBase = Math.max(1, estimatedSchoolDays);
  }

  // Caso não haja registros AOE no bimestre mas o estudante tenha totalAbsences no perfil (ex: carga inicial),
  // mantém 0 no recorte bimestral para não duplicar faltas de outros bimestres, mas expõe o alerta do perfil no radar.
  const faltasLiquidas = Math.max(0, aoeFaltas - safeCompensadas);
  const pctFaltasLiquidas =
    diasLetivosBase > 0 ? Math.round((faltasLiquidas / diasLetivosBase) * 1000) / 10 : 0;
  const pctFrequenciaLiquida = Math.max(0, Math.round((100 - pctFaltasLiquidas) * 10) / 10);
  const alertaFrequencia = pctFaltasLiquidas > 25;

  return {
    aoeFaltas,
    aoePresencas,
    aoeDiasRegistrados: Math.max(studentLoggedDays, classDistinctDaysCount),
    diasLetivosBase,
    faltasCompensadas: safeCompensadas,
    faltasLiquidas,
    pctFaltasLiquidas,
    pctFrequenciaLiquida,
    alertaFrequencia,
    hasAoeData,
  };
}

/**
 * Interpreta entrada de Falta ou AC (inteiro >= 0 ou vazio).
 */
export function parseAbsenceInt(raw: string): number | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || trimmed === '-' || trimmed === '—') return null;
  const num = Number.parseInt(trimmed.replace(/[^0-9]/g, ''), 10);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.min(999, num);
}

export function formatGradeDisplay(cell?: BimesterGradeCell | null): string {
  if (!cell || !cell.valor) return '—';
  if (cell.codigoEspecial) return cell.codigoEspecial;
  if (typeof cell.notaNumerica === 'number' && Number.isFinite(cell.notaNumerica)) {
    return Number.isInteger(cell.notaNumerica)
      ? String(cell.notaNumerica)
      : cell.notaNumerica.toFixed(1).replace('.', ',');
  }
  return cell.valor.replace('.', ',');
}

export function formatNumberBr(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toFixed(digits).replace('.', ',');
}

export interface EffectiveGradeResolution {
  originalCell: BimesterGradeCell | null;
  adjustment: CouncilGradeAdjustment | null;
  hasCouncilAdjustment: boolean;
  originalDisplay: string;
  effectiveDisplay: string;
  effectiveNumeric: number | null;
  effectiveSpecialCode: GradeSpecialCode | null;
  combinedReportLabel: string;
}

function formatNumericOrRawGrade(
  num: number | null | undefined,
  code: GradeSpecialCode | null | undefined,
  raw?: string | null
): string {
  if (code) return code;
  if (typeof num === 'number' && Number.isFinite(num)) {
    return Number.isInteger(num) ? String(num) : num.toFixed(1).replace('.', ',');
  }
  const clean = String(raw || '').trim().replace('.', ',');
  return clean || '—';
}

/**
 * Resolve a nota vigente de um estudante em um componente curricular preservando
 * a nota original lançada pelo professor em `sheet.notas` e sobrepondo apenas para
 * exibição/cálculo o ajuste deliberado no Conselho de Classe em `sheet.conselhoNotas`.
 */
export function resolveEffectiveGrade(
  sheet: BimesterSynthesisSheet | undefined | null,
  studentId: string,
  discKey: string
): EffectiveGradeResolution {
  const originalCell = sheet?.notas?.[studentId]?.[discKey] || null;
  const rawAdj = sheet?.conselhoNotas?.[studentId]?.ajustesNotas?.[discKey] || null;
  const adjustment =
    rawAdj && typeof rawAdj.notaAjustada === 'string' && rawAdj.notaAjustada.trim() !== ''
      ? rawAdj
      : null;

  const originalDisplay = originalCell?.valor
    ? formatGradeDisplay(originalCell)
    : adjustment?.notaOriginal
    ? adjustment.notaOriginal.replace('.', ',')
    : '—';

  if (adjustment) {
    const effectiveNumeric =
      typeof adjustment.notaAjustadaNumerica === 'number' && Number.isFinite(adjustment.notaAjustadaNumerica)
        ? adjustment.notaAjustadaNumerica
        : null;
    const effectiveSpecialCode = adjustment.codigoEspecial ?? null;
    const effectiveDisplay = formatNumericOrRawGrade(
      effectiveNumeric,
      effectiveSpecialCode,
      adjustment.notaAjustada
    );
    return {
      originalCell,
      adjustment,
      hasCouncilAdjustment: true,
      originalDisplay,
      effectiveDisplay,
      effectiveNumeric,
      effectiveSpecialCode,
      combinedReportLabel: `${originalDisplay} → ${effectiveDisplay} [Conselho]`,
    };
  }

  return {
    originalCell,
    adjustment: null,
    hasCouncilAdjustment: false,
    originalDisplay,
    effectiveDisplay: originalDisplay,
    effectiveNumeric:
      typeof originalCell?.notaNumerica === 'number' && Number.isFinite(originalCell.notaNumerica)
        ? originalCell.notaNumerica
        : null,
    effectiveSpecialCode: originalCell?.codigoEspecial ?? null,
    combinedReportLabel: originalDisplay,
  };
}

export function abbreviateDisciplineName(name: string): string {
  const clean = String(name || '').trim();
  const key = normalizeTextKey(clean);
  const map: Record<string, string> = {
    'lingua portuguesa': 'Português',
    'portugues': 'Português',
    'redacao e leitura': 'Red. e Leitura',
    'red e leitura': 'Red. e Leitura',
    'matematica': 'Matemática',
    'historia': 'História',
    'geografia': 'Geografia',
    'ciencias': 'Ciências',
    'biologia': 'Biologia',
    'fisica': 'Física',
    'quimica': 'Química',
    'arte': 'Arte',
    'educacao fisica': 'Ed. Física',
    'ed fisica': 'Ed. Física',
    'lingua inglesa': 'Inglês',
    'ingles': 'Inglês',
    'filosofia': 'Filosofia',
    'sociologia': 'Sociologia',
    'projeto de vida': 'Projeto de Vida',
    'robotica': 'Robótica',
    'tecnologia e inovacao': 'Tecnologia',
    'tecnologia': 'Tecnologia',
    'educacao financeira': 'Ed. Fin.',
    'orientacao de estudos': 'Or. Est.',
    'praticas experimentais': 'Pr. Exp.',
    'pr exp': 'Pr. Exp.',
    'eletivas': 'Eletiva',
    'eletiva': 'Eletiva',
    'ema': 'EMA',
  };
  if (map[key]) return map[key];
  if (clean.length <= 15) return clean;
  return `${clean.slice(0, 13)}.`;
}

/**
 * Extrai a lista oficial de disciplinas, áreas de conhecimento e professores atribuídos para uma turma,
 * agrupando-as na ordem oficial das áreas (Linguagens -> Matemática e Ciências da Natureza -> Humanas -> Parte Diversificada).
 */
export function resolveClassDisciplines(
  cls: SchoolClass,
  workspace?: TimetableWorkspace | null,
  existingSheet?: BimesterSynthesisSheet | null
): BimesterDisciplineMeta[] {
  const map = new Map<string, BimesterDisciplineMeta>();
  const clsNameNorm = normalizeNameForMatch(cls.name);
  const clsSeriesNorm = normalizeSeriesKey(cls.grade || cls.name);

  const teacherAreaByName = new Map<string, string>();
  if (workspace?.teachers) {
    for (const t of workspace.teachers) {
      if (t.name) teacherAreaByName.set(normalizeNameForMatch(t.name), t.area);
    }
  }

  const upsert = (nome: string, teacherName?: string, existingMeta?: Partial<BimesterDisciplineMeta>) => {
    const cleanName = String(nome || '').trim();
    if (!cleanName) return;
    const key = normalizeDisciplineKey(cleanName);
    const prev = map.get(key);
    const resolvedTeacher = prev?.professorNome || (teacherName ? teacherName.trim() : undefined);
    const tAreaCode = resolvedTeacher ? teacherAreaByName.get(normalizeNameForMatch(resolvedTeacher)) : undefined;
    const resolvedArea: SynthesisAreaGroup =
      existingMeta?.area || prev?.area || inferDisciplineArea(cleanName, tAreaCode);

    map.set(key, {
      key,
      nome: prev?.nome || cleanName,
      area: resolvedArea,
      aulasDadas: existingMeta?.aulasDadas ?? prev?.aulasDadas ?? null,
      professorNome: resolvedTeacher,
      salaDoFuturoLancado: existingMeta?.salaDoFuturoLancado ?? prev?.salaDoFuturoLancado ?? false,
      salaDoFuturoPor: existingMeta?.salaDoFuturoPor ?? prev?.salaDoFuturoPor,
      salaDoFuturoEm: existingMeta?.salaDoFuturoEm ?? prev?.salaDoFuturoEm,
      fechado: existingMeta?.fechado ?? prev?.fechado ?? false,
      ordem: existingMeta?.ordem ?? prev?.ordem ?? map.size,
    });
  };

  // 1. Preserva disciplinas já salvas na planilha (com aulasDadas, Sala do Futuro, área)
  if (existingSheet?.disciplinas && existingSheet.disciplinas.length > 0) {
    for (const d of existingSheet.disciplinas) {
      upsert(d.nome, d.professorNome, d);
    }
  }

  // 2. Enriquece com atribuições oficiais da Grade Curricular & Equipe (workspace.matrix)
  if (workspace?.matrix) {
    for (const item of workspace.matrix) {
      if (item.classId === cls.id || normalizeNameForMatch(item.className) === clsNameNorm) {
        const key = normalizeDisciplineKey(item.discipline);
        const existing = map.get(key);
        if (existing) {
          if (item.teacherName?.trim()) {
            existing.professorNome = item.teacherName.trim();
          }
        } else {
          upsert(item.discipline, item.teacherName);
        }
      }
    }
  }

  // 3. Complementa com células da grade horária (workspace.cells)
  if (workspace?.cells) {
    for (const cell of workspace.cells) {
      if (cell.fixedLabel || !cell.discipline) continue;
      if (cell.classId === cls.id || normalizeNameForMatch(cell.className) === clsNameNorm) {
        const key = normalizeDisciplineKey(cell.discipline);
        const existing = map.get(key);
        if (existing) {
          if (!existing.professorNome && cell.teacherName?.trim()) {
            existing.professorNome = cell.teacherName.trim();
          }
        } else {
          upsert(cell.discipline, cell.teacherName);
        }
      }
    }
  }

  // 4. Complementa com Matriz Curricular por Ano/Série (workspace.gradeCurriculum isolada por anoLetivo)
  if (workspace?.gradeCurriculum && clsSeriesNorm) {
    const targetYear = existingSheet?.anoLetivo || workspace.activeYear || getActiveAcademicYear();
    for (const entry of workspace.gradeCurriculum) {
      if (!matchesAcademicYear(entry.anoLetivo, targetYear)) continue;
      const lessons = entry.aulasSemanais ?? entry.weeklyLessons ?? 0;
      if (lessons <= 0) continue;
      if (normalizeSeriesKey(entry.gradeSeries) === clsSeriesNorm) {
        upsert(entry.componenteCurricular || entry.discipline);
      }
    }
  }

  // 5. Fallback padrão da planilha oficial quando não há grade configurada ainda
  if (map.size === 0) {
    DEFAULT_BASE_DISCIPLINES.forEach((item, idx) => {
      upsert(item.nome, undefined, { area: item.area, ordem: idx });
    });
  }

  // Ordena agrupado por Área Oficial -> Ordem interna -> Nome
  return Array.from(map.values()).sort((a, b) => {
    const areaA = AREA_ORDER.indexOf(a.area || 'Linguagens');
    const areaB = AREA_ORDER.indexOf(b.area || 'Linguagens');
    if (areaA !== areaB) return areaA - areaB;
    const ordDiff = (a.ordem ?? 999) - (b.ordem ?? 999);
    if (ordDiff !== 0) return ordDiff;
    return a.nome.localeCompare(b.nome, 'pt-BR');
  });
}

/**
 * Agrupa disciplinas visíveis por Área de Conhecimento para o super-cabeçalho colorido.
 */
export function groupDisciplinesByArea(
  disciplines: BimesterDisciplineMeta[]
): { area: SynthesisAreaGroup; items: BimesterDisciplineMeta[] }[] {
  const groups: { area: SynthesisAreaGroup; items: BimesterDisciplineMeta[] }[] = [];
  for (const disc of disciplines) {
    const area = disc.area || inferDisciplineArea(disc.nome);
    const last = groups[groups.length - 1];
    if (last && last.area === area) {
      last.items.push(disc);
    } else {
      groups.push({ area, items: [disc] });
    }
  }
  return groups;
}

export interface StudentBimesterSummary {
  studentId: string;
  mediaGeral: number | null;
  lancadas: number;
  totalDisciplinas: number;
  vermelhasCount: number;
  vermelhasDisciplinas: { key: string; nome: string; nota: number }[];
  ajustesConselho: {
    key: string;
    nome: string;
    originalDisplay: string;
    ajustadaDisplay: string;
    combinedLabel: string;
    justificativa: string;
    ajustadoPor: string;
    ajustadoEm: string;
  }[];
  plenoCount: number;
  hasSpecialCode: GradeSpecialCode | null;
  totalFaltas: number;
  totalAC: number;
  faltasLiquidas: number;
  pctFaltas: number | null; // % sobre T Aulas dadas no bimestre
  situacao: 'pleno' | 'satisfatorio' | 'atencao' | 'critico' | 'pendente' | 'transferido';
}

export function computeTotalAulasDadas(disciplines: BimesterDisciplineMeta[]): number {
  return disciplines.reduce((acc, d) => acc + (typeof d.aulasDadas === 'number' && d.aulasDadas > 0 ? d.aulasDadas : 0), 0);
}

export function computeStudentBimesterSummary(
  student: Student,
  sheet: BimesterSynthesisSheet | undefined | null,
  disciplines: BimesterDisciplineMeta[],
  mediaCorte = 5
): StudentBimesterSummary {
  if (student.status === 'transferido') {
    return {
      studentId: student.id,
      mediaGeral: null,
      lancadas: 0,
      totalDisciplinas: disciplines.length,
      vermelhasCount: 0,
      vermelhasDisciplinas: [],
      ajustesConselho: [],
      plenoCount: 0,
      hasSpecialCode: 'TR',
      totalFaltas: 0,
      totalAC: 0,
      faltasLiquidas: 0,
      pctFaltas: null,
      situacao: 'transferido',
    };
  }

  const row = sheet?.notas?.[student.id] || {};
  let sum = 0;
  let numericCount = 0;
  let lancadas = 0;
  let plenoCount = 0;
  let totalFaltas = 0;
  let totalAC = 0;
  let specialCode: GradeSpecialCode | null = null;
  const vermelhasDisciplinas: { key: string; nome: string; nota: number }[] = [];
  const ajustesConselho: StudentBimesterSummary['ajustesConselho'] = [];

  for (const disc of disciplines) {
    const cell = row[disc.key];
    if (cell) {
      if (typeof cell.faltas === 'number' && cell.faltas > 0) totalFaltas += cell.faltas;
      if (typeof cell.ac === 'number' && cell.ac > 0) totalAC += cell.ac;
    }

    const eff = resolveEffectiveGrade(sheet, student.id, disc.key);
    if (eff.hasCouncilAdjustment && eff.adjustment) {
      ajustesConselho.push({
        key: disc.key,
        nome: disc.nome,
        originalDisplay: eff.originalDisplay,
        ajustadaDisplay: eff.effectiveDisplay,
        combinedLabel: eff.combinedReportLabel,
        justificativa: eff.adjustment.justificativa || '',
        ajustadoPor: eff.adjustment.ajustadoPor || '',
        ajustadoEm: eff.adjustment.ajustadoEm || '',
      });
    }

    if (!cell?.valor && !eff.hasCouncilAdjustment) continue;
    lancadas += 1;
    if (eff.effectiveSpecialCode) {
      if (!specialCode) specialCode = eff.effectiveSpecialCode;
      continue;
    }
    if (typeof eff.effectiveNumeric === 'number' && Number.isFinite(eff.effectiveNumeric)) {
      sum += eff.effectiveNumeric;
      numericCount += 1;
      if (eff.effectiveNumeric < mediaCorte) {
        vermelhasDisciplinas.push({ key: disc.key, nome: disc.nome, nota: eff.effectiveNumeric });
      } else if (eff.effectiveNumeric >= 7) {
        plenoCount += 1;
      }
    }
  }

  const mediaGeral = numericCount > 0 ? Math.round((sum / numericCount) * 100) / 100 : null;
  const faltasLiquidas = Math.max(0, totalFaltas - totalAC);
  const totalAulasDadas = computeTotalAulasDadas(disciplines);
  const pctFaltas =
    totalAulasDadas > 0 ? Math.round((faltasLiquidas / totalAulasDadas) * 1000) / 10 : null;

  let situacao: StudentBimesterSummary['situacao'] = 'pendente';

  if (numericCount === 0) {
    situacao = specialCode === 'TR' ? 'transferido' : 'pendente';
  } else if (vermelhasDisciplinas.length >= 3) {
    situacao = 'critico';
  } else if (vermelhasDisciplinas.length >= 1) {
    situacao = 'atencao';
  } else if (mediaGeral !== null && mediaGeral >= 7) {
    situacao = 'pleno';
  } else {
    situacao = 'satisfatorio';
  }

  return {
    studentId: student.id,
    mediaGeral,
    lancadas,
    totalDisciplinas: disciplines.length,
    vermelhasCount: vermelhasDisciplinas.length,
    vermelhasDisciplinas,
    ajustesConselho,
    plenoCount,
    hasSpecialCode: specialCode,
    totalFaltas,
    totalAC,
    faltasLiquidas,
    pctFaltas,
    situacao,
  };
}

export interface DisciplineBimesterStats {
  key: string;
  nome: string;
  professorNome?: string;
  aulasDadas: number | null;
  totalAtivos: number;
  lancados: number;
  numericos: number;
  abaixoMedia: number;
  acimaMedia: number;
  semNota: number;
  mediaTurma: number | null;
  totalFaltasDisc: number;
  mediaFaltasDisc: number | null;
  pctAprovacao: number | null;
  pctAbaixoMedia: number | null;
  pctPreenchimento: number;
  ajustesConselhoCount: number;
  salaDoFuturoLancado: boolean;
}

export function computeDisciplineStats(
  students: Student[],
  sheet: BimesterSynthesisSheet | undefined | null,
  discipline: BimesterDisciplineMeta,
  mediaCorte = 5
): DisciplineBimesterStats {
  const activeStudents = students.filter(s => s.status !== 'transferido');
  let sum = 0;
  let numericos = 0;
  let lancados = 0;
  let abaixoMedia = 0;
  let acimaMedia = 0;
  let totalFaltasDisc = 0;
  let ajustesConselhoCount = 0;

  for (const stu of activeStudents) {
    const cell = sheet?.notas?.[stu.id]?.[discipline.key];
    if (cell && typeof cell.faltas === 'number' && cell.faltas > 0) {
      totalFaltasDisc += cell.faltas;
    }
    const eff = resolveEffectiveGrade(sheet, stu.id, discipline.key);
    if (eff.hasCouncilAdjustment) {
      ajustesConselhoCount += 1;
    }
    if (!cell?.valor && !eff.hasCouncilAdjustment) continue;
    lancados += 1;
    if (typeof eff.effectiveNumeric === 'number' && Number.isFinite(eff.effectiveNumeric)) {
      sum += eff.effectiveNumeric;
      numericos += 1;
      if (eff.effectiveNumeric < mediaCorte) {
        abaixoMedia += 1;
      } else {
        acimaMedia += 1;
      }
    }
  }

  const totalAtivos = activeStudents.length;
  const semNota = Math.max(0, totalAtivos - lancados);
  const mediaTurma = numericos > 0 ? Math.round((sum / numericos) * 100) / 100 : null;
  const mediaFaltasDisc = totalAtivos > 0 ? Math.round((totalFaltasDisc / totalAtivos) * 10) / 10 : null;
  const pctAprovacao = numericos > 0 ? Math.round((acimaMedia / numericos) * 1000) / 10 : null;
  const pctAbaixoMedia = numericos > 0 ? Math.round((abaixoMedia / numericos) * 1000) / 10 : null;
  const pctPreenchimento = totalAtivos > 0 ? Math.round((lancados / totalAtivos) * 100) : 0;

  return {
    key: discipline.key,
    nome: discipline.nome,
    professorNome: discipline.professorNome,
    aulasDadas: discipline.aulasDadas ?? null,
    totalAtivos,
    lancados,
    numericos,
    abaixoMedia,
    acimaMedia,
    semNota,
    mediaTurma,
    totalFaltasDisc,
    mediaFaltasDisc,
    pctAprovacao,
    pctAbaixoMedia,
    pctPreenchimento,
    ajustesConselhoCount,
    salaDoFuturoLancado: Boolean(discipline.salaDoFuturoLancado),
  };
}

// =========================================================================
// IMPORTADOR LOCAL DE PLANILHA EXCEL (.XLSX / .CSV) NO NAVEGADOR
// Suporta o modelo oficial 3-subcolunas (Nota | Falta | AC + Aulas Dadas)
// e o modelo simples (1 coluna por disciplina).
// =========================================================================

export interface ParsedExcelDisciplineCol {
  colIndex: number; // Coluna da Nota
  faltaColIndex?: number; // Coluna de Falta (quando modelo 3-subcolunas)
  acColIndex?: number; // Coluna de AC (quando modelo 3-subcolunas)
  headerLabel: string;
  disciplineKey: string;
  disciplineName: string;
  area?: SynthesisAreaGroup;
  aulasDadas?: number | null;
  professorNome?: string;
  filledCount: number;
}

export interface ParsedExcelRowMatch {
  rowIndex: number;
  rawName: string;
  rawRa: string;
  matchedStudentId: string | null;
  matchedStudentName: string | null;
  grades: Record<string, BimesterGradeCell>; // disciplineKey -> cell
}

export interface ParsedExcelSheetPreview {
  sheetName: string;
  matchedClassId: string | null;
  matchedClassName: string | null;
  headerRowIndex: number;
  isThreeSubColModel: boolean;
  disciplines: ParsedExcelDisciplineCol[];
  rows: ParsedExcelRowMatch[];
  matchedStudentsCount: number;
  unmatchedStudentsCount: number;
  totalGradesDetected: number;
}

const IGNORED_META_HEADERS = new Set([
  'n',
  'no',
  'num',
  'numero',
  'ordem',
  'chamada',
  'n chamada',
  'nome',
  'estudante',
  'aluno',
  'aluna',
  'nome do aluno',
  'nome do estudante',
  'nome do a estudante',
  'ra',
  'registro',
  'rg',
  'cpf',
  'data',
  'nascimento',
  'situacao',
  'status',
  'turma',
  'serie',
  'ano',
  'media',
  'media geral',
  'media final',
  'total',
  'faltas',
  'falta',
  'ac',
  'frequencia',
  'freq',
  'vermelhas',
  'obs',
  'observacao',
  'observacoes',
  'conselho',
  'resultado',
  'tutor',
  'controle',
  'sintese',
]);

function isMetadataColumnHeader(label: string): boolean {
  const norm = normalizeNameForMatch(label);
  if (!norm) return true;
  if (IGNORED_META_HEADERS.has(norm)) return true;
  if (/^(n|no|num|chamada|ra|nome|aluno|estudante|media|total|falta|faltas|ac|freq|situacao|status|obs|resultado|controle|sintese)\b/.test(norm)) {
    return true;
  }
  return false;
}

function matchClassBySheetName(sheetName: string, classes: SchoolClass[]): SchoolClass | null {
  const normSheet = normalizeNameForMatch(sheetName)
    .replace(/\b(ano|serie|turma|bimestre|bim|sintese|sinteses|notas|medias|do|ensino|fundamental|medio)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const compactSheet = normSheet.replace(/\s+/g, '');

  for (const cls of classes) {
    const normCls = normalizeNameForMatch(cls.name);
    if (normCls === normalizeNameForMatch(sheetName)) return cls;
    const clsCompact = normCls.replace(/\b(ano|serie|turma|em|ef|do|ensino|fundamental|medio)\b/g, '').replace(/\s+/g, '');
    if (
      clsCompact &&
      compactSheet &&
      (compactSheet === clsCompact || compactSheet.includes(clsCompact) || clsCompact.includes(compactSheet))
    ) {
      return cls;
    }
  }
  return null;
}

export async function parseExcelWorkbookForSynthesis(
  file: File,
  classes: SchoolClass[],
  students: Student[],
  updatedBy: string
): Promise<ParsedExcelSheetPreview[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: false });
  const previews: ParsedExcelSheetPreview[] = [];

  for (const sheetName of workbook.SheetNames) {
    const ws = workbook.Sheets[sheetName];
    if (!ws) continue;
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });
    if (!matrix || matrix.length < 3) continue;

    // 1. Detecta linha de cabeçalho procurando "Nome do(a) Estudante" / "Nome" / "Estudante" / "Aluno"
    let headerRowIndex = -1;
    let nameColIndex = -1;
    let raColIndex = -1;

    const searchLimit = Math.min(20, matrix.length);
    for (let r = 0; r < searchLimit; r++) {
      const row = matrix[r];
      if (!Array.isArray(row)) continue;
      for (let c = 0; c < row.length; c++) {
        const cellNorm = normalizeNameForMatch(String(row[c] ?? ''));
        if (
          cellNorm === 'nome' ||
          cellNorm === 'estudante' ||
          cellNorm === 'aluno' ||
          cellNorm === 'aluna' ||
          cellNorm.startsWith('nome do') ||
          cellNorm.startsWith('nome da')
        ) {
          headerRowIndex = r;
          nameColIndex = c;
        }
        if (cellNorm === 'ra' || cellNorm === 'r a' || cellNorm.startsWith('ra ')) {
          raColIndex = c;
        }
      }
      if (headerRowIndex >= 0 && nameColIndex >= 0) break;
    }

    if (headerRowIndex < 0 || nameColIndex < 0) continue;

    const headerRow = matrix[headerRowIndex] as unknown[];
    const prevRow = headerRowIndex > 0 ? (matrix[headerRowIndex - 1] as unknown[]) : null;
    const prev2Row = headerRowIndex > 1 ? (matrix[headerRowIndex - 2] as unknown[]) : null;

    // Detecta se é o modelo oficial 3-subcolunas (Nota | Falta | AC)
    let notaSubCount = 0;
    for (let c = nameColIndex + 1; c < headerRow.length; c++) {
      const h = normalizeNameForMatch(String(headerRow[c] ?? ''));
      if (h === 'nota') notaSubCount += 1;
    }
    const isThreeSubColModel = notaSubCount >= 2 && Boolean(prevRow);

    const matchedClass = matchClassBySheetName(sheetName, classes);
    const candidateStudents = matchedClass ? students.filter(s => s.classId === matchedClass.id) : students;

    const byRa = new Map<string, Student>();
    const byName = new Map<string, Student>();
    for (const s of candidateStudents) {
      const nRa = normalizeRaForMatch(s.ra);
      if (nRa) byRa.set(nRa, s);
      const nName = normalizeNameForMatch(s.name);
      if (nName) byName.set(nName, s);
    }

    // 2. Identifica colunas de disciplinas
    const disciplineCols: ParsedExcelDisciplineCol[] = [];
    const usedKeys = new Set<string>();

    if (isThreeSubColModel && prevRow) {
      // Mapeia área propagando última célula não-vazia em prev2Row
      let currentAreaLabel = '';
      for (let c = nameColIndex + 1; c < headerRow.length; c++) {
        if (prev2Row && String(prev2Row[c] ?? '').trim()) {
          currentAreaLabel = String(prev2Row[c] ?? '').trim();
        }
        const subLabel = normalizeNameForMatch(String(headerRow[c] ?? ''));
        if (subLabel !== 'nota') continue;

        // Procura nome da disciplina em prevRow[c], prevRow[c-1] ou prevRow[c+1]
        const rawDisc =
          String(prevRow[c] ?? '').trim() ||
          String(prevRow[c - 1] ?? '').trim() ||
          String(prevRow[c + 1] ?? '').trim();
        if (!rawDisc || isMetadataColumnHeader(rawDisc)) continue;

        const key = normalizeDisciplineKey(rawDisc);
        if (!key || usedKeys.has(key)) continue;
        usedKeys.add(key);

        const next1 = normalizeNameForMatch(String(headerRow[c + 1] ?? ''));
        const next2 = normalizeNameForMatch(String(headerRow[c + 2] ?? ''));

        disciplineCols.push({
          colIndex: c,
          faltaColIndex: next1.startsWith('falta') ? c + 1 : undefined,
          acColIndex: next2 === 'ac' ? c + 2 : undefined,
          headerLabel: rawDisc,
          disciplineKey: key,
          disciplineName: rawDisc,
          area: inferDisciplineArea(rawDisc, currentAreaLabel),
          filledCount: 0,
        });
      }
    } else {
      for (let c = 0; c < headerRow.length; c++) {
        if (c === nameColIndex || c === raColIndex) continue;
        const rawHeader = String(headerRow[c] ?? '').trim();
        if (!rawHeader || rawHeader.length > 80) continue;
        if (isMetadataColumnHeader(rawHeader)) continue;
        const key = normalizeDisciplineKey(rawHeader);
        if (!key || usedKeys.has(key)) continue;
        usedKeys.add(key);
        disciplineCols.push({
          colIndex: c,
          headerLabel: rawHeader,
          disciplineKey: key,
          disciplineName: rawHeader,
          area: inferDisciplineArea(rawHeader),
          filledCount: 0,
        });
      }
    }

    if (disciplineCols.length === 0) continue;

    // 3. Percorre linhas abaixo do cabeçalho (captura alunos + linhas de rodapé "Aulas Dadas" e "Nome do Professor(a)")
    const parsedRows: ParsedExcelRowMatch[] = [];
    let matchedStudentsCount = 0;
    let unmatchedStudentsCount = 0;
    let totalGradesDetected = 0;
    let inTransferredSection = false;

    for (let r = headerRowIndex + 1; r < matrix.length; r++) {
      const row = matrix[r];
      if (!Array.isArray(row)) continue;
      const rawName = String(row[nameColIndex] ?? '').trim();
      const rawRa = raColIndex >= 0 ? String(row[raColIndex] ?? '').trim() : '';
      const normName = normalizeNameForMatch(rawName);

      if (!normName) continue;

      // Detecta linhas especiais do rodapé oficial
      if (normName.includes('aulas dadas')) {
        for (const col of disciplineCols) {
          const v =
            parseAbsenceInt(String(row[col.colIndex] ?? '')) ??
            (col.faltaColIndex !== undefined ? parseAbsenceInt(String(row[col.faltaColIndex] ?? '')) : null);
          if (v !== null && v > 0) col.aulasDadas = v;
        }
        continue;
      }
      if (normName.includes('nome do professor')) {
        for (const col of disciplineCols) {
          const prof =
            String(row[col.colIndex] ?? '').trim() ||
            (col.faltaColIndex !== undefined ? String(row[col.faltaColIndex] ?? '').trim() : '');
          if (prof && prof.length > 1) col.professorNome = prof;
        }
        continue;
      }
      if (normName.includes('estudantes transferidos')) {
        inTransferredSection = true;
        continue;
      }
      if (
        inTransferredSection ||
        normName.includes('sintese media') ||
        normName.includes('quantidade de estudantes') ||
        /^(media|total|resumo|assinatura|aprovad|reprovad|abaixo|acima)/.test(normName)
      ) {
        continue;
      }

      if (normName.length < 3) continue;

      let matched: Student | undefined;
      if (rawRa) matched = byRa.get(normalizeRaForMatch(rawRa));
      if (!matched) matched = byName.get(normName);
      if (!matched) {
        const tokens = normName.split(' ').filter(t => t.length >= 2);
        if (tokens.length >= 2) {
          matched = candidateStudents.find(stu => {
            const sn = normalizeNameForMatch(stu.name);
            return tokens.every(t => sn.includes(t));
          });
        }
      }

      const grades: Record<string, BimesterGradeCell> = {};
      for (const col of disciplineCols) {
        const rawVal = row[col.colIndex];
        const rawFalta = col.faltaColIndex !== undefined ? row[col.faltaColIndex] : '';
        const rawAc = col.acColIndex !== undefined ? row[col.acColIndex] : '';

        const hasGrade = rawVal !== null && rawVal !== undefined && String(rawVal).trim() !== '';
        const faltaInt = parseAbsenceInt(String(rawFalta ?? ''));
        const acInt = parseAbsenceInt(String(rawAc ?? ''));

        if (!hasGrade && faltaInt === null && acInt === null) continue;

        const cell = parseGradeInput(hasGrade ? String(rawVal) : '', updatedBy);
        cell.faltas = faltaInt;
        cell.ac = acInt;

        if (cell.valor || cell.faltas !== null || cell.ac !== null) {
          grades[col.disciplineKey] = cell;
          col.filledCount += 1;
          totalGradesDetected += 1;
        }
      }

      if (matched) matchedStudentsCount += 1;
      else unmatchedStudentsCount += 1;

      parsedRows.push({
        rowIndex: r + 1,
        rawName,
        rawRa,
        matchedStudentId: matched?.id || null,
        matchedStudentName: matched?.name || null,
        grades,
      });
    }

    if (parsedRows.length === 0) continue;

    previews.push({
      sheetName,
      matchedClassId: matchedClass?.id || null,
      matchedClassName: matchedClass?.name || null,
      headerRowIndex: headerRowIndex + 1,
      isThreeSubColModel,
      disciplines: disciplineCols.filter(d => d.filledCount > 0 || disciplineCols.length <= 25),
      rows: parsedRows,
      matchedStudentsCount,
      unmatchedStudentsCount,
      totalGradesDetected,
    });
  }

  return previews;
}

// =========================================================================
// EXPORTAÇÃO EXCEL (.XLSX) — MODELO OFICIAL (ÁREAS + NOTA | FALTA | AC + CONTROLE)
// =========================================================================

function buildClassExportRows(
  schoolName: string,
  anoLetivo: number,
  bimestre: BimesterId,
  cls: SchoolClass,
  students: Student[],
  disciplines: BimesterDisciplineMeta[],
  sheet: BimesterSynthesisSheet | undefined | null,
  mediaCorte: number
): (string | number)[][] {
  const sortedAll = [...students].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const rollNumberById = new Map<string, number>();
  sortedAll.forEach((s, i) => rollNumberById.set(s.id, i + 1));

  const activeStudents = sortedAll.filter(s => s.status !== 'transferido');
  const transferredStudents = sortedAll.filter(s => s.status === 'transferido');
  const totalAulasDadas = computeTotalAulasDadas(disciplines);

  // Linha 1: Título oficial
  const rowTitle: (string | number)[] = [
    '',
    `${cls.name} - Sínteses do ${BIMESTER_LABELS[bimestre]} - ${anoLetivo}`,
  ];

  // Linha 2: Áreas de Conhecimento
  const rowAreas: (string | number)[] = ['', schoolName];
  for (const d of disciplines) {
    rowAreas.push(d.area || inferDisciplineArea(d.nome), '', '');
  }
  rowAreas.push('Controle', '', '', '', '');

  // Linha 3: Nomes das Disciplinas
  const rowDiscs: (string | number)[] = ['Nº', 'Nome do(a) Estudante'];
  for (const d of disciplines) {
    rowDiscs.push(d.nome, '', '');
  }
  rowDiscs.push('Faltas', '', '', '', 'Síntese');

  // Linha 4: Sub-colunas Nota | Falta | AC
  const rowSub: (string | number)[] = ['', ''];
  for (let i = 0; i < disciplines.length; i++) {
    rowSub.push('Nota', 'Falta', 'AC');
  }
  rowSub.push('Falta', 'AC', 'Total', '%', 'Média');

  const rows: (string | number)[][] = [rowTitle, rowAreas, rowDiscs, rowSub];

  let sumStudentMedias = 0;
  let countStudentMedias = 0;
  let sumStudentPctFaltas = 0;
  let countStudentPctFaltas = 0;
  let sumStudentFaltasBrutas = 0;

  for (const stu of activeStudents) {
    const roll = rollNumberById.get(stu.id) || 0;
    const summary = computeStudentBimesterSummary(stu, sheet, disciplines, mediaCorte);
    if (summary.mediaGeral !== null) {
      sumStudentMedias += summary.mediaGeral;
      countStudentMedias += 1;
    }
    if (summary.pctFaltas !== null) {
      sumStudentPctFaltas += summary.pctFaltas;
      countStudentPctFaltas += 1;
    }
    sumStudentFaltasBrutas += summary.totalFaltas;

    const line: (string | number)[] = [roll, stu.name];
    for (const d of disciplines) {
      const cell = sheet?.notas?.[stu.id]?.[d.key];
      const eff = resolveEffectiveGrade(sheet, stu.id, d.key);
      const gradeOut = eff.hasCouncilAdjustment
        ? eff.combinedReportLabel
        : cell?.notaNumerica !== null && cell?.notaNumerica !== undefined
        ? cell.notaNumerica
        : cell?.codigoEspecial || cell?.valor || '';
      line.push(gradeOut, cell?.faltas ?? '', cell?.ac ?? '');
    }
    line.push(
      summary.totalFaltas,
      summary.totalAC,
      summary.faltasLiquidas,
      summary.pctFaltas !== null ? `${summary.pctFaltas.toFixed(1).replace('.', ',')}%` : '',
      summary.mediaGeral !== null ? summary.mediaGeral : ''
    );
    rows.push(line);
  }

  // Rodapé oficial (4 linhas)
  const statsList = disciplines.map(d => computeDisciplineStats(students, sheet, d, mediaCorte));
  const mediaGeralEscolaTurma = countStudentMedias > 0 ? Number((sumStudentMedias / countStudentMedias).toFixed(2)) : '';
  const faltaMediaPct =
    countStudentPctFaltas > 0 ? `${(sumStudentPctFaltas / countStudentPctFaltas).toFixed(2).replace('.', ',')}%` : '';
  const faltaMediaBruta =
    activeStudents.length > 0 ? Number((sumStudentFaltasBrutas / activeStudents.length).toFixed(1)) : '';

  rows.push([]);
  const rowAulasDadas: (string | number)[] = ['', 'Aulas Dadas'];
  for (const d of disciplines) rowAulasDadas.push(d.aulasDadas ?? '', '', '');
  rowAulasDadas.push('', '', totalAulasDadas, '', 'T Aulas');
  rows.push(rowAulasDadas);

  const rowMediaDisc: (string | number)[] = ['', 'Síntese Média da Disciplina'];
  for (const st of statsList) rowMediaDisc.push(st.mediaTurma !== null ? st.mediaTurma : '', '', '');
  rowMediaDisc.push('', '', mediaGeralEscolaTurma, '', 'Sínteses Média');
  rows.push(rowMediaDisc);

  const rowProfs: (string | number)[] = ['', 'Nome do Professor(a)'];
  for (const d of disciplines) rowProfs.push(d.professorNome || '', '', '');
  rowProfs.push('', '', faltaMediaBruta, '', 'Falta Média');
  rows.push(rowProfs);

  const rowAtivos: (string | number)[] = [activeStudents.length, 'Quantidade de Estudantes Ativos'];
  for (let i = 0; i < disciplines.length; i++) rowAtivos.push('', '', '');
  rowAtivos.push('', '', faltaMediaPct, '', 'Falta Média - AC');
  rows.push(rowAtivos);

  // Quadro de Ajustes de Nota deliberados em Conselho de Classe (preservando nota original)
  const councilAdjRows: (string | number)[][] = [];
  for (const stu of activeStudents) {
    const roll = rollNumberById.get(stu.id) || 0;
    for (const d of disciplines) {
      const eff = resolveEffectiveGrade(sheet, stu.id, d.key);
      if (eff.hasCouncilAdjustment && eff.adjustment) {
        councilAdjRows.push([
          roll,
          stu.name,
          d.nome,
          eff.combinedReportLabel,
          eff.adjustment.justificativa || '',
          eff.adjustment.ajustadoPor || '',
        ]);
      }
    }
  }
  if (councilAdjRows.length > 0) {
    rows.push([]);
    rows.push(['', 'AJUSTES DE NOTAS DELIBERADOS NO CONSELHO DE CLASSE (NOTA ORIGINAL PRESERVADA)']);
    rows.push(['Nº', 'Estudante', 'Componente', 'Deliberação', 'Justificativa do Colegiado', 'Registrado por']);
    rows.push(...councilAdjRows);
  }

  if (transferredStudents.length > 0) {
    rows.push([]);
    rows.push(['', 'Estudantes Transferidos']);
    for (const tr of transferredStudents) {
      rows.push([rollNumberById.get(tr.id) || '', tr.name]);
    }
  }

  return rows;
}

export function exportClassSynthesisExcel(params: {
  schoolName: string;
  anoLetivo: number;
  bimestre: BimesterId;
  cls: SchoolClass;
  students: Student[];
  disciplines: BimesterDisciplineMeta[];
  sheet?: BimesterSynthesisSheet | null;
  mediaCorte: number;
}): void {
  const wb = XLSX.utils.book_new();
  const rows = buildClassExportRows(
    params.schoolName,
    params.anoLetivo,
    params.bimestre,
    params.cls,
    params.students,
    params.disciplines,
    params.sheet,
    params.mediaCorte
  );
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const tabName = params.cls.name.replace(/[\\/?*\[\]:]/g, '').slice(0, 31) || 'Turma';
  XLSX.utils.book_append_sheet(wb, ws, tabName);
  const fileName = `Sintese_${params.bimestre}_${params.anoLetivo}_${tabName.replace(/\s+/g, '_')}.xlsx`;
  void registrarAuditoria(
    'EXPORTOU_EXCEL',
    'sintese_bimestral',
    params.cls.id,
    `Exportação Excel da Síntese Bimestral (${params.bimestre}/${params.anoLetivo}) da turma ${params.cls.name} (${fileName}).`
  );
  XLSX.writeFile(wb, fileName);
}

export function exportFullSchoolSynthesisExcel(params: {
  schoolName: string;
  anoLetivo: number;
  bimestre: BimesterId;
  classes: SchoolClass[];
  students: Student[];
  sheetsByClassId: Map<string, BimesterSynthesisSheet>;
  workspace?: TimetableWorkspace | null;
  mediaCorte: number;
}): void {
  void registrarAuditoria(
    'EXPORTOU_EXCEL',
    'sintese_bimestral',
    `escola_${params.bimestre}_${params.anoLetivo}`,
    `Exportação Excel Consolidada da Síntese Bimestral de toda a escola (${params.bimestre}/${params.anoLetivo}, ${params.classes.length} turmas).`
  );
  const wb = XLSX.utils.book_new();

  const summaryRows: (string | number)[][] = [
    [`SÍNTESE BIMESTRAL - ${params.schoolName.toUpperCase()} - ${BIMESTER_LABELS[params.bimestre].toUpperCase()} / ${params.anoLetivo}`],
    [],
    ['Turma', 'Série', 'Ativos', 'Transferidos', 'T Aulas', 'Sala do Futuro OK', 'Síntese Média', 'Críticos (3+ Verm.)'],
  ];

  const sortedClasses = [...params.classes].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));

  for (const cls of sortedClasses) {
    const classStudents = params.students.filter(s => s.classId === cls.id);
    const activeStu = classStudents.filter(s => s.status !== 'transferido');
    const transfStu = classStudents.filter(s => s.status === 'transferido');
    const sheet = params.sheetsByClassId.get(cls.id);
    const disciplines = resolveClassDisciplines(cls, params.workspace, sheet);
    const tAulas = computeTotalAulasDadas(disciplines);

    let critico = 0;
    let mediaSum = 0;
    let mediaCount = 0;

    for (const stu of activeStu) {
      const s = computeStudentBimesterSummary(stu, sheet, disciplines, params.mediaCorte);
      if (s.mediaGeral !== null) {
        mediaSum += s.mediaGeral;
        mediaCount += 1;
      }
      if (s.situacao === 'critico') critico += 1;
    }

    const sfDone = disciplines.filter(d => d.salaDoFuturoLancado).length;
    summaryRows.push([
      cls.name,
      cls.grade || '',
      activeStu.length,
      transfStu.length,
      tAulas || '',
      `${sfDone}/${disciplines.length}`,
      mediaCount > 0 ? Number((mediaSum / mediaCount).toFixed(2)) : '',
      critico,
    ]);
  }

  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryRows), 'Resumo Geral');

  const usedSheetNames = new Set<string>(['Resumo Geral']);
  for (const cls of sortedClasses) {
    const classStudents = params.students.filter(s => s.classId === cls.id);
    const sheet = params.sheetsByClassId.get(cls.id);
    const disciplines = resolveClassDisciplines(cls, params.workspace, sheet);
    const rows = buildClassExportRows(
      params.schoolName,
      params.anoLetivo,
      params.bimestre,
      cls,
      classStudents,
      disciplines,
      sheet,
      params.mediaCorte
    );
    const ws = XLSX.utils.aoa_to_sheet(rows);
    let tabName = cls.name.replace(/[\\/?*\[\]:]/g, '').slice(0, 28) || 'Turma';
    let suffix = 1;
    while (usedSheetNames.has(tabName)) {
      tabName = `${tabName.slice(0, 25)}_${suffix++}`;
    }
    usedSheetNames.add(tabName);
    XLSX.utils.book_append_sheet(wb, ws, tabName);
  }

  XLSX.writeFile(wb, `Sintese_Bimestral_Completa_${params.bimestre}_${params.anoLetivo}.xlsx`);
}

// =========================================================================
// EXPORTAÇÃO PDF OFICIAL FIEL AO MODELO (ÁREAS + NOTA|FALTA|AC + CONTROLE + RODAPÉ + TRANSFERIDOS)
// =========================================================================

export function exportClassSynthesisPdf(params: {
  schoolName: string;
  anoLetivo: number;
  bimestre: BimesterId;
  cls: SchoolClass;
  students: Student[];
  disciplines: BimesterDisciplineMeta[];
  sheet?: BimesterSynthesisSheet | null;
  mediaCorte: number;
}): void {
  const docPdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = docPdf.internal.pageSize.getWidth(); // 297
  const pageH = docPdf.internal.pageSize.getHeight(); // 210
  const marginX = 6;
  const usableW = pageW - marginX * 2; // 285

  const sortedAll = [...params.students].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const rollMap = new Map<string, number>();
  sortedAll.forEach((s, i) => rollMap.set(s.id, i + 1));

  const activeStudents = sortedAll.filter(s => s.status !== 'transferido');
  const transferredStudents = sortedAll.filter(s => s.status === 'transferido');
  const discs = params.disciplines;
  const areaGroups = groupDisciplinesByArea(discs);
  const totalAulasDadas = computeTotalAulasDadas(discs);

  // Larguras das colunas (A4 paisagem de alta densidade igual à planilha oficial)
  const colNumW = 5.5;
  const colNameW = 36;
  const colCtrlFaltaW = 6.5;
  const colCtrlAcW = 5.5;
  const colCtrlTotW = 6.5;
  const colCtrlPctW = 8.5;
  const colCtrlMedW = 9;
  const ctrlTotalW = colCtrlFaltaW + colCtrlAcW + colCtrlTotW + colCtrlPctW + colCtrlMedW;
  const fixedW = colNumW + colNameW + ctrlTotalW;
  const discW = discs.length > 0 ? Math.max(8.4, Math.min(16, (usableW - fixedW) / discs.length)) : 12;
  const subW = discW / 3;

  const drawHeader = (pageNum: number) => {
    // Título principal
    docPdf.setTextColor(15, 23, 42);
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(10);
    docPdf.text(
      `${params.cls.name} - Sínteses do ${BIMESTER_LABELS[params.bimestre]} - ${params.anoLetivo}`,
      pageW / 2,
      10,
      { align: 'center' }
    );
    docPdf.setFont('helvetica', 'normal');
    docPdf.setFontSize(6.5);
    docPdf.setTextColor(71, 85, 105);
    docPdf.text(`${params.schoolName} · Pág. ${pageNum}`, marginX, 10);

    const yArea = 13;
    const hArea = 4.5;
    const yDisc = yArea + hArea;
    const hDisc = 5;
    const ySub = yDisc + hDisc;
    const hSub = 4;

    // Escola / Cabeçalho esquerdo
    docPdf.setFillColor(248, 250, 252);
    docPdf.setDrawColor(180, 190, 204);
    docPdf.rect(marginX, yArea, colNumW + colNameW, hArea + hDisc, 'FD');
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(6.5);
    docPdf.setTextColor(15, 23, 42);
    docPdf.text(params.schoolName.slice(0, 28), marginX + (colNumW + colNameW) / 2, yArea + 5.5, { align: 'center' });

    // Super-cabeçalhos de Área
    let x = marginX + colNumW + colNameW;
    for (const grp of areaGroups) {
      const grpW = grp.items.length * discW;
      const [r, g, b] = AREA_STYLES[grp.area].pdfRgb;
      docPdf.setFillColor(r, g, b);
      docPdf.rect(x, yArea, grpW, hArea, 'FD');
      docPdf.setTextColor(15, 23, 42);
      docPdf.setFont('helvetica', 'bold');
      docPdf.setFontSize(6);
      docPdf.text(grp.area, x + grpW / 2, yArea + 3.2, { align: 'center' });
      x += grpW;
    }

    // Super-cabeçalho Controle
    docPdf.setFillColor(248, 215, 218);
    docPdf.rect(x, yArea, ctrlTotalW, hArea, 'FD');
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(6);
    docPdf.setTextColor(127, 29, 29);
    docPdf.text('Controle', x + ctrlTotalW / 2, yArea + 3.2, { align: 'center' });

    // Linha de Disciplinas
    x = marginX + colNumW + colNameW;
    for (const d of discs) {
      const area = d.area || inferDisciplineArea(d.nome);
      const [r, g, b] = AREA_STYLES[area].pdfRgb;
      docPdf.setFillColor(Math.min(255, r + 10), Math.min(255, g + 10), Math.min(255, b + 10));
      docPdf.rect(x, yDisc, discW, hDisc, 'FD');
      docPdf.setFont('helvetica', 'bold');
      docPdf.setFontSize(5.2);
      docPdf.setTextColor(15, 23, 42);
      docPdf.text(abbreviateDisciplineName(d.nome).slice(0, 11), x + discW / 2, yDisc + 3.4, { align: 'center' });
      x += discW;
    }
    docPdf.setFillColor(254, 226, 226);
    docPdf.rect(x, yDisc, colCtrlFaltaW + colCtrlAcW + colCtrlTotW + colCtrlPctW, hDisc, 'FD');
    docPdf.text('Faltas', x + (colCtrlFaltaW + colCtrlAcW + colCtrlTotW + colCtrlPctW) / 2, yDisc + 3.4, { align: 'center' });
    docPdf.rect(x + colCtrlFaltaW + colCtrlAcW + colCtrlTotW + colCtrlPctW, yDisc, colCtrlMedW, hDisc, 'FD');
    docPdf.text('Síntese', x + colCtrlFaltaW + colCtrlAcW + colCtrlTotW + colCtrlPctW + colCtrlMedW / 2, yDisc + 3.4, { align: 'center' });

    // Sub-cabeçalhos Nº | Nome | Nota | Falta | AC | ... | Falta | AC | Total | % | Média
    docPdf.setFillColor(241, 245, 249);
    docPdf.rect(marginX, ySub, colNumW, hSub, 'FD');
    docPdf.rect(marginX + colNumW, ySub, colNameW, hSub, 'FD');
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(5);
    docPdf.setTextColor(30, 41, 59);
    docPdf.text('Nº', marginX + colNumW / 2, ySub + 2.8, { align: 'center' });
    docPdf.text('Nome do(a) Estudante', marginX + colNumW + 1, ySub + 2.8);

    x = marginX + colNumW + colNameW;
    for (let i = 0; i < discs.length; i++) {
      docPdf.setFillColor(248, 250, 252);
      docPdf.rect(x, ySub, subW, hSub, 'FD');
      docPdf.rect(x + subW, ySub, subW, hSub, 'FD');
      docPdf.rect(x + subW * 2, ySub, subW, hSub, 'FD');
      docPdf.setFontSize(4.2);
      docPdf.text('N', x + subW / 2, ySub + 2.8, { align: 'center' });
      docPdf.text('F', x + subW * 1.5, ySub + 2.8, { align: 'center' });
      docPdf.text('AC', x + subW * 2.5, ySub + 2.8, { align: 'center' });
      x += discW;
    }

    const ctrlSubs = [
      { label: 'Falta', w: colCtrlFaltaW },
      { label: 'AC', w: colCtrlAcW },
      { label: 'Total', w: colCtrlTotW },
      { label: '%', w: colCtrlPctW },
      { label: 'Média', w: colCtrlMedW },
    ];
    for (const cs of ctrlSubs) {
      docPdf.setFillColor(254, 242, 242);
      docPdf.rect(x, ySub, cs.w, hSub, 'FD');
      docPdf.setFontSize(4.5);
      docPdf.text(cs.label, x + cs.w / 2, ySub + 2.8, { align: 'center' });
      x += cs.w;
    }
  };

  let pageNum = 1;
  drawHeader(pageNum);
  let y = 26.5;
  const rowH = 3.9;

  let sumMedias = 0;
  let countMedias = 0;
  let sumPctFaltas = 0;
  let countPctFaltas = 0;

  for (const stu of activeStudents) {
    if (y + rowH > pageH - 28) {
      docPdf.addPage();
      pageNum += 1;
      drawHeader(pageNum);
      y = 26.5;
    }

    const roll = rollMap.get(stu.id) || 0;
    const summary = computeStudentBimesterSummary(stu, params.sheet, discs, params.mediaCorte);
    if (summary.mediaGeral !== null) {
      sumMedias += summary.mediaGeral;
      countMedias += 1;
    }
    if (summary.pctFaltas !== null) {
      sumPctFaltas += summary.pctFaltas;
      countPctFaltas += 1;
    }

    docPdf.setDrawColor(215, 222, 232);
    docPdf.rect(marginX, y, colNumW, rowH, 'S');
    docPdf.rect(marginX + colNumW, y, colNameW, rowH, 'S');
    docPdf.setFont('helvetica', 'normal');
    docPdf.setFontSize(5);
    docPdf.setTextColor(71, 85, 105);
    docPdf.text(String(roll), marginX + colNumW / 2, y + 2.8, { align: 'center' });
    docPdf.setTextColor(15, 23, 42);
    docPdf.text(stu.name.slice(0, 29), marginX + colNumW + 0.8, y + 2.8);

    let x = marginX + colNumW + colNameW;
    for (const d of discs) {
      const cell = params.sheet?.notas?.[stu.id]?.[d.key];
      const eff = resolveEffectiveGrade(params.sheet, stu.id, d.key);
      const disp = eff.hasCouncilAdjustment
        ? `${eff.effectiveDisplay}*`
        : cell?.valor
        ? formatGradeDisplay(cell)
        : '';
      const isRed = typeof eff.effectiveNumeric === 'number' && eff.effectiveNumeric < params.mediaCorte;
      const isNumericOk = typeof eff.effectiveNumeric === 'number' && eff.effectiveNumeric >= params.mediaCorte;

      if (eff.hasCouncilAdjustment) {
        docPdf.setFillColor(238, 242, 255);
        docPdf.rect(x, y, subW, rowH, 'F');
      }
      docPdf.setDrawColor(220, 226, 235);
      docPdf.rect(x, y, discW, rowH, 'S');

      // Nota (com * indicando ajuste de Conselho detalhado ao final)
      if (disp) {
        docPdf.setFont('helvetica', isRed || eff.hasCouncilAdjustment ? 'bold' : 'normal');
        if (eff.hasCouncilAdjustment) docPdf.setTextColor(67, 56, 202);
        else if (isRed) docPdf.setTextColor(220, 38, 38);
        else if (isNumericOk) docPdf.setTextColor(29, 78, 216);
        else docPdf.setTextColor(30, 41, 59);
        docPdf.setFontSize(eff.hasCouncilAdjustment ? 4.4 : 4.9);
        docPdf.text(disp, x + subW / 2, y + 2.8, { align: 'center' });
      }
      // Falta
      if (typeof cell?.faltas === 'number') {
        docPdf.setFont('helvetica', 'normal');
        docPdf.setTextColor(194, 65, 12);
        docPdf.setFontSize(4.7);
        docPdf.text(String(cell.faltas), x + subW * 1.5, y + 2.8, { align: 'center' });
      }
      // AC
      if (typeof cell?.ac === 'number' && cell.ac > 0) {
        docPdf.setFont('helvetica', 'normal');
        docPdf.setTextColor(15, 118, 110);
        docPdf.setFontSize(4.7);
        docPdf.text(String(cell.ac), x + subW * 2.5, y + 2.8, { align: 'center' });
      }

      x += discW;
    }

    // Controle direito
    const highAbs = summary.pctFaltas !== null && summary.pctFaltas >= 25;
    if (highAbs) {
      docPdf.setFillColor(254, 226, 226);
      docPdf.rect(x, y, colCtrlFaltaW + colCtrlAcW + colCtrlTotW + colCtrlPctW, rowH, 'F');
    }
    docPdf.setDrawColor(215, 222, 232);
    docPdf.rect(x, y, colCtrlFaltaW, rowH, 'S');
    docPdf.rect(x + colCtrlFaltaW, y, colCtrlAcW, rowH, 'S');
    docPdf.rect(x + colCtrlFaltaW + colCtrlAcW, y, colCtrlTotW, rowH, 'S');
    docPdf.rect(x + colCtrlFaltaW + colCtrlAcW + colCtrlTotW, y, colCtrlPctW, rowH, 'S');
    docPdf.rect(x + colCtrlFaltaW + colCtrlAcW + colCtrlTotW + colCtrlPctW, y, colCtrlMedW, rowH, 'S');

    docPdf.setFontSize(4.8);
    docPdf.setFont('helvetica', 'normal');
    docPdf.setTextColor(highAbs ? 185 : 30, highAbs ? 28 : 41, highAbs ? 28 : 59);
    docPdf.text(String(summary.totalFaltas), x + colCtrlFaltaW / 2, y + 2.8, { align: 'center' });
    docPdf.text(String(summary.totalAC), x + colCtrlFaltaW + colCtrlAcW / 2, y + 2.8, { align: 'center' });
    docPdf.text(String(summary.faltasLiquidas), x + colCtrlFaltaW + colCtrlAcW + colCtrlTotW / 2, y + 2.8, { align: 'center' });
    docPdf.text(
      summary.pctFaltas !== null ? `${summary.pctFaltas.toFixed(1).replace('.', ',')}%` : '—',
      x + colCtrlFaltaW + colCtrlAcW + colCtrlTotW + colCtrlPctW / 2,
      y + 2.8,
      { align: 'center' }
    );
    docPdf.setFont('helvetica', 'bold');
    docPdf.setTextColor(
      summary.mediaGeral !== null && summary.mediaGeral < params.mediaCorte ? 185 : 15,
      summary.mediaGeral !== null && summary.mediaGeral < params.mediaCorte ? 28 : 23,
      summary.mediaGeral !== null && summary.mediaGeral < params.mediaCorte ? 28 : 42
    );
    docPdf.text(
      formatNumberBr(summary.mediaGeral, 2),
      x + colCtrlFaltaW + colCtrlAcW + colCtrlTotW + colCtrlPctW + colCtrlMedW / 2,
      y + 2.8,
      { align: 'center' }
    );

    y += rowH;
  }

  // Rodapé oficial (4 linhas: Aulas Dadas, Síntese Média, Professor, Ativos)
  if (y + 22 > pageH - 6) {
    docPdf.addPage();
    pageNum += 1;
    drawHeader(pageNum);
    y = 26.5;
  }
  y += 2;
  const statsList = discs.map(d => computeDisciplineStats(params.students, params.sheet, d, params.mediaCorte));
  const avgClassMedia = countMedias > 0 ? sumMedias / countMedias : null;
  const avgClassPctFaltas = countPctFaltas > 0 ? sumPctFaltas / countPctFaltas : null;

  const drawFooterRow = (
    leftNum: string,
    leftLabel: string,
    perDisc: (i: number) => string,
    rightVal: string,
    rightLabel: string,
    fillRgb: [number, number, number]
  ) => {
    docPdf.setFillColor(...fillRgb);
    docPdf.setDrawColor(180, 190, 204);
    docPdf.rect(marginX, y, colNumW, 4.2, 'FD');
    docPdf.rect(marginX + colNumW, y, colNameW, 4.2, 'FD');
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(5);
    docPdf.setTextColor(15, 23, 42);
    if (leftNum) docPdf.text(leftNum, marginX + colNumW / 2, y + 2.9, { align: 'center' });
    docPdf.text(leftLabel, marginX + colNumW + 1, y + 2.9);

    let xf = marginX + colNumW + colNameW;
    for (let i = 0; i < discs.length; i++) {
      docPdf.setFillColor(...fillRgb);
      docPdf.rect(xf, y, discW, 4.2, 'FD');
      docPdf.setFont('helvetica', 'normal');
      docPdf.setFontSize(4.7);
      docPdf.text(perDisc(i).slice(0, 12), xf + discW / 2, y + 2.9, { align: 'center' });
      xf += discW;
    }

    docPdf.setFillColor(...fillRgb);
    docPdf.rect(xf, y, ctrlTotalW * 0.45, 4.2, 'FD');
    docPdf.rect(xf + ctrlTotalW * 0.45, y, ctrlTotalW * 0.55, 4.2, 'FD');
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(4.8);
    docPdf.text(rightVal, xf + (ctrlTotalW * 0.45) / 2, y + 2.9, { align: 'center' });
    docPdf.setFont('helvetica', 'normal');
    docPdf.text(rightLabel, xf + ctrlTotalW * 0.45 + 1, y + 2.9);
    y += 4.2;
  };

  drawFooterRow(
    '',
    'Aulas Dadas',
    i => (discs[i].aulasDadas ? String(discs[i].aulasDadas) : '—'),
    totalAulasDadas > 0 ? String(totalAulasDadas) : '—',
    'T Aulas',
    [254, 249, 231]
  );
  drawFooterRow(
    '',
    'Síntese Média da Disciplina',
    i => formatNumberBr(statsList[i].mediaTurma, 2),
    formatNumberBr(avgClassMedia, 2),
    'Sínteses Média',
    [241, 245, 249]
  );
  drawFooterRow(
    '',
    'Nome do Professor(a)',
    i => (discs[i].professorNome ? discs[i].professorNome!.split(' ').slice(0, 2).join(' ') : '—'),
    '—',
    'Falta Média',
    [255, 255, 255]
  );
  drawFooterRow(
    String(activeStudents.length),
    'Quantidade de Estudantes Ativos',
    () => '',
    avgClassPctFaltas !== null ? `${avgClassPctFaltas.toFixed(2).replace('.', ',')}%` : '—',
    'Falta Média - AC',
    [248, 250, 252]
  );

  // Bloco de Estudantes Transferidos abaixo (igual à planilha oficial)
  if (transferredStudents.length > 0 && y + 10 < pageH - 4) {
    y += 2;
    docPdf.setFillColor(241, 245, 249);
    docPdf.rect(marginX, y, colNumW + colNameW, 4, 'FD');
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(5);
    docPdf.text('Estudantes Transferidos', marginX + colNumW + 1, y + 2.8);
    y += 4;
    for (const tr of transferredStudents.slice(0, 6)) {
      if (y + 3.6 > pageH - 3) break;
      docPdf.setFillColor(255, 255, 255);
      docPdf.rect(marginX, y, colNumW, 3.6, 'FD');
      docPdf.rect(marginX + colNumW, y, colNameW, 3.6, 'FD');
      docPdf.setFont('helvetica', 'normal');
      docPdf.setFontSize(4.8);
      docPdf.text(String(rollMap.get(tr.id) || ''), marginX + colNumW / 2, y + 2.5, { align: 'center' });
      docPdf.text(tr.name.slice(0, 29), marginX + colNumW + 0.8, y + 2.5);
      y += 3.6;
    }
  }

  // Bloco de Ajustes de Nota deliberados no Conselho (se houver)
  const pdfCouncilAdjustments: Array<{
    roll: number;
    studentName: string;
    discName: string;
    label: string;
    justificativa: string;
    por: string;
  }> = [];
  for (const stu of activeStudents) {
    const roll = rollMap.get(stu.id) || 0;
    for (const d of discs) {
      const eff = resolveEffectiveGrade(params.sheet, stu.id, d.key);
      if (eff.hasCouncilAdjustment && eff.adjustment) {
        pdfCouncilAdjustments.push({
          roll,
          studentName: stu.name,
          discName: d.nome,
          label: eff.combinedReportLabel,
          justificativa: eff.adjustment.justificativa || '',
          por: eff.adjustment.ajustadoPor || '',
        });
      }
    }
  }
  if (pdfCouncilAdjustments.length > 0) {
    if (y + 18 > pageH - 6) {
      docPdf.addPage();
      pageNum += 1;
      y = 14;
    } else {
      y += 3;
    }
    docPdf.setFillColor(238, 242, 255);
    docPdf.setDrawColor(165, 180, 252);
    docPdf.rect(marginX, y, usableW, 5, 'FD');
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(5.5);
    docPdf.setTextColor(49, 46, 129);
    docPdf.text(
      `(*) Notas Ajustadas pelo Conselho de Classe (${pdfCouncilAdjustments.length}) — Nota Original do Professor Preservada:`,
      marginX + 1.5,
      y + 3.4
    );
    y += 5;
    for (const item of pdfCouncilAdjustments) {
      if (y + 4 > pageH - 5) {
        docPdf.addPage();
        pageNum += 1;
        y = 14;
      }
      docPdf.setFillColor(255, 255, 255);
      docPdf.setDrawColor(226, 232, 240);
      docPdf.rect(marginX, y, usableW, 4, 'FD');
      docPdf.setFont('helvetica', 'normal');
      docPdf.setFontSize(5);
      docPdf.setTextColor(30, 41, 59);
      const lineTxt = `#${String(item.roll).padStart(2, '0')} ${item.studentName} · ${item.discName}: ${item.label} · Justificativa: ${item.justificativa || 'Deliberação do colegiado'}${item.por ? ` (${item.por})` : ''}`;
      docPdf.text(lineTxt.slice(0, 175), marginX + 1.5, y + 2.8);
      y += 4;
    }
  }

  const safeClass = params.cls.name.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_-]/g, '');
  const pdfName = `Sintese_${params.bimestre}_${params.anoLetivo}_${safeClass}.pdf`;
  void registrarAuditoria(
    'EXPORTOU_PDF',
    'sintese_bimestral',
    params.cls.id,
    `Exportação em PDF da Síntese Bimestral (${params.bimestre}/${params.anoLetivo}) da turma ${params.cls.name} (${pdfName}).`
  );
  docPdf.save(pdfName);
}

export function exportStudentBoletimPdf(params: {
  schoolName: string;
  anoLetivo: number;
  cls: SchoolClass;
  student: Student;
  disciplines: BimesterDisciplineMeta[];
  sheetsByBimester: Record<BimesterId, BimesterSynthesisSheet | undefined>;
  mediaCorte: number;
}): void {
  const docPdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = docPdf.internal.pageSize.getWidth();
  const marginX = 14;
  const usableW = pageW - marginX * 2;

  docPdf.setFillColor(15, 23, 42);
  docPdf.rect(marginX, 12, usableW, 20, 'F');
  docPdf.setTextColor(255, 255, 255);
  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(13);
  docPdf.text('BOLETIM CONSOLIDADO — SÍNTESE BIMESTRAL', marginX + 5, 20);
  docPdf.setFont('helvetica', 'normal');
  docPdf.setFontSize(8.5);
  docPdf.text(`${params.schoolName}  ·  Ano Letivo ${params.anoLetivo}`, marginX + 5, 27);

  docPdf.setTextColor(15, 23, 42);
  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(10);
  docPdf.text(params.student.name, marginX, 41);
  docPdf.setFont('helvetica', 'normal');
  docPdf.setFontSize(8.5);
  docPdf.setTextColor(71, 85, 105);
  docPdf.text(
    `Turma: ${params.cls.name}  ·  RA: ${params.student.ra || '—'}  ·  Média de corte: ${formatNumberBr(params.mediaCorte, 1)}`,
    marginX,
    46.5
  );

  let y = 54;
  const colW = [72, 22, 22, 22, 22, 22];
  const headers = ['Componente Curricular', '1º Bim', '2º Bim', '3º Bim', '4º Bim', 'Média Anual'];

  docPdf.setFillColor(241, 245, 249);
  docPdf.rect(marginX, y, usableW, 8, 'F');
  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(8.5);
  docPdf.setTextColor(15, 23, 42);
  let x = marginX;
  headers.forEach((h, i) => {
    docPdf.text(h, i === 0 ? x + 2 : x + colW[i] / 2, y + 5.5, { align: i === 0 ? 'left' : 'center' });
    x += colW[i];
  });

  y += 8;
  const bims: BimesterId[] = ['1B', '2B', '3B', '4B'];
  const boletimAdjustments: string[] = [];

  params.disciplines.forEach((disc, idx) => {
    if (idx % 2 === 1) {
      docPdf.setFillColor(248, 250, 252);
      docPdf.rect(marginX, y, usableW, 7.5, 'F');
    }
    docPdf.setDrawColor(226, 232, 240);
    docPdf.line(marginX, y + 7.5, marginX + usableW, y + 7.5);

    let cx = marginX;
    docPdf.setFont('helvetica', 'normal');
    docPdf.setFontSize(8.5);
    docPdf.setTextColor(15, 23, 42);
    docPdf.text(disc.nome.slice(0, 35), cx + 2, y + 5.2);
    cx += colW[0];

    let sum = 0;
    let count = 0;
    bims.forEach((b, bi) => {
      const eff = resolveEffectiveGrade(params.sheetsByBimester[b], params.student.id, disc.key);
      const disp = eff.hasCouncilAdjustment
        ? `${eff.originalDisplay}>${eff.effectiveDisplay}*`
        : eff.effectiveDisplay;
      const isRed = typeof eff.effectiveNumeric === 'number' && eff.effectiveNumeric < params.mediaCorte;
      if (typeof eff.effectiveNumeric === 'number') {
        sum += eff.effectiveNumeric;
        count += 1;
      }
      if (eff.hasCouncilAdjustment && eff.adjustment) {
        boletimAdjustments.push(
          `${BIMESTER_SHORT[b]} · ${disc.nome}: ${eff.combinedReportLabel} (${eff.adjustment.justificativa})`
        );
      }
      docPdf.setFont('helvetica', isRed || eff.hasCouncilAdjustment ? 'bold' : 'normal');
      if (eff.hasCouncilAdjustment) docPdf.setTextColor(67, 56, 202);
      else docPdf.setTextColor(isRed ? 185 : 30, isRed ? 28 : 41, isRed ? 28 : 59);
      docPdf.setFontSize(eff.hasCouncilAdjustment ? 7.2 : 8.5);
      docPdf.text(disp, cx + colW[bi + 1] / 2, y + 5.2, { align: 'center' });
      cx += colW[bi + 1];
    });

    const avg = count > 0 ? sum / count : null;
    const avgRed = avg !== null && avg < params.mediaCorte;
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(8.5);
    docPdf.setTextColor(avgRed ? 185 : 15, avgRed ? 28 : 23, avgRed ? 28 : 42);
    docPdf.text(formatNumberBr(avg, 2), cx + colW[5] / 2, y + 5.2, { align: 'center' });
    y += 7.5;
  });

  if (boletimAdjustments.length > 0) {
    y += 5;
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(8);
    docPdf.setTextColor(49, 46, 129);
    docPdf.text('(*) Registros de Ajustes Deliberados em Conselho de Classe:', marginX, y);
    y += 4.5;
    docPdf.setFont('helvetica', 'normal');
    docPdf.setFontSize(7.5);
    docPdf.setTextColor(51, 65, 85);
    for (const note of boletimAdjustments) {
      const wrapped = docPdf.splitTextToSize(`• ${note}`, usableW);
      docPdf.text(wrapped, marginX, y);
      y += wrapped.length * 4;
    }
  }

  const safeName = params.student.name.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 30);
  const boletimFile = `Boletim_${params.anoLetivo}_${safeName}.pdf`;
  void registrarAuditoria(
    'EXPORTOU_PDF',
    'sintese_bimestral',
    params.student.id,
    `Exportação em PDF do Boletim Consolidado (${params.anoLetivo}) do estudante ${params.student.name} (${params.cls.name}).`
  );
  docPdf.save(boletimFile);
}

// =========================================================================
// EXPORTAÇÃO EXCEL: ESPELHO DE DIGITAÇÃO SED (ORDEM NUMÉRICA DA LISTA PILOTO)
// =========================================================================

export function exportSedMirrorExcel(params: {
  schoolName: string;
  anoLetivo: number;
  bimestre: BimesterId;
  cls: SchoolClass;
  studentsAll: Student[]; // Já ordenados na lista piloto (1..N)
  disciplines: BimesterDisciplineMeta[];
  sheet?: BimesterSynthesisSheet | null;
  aoeByStudentId: Map<string, StudentAoeBimesterAttendance>;
  selectedDisciplineKey?: string; // 'all' ou key de uma disciplina específica
  includeTransferred?: boolean;
}): void {
  const wb = XLSX.utils.book_new();
  const sortedAll = [...params.studentsAll].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const rollMap = new Map<string, number>();
  sortedAll.forEach((s, i) => rollMap.set(s.id, i + 1));

  const targetStudents =
    params.includeTransferred !== false
      ? sortedAll
      : sortedAll.filter(s => s.status !== 'transferido');

  const focusDisc =
    params.selectedDisciplineKey && params.selectedDisciplineKey !== 'all'
      ? params.disciplines.find(d => d.key === params.selectedDisciplineKey) || null
      : null;

  const rows: (string | number)[][] = [];

  if (focusDisc) {
    rows.push([
      `ESPELHO DE DIGITAÇÃO SED — ${params.schoolName.toUpperCase()} — ${params.cls.name} — ${focusDisc.nome} (${BIMESTER_LABELS[params.bimestre]}/${params.anoLetivo})`,
    ]);
    rows.push([
      'Nº',
      'RA',
      'Estudante',
      'Situação',
      'Nota Final Vigente (SED)',
      'Origem da Nota',
      'Nota Original Professor',
      'Faltas Disc.',
      'AC Disc.',
      'Faltas Líq. Disc.',
      'Faltas Líq. AOE (Bim.)',
      'Faltas Comp. AOE',
    ]);

    for (const stu of targetStudents) {
      const roll = rollMap.get(stu.id) || 0;
      const isTr = stu.status === 'transferido';
      const cell = params.sheet?.notas?.[stu.id]?.[focusDisc.key];
      const eff = resolveEffectiveGrade(params.sheet, stu.id, focusDisc.key);
      const aoe = params.aoeByStudentId.get(stu.id);
      const discFaltas = typeof cell?.faltas === 'number' ? cell.faltas : 0;
      const discAc = typeof cell?.ac === 'number' ? cell.ac : 0;
      const discLiq = Math.max(0, discFaltas - discAc);

      rows.push([
        roll,
        stu.ra || '',
        stu.name,
        isTr ? 'Transferido (TR)' : 'Ativo',
        isTr
          ? 'TR'
          : eff.effectiveNumeric !== null
          ? eff.effectiveNumeric
          : eff.effectiveDisplay !== '—'
          ? eff.effectiveDisplay
          : '',
        isTr ? '—' : eff.hasCouncilAdjustment ? 'Conselho de Classe' : 'Professor',
        isTr ? '—' : eff.originalDisplay !== '—' ? eff.originalDisplay : '',
        isTr ? '' : cell?.faltas ?? '',
        isTr ? '' : cell?.ac ?? '',
        isTr ? '' : cell?.faltas !== undefined && cell?.faltas !== null ? discLiq : '',
        isTr ? '' : aoe ? aoe.faltasLiquidas : '',
        isTr ? '' : aoe ? aoe.faltasCompensadas : '',
      ]);
    }
  } else {
    rows.push([
      `ESPELHO DE DIGITAÇÃO SED (TODOS OS COMPONENTES) — ${params.schoolName.toUpperCase()} — ${params.cls.name} (${BIMESTER_LABELS[params.bimestre]}/${params.anoLetivo})`,
    ]);
    const header: (string | number)[] = ['Nº', 'RA', 'Estudante', 'Situação'];
    for (const d of params.disciplines) {
      header.push(`${d.nome} (Nota Final)`);
    }
    header.push('Faltas Líq. AOE (Bim.)', 'Faltas Comp. AOE', 'Ajustes Conselho');
    rows.push(header);

    for (const stu of targetStudents) {
      const roll = rollMap.get(stu.id) || 0;
      const isTr = stu.status === 'transferido';
      const aoe = params.aoeByStudentId.get(stu.id);
      const adjNotes: string[] = [];
      const line: (string | number)[] = [roll, stu.ra || '', stu.name, isTr ? 'Transferido (TR)' : 'Ativo'];

      for (const d of params.disciplines) {
        if (isTr) {
          line.push('TR');
          continue;
        }
        const eff = resolveEffectiveGrade(params.sheet, stu.id, d.key);
        if (eff.hasCouncilAdjustment) {
          adjNotes.push(`${abbreviateDisciplineName(d.nome)}: ${eff.combinedReportLabel}`);
        }
        line.push(
          eff.effectiveNumeric !== null
            ? eff.effectiveNumeric
            : eff.effectiveDisplay !== '—'
            ? eff.effectiveDisplay
            : ''
        );
      }

      line.push(
        isTr ? '' : aoe ? aoe.faltasLiquidas : '',
        isTr ? '' : aoe ? aoe.faltasCompensadas : '',
        isTr ? '' : adjNotes.join(' | ')
      );
      rows.push(line);
    }
  }

  const ws = XLSX.utils.aoa_to_sheet(rows);
  const tabName = (focusDisc ? `SED_${focusDisc.nome}` : `SED_${params.cls.name}`)
    .replace(/[\\/?*\[\]:]/g, '')
    .slice(0, 31);
  XLSX.utils.book_append_sheet(wb, ws, tabName || 'Espelho_SED');

  const safeClass = params.cls.name.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_-]/g, '');
  const safeDisc = focusDisc
    ? `_${focusDisc.nome.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 18)}`
    : '';
  const fileName = `Espelho_SED_${params.bimestre}_${params.anoLetivo}_${safeClass}${safeDisc}.xlsx`;

  void registrarAuditoria(
    'EXPORTOU_EXCEL',
    'sintese_bimestral',
    params.cls.id,
    `Exportação do Espelho de Digitação SED (${params.bimestre}/${params.anoLetivo}) da turma ${params.cls.name}${focusDisc ? ` — ${focusDisc.nome}` : ' (todas as disciplinas)'} (${fileName}).`
  );
  XLSX.writeFile(wb, fileName);
}

// =========================================================================
// GERADOR OFICIAL DE ATA DO CONSELHO DE CLASSE E SÉRIE (PDF)
// =========================================================================

export interface CouncilMinutesPdfMetadata {
  meetingDate: string; // YYYY-MM-DD
  directorName?: string;
  viceDirectorName?: string;
  paacName?: string;
  generalNotes?: string;
  generatedBy: string;
}

function formatBrDate(isoDate: string): string {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return new Date().toLocaleDateString('pt-BR');
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export function exportCouncilMinutesPdf(params: {
  schoolName: string;
  anoLetivo: number;
  bimestre: BimesterId;
  cls: SchoolClass;
  studentsAll: Student[];
  disciplines: BimesterDisciplineMeta[];
  sheet?: BimesterSynthesisSheet | null;
  mediaCorte: number;
  aoeByStudentId: Map<string, StudentAoeBimesterAttendance>;
  metadata: CouncilMinutesPdfMetadata;
}): void {
  const docPdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = docPdf.internal.pageSize.getWidth(); // 210
  const pageH = docPdf.internal.pageSize.getHeight(); // 297
  const marginX = 12;
  const usableW = pageW - marginX * 2; // 186

  const sortedAll = [...params.studentsAll].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const rollMap = new Map<string, number>();
  sortedAll.forEach((s, i) => rollMap.set(s.id, i + 1));

  const activeStudents = sortedAll.filter(s => s.status !== 'transferido');
  const transferredStudents = sortedAll.filter(s => s.status === 'transferido');

  const statsList = params.disciplines.map(d =>
    computeDisciplineStats(params.studentsAll, params.sheet, d, params.mediaCorte)
  );

  // Analisa cada estudante para a relação nominal do Conselho
  const analyzedStudents = activeStudents
    .map(stu => {
      const roll = rollMap.get(stu.id) || 0;
      const summary = computeStudentBimesterSummary(stu, params.sheet, params.disciplines, params.mediaCorte);
      const council = params.sheet?.conselhoNotas?.[stu.id];
      const aoe = params.aoeByStudentId.get(stu.id);
      const hasDua = Boolean(
        stu.duaEnabled ||
          (Array.isArray(stu.duaTags) && stu.duaTags.length > 0) ||
          (stu.duaNeeds && stu.duaNeeds.trim())
      );
      const hasFreqAlert = Boolean(
        aoe?.alertaFrequencia ||
          (summary.pctFaltas !== null && summary.pctFaltas > 25) ||
          (typeof stu.attendanceRate === 'number' && stu.attendanceRate < 75)
      );
      const hasThreeOrMoreRed = summary.vermelhasCount >= 3;
      const hasAdjustments = summary.ajustesConselho.length > 0;
      const hasReferralsOrObs = Boolean(
        (council?.encaminhamentos && council.encaminhamentos.length > 0) ||
          (council?.observacao && council.observacao.trim()) ||
          (council?.metasProximoBimestre && council.metasProximoBimestre.trim())
      );
      const isAnalyzed =
        hasAdjustments || hasReferralsOrObs || hasThreeOrMoreRed || hasFreqAlert || hasDua;

      return {
        student: stu,
        roll,
        summary,
        council,
        aoe,
        hasDua,
        hasFreqAlert,
        hasThreeOrMoreRed,
        hasAdjustments,
        isAnalyzed,
      };
    })
    .filter(item => item.isAnalyzed);

  const totalAdjustmentsCount = activeStudents.reduce(
    (acc, stu) => acc + computeStudentBimesterSummary(stu, params.sheet, params.disciplines, params.mediaCorte).ajustesConselho.length,
    0
  );

  let y = 12;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageH - 16) {
      docPdf.addPage();
      y = 14;
    }
  };

  // =========================================================================
  // 1. CABEÇALHO OFICIAL DA UNIDADE ESCOLAR
  // =========================================================================
  docPdf.setFillColor(15, 23, 42);
  docPdf.rect(marginX, y, usableW, 24, 'F');
  docPdf.setTextColor(255, 255, 255);
  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(12);
  docPdf.text('ATA DO CONSELHO DE CLASSE E SÉRIE', marginX + 4, y + 8);
  docPdf.setFont('helvetica', 'normal');
  docPdf.setFontSize(8.5);
  docPdf.text(params.schoolName.toUpperCase(), marginX + 4, y + 14);
  docPdf.setFontSize(7.8);
  docPdf.setTextColor(203, 213, 225);
  docPdf.text(
    `Ano Letivo: ${params.anoLetivo}  ·  ${BIMESTER_LABELS[params.bimestre]}  ·  Turma: ${params.cls.name}${params.cls.grade ? ` (${params.cls.grade})` : ''}`,
    marginX + 4,
    y + 19.8
  );
  docPdf.setTextColor(255, 255, 255);
  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(8);
  docPdf.text(`Data: ${formatBrDate(params.metadata.meetingDate)}`, marginX + usableW - 4, y + 8, { align: 'right' });
  docPdf.setFont('helvetica', 'normal');
  docPdf.setFontSize(7.5);
  docPdf.text(`Média de Corte: ${formatNumberBr(params.mediaCorte, 1)}`, marginX + usableW - 4, y + 14, { align: 'right' });
  docPdf.text(
    params.sheet?.fechado ? 'Síntese: Fechada (Conselho)' : 'Síntese: Em Andamento',
    marginX + usableW - 4,
    y + 19.8,
    { align: 'right' }
  );

  y += 28;

  // Cartões de indicadores rápidos da turma
  const kpiCards = [
    { label: 'Estudantes Ativos', val: `${activeStudents.length} (Tr: ${transferredStudents.length})` },
    { label: 'Analisados no Conselho', val: String(analyzedStudents.length) },
    { label: 'Ajustes de Nota (Conselho)', val: String(totalAdjustmentsCount) },
    {
      label: 'Alertas Críticos / Freq.',
      val: `${analyzedStudents.filter(i => i.hasThreeOrMoreRed).length} crit. · ${analyzedStudents.filter(i => i.hasFreqAlert).length} freq.`,
    },
  ];
  const cardW = (usableW - 6) / 4;
  kpiCards.forEach((kpi, idx) => {
    const cx = marginX + idx * (cardW + 2);
    docPdf.setFillColor(248, 250, 252);
    docPdf.setDrawColor(203, 213, 225);
    docPdf.rect(cx, y, cardW, 12.5, 'FD');
    docPdf.setFont('helvetica', 'normal');
    docPdf.setFontSize(6.5);
    docPdf.setTextColor(100, 116, 139);
    docPdf.text(kpi.label, cx + 2.5, y + 4.3);
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(8.5);
    docPdf.setTextColor(15, 23, 42);
    docPdf.text(kpi.val, cx + 2.5, y + 9.8);
  });
  y += 16.5;

  // Texto de abertura formal da Ata
  docPdf.setFont('helvetica', 'normal');
  docPdf.setFontSize(8);
  docPdf.setTextColor(30, 41, 59);
  const openingText =
    `Aos ${formatBrDate(params.metadata.meetingDate)}, reuniu-se o colegiado do Conselho de Classe e Série da unidade escolar ${params.schoolName}, ` +
    `referente ao ${BIMESTER_LABELS[params.bimestre]} do Ano Letivo de ${params.anoLetivo}, para análise do aproveitamento pedagógico, frequência e encaminhamentos da turma ${params.cls.name}${params.cls.grade ? ` (${params.cls.grade})` : ''}, considerando a média de corte ${formatNumberBr(params.mediaCorte, 1)}.` +
    (params.metadata.generalNotes?.trim() ? ` ${params.metadata.generalNotes.trim()}` : '');
  const openingLines = docPdf.splitTextToSize(openingText, usableW);
  docPdf.text(openingLines, marginX, y);
  y += openingLines.length * 3.9 + 4;

  // =========================================================================
  // 2. QUADRO RESUMO DE DESEMPENHO POR COMPONENTE CURRICULAR
  // =========================================================================
  ensureSpace(22);
  docPdf.setFillColor(241, 245, 249);
  docPdf.setDrawColor(203, 213, 225);
  docPdf.rect(marginX, y, usableW, 6.5, 'FD');
  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(8.5);
  docPdf.setTextColor(15, 23, 42);
  docPdf.text('1. QUADRO RESUMO DE DESEMPENHO POR COMPONENTE CURRICULAR', marginX + 2.5, y + 4.5);
  y += 7.5;

  const dCols = [52, 36, 14, 16, 28, 28, 12]; // total = 186
  const dHeaders = ['Componente Curricular', 'Docente', 'Aulas', 'Média', 'Acima Média (%)', 'Abaixo Média (%)', 'Ajustes'];

  const drawDiscTableHeader = () => {
    docPdf.setFillColor(30, 41, 59);
    docPdf.rect(marginX, y, usableW, 6, 'F');
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(7);
    docPdf.setTextColor(255, 255, 255);
    let dx = marginX;
    dHeaders.forEach((h, i) => {
      docPdf.text(h, i <= 1 ? dx + 1.5 : dx + dCols[i] / 2, y + 4, { align: i <= 1 ? 'left' : 'center' });
      dx += dCols[i];
    });
    y += 6;
  };

  drawDiscTableHeader();

  statsList.forEach((st, idx) => {
    if (y + 5.5 > pageH - 16) {
      docPdf.addPage();
      y = 14;
      drawDiscTableHeader();
    }
    if (idx % 2 === 1) {
      docPdf.setFillColor(248, 250, 252);
      docPdf.rect(marginX, y, usableW, 5.4, 'F');
    }
    docPdf.setDrawColor(226, 232, 240);
    docPdf.rect(marginX, y, usableW, 5.4, 'S');

    let dx = marginX;
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(7);
    docPdf.setTextColor(15, 23, 42);
    docPdf.text(st.nome.slice(0, 30), dx + 1.5, y + 3.7);
    dx += dCols[0];

    docPdf.setFont('helvetica', 'normal');
    docPdf.setTextColor(71, 85, 105);
    docPdf.text((st.professorNome || '—').slice(0, 21), dx + 1.5, y + 3.7);
    dx += dCols[1];

    docPdf.setTextColor(30, 41, 59);
    docPdf.text(st.aulasDadas ? String(st.aulasDadas) : '—', dx + dCols[2] / 2, y + 3.7, { align: 'center' });
    dx += dCols[2];

    const avgRed = st.mediaTurma !== null && st.mediaTurma < params.mediaCorte;
    docPdf.setFont('helvetica', 'bold');
    docPdf.setTextColor(avgRed ? 185 : 15, avgRed ? 28 : 23, avgRed ? 28 : 42);
    docPdf.text(formatNumberBr(st.mediaTurma, 2), dx + dCols[3] / 2, y + 3.7, { align: 'center' });
    dx += dCols[3];

    docPdf.setFont('helvetica', 'normal');
    docPdf.setTextColor(21, 128, 61);
    const acimaStr =
      st.numericos > 0 && st.pctAprovacao !== null
        ? `${st.acimaMedia}/${st.numericos} (${st.pctAprovacao.toFixed(1).replace('.', ',')}%)`
        : '—';
    docPdf.text(acimaStr, dx + dCols[4] / 2, y + 3.7, { align: 'center' });
    dx += dCols[4];

    docPdf.setTextColor(st.abaixoMedia > 0 ? 185 : 100, st.abaixoMedia > 0 ? 28 : 116, st.abaixoMedia > 0 ? 28 : 139);
    const abaixoStr =
      st.numericos > 0 && st.pctAbaixoMedia !== null
        ? `${st.abaixoMedia}/${st.numericos} (${st.pctAbaixoMedia.toFixed(1).replace('.', ',')}%)`
        : '—';
    docPdf.text(abaixoStr, dx + dCols[5] / 2, y + 3.7, { align: 'center' });
    dx += dCols[5];

    docPdf.setFont('helvetica', st.ajustesConselhoCount > 0 ? 'bold' : 'normal');
    docPdf.setTextColor(st.ajustesConselhoCount > 0 ? 67 : 100, st.ajustesConselhoCount > 0 ? 56 : 116, st.ajustesConselhoCount > 0 ? 202 : 139);
    docPdf.text(st.ajustesConselhoCount > 0 ? String(st.ajustesConselhoCount) : '0', dx + dCols[6] / 2, y + 3.7, { align: 'center' });

    y += 5.4;
  });

  y += 6;

  // =========================================================================
  // 3. RELAÇÃO NOMINAL DOS ESTUDANTES ANALISADOS NO CONSELHO
  // =========================================================================
  ensureSpace(18);
  docPdf.setFillColor(241, 245, 249);
  docPdf.setDrawColor(203, 213, 225);
  docPdf.rect(marginX, y, usableW, 6.5, 'FD');
  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(8.5);
  docPdf.setTextColor(15, 23, 42);
  docPdf.text(
    `2. RELAÇÃO NOMINAL DOS ESTUDANTES ANALISADOS NO CONSELHO (${analyzedStudents.length})`,
    marginX + 2.5,
    y + 4.5
  );
  y += 8.5;

  if (analyzedStudents.length === 0) {
    docPdf.setFont('helvetica', 'italic');
    docPdf.setFontSize(8);
    docPdf.setTextColor(100, 116, 139);
    docPdf.text(
      'Nenhum estudante apresentou pendência crítica, alerta de frequência (>25%), ajuste de nota ou encaminhamento específico neste bimestre.',
      marginX,
      y + 3
    );
    y += 9;
  } else {
    for (const item of analyzedStudents) {
      const tutorLabel = item.student.tutor?.trim() || 'Não atribuído';
      const tags: string[] = [];
      if (item.hasAdjustments) tags.push(`${item.summary.ajustesConselho.length} Ajuste(s) Conselho`);
      if (item.hasThreeOrMoreRed) tags.push(`${item.summary.vermelhasCount} Abaixo Média`);
      if (item.hasFreqAlert) {
        tags.push(
          item.aoe?.alertaFrequencia
            ? `Freq. AOE ${item.aoe.pctFaltasLiquidas.toFixed(1).replace('.', ',')}% faltas`
            : 'Alerta Frequência >25%'
        );
      }
      if (item.hasDua) tags.push('DUA / Inclusão');

      const adjustmentsText =
        item.summary.ajustesConselho.length > 0
          ? item.summary.ajustesConselho
              .map(a => `${a.nome}: ${a.combinedLabel}${a.justificativa ? ` (${a.justificativa})` : ''}`)
              .join(' | ')
          : '';

      const belowText =
        item.summary.vermelhasDisciplinas.length > 0
          ? item.summary.vermelhasDisciplinas
              .map(d => `${abbreviateDisciplineName(d.nome)} (${formatNumberBr(d.nota, 1)})`)
              .join(', ')
          : '';

      const referralsText =
        item.council?.encaminhamentos && item.council.encaminhamentos.length > 0
          ? item.council.encaminhamentos.join(' · ')
          : 'Acompanhamento pedagógico regular em sala';

      const obsText = item.council?.observacao?.trim() || '';

      const metasText =
        item.council?.metasProximoBimestre?.trim() ||
        (item.hasThreeOrMoreRed || item.hasFreqAlert
          ? 'Ampliar frequência regular, cumprir plano de nivelamento/recuperação contínua e atingir média ≥ corte nos componentes críticos.'
          : 'Manter acompanhamento de tutoria e consolidar habilidades prioritárias do próximo bimestre.');

      const contentBlocks: Array<{ label: string; text: string; color: [number, number, number] }> = [];
      if (adjustmentsText) {
        contentBlocks.push({ label: 'Notas Ajustadas (Conselho): ', text: adjustmentsText, color: [67, 56, 202] });
      }
      if (belowText) {
        contentBlocks.push({ label: `Abaixo de ${formatNumberBr(params.mediaCorte, 1)}: `, text: belowText, color: [185, 28, 28] });
      }
      contentBlocks.push({ label: 'Encaminhamentos Definidos: ', text: referralsText, color: [15, 23, 42] });
      if (obsText) {
        contentBlocks.push({ label: 'Parecer do Conselho: ', text: obsText, color: [51, 65, 85] });
      }
      contentBlocks.push({ label: 'Metas Próximo Bimestre: ', text: metasText, color: [15, 118, 110] });

      // Calcula altura dinâmica do cartão do estudante
      docPdf.setFontSize(7.2);
      let blockHeight = 9.5;
      const wrappedBlocks = contentBlocks.map(b => {
        const lines = docPdf.splitTextToSize(`${b.label}${b.text}`, usableW - 6);
        blockHeight += lines.length * 3.5 + 0.8;
        return { ...b, lines };
      });
      blockHeight += 2;

      ensureSpace(blockHeight + 2);

      // Moldura do cartão
      docPdf.setFillColor(255, 255, 255);
      docPdf.setDrawColor(203, 213, 225);
      docPdf.rect(marginX, y, usableW, blockHeight, 'FD');

      // Faixa superior do estudante
      docPdf.setFillColor(248, 250, 252);
      docPdf.rect(marginX, y, usableW, 7.2, 'F');
      docPdf.setDrawColor(226, 232, 240);
      docPdf.line(marginX, y + 7.2, marginX + usableW, y + 7.2);

      docPdf.setFont('helvetica', 'bold');
      docPdf.setFontSize(8);
      docPdf.setTextColor(15, 23, 42);
      docPdf.text(
        `#${String(item.roll).padStart(2, '0')}  ${item.student.name}`,
        marginX + 2.5,
        y + 4.8
      );

      docPdf.setFont('helvetica', 'normal');
      docPdf.setFontSize(6.8);
      docPdf.setTextColor(71, 85, 105);
      const rightMeta = `RA: ${item.student.ra || '—'} · Tutor PEI: ${tutorLabel} · Média: ${formatNumberBr(item.summary.mediaGeral, 2)}${
        item.aoe ? ` · Faltas Líq. AOE: ${item.aoe.faltasLiquidas}` : ''
      }`;
      docPdf.text(rightMeta.slice(0, 82), marginX + usableW - 2.5, y + 4.8, { align: 'right' });

      let cy = y + 10.6;
      if (tags.length > 0) {
        docPdf.setFont('helvetica', 'bold');
        docPdf.setFontSize(6.6);
        docPdf.setTextColor(124, 45, 18);
        docPdf.text(`Indicadores: ${tags.join('  |  ')}`, marginX + 3, cy);
        cy += 3.6;
      }

      for (const wb of wrappedBlocks) {
        docPdf.setFont('helvetica', 'normal');
        docPdf.setFontSize(7.2);
        docPdf.setTextColor(...wb.color);
        docPdf.text(wb.lines, marginX + 3, cy);
        cy += wb.lines.length * 3.5 + 0.8;
      }

      y += blockHeight + 2.2;
    }
  }

  // =========================================================================
  // 4. LISTA DE PRESENÇA E CAMPOS FORMAIS DE ASSINATURA
  // =========================================================================
  y += 3;
  ensureSpace(58);
  docPdf.setFillColor(241, 245, 249);
  docPdf.setDrawColor(203, 213, 225);
  docPdf.rect(marginX, y, usableW, 6.5, 'FD');
  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(8.5);
  docPdf.setTextColor(15, 23, 42);
  docPdf.text('3. LISTA DE PRESENÇA E ASSINATURAS DO COLEGIADO', marginX + 2.5, y + 4.5);
  y += 9;

  // 4.1 Equipe Gestora (Direção, Vice-Direção, PAAC / Coordenação)
  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(7.5);
  docPdf.setTextColor(51, 65, 85);
  docPdf.text('Equipe Gestora e Coordenação Pedagógica:', marginX, y);
  y += 4;

  const gestaoSlots = [
    { role: 'Direção Escolar', name: params.metadata.directorName?.trim() || '' },
    { role: 'Vice-Direção', name: params.metadata.viceDirectorName?.trim() || '' },
    { role: 'PAAC / Coordenação Pedagógica', name: params.metadata.paacName?.trim() || '' },
  ];
  const gColW = (usableW - 8) / 3;
  ensureSpace(22);
  gestaoSlots.forEach((slot, idx) => {
    const sx = marginX + idx * (gColW + 4);
    docPdf.setDrawColor(148, 163, 184);
    docPdf.line(sx, y + 11, sx + gColW, y + 11);
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(7);
    docPdf.setTextColor(15, 23, 42);
    docPdf.text(slot.role, sx + gColW / 2, y + 15, { align: 'center' });
    if (slot.name) {
      docPdf.setFont('helvetica', 'normal');
      docPdf.setFontSize(6.8);
      docPdf.setTextColor(71, 85, 105);
      docPdf.text(slot.name.slice(0, 32), sx + gColW / 2, y + 18.5, { align: 'center' });
    }
  });
  y += 23;

  // 4.2 Professores Tutores PEI da turma
  const uniqueTutors = Array.from(
    new Set(
      activeStudents
        .map(s => (s.tutor || '').trim())
        .filter(t => t && t.toLowerCase() !== 'não informado' && t.toLowerCase() !== 'sem tutor')
    )
  ).sort((a, b) => a.localeCompare(b, 'pt-BR'));

  ensureSpace(20);
  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(7.5);
  docPdf.setTextColor(51, 65, 85);
  docPdf.text(`Professores Tutores PEI (${uniqueTutors.length}):`, marginX, y);
  y += 4;

  const drawSignatureTable = (rowsData: Array<{ col1: string; col2: string }>, h1: string, h2: string) => {
    const col1W = 68;
    const col2W = 54;
    const col3W = usableW - col1W - col2W;

    const drawSubHead = () => {
      docPdf.setFillColor(241, 245, 249);
      docPdf.setDrawColor(203, 213, 225);
      docPdf.rect(marginX, y, usableW, 5.5, 'FD');
      docPdf.setFont('helvetica', 'bold');
      docPdf.setFontSize(7);
      docPdf.setTextColor(30, 41, 59);
      docPdf.text(h1, marginX + 2, y + 3.8);
      docPdf.text(h2, marginX + col1W + 2, y + 3.8);
      docPdf.text('Assinatura', marginX + col1W + col2W + 2, y + 3.8);
      y += 5.5;
    };

    ensureSpace(14);
    drawSubHead();

    for (const r of rowsData) {
      if (y + 7 > pageH - 15) {
        docPdf.addPage();
        y = 14;
        drawSubHead();
      }
      docPdf.setDrawColor(203, 213, 225);
      docPdf.rect(marginX, y, col1W, 7, 'S');
      docPdf.rect(marginX + col1W, y, col2W, 7, 'S');
      docPdf.rect(marginX + col1W + col2W, y, col3W, 7, 'S');

      docPdf.setFont('helvetica', 'normal');
      docPdf.setFontSize(7.2);
      docPdf.setTextColor(15, 23, 42);
      docPdf.text(r.col1.slice(0, 36), marginX + 2, y + 4.7);
      docPdf.setTextColor(71, 85, 105);
      docPdf.text(r.col2.slice(0, 30), marginX + col1W + 2, y + 4.7);
      y += 7;
    }
    y += 5;
  };

  if (uniqueTutors.length > 0) {
    const tutorRows = uniqueTutors.map(tName => {
      const count = activeStudents.filter(s => (s.tutor || '').trim() === tName).length;
      return { col1: tName, col2: `Tutor(a) PEI (${count} estudante${count > 1 ? 's' : ''})` };
    });
    drawSignatureTable(tutorRows, 'Professor(a) Tutor(a) PEI', 'Vínculo na Turma');
  } else {
    drawSignatureTable(
      [
        { col1: '', col2: 'Professor(a) Tutor(a) PEI' },
        { col1: '', col2: 'Professor(a) Tutor(a) PEI' },
      ],
      'Professor(a) Tutor(a) PEI',
      'Vínculo na Turma'
    );
  }

  // 4.3 Docentes da Turma (agrupados por nome do professor com seus componentes)
  const teacherDiscsMap = new Map<string, string[]>();
  for (const d of params.disciplines) {
    const prof = (d.professorNome || '').trim() || `Docente — ${d.nome}`;
    const list = teacherDiscsMap.get(prof) || [];
    list.push(abbreviateDisciplineName(d.nome));
    teacherDiscsMap.set(prof, list);
  }
  const teacherRows = Array.from(teacherDiscsMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'))
    .map(([prof, discsList]) => ({
      col1: prof.startsWith('Docente — ') ? '' : prof,
      col2: discsList.join(', '),
    }));

  ensureSpace(20);
  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(7.5);
  docPdf.setTextColor(51, 65, 85);
  docPdf.text(`Docentes da Turma (${teacherRows.length}):`, marginX, y);
  y += 4;
  drawSignatureTable(
    teacherRows.length > 0 ? teacherRows : [{ col1: '', col2: 'Docente da Turma' }],
    'Nome do(a) Docente',
    'Componente(s) Curricular(es)'
  );

  // Rodapé com numeração em todas as páginas
  const totalPages = docPdf.getNumberOfPages();
  const emittedAt = new Date().toLocaleString('pt-BR');
  for (let p = 1; p <= totalPages; p++) {
    docPdf.setPage(p);
    docPdf.setDrawColor(226, 232, 240);
    docPdf.line(marginX, pageH - 11, marginX + usableW, pageH - 11);
    docPdf.setFont('helvetica', 'normal');
    docPdf.setFontSize(6.5);
    docPdf.setTextColor(100, 116, 139);
    docPdf.text(
      `Documento Oficial · ${params.schoolName} · Emitido em ${emittedAt} por ${params.metadata.generatedBy}`,
      marginX,
      pageH - 7
    );
    docPdf.text(`Página ${p} de ${totalPages}`, marginX + usableW, pageH - 7, { align: 'right' });
  }

  const safeClass = params.cls.name.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_-]/g, '');
  const pdfFile = `Ata_Conselho_${params.bimestre}_${params.anoLetivo}_${safeClass}.pdf`;

  void registrarAuditoria(
    'EXPORTOU_ATA_CONSELHO_PDF',
    'sintese_bimestral',
    params.cls.id,
    `Geração da Ata Oficial do Conselho de Classe e Série (${params.bimestre}/${params.anoLetivo}) da turma ${params.cls.name} — ${analyzedStudents.length} estudante(s) analisado(s), ${totalAdjustmentsCount} ajuste(s) de nota (${pdfFile}).`
  );
  docPdf.save(pdfFile);
}
