import { jsPDF } from 'jspdf';
import * as XLSX from 'xlsx';
import type {
  AttendanceRecord,
  BimesterId,
  BimesterSynthesisSheet,
  GateRecord,
  InterventionCase,
  ParentAlert,
  PlanningDocument,
  School,
  SchoolCalendarConfig,
  SchoolClass,
  Student,
  UserSession,
} from '../types';
import type { OcorrenciaRecord, TratativaFamilia } from '../data/ocorrenciasDefaults';
import { normalizeDateStr } from '../lib/firestoreService';
import { matchesAcademicYear } from '../lib/academicYearState';

export type ExecutivePeriodScope = 'anual' | BimesterId;

export interface ExecutivePlanningRow {
  tipo: 'plano_ensino' | 'plano_aula_quinzenal';
  label: string;
  total: number;
  rascunho: number;
  enviados: number;
  validados: number;
  ajustes: number;
  taxaEntrega: number;
  taxaValidacao: number;
}

export interface ExecutiveCouncilClassRow {
  classId: string;
  className: string;
  gradeSeries: string;
  bimestresAvaliados: number;
  estudantesAvaliados: number;
  mediaGeral: number | null;
  taxaSatisfatoria: number;
  alunosComDefasagem: number;
  ajustesConselho: number;
  statusFechamento: string;
}

export interface ExecutiveReportMetrics {
  schoolName: string;
  schoolCie: string;
  schoolCity: string;
  schoolDirector: string;
  academicYear: number;
  periodScope: ExecutivePeriodScope;
  periodLabel: string;
  startDate: string;
  endDate: string;
  generatedAt: string;
  // Bloco 1: Frequência & Busca Ativa
  frequencia: {
    totalAtivos: number;
    totalTransferidos: number;
    taxaMediaFrequencia: number;
    totalFaltasComputadas: number;
    totalAtestados: number;
    totalJustificadas: number;
    alunosCriticos: number;
    totalAlertas: number;
    alertasRespondidos: number;
    casosBuscaAtivaTotal: number;
    contatosRealizados: number;
    reintegrados: number;
    encaminhamentosConselhoTutelar: number;
    etapasResumo: Array<{ label: string; count: number }>;
    frequenciaPorTurma: Array<{
      classId: string;
      className: string;
      totalAlunos: number;
      frequencia: number;
      faltas: number;
      criticos: number;
    }>;
  };
  // Bloco 2: Convivência Escolar
  convivencia: {
    totalOcorrencias: number;
    ocorrenciasPendentes: number;
    ocorrenciasConcluidas: number;
    mediacoesFamiliaresConcluidas: number;
    porCategoria: Array<{ categoria: string; count: number; pct: number }>;
    porTurma: Array<{ turma: string; count: number; pct: number }>;
  };
  // Bloco 3: Planejamento Pedagógico
  planejamento: {
    totalDocumentos: number;
    totalEntreguesOuValidados: number;
    totalValidados: number;
    taxaEntregaGeral: number;
    taxaValidacaoGeral: number;
    porTipo: ExecutivePlanningRow[];
  };
  // Bloco 4: Conselho de Classe
  conselho: {
    totalSheets: number;
    sheetsFechadas: number;
    mediaGeralEscola: number | null;
    taxaSatisfatoriaGeral: number;
    totalAjustesConselho: number;
    porTurma: ExecutiveCouncilClassRow[];
  };
}

export function parseAnyDateIso(raw?: string): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  const head = trimmed.split(/[T,\s]/)[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(head)) return head;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(head)) {
    const [d, m, y] = head.split('/');
    return `${y}-${m}-${d}`;
  }
  const br = trimmed.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  const iso = trimmed.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  return '';
}

export function formatIsoBr(iso?: string): string {
  const clean = parseAnyDateIso(iso);
  if (!clean) return '-';
  const [y, m, d] = clean.split('-');
  return `${d}/${m}/${y}`;
}

