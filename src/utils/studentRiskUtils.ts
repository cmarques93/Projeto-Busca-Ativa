import type {
  AttendanceRecord,
  BimesterSynthesisSheet,
  GateRecord,
  RiskLevel,
  Student,
} from '../types';

export const DUA_ADAPTATION_PRESETS = [
  'Adaptação de avaliação',
  'Tempo estendido em provas',
  'Apoio de PAEE / Cuidador',
  'Recursos visuais / fonte ampliada',
  'Mediação de leitura / apoio oral',
  'Assento prioritário',
  'Atividades fragmentadas / rotina visual',
  'Enriquecimento curricular',
];

/**
 * Verifica de forma consistente (incluindo registros legados/demo) se o estudante
 * possui sinalização ativa de Inclusão / Educação Especial (DUA).
 */
export function hasStudentDua(student?: Partial<Student> | null): boolean {
  if (!student) return false;
  if (student.duaEnabled === true) return true;
  if (student.duaEnabled === false) return false;
  if ((student.duaNeeds || '').trim().length > 0) return true;
  if (Array.isArray(student.duaTags) && student.duaTags.length > 0) return true;

  // Retrocompatibilidade com dados existentes / Modo Simulação
  const hasDuaFactor = (student.vulnerabilityFactors || []).some(f =>
    /dua|inclus[aã]o|paee|aee/i.test(String(f || ''))
  );
  if (hasDuaFactor) return true;
  if (/plano dua|acompanhamento dua|inclus[aã]o \/ dua/i.test(String(student.notes || ''))) {
    return true;
  }
  return false;
}

/**
 * Retorna um resumo pedagógico discreto (sem expor laudo médico) das adaptações DUA do estudante.
 */
export function getStudentDuaSummary(student?: Partial<Student> | null): {
  active: boolean;
  tags: string[];
  needsText: string;
  shortLabel: string;
} {
  const active = hasStudentDua(student);
  if (!active || !student) {
    return { active: false, tags: [], needsText: '', shortLabel: '' };
  }

  const tags = Array.isArray(student.duaTags) ? student.duaTags.filter(Boolean) : [];
  let needsText = (student.duaNeeds || '').trim();

  if (!needsText) {
    const legacyNote = (student.notes || '').trim();
    if (/dua|inclus[aã]o|paee|adapta/i.test(legacyNote)) {
      needsText = legacyNote;
    }
  }

  if (!needsText && tags.length === 0) {
    const legacyFactors = (student.vulnerabilityFactors || []).filter(f =>
      /dua|inclus[aã]o|paee|aee/i.test(String(f || ''))
    );
    if (legacyFactors.length > 0) {
      needsText = legacyFactors.join(' • ');
    }
  }

  const shortLabel =
    tags.length > 0
      ? tags.slice(0, 2).join(' · ') + (tags.length > 2 ? ` +${tags.length - 2}` : '')
      : needsText
      ? needsText.slice(0, 72) + (needsText.length > 72 ? '…' : '')
      : 'Adaptação curricular / DUA';

  return {
    active: true,
    tags,
    needsText,
    shortLabel,
  };
}

export interface PredictiveRiskIndicator {
  id: 'frequencia' | 'portaria' | 'ocorrencias' | 'sintese';
  label: string;
  points: number;
  maxPoints: number;
  valueLabel: string;
  detail: string;
  severity: 'ok' | 'atencao' | 'alerta' | 'critico';
}

export interface PredictiveRiskEvaluation {
  riskLevel: RiskLevel;
  score: number; // 0..100
  label: string;
  summary: string;
  indicators: PredictiveRiskIndicator[];
  belowAverageDisciplines: {
    bimestre: string;
    disciplina: string;
    nota: number;
    mediaCorte: number;
  }[];
  earlyExitsCount: number;
  lateEntriesCount: number;
  recentOccurrencesCount: number;
}

function parseFlexibleDateToMs(raw?: string): number | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const t = new Date(s.slice(0, 10) + 'T12:00:00').getTime();
    return Number.isNaN(t) ? null : t;
  }
  const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (br) {
    const t = new Date(`${br[3]}-${br[2]}-${br[1]}T12:00:00`).getTime();
    return Number.isNaN(t) ? null : t;
  }
  const t = new Date(s).getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * Cálculo determinístico e 100% local (sem custo de IA) do risco preditivo do estudante,
 * cruzando 4 indicadores escolares:
 *  1. Frequência / Faltas consecutivas (até 40 pts)
 *  2. Saídas antecipadas na Portaria (até 20 pts)
 *  3. Ocorrências disciplinares recentes (até 20 pts)
 *  4. Notas abaixo da média na Síntese Bimestral (até 20 pts)
 */