export function formatDateTimeBr(raw?: string): string {
  if (!raw) return '-';
  const dt = new Date(raw);
  if (!Number.isNaN(dt.getTime())) {
    return dt.toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return formatIsoBr(raw);
}

function sanitizeSlug(raw: string): string {
  return String(raw || 'relatorio')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .slice(0, 60);
}

function normalizeNameKey(raw?: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveExecutiveDateWindow(
  scope: ExecutivePeriodScope,
  academicYear: number,
  calendar?: SchoolCalendarConfig | null
): { startDate: string; endDate: string; label: string } {
  const bimesters = calendar?.bimesters || [];
  if (scope === 'anual') {
    const firstStart = bimesters[0]?.startDate;
    const lastEnd = bimesters[bimesters.length - 1]?.endDate;
    const useCal = calendar?.year === academicYear && firstStart && lastEnd;
    return {
      startDate: useCal ? firstStart : `${academicYear}-01-01`,
      endDate: useCal ? lastEnd : `${academicYear}-12-31`,
      label: `Consolidado Anual — Ano Letivo ${academicYear}`,
    };
  }

  const mapNum: Record<BimesterId, { idx: number; title: string; fallbackStart: string; fallbackEnd: string }> = {
    '1B': { idx: 0, title: '1º Bimestre', fallbackStart: `${academicYear}-02-01`, fallbackEnd: `${academicYear}-04-30` },
    '2B': { idx: 1, title: '2º Bimestre', fallbackStart: `${academicYear}-05-01`, fallbackEnd: `${academicYear}-07-15` },
    '3B': { idx: 2, title: '3º Bimestre', fallbackStart: `${academicYear}-07-16`, fallbackEnd: `${academicYear}-10-05` },
    '4B': { idx: 3, title: '4º Bimestre', fallbackStart: `${academicYear}-10-06`, fallbackEnd: `${academicYear}-12-20` },
  };
  const info = mapNum[scope];
  const matched =
    bimesters.find(b => b.id === scope || String(b.id) === String(info.idx + 1)) ||
    bimesters[info.idx];

  const useCal = calendar?.year === academicYear && matched?.startDate && matched?.endDate;
  return {
    startDate: useCal ? matched!.startDate : info.fallbackStart,
    endDate: useCal ? matched!.endDate : info.fallbackEnd,
    label: `${info.title} — Ano Letivo ${academicYear}`,
  };
}

function isInWindow(iso: string, start: string, end: string): boolean {
  if (!iso) return false;
  return iso >= start && iso <= end;
}

function parseEffectiveNumericGrade(
  sheet: BimesterSynthesisSheet,
  studentId: string,
  discKey: string
): { value: number | null; wasAdjusted: boolean } {
  const councilAdj = sheet.conselhoNotas?.[studentId]?.ajustesNotas?.[discKey];
  if (councilAdj) {
    if (typeof councilAdj.notaAjustadaNumerica === 'number' && Number.isFinite(councilAdj.notaAjustadaNumerica)) {
      return { value: councilAdj.notaAjustadaNumerica, wasAdjusted: true };
    }
    const parsed = Number(String(councilAdj.notaAjustada || '').replace(',', '.'));
    if (Number.isFinite(parsed) && String(councilAdj.notaAjustada || '').trim() !== '') {
      return { value: parsed, wasAdjusted: true };
    }
  }
  const cell = sheet.notas?.[studentId]?.[discKey];
  if (!cell) return { value: null, wasAdjusted: false };
  if (typeof cell.notaNumerica === 'number' && Number.isFinite(cell.notaNumerica)) {
    return { value: cell.notaNumerica, wasAdjusted: false };
  }
  const parsed = Number(String(cell.valor || '').replace(',', '.'));
  if (Number.isFinite(parsed) && String(cell.valor || '').trim() !== '') {
    return { value: parsed, wasAdjusted: false };
  }
  return { value: null, wasAdjusted: false };
}

const INTERVENTION_STAGE_LABELS: Record<string, string> = {
  alerta_inicial: 'Alerta Inicial',
  contato_telefonico_whatsapp: 'Contato Telefônico / WhatsApp',
  reuniao_pais: 'Reunião com Responsáveis',
  encaminhado_cras_conselho: 'Encaminhado ao Conselho Tutelar / CRAS',
  reintegrado: 'Estudante Reintegrado',
  encerrado: 'Caso Encerrado',
};

export function buildExecutiveSchoolReportData(params: {
  school?: School | null;
  academicYear: number;
  periodScope: ExecutivePeriodScope;
  calendar?: SchoolCalendarConfig | null;
  classes: SchoolClass[];
  students: Student[];
  attendanceRecords: AttendanceRecord[];
  alerts: ParentAlert[];
  interventions: InterventionCase[];
  ocorrencias: OcorrenciaRecord[];
  tratativasFamilia: TratativaFamilia[];
  planningDocs: PlanningDocument[];
  synthesisSheets: BimesterSynthesisSheet[];
}): ExecutiveReportMetrics {
  const {
    school,
    academicYear,
    periodScope,
    calendar,
    classes,
    students,
    attendanceRecords,
    alerts,
    interventions,
    ocorrencias,
    tratativasFamilia,
    planningDocs,
    synthesisSheets,
  } = params;

  const win = resolveExecutiveDateWindow(periodScope, academicYear, calendar);
  const activeStudents = students.filter(s => s.status !== 'transferido');
  const transferredStudents = students.filter(s => s.status === 'transferido');

  const isMedicalRecord = (r: AttendanceRecord): boolean => {
    const st = String(r.status || '');
    return st === 'atestado_medico' || st === 'atestado' || Boolean(r.medicalCertificate);
  };
  const isJustifiedRecord = (r: AttendanceRecord): boolean => {
    const st = String(r.status || '');
    return st === 'falta_justificada' || st === 'justificada';
  };
  const isCountedAbsenceRecord = (r: AttendanceRecord): boolean => {
    const st = String(r.status || '');
    if (isMedicalRecord(r) || r.isCountedAsAbsence === false) return false;
    return st === 'falta_injustificada' || st === 'falta' || isJustifiedRecord(r);
  };

  // 1. Frequência & Busca Ativa
  const attendanceInWin = attendanceRecords.filter(r =>
    isInWindow(normalizeDateStr(r.date), win.startDate, win.endDate)
  );
  const totalFaltasComputadas = attendanceInWin.filter(isCountedAbsenceRecord).length;
  const totalAtestados = attendanceInWin.filter(isMedicalRecord).length;
  const totalJustificadas = attendanceInWin.filter(isJustifiedRecord).length;

  const presentRecords = attendanceInWin.filter(
    r => r.status === 'presente' || r.status === 'atraso' || isMedicalRecord(r) || r.isCountedAsAbsence === false
  ).length;
  const countedAttendanceDenominator = attendanceInWin.length;

  let taxaMediaFrequencia = 100;
  if (countedAttendanceDenominator > 0) {
    taxaMediaFrequencia = Number(((presentRecords / countedAttendanceDenominator) * 100).toFixed(1));
  } else if (activeStudents.length > 0) {
    const sumRates = activeStudents.reduce(
      (acc, s) => acc + (typeof s.attendanceRate === 'number' ? s.attendanceRate : 100),
      0
    );
    taxaMediaFrequencia = Number((sumRates / activeStudents.length).toFixed(1));
  }

  const alunosCriticos = activeStudents.filter(
    s => (typeof s.attendanceRate === 'number' ? s.attendanceRate : 100) < 75 || s.riskLevel === 'critico'
  ).length;

  const alertsInWin = alerts.filter(a => {
    const iso = parseAnyDateIso(a.sentAt);
    return iso ? isInWindow(iso, win.startDate, win.endDate) : periodScope === 'anual';
  });
  const alertasRespondidos = alertsInWin.filter(a => a.status === 'respondido').length;

  const interventionsInWin = interventions.filter(c => {
    const iso = parseAnyDateIso(c.openedAt || c.lastUpdatedAt);
    if (!iso) return true;
    return periodScope === 'anual'
      ? iso.startsWith(String(academicYear)) || isInWindow(iso, win.startDate, win.endDate)
      : isInWindow(iso, win.startDate, win.endDate);
  });

  const effectiveInterventions = interventionsInWin.length > 0 || periodScope !== 'anual'
    ? interventionsInWin
    : interventions;

  const contatosRealizados =
    alertsInWin.length +
    effectiveInterventions.reduce((acc, c) => acc + (Array.isArray(c.actionLog) ? c.actionLog.length : 0), 0);

  const reintegrados = effectiveInterventions.filter(
    c => c.stage === 'reintegrado' || c.stage === 'encerrado'
  ).length;
  const encaminhamentosConselhoTutelar = effectiveInterventions.filter(
    c => c.stage === 'encaminhado_cras_conselho' || c.priority === 'urgente_conselho'
  ).length;

  const stageCounts = new Map<string, number>();
  effectiveInterventions.forEach(c => {
    const lbl = INTERVENTION_STAGE_LABELS[c.stage] || c.stage || 'Em Triagem';
    stageCounts.set(lbl, (stageCounts.get(lbl) || 0) + 1);
  });

  const frequenciaPorTurma = classes.map(cls => {
    const stuInClass = activeStudents.filter(s => s.classId === cls.id);
    const attInClass = attendanceInWin.filter(r => r.classId === cls.id);
    const faltasTurma = attInClass.filter(isCountedAbsenceRecord).length;
    const presTurma = attInClass.filter(
      r => r.status === 'presente' || r.status === 'atraso' || isMedicalRecord(r) || r.isCountedAsAbsence === false
    ).length;

    let freq = 100;
    if (attInClass.length > 0) {
      freq = Number(((presTurma / attInClass.length) * 100).toFixed(1));
    } else if (stuInClass.length > 0) {
      freq = Number(
        (
          stuInClass.reduce((a, s) => a + (typeof s.attendanceRate === 'number' ? s.attendanceRate : 100), 0) /
          stuInClass.length
        ).toFixed(1)
      );
    }
    const criticos = stuInClass.filter(
      s => (typeof s.attendanceRate === 'number' ? s.attendanceRate : 100) < 75 || s.riskLevel === 'critico'
    ).length;

    return {
      classId: cls.id,
      className: cls.name,
      totalAlunos: stuInClass.length || cls.totalStudents || 0,
      frequencia: freq,
      faltas: faltasTurma,
      criticos,
    };
  });

  // 2. Convivência Escolar (Ocorrências e Mediações)
  const ocorrInWin = (ocorrencias || []).filter(o => {
    const iso = parseAnyDateIso(o.data || o.dataPreenchimento || o.criadoEm);
    return iso ? isInWindow(iso, win.startDate, win.endDate) : false;
  });
  const tratativasInWin = (tratativasFamilia || []).filter(tf => {
    const iso = parseAnyDateIso(tf.data);
    return iso ? isInWindow(iso, win.startDate, win.endDate) : false;
  });

  const ocorrenciasConcluidas = ocorrInWin.filter(
    o =>
      String(o.status || '').toLowerCase().includes('conclu') ||
      String(o.status || '').toLowerCase().includes('mediad') ||
      Boolean(o.mediacao && String(o.mediacao).trim())
  ).length;
  const ocorrenciasPendentes = Math.max(0, ocorrInWin.length - ocorrenciasConcluidas);

  const catMap = new Map<string, number>();
  const turmaOcorrMap = new Map<string, number>();
  ocorrInWin.forEach(o => {
    const cat = String(o.ocorrencia || 'Não especificada').split(':')[0].trim() || 'Não especificada';
    catMap.set(cat, (catMap.get(cat) || 0) + 1);
    const turma = String(o.turma || 'Sem Turma').trim() || 'Sem Turma';
    turmaOcorrMap.set(turma, (turmaOcorrMap.get(turma) || 0) + 1);
  });

  const porCategoria = Array.from(catMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([categoria, count]) => ({
      categoria,
      count,
      pct: ocorrInWin.length > 0 ? Number(((count / ocorrInWin.length) * 100).toFixed(1)) : 0,
    }));

  const porTurmaOcorr = Array.from(turmaOcorrMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([turma, count]) => ({
      turma,
      count,
      pct: ocorrInWin.length > 0 ? Number(((count / ocorrInWin.length) * 100).toFixed(1)) : 0,
    }));

  // 3. Planejamento Pedagógico
  const docsFiltered = (planningDocs || []).filter(d => {
    if ((d.tipo as string) === 'guia_aprendizagem') return false;
    if (!matchesAcademicYear(d.anoLetivo, academicYear)) return false;
    if (periodScope !== 'anual' && d.bimestre !== periodScope) return false;
    return true;
  });

  const planningTypes: Array<{ tipo: ExecutivePlanningRow['tipo']; label: string }> = [
    { tipo: 'plano_ensino', label: 'Plano de Ensino Bimestral' },
    { tipo: 'plano_aula_quinzenal', label: 'Plano de Aula Quinzenal' },
  ];

  const porTipo: ExecutivePlanningRow[] = planningTypes.map(pt => {
    const subset = docsFiltered.filter(d => d.tipo === pt.tipo);
    const total = subset.length;
    const rascunho = subset.filter(d => d.status === 'rascunho').length;
    const enviados = subset.filter(d => d.status === 'enviado').length;
    const validados = subset.filter(d => d.status === 'validado').length;
    const ajustes = subset.filter(d => d.status === 'ajuste_solicitado').length;
    const entregues = enviados + validados + ajustes;
    return {
      tipo: pt.tipo,
      label: pt.label,
      total,
      rascunho,
      enviados,
      validados,
      ajustes,
      taxaEntrega: total > 0 ? Number(((entregues / total) * 100).toFixed(1)) : 0,
      taxaValidacao: total > 0 ? Number(((validados / total) * 100).toFixed(1)) : 0,
    };
  });

  const totalDocumentos = docsFiltered.length;
  const totalValidados = docsFiltered.filter(d => d.status === 'validado').length;
  const totalEntreguesOuValidados = docsFiltered.filter(d => d.status !== 'rascunho').length;

  // 4. Conselho de Classe (Síntese Bimestral)
  const sheetsFiltered = (synthesisSheets || []).filter(sh => {
    if (!matchesAcademicYear(sh.anoLetivo, academicYear)) return false;
    if (periodScope !== 'anual' && sh.bimestre !== periodScope) return false;
    return true;
  });

  const sheetsByClass = new Map<string, BimesterSynthesisSheet[]>();
  sheetsFiltered.forEach(sh => {
    const key = sh.classId || sh.className;
    const list = sheetsByClass.get(key) || [];
    list.push(sh);
    sheetsByClass.set(key, list);
  });

  let schoolGradeSum = 0;
  let schoolGradeCount = 0;
  let schoolSatisfactoryGrades = 0;
  let totalAjustesConselho = 0;

  const conselhoPorTurma: ExecutiveCouncilClassRow[] = Array.from(sheetsByClass.entries())
    .map(([classId, classSheets]) => {
      const first = classSheets[0];
      let gradeSum = 0;
      let gradeCount = 0;
      let satisfactoryCount = 0;
      let classAjustes = 0;
      const studentsEvaluatedSet = new Set<string>();
      const studentsWithDefasagemSet = new Set<string>();

      classSheets.forEach(sh => {
        const corte = typeof sh.mediaCorte === 'number' ? sh.mediaCorte : 5.0;
        const discKeys = (sh.disciplinas || []).map(d => d.key);
        const studentIds = new Set<string>([
          ...Object.keys(sh.notas || {}),
          ...Object.keys(sh.conselhoNotas || {}),
        ]);

        studentIds.forEach(stuId => {
          let hasAnyNumeric = false;
          let belowCutoff = false;

          discKeys.forEach(dk => {
            const { value, wasAdjusted } = parseEffectiveNumericGrade(sh, stuId, dk);
            if (wasAdjusted) classAjustes += 1;
            if (value !== null) {
              hasAnyNumeric = true;
              gradeSum += value;
              gradeCount += 1;
              if (value >= corte) {
                satisfactoryCount += 1;
              } else {
                belowCutoff = true;
              }
            }
          });

          if (hasAnyNumeric) studentsEvaluatedSet.add(stuId);
          if (belowCutoff) studentsWithDefasagemSet.add(stuId);
        });
      });

      schoolGradeSum += gradeSum;
      schoolGradeCount += gradeCount;
      schoolSatisfactoryGrades += satisfactoryCount;
      totalAjustesConselho += classAjustes;

      const closedCount = classSheets.filter(s => s.fechado).length;
      const statusFechamento =
        closedCount === classSheets.length
          ? 'Fechado'
          : closedCount > 0
          ? `Parcial (${closedCount}/${classSheets.length})`
          : 'Em andamento';

      return {
        classId,
        className: first.className || classId,
        gradeSeries: first.gradeSeries || classes.find(c => c.id === classId)?.grade || '-',
        bimestresAvaliados: classSheets.length,
        estudantesAvaliados: studentsEvaluatedSet.size,
        mediaGeral: gradeCount > 0 ? Number((gradeSum / gradeCount).toFixed(2)) : null,
        taxaSatisfatoria: gradeCount > 0 ? Number(((satisfactoryCount / gradeCount) * 100).toFixed(1)) : 0,
        alunosComDefasagem: studentsWithDefasagemSet.size,
        ajustesConselho: classAjustes,
        statusFechamento,
      };
    })
    .sort((a, b) => a.className.localeCompare(b.className, 'pt-BR'));

  return {
    schoolName: school?.name || 'Unidade Escolar',
    schoolCie: school?.codeCie || '-',
    schoolCity: school?.city || '-',
    schoolDirector: school?.directorName || '-',
    academicYear,
    periodScope,
    periodLabel: win.label,
    startDate: win.startDate,
    endDate: win.endDate,
    generatedAt: new Date().toLocaleString('pt-BR'),
    frequencia: {
      totalAtivos: activeStudents.length,
      totalTransferidos: transferredStudents.length,
      taxaMediaFrequencia,
      totalFaltasComputadas,
      totalAtestados,
      totalJustificadas,
      alunosCriticos,
      totalAlertas: alertsInWin.length,
      alertasRespondidos,
      casosBuscaAtivaTotal: effectiveInterventions.length,
      contatosRealizados,
      reintegrados,
      encaminhamentosConselhoTutelar,
      etapasResumo: Array.from(stageCounts.entries()).map(([label, count]) => ({ label, count })),
      frequenciaPorTurma,
    },
    convivencia: {
      totalOcorrencias: ocorrInWin.length,
      ocorrenciasPendentes,
      ocorrenciasConcluidas,
      mediacoesFamiliaresConcluidas: tratativasInWin.length,
      porCategoria,
      porTurma: porTurmaOcorr,
    },
    planejamento: {
      totalDocumentos,
      totalEntreguesOuValidados,
      totalValidados,
      taxaEntregaGeral:
        totalDocumentos > 0 ? Number(((totalEntreguesOuValidados / totalDocumentos) * 100).toFixed(1)) : 0,
      taxaValidacaoGeral:
        totalDocumentos > 0 ? Number(((totalValidados / totalDocumentos) * 100).toFixed(1)) : 0,
      porTipo,
    },
    conselho: {
      totalSheets: sheetsFiltered.length,
      sheetsFechadas: sheetsFiltered.filter(s => s.fechado).length,
      mediaGeralEscola: schoolGradeCount > 0 ? Number((schoolGradeSum / schoolGradeCount).toFixed(2)) : null,
      taxaSatisfatoriaGeral:
        schoolGradeCount > 0 ? Number(((schoolSatisfactoryGrades / schoolGradeCount) * 100).toFixed(1)) : 0,
      totalAjustesConselho,
      porTurma: conselhoPorTurma,
    },
  };
}

// ============================================================================
// UTILITÁRIOS DE DESENHO PDF (100% LOCAL COM jsPDF)
// ============================================================================

function drawPdfHeader(
  pdf: jsPDF,
  title: string,
  subtitle: string,
  schoolName: string,
  metaLine: string
): number {
  const pageW = pdf.internal.pageSize.getWidth();
  pdf.setFillColor(15, 23, 42); // slate-900
  pdf.rect(0, 0, pageW, 28, 'F');

  pdf.setTextColor(255, 255, 255);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(12);
  pdf.text(title, 14, 10.5);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.5);
  pdf.setTextColor(203, 213, 225);
  pdf.text(subtitle, 14, 16);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  pdf.setTextColor(248, 250, 252);
  pdf.text(schoolName, 14, 22.5);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.5);
  pdf.setTextColor(148, 163, 184);
  pdf.text(metaLine, pageW - 14, 22.5, { align: 'right' });

  pdf.setTextColor(15, 23, 42);
  return 34;
}

function drawPdfFooters(pdf: jsPDF, footerLeft: string): void {
  const totalPages = pdf.getNumberOfPages();
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  for (let i = 1; i <= totalPages; i++) {
    pdf.setPage(i);
    pdf.setDrawColor(226, 232, 240);
    pdf.line(14, pageH - 12, pageW - 14, pageH - 12);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(100, 116, 139);
    pdf.text(footerLeft, 14, pageH - 7.5);
    pdf.text(`Página ${i} de ${totalPages}`, pageW - 14, pageH - 7.5, { align: 'right' });
  }
}

function ensureSpace(pdf: jsPDF, currentY: number, neededHeight: number, topMargin = 18): number {
  const pageH = pdf.internal.pageSize.getHeight();
  if (currentY + neededHeight > pageH - 18) {
    pdf.addPage();
    return topMargin;
  }
  return currentY;
}

function drawSectionTitle(pdf: jsPDF, y: number, numberTag: string, title: string): number {
  const pageW = pdf.internal.pageSize.getWidth();
  const safeY = ensureSpace(pdf, y, 16);
  pdf.setFillColor(241, 245, 249);
  pdf.roundedRect(14, safeY, pageW - 28, 8, 1.5, 1.5, 'F');
  pdf.setFillColor(79, 70, 229);
  pdf.rect(14, safeY, 2.5, 8, 'F');
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(9.5);
  pdf.setTextColor(30, 41, 59);
  pdf.text(`${numberTag}  ${title}`, 19, safeY + 5.5);
  pdf.setTextColor(15, 23, 42);
  return safeY + 11.5;
}