export function calculatePredictiveStudentRisk(params: {
  student: Student;
  attendanceRate: number;
  consecutiveAbsences: number;
  totalAbsences: number;
  gateRecords?: GateRecord[];
  ocorrencias?: { data?: string; ocorrencia?: string; status?: string }[];
  synthesisSheets?: BimesterSynthesisSheet[];
  attendanceHistory?: AttendanceRecord[];
}): PredictiveRiskEvaluation {
  const {
    student,
    attendanceRate,
    consecutiveAbsences,
    totalAbsences,
    gateRecords = [],
    ocorrencias = [],
    synthesisSheets = [],
  } = params;

  // --- INDICADOR 1: Frequência & Faltas Consecutivas (0..40 pts) ---
  let freqPoints = 0;
  let freqSeverity: PredictiveRiskIndicator['severity'] = 'ok';
  if (attendanceRate < 75 || consecutiveAbsences >= 4) {
    freqPoints = 40;
    freqSeverity = 'critico';
  } else if (attendanceRate < 82 || consecutiveAbsences >= 3) {
    freqPoints = 28;
    freqSeverity = 'alerta';
  } else if (attendanceRate < 88 || consecutiveAbsences === 2 || totalAbsences >= 8) {
    freqPoints = 16;
    freqSeverity = 'atencao';
  } else if (attendanceRate < 93 || consecutiveAbsences === 1 || totalAbsences >= 4) {
    freqPoints = 7;
    freqSeverity = 'atencao';
  }

  const freqIndicator: PredictiveRiskIndicator = {
    id: 'frequencia',
    label: 'Frequência & Faltas Consecutivas',
    points: freqPoints,
    maxPoints: 40,
    valueLabel: `${Math.round(attendanceRate * 10) / 10}% • ${consecutiveAbsences} consec.`,
    detail:
      consecutiveAbsences >= 3
        ? `${consecutiveAbsences} faltas seguidas (${totalAbsences} acumuladas)`
        : `${totalAbsences} falta(s) acumulada(s) no período letivo`,
    severity: freqSeverity,
  };

  // --- INDICADOR 2: Saídas Antecipadas na Portaria (0..20 pts) ---
  const earlyExits = gateRecords.filter(g => g.type === 'saida_antecipada');
  const lateEntries = gateRecords.filter(g => g.type === 'entrada_tardia');
  const earlyExitsCount = earlyExits.length;
  const lateEntriesCount = lateEntries.length;

  let gatePoints = 0;
  let gateSeverity: PredictiveRiskIndicator['severity'] = 'ok';
  if (earlyExitsCount >= 4) {
    gatePoints = 20;
    gateSeverity = 'critico';
  } else if (earlyExitsCount >= 2) {
    gatePoints = 13;
    gateSeverity = 'alerta';
  } else if (earlyExitsCount === 1) {
    gatePoints = 6;
    gateSeverity = 'atencao';
  }
  // Pequeno acréscimo se houver recorrência de atrasos (>= 3)
  if (lateEntriesCount >= 3) {
    gatePoints = Math.min(20, gatePoints + 4);
    if (gateSeverity === 'ok') gateSeverity = 'atencao';
  }

  const gateIndicator: PredictiveRiskIndicator = {
    id: 'portaria',
    label: 'Saídas Antecipadas (Entradas & Saídas)',
    points: gatePoints,
    maxPoints: 20,
    valueLabel: `${earlyExitsCount} saída(s) • ${lateEntriesCount} atraso(s)`,
    detail:
      earlyExitsCount > 0
        ? `${earlyExitsCount} saída(s) antecipada(s) registrada(s) em Entradas & Saídas`
        : lateEntriesCount > 0
        ? `Sem saídas antecipadas (${lateEntriesCount} atraso(s))`
        : 'Sem registros de saída antecipada',
    severity: gateSeverity,
  };

  // --- INDICADOR 3: Ocorrências Recentes (últimos 60 dias ou total) (0..20 pts) ---
  const nowMs = Date.now();
  const sixtyDaysMs = 60 * 24 * 60 * 60 * 1000;
  const recentOccurrences = ocorrencias.filter(oc => {
    const ms = parseFlexibleDateToMs(oc.data);
    if (ms === null) return true; // se não conseguir parsear, considera recente
    return nowMs - ms <= sixtyDaysMs;
  });
  const recentCount = recentOccurrences.length;
  const totalOccCount = ocorrencias.length;

  let occPoints = 0;
  let occSeverity: PredictiveRiskIndicator['severity'] = 'ok';
  if (recentCount >= 3 || totalOccCount >= 5) {
    occPoints = 20;
    occSeverity = 'critico';
  } else if (recentCount === 2 || totalOccCount >= 3) {
    occPoints = 13;
    occSeverity = 'alerta';
  } else if (recentCount === 1 || totalOccCount >= 1) {
    occPoints = 6;
    occSeverity = 'atencao';
  }

  const occIndicator: PredictiveRiskIndicator = {
    id: 'ocorrencias',
    label: 'Ocorrências Recentes',
    points: occPoints,
    maxPoints: 20,
    valueLabel: `${recentCount} recente(s) (${totalOccCount} total)`,
    detail:
      recentCount > 0
        ? `${recentCount} ocorrência(s) nos últimos 60 dias`
        : totalOccCount > 0
        ? `${totalOccCount} ocorrência(s) anterior(es) no histórico`
        : 'Nenhuma ocorrência disciplinar',
    severity: occSeverity,
  };

  // --- INDICADOR 4: Notas Abaixo da Média na Síntese Bimestral (0..20 pts) ---
  const belowAverageDisciplines: PredictiveRiskEvaluation['belowAverageDisciplines'] = [];
  let totalEvaluatedGrades = 0;

  // Prioriza o bimestre mais recente com notas para cada disciplina (evita duplicar mesma disciplina em múltiplos bimestres)
  const sortedSheets = [...synthesisSheets].sort((a, b) =>
    String(b.bimestre || '').localeCompare(String(a.bimestre || ''))
  );
  const seenDisciplineKeys = new Set<string>();

  for (const sheet of sortedSheets) {
    const studentGrades = sheet.notas?.[student.id];
    if (!studentGrades) continue;
    const cutoff = typeof sheet.mediaCorte === 'number' ? sheet.mediaCorte : 5;
    const discMap = new Map((sheet.disciplinas || []).map(d => [d.key, d.nome]));

    for (const [discKey, cell] of Object.entries(studentGrades)) {
      if (seenDisciplineKeys.has(discKey)) continue;
      let numericGrade: number | null =
        typeof cell?.notaNumerica === 'number' && !Number.isNaN(cell.notaNumerica)
          ? cell.notaNumerica
          : null;
      if (numericGrade === null && cell?.valor) {
        const parsed = parseFloat(String(cell.valor).replace(',', '.'));
        if (!Number.isNaN(parsed)) numericGrade = parsed;
      }
      if (numericGrade === null) continue;

      seenDisciplineKeys.add(discKey);
      totalEvaluatedGrades++;
      if (numericGrade < cutoff) {
        belowAverageDisciplines.push({
          bimestre: sheet.bimestre,
          disciplina: discMap.get(discKey) || discKey,
          nota: numericGrade,
          mediaCorte: cutoff,
        });
      }
    }
  }

  const belowCount = belowAverageDisciplines.length;
  let sintesePoints = 0;
  let sinteseSeverity: PredictiveRiskIndicator['severity'] = 'ok';
  if (belowCount >= 4) {
    sintesePoints = 20;
    sinteseSeverity = 'critico';
  } else if (belowCount >= 2) {
    sintesePoints = 13;
    sinteseSeverity = 'alerta';
  } else if (belowCount === 1) {
    sintesePoints = 6;
    sinteseSeverity = 'atencao';
  }

  const sinteseIndicator: PredictiveRiskIndicator = {
    id: 'sintese',
    label: 'Síntese Bimestral (Abaixo da Média)',
    points: sintesePoints,
    maxPoints: 20,
    valueLabel:
      totalEvaluatedGrades === 0
        ? 'Sem notas lançadas'
        : `${belowCount} de ${totalEvaluatedGrades} disc.`,
    detail:
      totalEvaluatedGrades === 0
        ? 'Nenhuma nota bimestral encontrada no ano letivo'
        : belowCount > 0
        ? `Abaixo da média em: ${belowAverageDisciplines
            .slice(0, 3)
            .map(d => `${d.disciplina} (${d.nota.toFixed(1).replace('.', ',')})`)
            .join(', ')}${belowCount > 3 ? ` +${belowCount - 3}` : ''}`
        : `Todas as ${totalEvaluatedGrades} disciplinas na média ou acima`,
    severity: sinteseSeverity,
  };

  // --- SCORE TOTAL & CLASSIFICAÇÃO DETERMINÍSTICA ---
  const score = Math.min(100, freqPoints + gatePoints + occPoints + sintesePoints);

  let riskLevel: RiskLevel = 'baixo';
  if (score >= 60 || attendanceRate < 75 || consecutiveAbsences >= 4) {
    riskLevel = 'critico';
  } else if (score >= 35 || consecutiveAbsences >= 3) {
    riskLevel = 'alto';
  } else if (score >= 15 || consecutiveAbsences === 2) {
    riskLevel = 'moderado';
  } else {
    riskLevel = 'baixo';
  }

  const labels: Record<RiskLevel, string> = {
    baixo: 'Risco Baixo',
    moderado: 'Risco Moderado',
    alto: 'Risco Alto',
    critico: 'Risco Crítico',
  };

  const activeDrivers = [freqIndicator, gateIndicator, occIndicator, sinteseIndicator]
    .filter(ind => ind.points >= 6)
    .map(ind => ind.label);

  const summary =
    activeDrivers.length === 0
      ? 'Estudante com assiduidade, entradas e saídas, convivência e rendimento dentro do esperado.'
      : `Fatores contribuintes: ${activeDrivers.join(' • ')}.`;

  return {
    riskLevel,
    score,
    label: labels[riskLevel],
    summary,
    indicators: [freqIndicator, gateIndicator, occIndicator, sinteseIndicator],
    belowAverageDisciplines,
    earlyExitsCount,
    lateEntriesCount,
    recentOccurrencesCount: recentCount,
  };
}