function drawSimpleTable(
  pdf: jsPDF,
  startY: number,
  columns: Array<{ header: string; width: number; align?: 'left' | 'center' | 'right' }>,
  rows: string[][],
  emptyText = 'Nenhum registro encontrado no período selecionado.'
): number {
  const marginX = 14;
  const totalW = columns.reduce((s, c) => s + c.width, 0);
  let y = ensureSpace(pdf, startY, 18);

  const renderHeader = (atY: number) => {
    pdf.setFillColor(30, 41, 59);
    pdf.rect(marginX, atY, totalW, 7, 'F');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7.5);
    pdf.setTextColor(255, 255, 255);
    let x = marginX;
    columns.forEach(col => {
      const tx = col.align === 'right' ? x + col.width - 2 : col.align === 'center' ? x + col.width / 2 : x + 2;
      pdf.text(col.header, tx, atY + 4.8, { align: col.align || 'left' });
      x += col.width;
    });
    pdf.setTextColor(15, 23, 42);
    return atY + 7;
  };

  y = renderHeader(y);

  if (rows.length === 0) {
    pdf.setDrawColor(226, 232, 240);
    pdf.rect(marginX, y, totalW, 8);
    pdf.setFont('helvetica', 'italic');
    pdf.setFontSize(8);
    pdf.setTextColor(100, 116, 139);
    pdf.text(emptyText, marginX + 3, y + 5.2);
    pdf.setTextColor(15, 23, 42);
    return y + 11;
  }

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.5);

  rows.forEach((row, rIdx) => {
    const wrappedCells = columns.map((col, cIdx) => {
      const text = String(row[cIdx] ?? '-');
      return pdf.splitTextToSize(text, Math.max(8, col.width - 4));
    });
    const maxLines = Math.max(1, ...wrappedCells.map(lines => lines.length));
    const rowH = Math.max(6.2, maxLines * 3.6 + 2.4);

    if (y + rowH > pdf.internal.pageSize.getHeight() - 18) {
      pdf.addPage();
      y = renderHeader(18);
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.5);
    }

    if (rIdx % 2 === 1) {
      pdf.setFillColor(248, 250, 252);
      pdf.rect(marginX, y, totalW, rowH, 'F');
    }
    pdf.setDrawColor(226, 232, 240);
    pdf.line(marginX, y + rowH, marginX + totalW, y + rowH);

    let x = marginX;
    columns.forEach((col, cIdx) => {
      const lines = wrappedCells[cIdx];
      const tx = col.align === 'right' ? x + col.width - 2 : col.align === 'center' ? x + col.width / 2 : x + 2;
      lines.forEach((line: string, lIdx: number) => {
        pdf.text(line, tx, y + 4.2 + lIdx * 3.6, { align: col.align || 'left' });
      });
      x += col.width;
    });

    y += rowH;
  });

  return y + 4;
}

// ============================================================================
// 1. EXPORTAÇÃO DO RELATÓRIO EXECUTIVO CONSOLIDADO (PDF & EXCEL)
// ============================================================================

export function exportExecutiveReportPDF(metrics: ExecutiveReportMetrics, operatorName?: string): void {
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = pdf.internal.pageSize.getWidth();
  const contentW = pageW - 28; // 182mm

  let y = drawPdfHeader(
    pdf,
    'RELATÓRIO EXECUTIVO CONSOLIDADO DA UNIDADE ESCOLAR',
    `${metrics.periodLabel}  •  Recorte: ${formatIsoBr(metrics.startDate)} a ${formatIsoBr(metrics.endDate)}`,
    metrics.schoolName,
    `CIE: ${metrics.schoolCie} • Emitido em ${metrics.generatedAt}`
  );

  // Faixa de metadados institucionais
  pdf.setFillColor(248, 250, 252);
  pdf.setDrawColor(226, 232, 240);
  pdf.roundedRect(14, y, contentW, 13, 1.5, 1.5, 'FD');
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.8);
  pdf.setTextColor(51, 65, 85);
  pdf.text(`Direção: ${metrics.schoolDirector}   |   Município: ${metrics.schoolCity}`, 17, y + 5);
  pdf.text(
    `Responsável pela emissão: ${operatorName || 'Gestão Escolar'}   |   Estudantes Ativos: ${metrics.frequencia.totalAtivos} (${metrics.frequencia.totalTransferidos} transferidos)`,
    17,
    y + 10
  );
  y += 17;

  // KPIs Executivos em 4 Cartões
  const kpis = [
    {
      label: 'Frequência Média',
      value: `${metrics.frequencia.taxaMediaFrequencia}%`,
      sub: `${metrics.frequencia.alunosCriticos} em risco (<75%)`,
      rgb: metrics.frequencia.taxaMediaFrequencia >= 85 ? [5, 150, 105] : [217, 119, 6],
    },
    {
      label: 'Convivência Escolar',
      value: `${metrics.convivencia.totalOcorrencias}`,
      sub: `${metrics.convivencia.mediacoesFamiliaresConcluidas} mediações família`,
      rgb: [217, 119, 6],
    },
    {
      label: 'Planejamentos Validados',
      value: `${metrics.planejamento.taxaValidacaoGeral}%`,
      sub: `${metrics.planejamento.totalValidados}/${metrics.planejamento.totalDocumentos} docs`,
      rgb: [79, 70, 229],
    },
    {
      label: 'Conselho de Classe',
      value: metrics.conselho.mediaGeralEscola !== null ? metrics.conselho.mediaGeralEscola.toFixed(1) : '-',
      sub: `${metrics.conselho.taxaSatisfatoriaGeral}% notas ≥ corte`,
      rgb: [14, 116, 144],
    },
  ];

  const cardGap = 3;
  const cardW = (contentW - cardGap * 3) / 4;
  kpis.forEach((k, idx) => {
    const cx = 14 + idx * (cardW + cardGap);
    pdf.setFillColor(255, 255, 255);
    pdf.setDrawColor(203, 213, 225);
    pdf.roundedRect(cx, y, cardW, 19, 1.5, 1.5, 'FD');
    pdf.setFillColor(k.rgb[0], k.rgb[1], k.rgb[2]);
    pdf.rect(cx, y, cardW, 1.8, 'F');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7.2);
    pdf.setTextColor(100, 116, 139);
    pdf.text(k.label.toUpperCase(), cx + 2.5, y + 6.2);
    pdf.setFontSize(13);
    pdf.setTextColor(k.rgb[0], k.rgb[1], k.rgb[2]);
    pdf.text(k.value, cx + 2.5, y + 12.8);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(6.8);
    pdf.setTextColor(71, 85, 105);
    pdf.text(k.sub, cx + 2.5, y + 17);
  });
  y += 24;

  // BLOCO 1: FREQUÊNCIA E BUSCA ATIVA
  y = drawSectionTitle(pdf, y, '1.', 'FREQUÊNCIA ESCOLAR E EVOLUÇÃO DA BUSCA ATIVA');
  y = drawSimpleTable(
    pdf,
    y,
    [
      { header: 'Indicador de Assiduidade e Busca Ativa', width: 122 },
      { header: 'Total / Taxa', width: 60, align: 'right' },
    ],
    [
      ['Taxa Média de Frequência da Unidade Escolar', `${metrics.frequencia.taxaMediaFrequencia}%`],
      ['Ausências Computadas no Período (Justificadas / Atestados)', `${metrics.frequencia.totalFaltasComputadas} (${metrics.frequencia.totalJustificadas} just. / ${metrics.frequencia.totalAtestados} atest.)`],
      ['Estudantes em Frequência Crítica (< 75%)', `${metrics.frequencia.alunosCriticos} estudante(s)`],
      ['Total de Alertas Disparados às Famílias (Respondidos)', `${metrics.frequencia.totalAlertas} (${metrics.frequencia.alertasRespondidos} respondidos)`],
      ['Contatos e Intervenções Realizadas pela Equipe', `${metrics.frequencia.contatosRealizados} registro(s)`],
      ['Casos de Busca Ativa Acompanhados / Reintegrados', `${metrics.frequencia.casosBuscaAtivaTotal} acompanhados / ${metrics.frequencia.reintegrados} reintegrados`],
      ['Encaminhamentos ao Conselho Tutelar / CRAS', `${metrics.frequencia.encaminhamentosConselhoTutelar} caso(s)`],
    ]
  );

  // Mini-gráfico vetorial de Frequência por Turma (top 10 turmas)
  const turmasChart = metrics.frequencia.frequenciaPorTurma.slice(0, 10);
  if (turmasChart.length > 0) {
    const needed = 10 + turmasChart.length * 6;
    y = ensureSpace(pdf, y, needed);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8);
    pdf.setTextColor(51, 65, 85);
    pdf.text('Gráfico Comparativo — Frequência por Turma (%)', 14, y + 3);
    y += 6;
    turmasChart.forEach(t => {
      const barMaxW = 105;
      const barW = Math.max(2, (Math.min(100, Math.max(0, t.frequencia)) / 100) * barMaxW);
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.5);
      pdf.setTextColor(30, 41, 59);
      pdf.text(t.className.slice(0, 22), 14, y + 3.4);

      pdf.setFillColor(241, 245, 249);
      pdf.roundedRect(52, y, barMaxW, 4.2, 1, 1, 'F');
      if (t.frequencia >= 85) pdf.setFillColor(16, 185, 129);
      else if (t.frequencia >= 75) pdf.setFillColor(245, 158, 11);
      else pdf.setFillColor(225, 29, 72);
      pdf.roundedRect(52, y, barW, 4.2, 1, 1, 'F');

      pdf.setFont('helvetica', 'bold');
      pdf.text(`${t.frequencia}% (${t.faltas} faltas)`, 160, y + 3.4);
      y += 5.8;
    });
    y += 3;
  }

  // BLOCO 2: CONVIVÊNCIA ESCOLAR
  y = drawSectionTitle(pdf, y, '2.', 'INDICADORES DE CONVIVÊNCIA ESCOLAR E MEDIAÇÃO FAMILIAR');
  y = drawSimpleTable(
    pdf,
    y,
    [
      { header: 'Ocorrências no Período', width: 45, align: 'center' },
      { header: 'Mediadas / Concluídas', width: 45, align: 'center' },
      { header: 'Pendentes', width: 42, align: 'center' },
      { header: 'Mediações Familiares Concluídas', width: 50, align: 'center' },
    ],
    [
      [
        String(metrics.convivencia.totalOcorrencias),
        String(metrics.convivencia.ocorrenciasConcluidas),
        String(metrics.convivencia.ocorrenciasPendentes),
        String(metrics.convivencia.mediacoesFamiliaresConcluidas),
      ],
    ]
  );

  y = drawSimpleTable(
    pdf,
    y,
    [
      { header: 'Categoria / Tipificação de Ocorrência', width: 118 },
      { header: 'Qtd.', width: 28, align: 'center' },
      { header: '% do Total', width: 36, align: 'right' },
    ],
    metrics.convivencia.porCategoria.slice(0, 10).map(c => [c.categoria, String(c.count), `${c.pct}%`]),
    'Sem ocorrências disciplinares registradas no período.'
  );

  y = drawSimpleTable(
    pdf,
    y,
    [
      { header: 'Turmas com Maior Incidência Disciplinar', width: 118 },
      { header: 'Ocorrências', width: 28, align: 'center' },
      { header: 'Participação', width: 36, align: 'right' },
    ],
    metrics.convivencia.porTurma.slice(0, 8).map(t => [t.turma, String(t.count), `${t.pct}%`]),
    'Nenhuma turma com ocorrências no recorte.'
  );

  // BLOCO 3: PLANEJAMENTO PEDAGÓGICO
  y = drawSectionTitle(pdf, y, '3.', 'ENTREGA E VALIDAÇÃO DOS PLANEJAMENTOS PEDAGÓGICOS');
  y = drawSimpleTable(
    pdf,
    y,
    [
      { header: 'Tipo de Documento Pedagógico', width: 66 },
      { header: 'Total', width: 18, align: 'center' },
      { header: 'Rasc.', width: 18, align: 'center' },
      { header: 'Enviados', width: 20, align: 'center' },
      { header: 'Validados', width: 20, align: 'center' },
      { header: '% Entrega', width: 20, align: 'right' },
      { header: '% Valid.', width: 20, align: 'right' },
    ],
    metrics.planejamento.porTipo.map(p => [
      p.label,
      String(p.total),
      String(p.rascunho),
      String(p.enviados),
      String(p.validados),
      `${p.taxaEntrega}%`,
      `${p.taxaValidacao}%`,
    ])
  );

  // BLOCO 4: CONSELHO DE CLASSE
  y = drawSectionTitle(pdf, y, '4.', 'PANORAMA DE RENDIMENTO DO CONSELHO DE CLASSE POR SÉRIE / TURMA');
  y = drawSimpleTable(
    pdf,
    y,
    [
      { header: 'Turma', width: 28 },
      { header: 'Série / Ano', width: 28 },
      { header: 'Alunos', width: 18, align: 'center' },
      { header: 'Média Geral', width: 24, align: 'center' },
      { header: '% ≥ Corte', width: 24, align: 'center' },
      { header: 'Em Defasagem', width: 24, align: 'center' },
      { header: 'Ajustes Cons.', width: 18, align: 'center' },
      { header: 'Status', width: 18, align: 'right' },
    ],
    metrics.conselho.porTurma.map(r => [
      r.className,
      r.gradeSeries,
      String(r.estudantesAvaliados),
      r.mediaGeral !== null ? r.mediaGeral.toFixed(2) : '-',
      `${r.taxaSatisfatoria}%`,
      String(r.alunosComDefasagem),
      String(r.ajustesConselho),
      r.statusFechamento,
    ]),
    'Nenhuma síntese bimestral lançada para o ano letivo / período selecionado.'
  );

  // Bloco de Assinaturas Oficiais
  y = ensureSpace(pdf, y, 28);
  y += 6;
  pdf.setDrawColor(148, 163, 184);
  pdf.line(20, y + 12, 95, y + 12);
  pdf.line(115, y + 12, 190, y + 12);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8);
  pdf.setTextColor(30, 41, 59);
  pdf.text('Direção da Unidade Escolar', 57.5, y + 16.5, { align: 'center' });
  pdf.text('Coordenação Pedagógica (CGP / PAAC)', 152.5, y + 16.5, { align: 'center' });

  drawPdfFooters(
    pdf,
    `${metrics.schoolName} • Relatório Executivo ${metrics.academicYear} (${metrics.periodScope.toUpperCase()})`
  );

  const fileName = `Relatorio_Executivo_${sanitizeSlug(metrics.schoolName)}_${metrics.academicYear}_${metrics.periodScope}.pdf`;
  pdf.save(fileName);
}

export function exportExecutiveReportExcel(metrics: ExecutiveReportMetrics): void {
  const wb = XLSX.utils.book_new();

  // Aba 1: Resumo Executivo
  const resumoRows = [
    ['RELATÓRIO EXECUTIVO CONSOLIDADO DA UNIDADE ESCOLAR'],
    ['Unidade Escolar', metrics.schoolName, 'Código CIE', metrics.schoolCie],
    ['Município', metrics.schoolCity, 'Direção', metrics.schoolDirector],
    ['Período', metrics.periodLabel, 'Janela de Datas', `${formatIsoBr(metrics.startDate)} a ${formatIsoBr(metrics.endDate)}`],
    ['Emitido em', metrics.generatedAt, 'Ano Letivo', metrics.academicYear],
    [],
    ['BLOCO 1 — FREQUÊNCIA & BUSCA ATIVA', 'VALOR'],
    ['Estudantes Ativos', metrics.frequencia.totalAtivos],
    ['Estudantes Transferidos', metrics.frequencia.totalTransferidos],
    ['Taxa Média de Frequência (%)', metrics.frequencia.taxaMediaFrequencia],
    ['Ausências Computadas no Período', metrics.frequencia.totalFaltasComputadas],
    ['Faltas Justificadas', metrics.frequencia.totalJustificadas],
    ['Atestados Médicos', metrics.frequencia.totalAtestados],
    ['Alunos em Frequência Crítica (<75%)', metrics.frequencia.alunosCriticos],
    ['Alertas Disparados às Famílias', metrics.frequencia.totalAlertas],
    ['Alertas Respondidos', metrics.frequencia.alertasRespondidos],
    ['Contatos / Intervenções Realizadas', metrics.frequencia.contatosRealizados],
    ['Casos de Busca Ativa', metrics.frequencia.casosBuscaAtivaTotal],
    ['Estudantes Reintegrados', metrics.frequencia.reintegrados],
    ['Encaminhamentos ao Conselho Tutelar / CRAS', metrics.frequencia.encaminhamentosConselhoTutelar],
    [],
    ['BLOCO 2 — CONVIVÊNCIA ESCOLAR', 'VALOR'],
    ['Total de Ocorrências', metrics.convivencia.totalOcorrencias],
    ['Ocorrências Mediadas / Concluídas', metrics.convivencia.ocorrenciasConcluidas],
    ['Ocorrências Pendentes', metrics.convivencia.ocorrenciasPendentes],
    ['Mediações Familiares Concluídas', metrics.convivencia.mediacoesFamiliaresConcluidas],
    [],
    ['BLOCO 3 — PLANEJAMENTO PEDAGÓGICO', 'VALOR'],
    ['Total de Documentos no Período', metrics.planejamento.totalDocumentos],
    ['Taxa Geral de Entrega (%)', metrics.planejamento.taxaEntregaGeral],
    ['Taxa Geral de Validação (%)', metrics.planejamento.taxaValidacaoGeral],
    [],
    ['BLOCO 4 — CONSELHO DE CLASSE', 'VALOR'],
    ['Sínteses Avaliadas', metrics.conselho.totalSheets],
    ['Sínteses Fechadas', metrics.conselho.sheetsFechadas],
    ['Média Geral da Escola', metrics.conselho.mediaGeralEscola ?? '-'],
    ['Taxa de Notas Satisfatórias (%)', metrics.conselho.taxaSatisfatoriaGeral],
    ['Ajustes Deliberados em Conselho', metrics.conselho.totalAjustesConselho],
  ];
  const wsResumo = XLSX.utils.aoa_to_sheet(resumoRows);
  XLSX.utils.book_append_sheet(wb, wsResumo, 'Resumo Executivo');

  // Aba 2: Frequência por Turma
  const wsFreq = XLSX.utils.json_to_sheet(
    metrics.frequencia.frequenciaPorTurma.map(t => ({
      Turma: t.className,
      'Estudantes Ativos': t.totalAlunos,
      'Frequência Média (%)': t.frequencia,
      'Faltas no Período': t.faltas,
      'Alunos em Risco (<75%)': t.criticos,
    }))
  );
  XLSX.utils.book_append_sheet(wb, wsFreq, 'Frequencia Turmas');

  // Aba 3: Convivência Escolar
  const wsConv = XLSX.utils.aoa_to_sheet([
    ['OCORRÊNCIAS POR CATEGORIA', 'QUANTIDADE', '% DO TOTAL'],
    ...metrics.convivencia.porCategoria.map(c => [c.categoria, c.count, c.pct]),
    [],
    ['TURMAS COM MAIOR INCIDÊNCIA', 'OCORRÊNCIAS', '% DO TOTAL'],
    ...metrics.convivencia.porTurma.map(t => [t.turma, t.count, t.pct]),
  ]);
  XLSX.utils.book_append_sheet(wb, wsConv, 'Convivencia Escolar');

  // Aba 4: Planejamentos
  const wsPlan = XLSX.utils.json_to_sheet(
    metrics.planejamento.porTipo.map(p => ({
      'Tipo de Planejamento': p.label,
      Total: p.total,
      Rascunho: p.rascunho,
      Enviados: p.enviados,
      'Em Ajustes': p.ajustes,
      Validados: p.validados,
      'Taxa de Entrega (%)': p.taxaEntrega,
      'Taxa de Validação (%)': p.taxaValidacao,
    }))
  );
  XLSX.utils.book_append_sheet(wb, wsPlan, 'Planejamentos');

  // Aba 5: Conselho de Classe
  const wsCons = XLSX.utils.json_to_sheet(
    metrics.conselho.porTurma.map(r => ({
      Turma: r.className,
      'Série / Ano': r.gradeSeries,
      'Bimestres Avaliados': r.bimestresAvaliados,
      'Estudantes Avaliados': r.estudantesAvaliados,
      'Média Geral': r.mediaGeral ?? '-',
      'Notas >= Corte (%)': r.taxaSatisfatoria,
      'Alunos com Defasagem': r.alunosComDefasagem,
      'Ajustes do Conselho': r.ajustesConselho,
      Status: r.statusFechamento,
    }))
  );
  XLSX.utils.book_append_sheet(wb, wsCons, 'Conselho de Classe');

  const fileName = `Relatorio_Executivo_${sanitizeSlug(metrics.schoolName)}_${metrics.academicYear}_${metrics.periodScope}.xlsx`;
  XLSX.writeFile(wb, fileName);
}

// ============================================================================
// 2. EXPORTAÇÕES PADRONIZADAS PARA SISTEMAS EXTERNOS (CONVIVA SP / BUSCA ATIVA)
// ============================================================================

function downloadCsvFile(filename: string, headers: string[], rows: Array<Array<string | number>>): void {
  const sep = ';';
  const escapeCell = (val: string | number) => {
    const str = String(val ?? '').replace(/\r?\n/g, ' ').replace(/"/g, '""');
    return `"${str}"`;
  };
  const lines = [headers.map(escapeCell).join(sep), ...rows.map(r => r.map(escapeCell).join(sep))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function exportConvivaSPData(params: {
  format: 'xlsx' | 'csv';
  schoolName: string;
  academicYear: number;
  startDate: string;
  endDate: string;
  students: Student[];
  ocorrencias: OcorrenciaRecord[];
  tratativasFamilia: TratativaFamilia[];
}): number {
  const { format, schoolName, academicYear, startDate, endDate, students, ocorrencias, tratativasFamilia } = params;

  const studentByName = new Map<string, Student>();
  students.forEach(s => studentByName.set(normalizeNameKey(s.name), s));

  const filteredOcorr = (ocorrencias || []).filter(o => {
    const iso = parseAnyDateIso(o.data || o.dataPreenchimento || o.criadoEm);
    return iso ? isInWindow(iso, startDate, endDate) : false;
  });

  const filteredTrat = (tratativasFamilia || []).filter(t => {
    const iso = parseAnyDateIso(t.data);
    return iso ? isInWindow(iso, startDate, endDate) : false;
  });

  const tratByStudent = new Map<string, TratativaFamilia[]>();
  filteredTrat.forEach(tf => {
    const k = normalizeNameKey(tf.estudante);
    const list = tratByStudent.get(k) || [];
    list.push(tf);
    tratByStudent.set(k, list);
  });

  const ocorrRows = filteredOcorr.map(o => {
    const stuKey = normalizeNameKey(o.estudante);
    const stu = studentByName.get(stuKey);
    const tratList = tratByStudent.get(stuKey) || [];
    const lastTrat = tratList[0];
    return {
      'Data do Fato': formatIsoBr(o.data || o.dataPreenchimento || o.criadoEm),
      'Aula / Horário': o.aula || o.horarioRegistro || '-',
      Turma: o.turma || stu?.className || '-',
      'RA Estudante': stu?.ra || '-',
      Estudante: o.estudante || '-',
      'Professor Tutor': o.tutor || stu?.tutor || '-',
      'Tipificação / Categoria Conviva': o.ocorrencia || '-',
      'Descrição / Relato': o.descricao || '-',
      'Medida Pedagógica': o.medida || '-',
      'Auxílio Solicitado': o.auxilio || '-',
      'Servidor Registrante': o.professor || '-',
      Status: o.status || 'Pendente',
      'Mediação / Encaminhamento': o.mediacao || '-',
      Mediador: o.mediador || '-',
      'Qtd. Tratativas Familiares': tratList.length,
      'Última Tratativa Familiar': lastTrat ? `${formatIsoBr(lastTrat.data)} — ${lastTrat.tratativa}` : '-',
      'Responsável Legal': stu?.guardianName || '-',
      'Telefone Responsável': stu?.guardianPhone || '-',
    };
  });

  const baseName = `ConvivaSP_${sanitizeSlug(schoolName)}_${academicYear}_${startDate}_a_${endDate}`;

  if (format === 'csv') {
    const headers = [
      'Data do Fato',
      'Aula / Horário',
      'Turma',
      'RA Estudante',
      'Estudante',
      'Professor Tutor',
      'Tipificação / Categoria Conviva',
      'Descrição / Relato',
      'Medida Pedagógica',
      'Auxílio Solicitado',
      'Servidor Registrante',
      'Status',
      'Mediação / Encaminhamento',
      'Mediador',
      'Qtd. Tratativas Familiares',
      'Última Tratativa Familiar',
      'Responsável Legal',
      'Telefone Responsável',
    ];
    const rows = ocorrRows.map(r => headers.map(h => (r as Record<string, string | number>)[h] ?? ''));
    downloadCsvFile(`${baseName}.csv`, headers, rows);
    return ocorrRows.length;
  }

  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.json_to_sheet(
    ocorrRows.length > 0
      ? ocorrRows
      : [{ Aviso: 'Nenhuma ocorrência registrada no período selecionado.' }]
  );
  XLSX.utils.book_append_sheet(wb, ws1, 'Conviva SP Ocorrencias');

  const tratRows = filteredTrat.map(t => ({
    Data: formatIsoBr(t.data),
    Horário: t.horario || '-',
    Estudante: t.estudante || '-',
    Participantes: t.participantes || '-',
    'Relato dos Fatos': t.relatoFatos || '-',
    'Tratativa / Mediação': t.tratativa || '-',
    Combinados: t.combinados || '-',
    'Mediador Responsável': t.mediador || '-',
  }));
  const ws2 = XLSX.utils.json_to_sheet(
    tratRows.length > 0
      ? tratRows
      : [{ Aviso: 'Nenhuma tratativa familiar registrada no período selecionado.' }]
  );
  XLSX.utils.book_append_sheet(wb, ws2, 'Mediacoes Familiares');

  XLSX.writeFile(wb, `${baseName}.xlsx`);
  return ocorrRows.length;
}

export function exportBuscaAtivaExternalData(params: {
  format: 'xlsx' | 'csv';
  schoolName: string;
  academicYear: number;
  startDate: string;
  endDate: string;
  students: Student[];
  alerts: ParentAlert[];
  interventions: InterventionCase[];
  onlyAtRiskOrActiveCases?: boolean;
}): number {
  const {
    format,
    schoolName,
    academicYear,
    startDate,
    endDate,
    students,
    alerts,
    interventions,
    onlyAtRiskOrActiveCases = false,
  } = params;

  const alertsByStudent = new Map<string, ParentAlert[]>();
  alerts.forEach(a => {
    const iso = parseAnyDateIso(a.sentAt);
    if (iso && !isInWindow(iso, startDate, endDate)) return;
    const list = alertsByStudent.get(a.studentId) || [];
    list.push(a);
    alertsByStudent.set(a.studentId, list);
  });

  const interventionByStudent = new Map<string, InterventionCase>();
  interventions.forEach(c => {
    const existing = interventionByStudent.get(c.studentId);
    if (!existing || String(c.lastUpdatedAt || '') > String(existing.lastUpdatedAt || '')) {
      interventionByStudent.set(c.studentId, c);
    }
  });

  const targetStudents = students
    .filter(s => s.status !== 'transferido')
    .filter(s => {
      if (!onlyAtRiskOrActiveCases) return true;
      return (
        s.riskLevel !== 'baixo' ||
        (s.attendanceRate ?? 100) < 85 ||
        (s.consecutiveAbsences ?? 0) >= 2 ||
        interventionByStudent.has(s.id) ||
        (alertsByStudent.get(s.id)?.length || 0) > 0
      );
    })
    .sort((a, b) => (a.attendanceRate ?? 100) - (b.attendanceRate ?? 100));

  const rowsObj = targetStudents.map(s => {
    const stuAlerts = alertsByStudent.get(s.id) || [];
    const stuCase = interventionByStudent.get(s.id);
    const actionCount = stuCase?.actionLog?.length || 0;
    const lastAction = stuCase?.actionLog?.[stuCase.actionLog.length - 1];
    const isReintegrado = stuCase?.stage === 'reintegrado' || s.status === 'reintegrado';
    const isConselho =
      stuCase?.stage === 'encaminhado_cras_conselho' || stuCase?.priority === 'urgente_conselho';

    return {
      RA: s.ra || '-',
      Estudante: s.name,
      Turma: s.className,
      'Situação Matrícula': s.status,
      'Professor Tutor': s.tutor || '-',
      'Responsável Legal': s.guardianName || '-',
      Parentesco: s.guardianRelationship || '-',
      'Telefone Responsável': s.guardianPhone || '-',
      'Telefone Desatualizado': s.phoneOutdated ? 'SIM' : 'NÃO',
      Endereço: s.address || '-',
      Bairro: s.neighborhood || '-',
      'Total Faltas': s.totalAbsences ?? 0,
      'Faltas Consecutivas': s.consecutiveAbsences ?? 0,
      'Frequência (%)': s.attendanceRate ?? 100,
      'Nível de Risco': s.riskLevel || 'baixo',
      'Alertas Enviados no Período': stuAlerts.length,
      'Último Alerta': stuAlerts[0] ? `${formatIsoBr(stuAlerts[0].sentAt)} (${stuAlerts[0].status})` : '-',
      'Etapa Busca Ativa': stuCase ? INTERVENTION_STAGE_LABELS[stuCase.stage] || stuCase.stage : 'Sem caso aberto',
      Prioridade: stuCase?.priority || '-',
      'Responsável Acompanhamento': stuCase?.assignedPedagogue || '-',
      'Qtd. Intervenções / Contatos': actionCount + stuAlerts.length,
      'Última Ação Registrada': lastAction ? `${formatIsoBr(lastAction.date)} — ${lastAction.action}` : '-',
      Reintegrado: isReintegrado ? 'SIM' : 'NÃO',
      'Encaminhado Conselho Tutelar / CRAS': isConselho ? 'SIM' : 'NÃO',
    };
  });

  const baseName = `BuscaAtiva_Monitoramento_${sanitizeSlug(schoolName)}_${academicYear}_${startDate}_a_${endDate}`;

  if (format === 'csv') {
    const headers = Object.keys(
      rowsObj[0] || {
        RA: '',
        Estudante: '',
        Turma: '',
        'Frequência (%)': '',
        'Etapa Busca Ativa': '',
      }
    );
    const rows = rowsObj.map(r => headers.map(h => (r as Record<string, string | number>)[h] ?? ''));
    downloadCsvFile(`${baseName}.csv`, headers, rows);
    return rowsObj.length;
  }

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(
    rowsObj.length > 0
      ? rowsObj
      : [{ Aviso: 'Nenhum estudante elegível encontrado para os critérios selecionados.' }]
  );
  XLSX.utils.book_append_sheet(wb, ws, 'Busca Ativa Escolar');
  XLSX.writeFile(wb, `${baseName}.xlsx`);
  return rowsObj.length;
}

// ============================================================================
// 3. RELATÓRIO DE TRANSPARÊNCIA LGPD POR ESTUDANTE (ART. 18, LEI 13.709/2018)
// ============================================================================

export function exportLgpdStudentTransparencyPDF(params: {
  student: Student;
  school?: School | null;
  academicYear: number;
  operator?: UserSession | null;
  attendanceRecords: AttendanceRecord[];
  gateRecords: GateRecord[];
  ocorrencias: OcorrenciaRecord[];
  tratativasFamilia: TratativaFamilia[];
  alerts: ParentAlert[];
  interventions: InterventionCase[];
}): void {
  const {
    student,
    school,
    academicYear,
    operator,
    attendanceRecords,
    gateRecords,
    ocorrencias,
    tratativasFamilia,
    alerts,
    interventions,
  } = params;

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const schoolName = school?.name || 'Unidade Escolar';
  const stuKey = normalizeNameKey(student.name);

  let y = drawPdfHeader(
    pdf,
    'RELATÓRIO DE TRANSPARÊNCIA DE DADOS PESSOAIS (LGPD)',
    `Lei nº 13.709/2018 (Art. 18 — Direito de Acesso do Titular / Responsável Legal) • Ano Letivo ${academicYear}`,
    schoolName,
    `Emitido em ${new Date().toLocaleString('pt-BR')}`
  );

  // Nota Legal LGPD
  pdf.setFillColor(238, 242, 255);
  pdf.setDrawColor(199, 210, 254);
  pdf.roundedRect(14, y, 182, 14, 1.5, 1.5, 'FD');
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8);
  pdf.setTextColor(49, 46, 129);
  pdf.text('FINALIDADE E CONFIDENCIALIDADE:', 17, y + 5);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.4);
  pdf.setTextColor(51, 65, 85);
  const legalLines = pdf.splitTextToSize(
    `Este documento consolida os dados pessoais e registros escolares armazenados para o(a) estudante titular abaixo identificado(a), sob guarda da unidade escolar ${schoolName}, para atendimento à solicitação do responsável legal. Emitido por: ${operator?.name || 'Administração Escolar'} (${operator?.email || '-'}).`,
    176
  );
  pdf.text(legalLines, 17, y + 9.2);
  y += 18;

  // 1. Dados Cadastrais do Titular e Responsáveis
  y = drawSectionTitle(pdf, y, '1.', 'DADOS CADASTRAIS DO ESTUDANTE E RESPONSÁVEIS');
  y = drawSimpleTable(
    pdf,
    y,
    [
      { header: 'Campo Armazenado', width: 58 },
      { header: 'Informação Registrada na Unidade Escolar', width: 124 },
    ],
    [
      ['Nome Completo do Estudante', student.name],
      ['Registro do Aluno (RA)', student.ra || '-'],
      ['Turma / Situação de Matrícula', `${student.className}  •  Status: ${student.status}`],
      ['Professor(a) Tutor(a)', student.tutor || 'Não atribuído'],
      ['Responsável Legal Principal', `${student.guardianName || '-'} (${student.guardianRelationship || 'Responsável'})`],
      ['Telefone de Contato', student.guardianPhone || '-'],
      [
        'Outros Responsáveis Autorizados',
        student.authorizedGuardians && student.authorizedGuardians.length > 0
          ? student.authorizedGuardians.map(g => `${g.name} (${g.relationship}${g.phone ? ` • ${g.phone}` : ''})`).join('; ')
          : 'Nenhum outro responsável cadastrado',
      ],
      ['Endereço / Bairro', `${student.address || '-'} — ${student.neighborhood || '-'}`],
      [
        'Sinalização Pedagógica Inclusão / DUA',
        student.duaEnabled
          ? `Sim (${(student.duaTags || []).join(', ') || student.duaNeeds || 'Apoio pedagógico habilitado'})`
          : 'Não possui sinalização registrada',
      ],
      ['Observações Administrativas', student.notes || 'Sem observações cadastrais'],
    ]
  );

  // 2. Registros de Frequência e Ausências
  const stuAttendance = attendanceRecords
    .filter(r => r.studentId === student.id)
    .sort((a, b) => normalizeDateStr(b.date).localeCompare(normalizeDateStr(a.date)));
  const absencesOnly = stuAttendance.filter(r => r.status !== 'presente');

  y = drawSectionTitle(pdf, y, '2.', `FREQUÊNCIA ESCOLAR E REGISTROS DE AUSÊNCIA (${stuAttendance.length} lançamentos)`);
  y = drawSimpleTable(
    pdf,
    y,
    [
      { header: 'Total Faltas Acum.', width: 42, align: 'center' },
      { header: 'Faltas Consecutivas', width: 42, align: 'center' },
      { header: 'Frequência Atual', width: 42, align: 'center' },
      { header: 'Última Presença', width: 56, align: 'center' },
    ],
    [
      [
        String(student.totalAbsences ?? absencesOnly.length),
        String(student.consecutiveAbsences ?? 0),
        `${student.attendanceRate ?? 100}%`,
        formatIsoBr(student.lastAttendanceDate),
      ],
    ]
  );

  y = drawSimpleTable(
    pdf,
    y,
    [
      { header: 'Data', width: 24 },
      { header: 'Tipo de Registro', width: 32 },
      { header: 'Justificativa / Atestado', width: 88 },
      { header: 'Registrado por', width: 38 },
    ],
    absencesOnly.slice(0, 60).map(r => {
      const st = String(r.status || '');
      const label =
        st === 'atestado_medico' || st === 'atestado' || Boolean(r.medicalCertificate)
          ? 'Atestado Médico'
          : st === 'falta_justificada' || st === 'justificada'
          ? 'Falta Justificada'
          : st === 'atraso'
          ? 'Atraso'
          : 'Falta';
      return [
        formatIsoBr(r.date),
        label,
        r.medicalCertificate || r.justification || 'Sem justificativa informada',
        r.recordedBy || '-',
      ];
    }),
    'Nenhum registro de ausência, justificativa ou atestado armazenado.'
  );

  // 3. Registros de Portaria (Entradas Tardias / Saídas Antecipadas)
  const stuGate = gateRecords
    .filter(g => g.studentId === student.id || normalizeNameKey(g.studentName) === stuKey)
    .sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));

  y = drawSectionTitle(pdf, y, '3.', `REGISTROS DE ENTRADAS & SAÍDAS (${stuGate.length} movimentações)`);
  y = drawSimpleTable(
    pdf,
    y,
    [
      { header: 'Data / Hora', width: 32 },
      { header: 'Tipo', width: 34 },
      { header: 'Motivo / Aula', width: 72 },
      { header: 'Responsável / Autorização', width: 44 },
    ],
    stuGate.slice(0, 40).map(g => [
      `${formatIsoBr(g.date)} ${g.time || ''}`.trim(),
      g.type === 'entrada_tardia' ? 'Entrada Tardia' : 'Saída Antecipada',
      `${g.reason || '-'}${g.classPeriodName ? ` (${g.classPeriodName})` : ''}`,
      g.guardianOrAuthorizedPerson || g.recordedBy || '-',
    ]),
    'Nenhum registro de entrada tardia ou saída antecipada vinculado ao estudante.'
  );

  // 4. Ocorrências Disciplinares e Mediações Familiares
  const stuOcorr = ocorrencias
    .filter(o => normalizeNameKey(o.estudante) === stuKey)
    .sort((a, b) => parseAnyDateIso(b.data || b.criadoEm).localeCompare(parseAnyDateIso(a.data || a.criadoEm)));
  const stuTrat = tratativasFamilia
    .filter(t => normalizeNameKey(t.estudante) === stuKey)
    .sort((a, b) => parseAnyDateIso(b.data).localeCompare(parseAnyDateIso(a.data)));

  y = drawSectionTitle(
    pdf,
    y,
    '4.',
    `OCORRÊNCIAS ESCOLARES (${stuOcorr.length}) E MEDIAÇÕES FAMILIARES (${stuTrat.length})`
  );
  y = drawSimpleTable(
    pdf,
    y,
    [
      { header: 'Data', width: 22 },
      { header: 'Tipificação / Descrição', width: 70 },
      { header: 'Medida / Mediação', width: 58 },
      { header: 'Status / Servidor', width: 32 },
    ],
    stuOcorr.slice(0, 40).map(o => [
      formatIsoBr(o.data || o.dataPreenchimento || o.criadoEm),
      `${o.ocorrencia || '-'}${o.descricao ? ` — ${o.descricao}` : ''}`,
      `${o.medida || '-'}${o.mediacao ? ` | Mediação: ${o.mediacao}` : ''}`,
      `${o.status || '-'}\n${o.professor || ''}`.trim(),
    ]),
    'Nenhuma ocorrência disciplinar vinculada ao estudante.'
  );

  if (stuTrat.length > 0) {
    y = drawSimpleTable(
      pdf,
      y,
      [
        { header: 'Data Mediação', width: 26 },
        { header: 'Participantes', width: 42 },
        { header: 'Tratativa / Combinados', width: 82 },
        { header: 'Mediador', width: 32 },
      ],
      stuTrat.slice(0, 25).map(t => [
        formatIsoBr(t.data),
        t.participantes || '-',
        `${t.tratativa || '-'}${t.combinados ? ` | Combinados: ${t.combinados}` : ''}`,
        t.mediador || '-',
      ])
    );
  }

  // 5. Busca Ativa Escolar (Alertas e Intervenções)
  const stuAlerts = alerts
    .filter(a => a.studentId === student.id)
    .sort((a, b) => String(b.sentAt || '').localeCompare(String(a.sentAt || '')));
  const stuCases = interventions.filter(c => c.studentId === student.id);

  y = drawSectionTitle(
    pdf,
    y,
    '5.',
    `BUSCA ATIVA ESCOLAR — ALERTAS (${stuAlerts.length}) E INTERVENÇÕES (${stuCases.length})`
  );
  y = drawSimpleTable(
    pdf,
    y,
    [
      { header: 'Data / Canal', width: 34 },
      { header: 'Motivo do Alerta', width: 52 },
      { header: 'Status / Retorno da Família', width: 96 },
    ],
    stuAlerts.slice(0, 30).map(a => [
      `${formatIsoBr(a.sentAt)} (${a.channel})`,
      a.triggerLabel || a.triggerReason,
      `${a.status}${a.guardianFeedback ? ` — Retorno: ${a.guardianFeedback}` : ''}`,
    ]),
    'Nenhum alerta de Busca Ativa disparado para este estudante.'
  );

  if (stuCases.length > 0) {
    const caseRows: string[][] = [];
    stuCases.forEach(c => {
      caseRows.push([
        formatIsoBr(c.openedAt),
        INTERVENTION_STAGE_LABELS[c.stage] || c.stage,
        c.reason || '-',
        c.assignedPedagogue || '-',
      ]);
      (c.actionLog || []).forEach(log => {
        caseRows.push([
          formatIsoBr(log.date),
          `Ação: ${log.action}`,
          `${log.notes || '-'}${log.result ? ` (Resultado: ${log.result})` : ''}`,
          log.author || '-',
        ]);
      });
    });

    y = drawSimpleTable(
      pdf,
      y,
      [
        { header: 'Data', width: 24 },
        { header: 'Etapa / Ação', width: 44 },
        { header: 'Registro de Acompanhamento', width: 82 },
        { header: 'Responsável', width: 32 },
      ],
      caseRows.slice(0, 40)
    );
  }

  // Termo de Recebimento
  y = ensureSpace(pdf, y, 26);
  y += 4;
  pdf.setDrawColor(148, 163, 184);
  pdf.line(20, y + 12, 95, y + 12);
  pdf.line(115, y + 12, 190, y + 12);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.8);
  pdf.setTextColor(30, 41, 59);
  pdf.text('Responsável Legal (Ciência / Recebimento)', 57.5, y + 16.5, { align: 'center' });
  pdf.text('Direção / Encarregado da Unidade Escolar', 152.5, y + 16.5, { align: 'center' });

  drawPdfFooters(
    pdf,
    `Relatório de Transparência LGPD (Lei 13.709/2018) • ${schoolName} • RA ${student.ra || '-'}`
  );

  const fileName = `Transparencia_LGPD_${sanitizeSlug(student.name)}_${academicYear}.pdf`;
  pdf.save(fileName);
}
