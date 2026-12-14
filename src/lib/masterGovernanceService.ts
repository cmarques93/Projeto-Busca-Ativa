import {
  collection,
  getCountFromServer,
  getDocs,
  limit,
  query,
  where,
} from 'firebase/firestore';
import { db } from './firebase';
import { firestoreService, sanitizeDocId } from './firestoreService';
import { planningFirestoreService } from './planningFirestoreService';
import { sinteseFirestoreService } from './sinteseFirestoreService';
import { registrarAuditoria } from './auditService';
import { storageService } from '../data/storageService';
import { DEMO_SCHOOL_ID, getDemoStore, isDemoModeActive } from './demoSimulationStore';
import { GRADE_HORARIOS_PADRAO, type OcorrenciasDatabase } from '../data/ocorrenciasDefaults';
import { createDefaultSchoolCalendar } from '../utils/calendarUtils';
import { salvarCacheOcorrencias, salvarCacheTablets } from './sheetsSyncService';
import { matchesAcademicYear } from './academicYearState';
import type {
  AttendanceRecord,
  BimesterSynthesisSheet,
  GateRecord,
  InterventionCase,
  ParentAlert,
  PlanningDeadline,
  PlanningDocument,
  PrioritizedCurriculumEntry,
  School,
  SchoolCalendarConfig,
  SchoolClass,
  Student,
  TeacherAgendaEntry,
  TeacherScheduleSlot,
  TimetableWorkspace,
  UserAccount,
} from '../types';
import {
  DEFAULT_ACADEMIC_YEAR,
  getSchoolAcademicCycle,
  type AcademicYearStatus,
  type ArchivedYearProtocolInfo,
} from '../types';
import { syncSchoolArchivedYears } from './academicYearState';

// ============================================================================
// MODELOS PADRÃO DE MENSAGENS DE BUSCA ATIVA (FALLBACK QUANDO ESCOLA MODELO NÃO CUSTOMIZOU)
// ============================================================================

export const DEFAULT_BUSCA_ATIVA_TEMPLATES: NonNullable<School['buscaAtivaTemplates']> = [
  {
    id: 'preventivo',
    label: 'Acolhimento Preventivo (1ª/2ª falta)',
    description: 'Contato amigável de prevenção para justificativa e acompanhamento.',
    body: 'Prezado(a) {nome_responsavel}, aqui é da {escola}. Notamos que o(a) estudante {nome_aluno} ({turma}) registrou {faltas_seguidas} falta(s) seguida(s) (taxa atual de frequência: {taxa_frequencia}). Está tudo bem com a família? Pedimos a gentileza de nos retornar para justificativa e apoio pedagógico.',
  },
  {
    id: 'urgente_busca_ativa',
    label: 'Urgente — Busca Ativa (3+ faltas)',
    description: 'Notificação formal de infrequência conforme Resolução SEDUC nº 39/2023.',
    body: 'URGENTE — Prezado(a) {nome_responsavel}, a {escola} comunica que {nome_aluno} ({turma}) acumulou {faltas_seguidas} faltas seguidas, estando com frequência atual de {taxa_frequencia}. Solicitamos contato imediato com a Coordenação/PAAC para regularização e prevenção de encaminhamento ao Conselho Tutelar.',
  },
  {
    id: 'convocacao',
    label: 'Convocação Presencial da Família',
    description: 'Agendamento de reunião presencial com gestão/coordenação.',
    body: 'Prezado(a) {nome_responsavel}, a equipe de Busca Ativa da {escola} solicita seu comparecimento presencial para tratarmos da frequência escolar de {nome_aluno} ({turma} — {faltas_seguidas} falta(s) seguida(s), frequência de {taxa_frequencia}). Favor responder esta mensagem para confirmarmos o melhor horário.',
  },
  {
    id: 'rede_protetiva',
    label: 'Aviso Rede Protetiva (Conselho Tutelar)',
    description: 'Comunicação formal pré-encaminhamento ao Conselho Tutelar / Conviva SP.',
    body: 'NOTIFICAÇÃO FORMAL — {escola}: Prezado(a) {nome_responsavel}, diante da permanência de ausências de {nome_aluno} ({turma}), informamos que, esgotadas as tentativas escolares previstas na Resolução SEDUC nº 39/2023 e no Art. 56 do ECA, a direção formalizará o acompanhamento junto ao Conselho Tutelar. Compareça à unidade escolar com urgência.',
  },
];

// ============================================================================
// 1. TORRE DE CONTROLE MULTI-ESCOLAS — MÉTRICAS OPERACIONAIS E COTAS
// ============================================================================

export type SchoolQuotaLevel = 'saudavel' | 'atencao' | 'alto_volume';

export interface SchoolHealthCardMetrics {
  schoolId: string;
  schoolName: string;
  codeCie?: string;
  city?: string;
  anoVigente: number;
  ano2027Liberado: boolean;
  cycleStatusLabel: string;
  classesCount: number;
  activeStudentsCount: number;
  transferredStudentsCount: number;
  staffCount: number;
  lastOperationalAt: string | null;
  lastOperationalSource: string;
  estimatedDocsCount: number;
  quotaLevel: SchoolQuotaLevel;
  quotaBreakdown: {
    classes: number;
    students: number;
    users: number;
    attendance: number;
    gate: number;
    alerts: number;
    interventions: number;
    planning: number;
    synthesis: number;
    configs: number;
  };
}

const healthCache = new Map<string, { ts: number; data: SchoolHealthCardMetrics }>();
const HEALTH_CACHE_TTL_MS = 180_000; // 3 minutos para proteger cota gratuita

function getStatusShortLabel(status: AcademicYearStatus): string {
  switch (status) {
    case 'vigente':
      return 'Vigente';
    case 'arquivado':
      return 'Arquivado';
    case 'liberado':
      return 'Liberado';
    case 'bloqueado':
      return 'Bloqueado';
    default:
      return 'Vigente';
  }
}

function formatCycleLabel(school: School): {
  anoVigente: number;
  ano2027Liberado: boolean;
  label: string;
} {
  const cycle = getSchoolAcademicCycle(school);
  return {
    anoVigente: cycle.anoVigente,
    ano2027Liberado: cycle.ano2027Liberado,
    label: `2026 ${getStatusShortLabel(cycle.status2026)} • 2027 ${getStatusShortLabel(cycle.status2027)}`,
  };
}

function classifyQuota(totalDocs: number): SchoolQuotaLevel {
  if (totalDocs >= 12000) return 'alto_volume';
  if (totalDocs >= 4000) return 'atencao';
  return 'saudavel';
}

function parseTimestampMs(raw: any): { ms: number; iso: string } {
  if (!raw) return { ms: 0, iso: '' };
  if (typeof raw === 'object' && typeof raw.toDate === 'function') {
    const dt = raw.toDate();
    if (!Number.isNaN(dt.getTime())) return { ms: dt.getTime(), iso: dt.toISOString() };
  }
  if (typeof raw === 'object' && typeof raw.seconds === 'number') {
    const ms = raw.seconds * 1000;
    return { ms, iso: new Date(ms).toISOString() };
  }
  const str = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const dt = new Date(`${str}T12:00:00`);
    if (!Number.isNaN(dt.getTime())) return { ms: dt.getTime(), iso: dt.toISOString() };
  }
  const dt = new Date(str);
  if (!Number.isNaN(dt.getTime())) return { ms: dt.getTime(), iso: dt.toISOString() };
  return { ms: 0, iso: '' };
}

async function safeCount(q: any, fallbackCount = 0): Promise<number> {
  try {
    const snap = await getCountFromServer(q);
    return Number(snap.data().count) || 0;
  } catch {
    return fallbackCount;
  }
}

export async function fetchMultiSchoolHealthMetrics(
  schools: School[],
  forceRefresh = false
): Promise<SchoolHealthCardMetrics[]> {
  if (isDemoModeActive()) {
    const store = getDemoStore();
    return schools.map(school => {
      const cycleInfo = formatCycleLabel(school);
      const isDemoSch = school.id === DEMO_SCHOOL_ID || schools.length === 1;
      const clsCount = isDemoSch ? store.classes.length : 0;
      const activeStu = isDemoSch ? store.students.filter(s => s.status !== 'transferido').length : 0;
      const transStu = isDemoSch ? store.students.filter(s => s.status === 'transferido').length : 0;
      const staff = isDemoSch ? store.users.filter(u => u.role !== 'super_admin').length : 0;

      // Descobre último registro operacional na escola demo
      let bestMs = 0;
      let bestIso: string | null = null;
      let bestSource = 'Sem registros';

      const consider = (raw: any, src: string) => {
        const parsed = parseTimestampMs(raw);
        if (parsed.ms > bestMs) {
          bestMs = parsed.ms;
          bestIso = parsed.iso;
          bestSource = src;
        }
      };

      if (isDemoSch) {
        (store.auditLogs || []).slice(0, 10).forEach(l => consider(l.timestamp, `Auditoria (${l.modulo})`));
        (store.attendance || []).slice(0, 20).forEach(a => consider(a.recordedAt || a.createdAt || a.date, 'Chamada AOE'));
        (store.gate || []).slice(0, 10).forEach(g => consider(g.registeredAt || g.date, 'Entradas & Saídas'));
        (store.planningDocs || []).slice(0, 10).forEach(p => consider(p.atualizadoEm, 'Planejamento'));
        (store.synthesisSheets || []).slice(0, 10).forEach(s => consider(s.atualizadoEm, 'Conselho de Classe'));
      }

      const breakdown = {
        classes: clsCount,
        students: activeStu + transStu,
        users: staff,
        attendance: isDemoSch ? store.attendance.length : 0,
        gate: isDemoSch ? store.gate.length : 0,
        alerts: isDemoSch ? store.alerts.length : 0,
        interventions: isDemoSch ? store.interventions.length : 0,
        planning: isDemoSch ? store.planningDocs.length : 0,
        synthesis: isDemoSch ? store.synthesisSheets.length : 0,
        configs: isDemoSch ? 6 : 1,
      };
      const totalDocs = Object.values(breakdown).reduce((a, b) => a + b, 0);

      return {
        schoolId: school.id,
        schoolName: school.name,
        codeCie: school.codeCie,
        city: school.city,
        anoVigente: cycleInfo.anoVigente,
        ano2027Liberado: cycleInfo.ano2027Liberado,
        cycleStatusLabel: cycleInfo.label,
        classesCount: clsCount,
        activeStudentsCount: activeStu,
        transferredStudentsCount: transStu,
        staffCount: staff,
        lastOperationalAt: bestIso,
        lastOperationalSource: bestSource,
        estimatedDocsCount: totalDocs,
        quotaLevel: classifyQuota(totalDocs),
        quotaBreakdown: breakdown,
      };
    });
  }

  const now = Date.now();
  const results = await Promise.all(
    schools.map(async school => {
      const sId = sanitizeDocId(school.id);
      const cached = healthCache.get(sId);
      if (!forceRefresh && cached && now - cached.ts < HEALTH_CACHE_TTL_MS) {
        // Atualiza ciclo caso tenha mudado recentemente
        const updatedCycle = formatCycleLabel(school);
        return {
          ...cached.data,
          schoolName: school.name,
          codeCie: school.codeCie,
          city: school.city,
          anoVigente: updatedCycle.anoVigente,
          ano2027Liberado: updatedCycle.ano2027Liberado,
          cycleStatusLabel: updatedCycle.label,
        };
      }

      const cycleInfo = formatCycleLabel(school);

      // Usa getCountFromServer (baixíssimo consumo de cota!) + amostra pequena de audit_logs/chamadas para última data
      const [
        classesCount,
        totalStudentsCount,
        transferredCount,
        usersCount,
        attendanceCount,
        gateCount,
        alertsCount,
        interventionsCount,
        planningCount,
        synthesisCount,
        recentAuditSnap,
        recentAttSnap,
      ] = await Promise.all([
        safeCount(query(collection(db, 'classes'), where('schoolId', '==', sId))),
        safeCount(query(collection(db, 'students'), where('schoolId', '==', sId))),
        safeCount(
          query(collection(db, 'students'), where('schoolId', '==', sId), where('status', '==', 'transferido'))
        ),
        safeCount(query(collection(db, 'users'), where('schoolId', '==', sId))),
        safeCount(query(collection(db, 'attendance_records'), where('schoolId', '==', sId))),
        safeCount(query(collection(db, 'gate_records'), where('schoolId', '==', sId))),
        safeCount(query(collection(db, 'alerts'), where('schoolId', '==', sId))),
        safeCount(query(collection(db, 'interventions'), where('schoolId', '==', sId))),
        safeCount(collection(db, 'schools', sId, 'planejamento_docs')),
        safeCount(collection(db, 'schools', sId, 'sintese_bimestral')),
        getDocs(query(collection(db, 'audit_logs'), where('schoolId', '==', sId), limit(20))).catch(() => null),
        getDocs(query(collection(db, 'attendance_records'), where('schoolId', '==', sId), limit(15))).catch(() => null),
      ]);

      let bestMs = 0;
      let bestIso: string | null = null;
      let bestSource = 'Sem atividade registrada';

      const consider = (raw: any, src: string) => {
        const parsed = parseTimestampMs(raw);
        if (parsed.ms > bestMs) {
          bestMs = parsed.ms;
          bestIso = parsed.iso;
          bestSource = src;
        }
      };

      if (recentAuditSnap) {
        recentAuditSnap.docs.forEach(d => {
          const data = d.data() as Record<string, any>;
          consider(data.timestamp, `Auditoria (${data.modulo || 'sistema'})`);
        });
      }
      if (recentAttSnap) {
        recentAttSnap.docs.forEach(d => {
          const data = d.data() as Record<string, any>;
          consider(data.recordedAt || data.createdAt || data.date, 'Diário / Chamada');
        });
      }
      if (!bestIso && school.createdAt) {
        consider(school.createdAt, 'Cadastro da Unidade');
      }

      const activeStudentsCount = Math.max(0, totalStudentsCount - transferredCount);
      const breakdown = {
        classes: classesCount,
        students: totalStudentsCount,
        users: usersCount,
        attendance: attendanceCount,
        gate: gateCount,
        alerts: alertsCount,
        interventions: interventionsCount,
        planning: planningCount,
        synthesis: synthesisCount,
        configs: 6,
      };
      const totalDocs = Object.values(breakdown).reduce((a, b) => a + b, 0);

      const metric: SchoolHealthCardMetrics = {
        schoolId: school.id,
        schoolName: school.name,
        codeCie: school.codeCie,
        city: school.city,
        anoVigente: cycleInfo.anoVigente,
        ano2027Liberado: cycleInfo.ano2027Liberado,
        cycleStatusLabel: cycleInfo.label,
        classesCount,
        activeStudentsCount,
        transferredStudentsCount: transferredCount,
        staffCount: usersCount,
        lastOperationalAt: bestIso,
        lastOperationalSource: bestSource,
        estimatedDocsCount: totalDocs,
        quotaLevel: classifyQuota(totalDocs),
        quotaBreakdown: breakdown,
      };

      healthCache.set(sId, { ts: now, data: metric });
      return metric;
    })
  );

  return results;
}

export function clearMultiSchoolHealthCache(): void {
  healthCache.clear();
}

// ============================================================================
// 2. ASSISTENTE DE IMPLANTAÇÃO RÁPIDA DE NOVA ESCOLA (ONBOARDING EM 1 MINUTO)
// ============================================================================

export interface QuickOnboardingOptions {
  newSchool: School;
  templateSchoolId?: string; // '__PEI_DEFAULT__' ou ID de uma escola existente
  cloneTemplateConfig: boolean;
  seedInitialClasses: boolean;
  firstAdminName?: string;
  firstAdminEmail?: string;
  operatorName?: string;
}

export interface QuickOnboardingResult {
  school: School;
  clonedSummary: string[];
  adminCreated?: UserAccount;
}

export async function provisionNewSchoolWithOnboarding(
  opts: QuickOnboardingOptions
): Promise<QuickOnboardingResult> {
  const {
    newSchool,
    templateSchoolId,
    cloneTemplateConfig,
    seedInitialClasses,
    firstAdminName,
    firstAdminEmail,
    operatorName,
  } = opts;

  const schId = newSchool.id;
  const targetYear = getSchoolAcademicCycle(newSchool).anoVigente;
  const clonedSummary: string[] = [];

  const normalizedAdminEmail = firstAdminEmail?.trim().toLowerCase() || '';
  const finalAuthorizedEmails = Array.from(
    new Set([
      ...(newSchool.authorizedEmails || []),
      ...(normalizedAdminEmail ? [normalizedAdminEmail] : []),
    ])
  );

  // Blindagem do Modo Simulação: nunca grava nova escola no Firestore ou localStorage de produção
  if (isDemoModeActive()) {
    const demoSchoolToSave: School = {
      ...newSchool,
      authorizedEmails: finalAuthorizedEmails.length > 0 ? finalAuthorizedEmails : undefined,
      buscaAtivaTemplates: cloneTemplateConfig ? [...DEFAULT_BUSCA_ATIVA_TEMPLATES] : undefined,
    };
    const store = getDemoStore();
    store.schools = [...store.schools.filter(s => s.id !== demoSchoolToSave.id), demoSchoolToSave];
    if (cloneTemplateConfig) {
      clonedSummary.push('Configurações padrão PEI aplicadas em memória (Modo Simulação)');
    }
    let demoAdmin: UserAccount | undefined;
    if (normalizedAdminEmail && normalizedAdminEmail.includes('@')) {
      demoAdmin = {
        id: `usr-demo-admin-${Date.now().toString(36)}`,
        name: (firstAdminName || newSchool.directorName || 'Direção / Administrador Escolar').trim(),
        username: normalizedAdminEmail,
        email: normalizedAdminEmail,
        role: 'admin_escola',
        roleLabel: 'Administrador da Unidade Escolar',
        schoolId: demoSchoolToSave.id,
        active: true,
        createdAt: new Date().toISOString(),
      };
      store.users.push(demoAdmin);
      clonedSummary.push(`1º Admin Escolar em simulação (${normalizedAdminEmail})`);
    }
    return {
      school: demoSchoolToSave,
      clonedSummary,
      adminCreated: demoAdmin,
    };
  }

  let buscaAtivaTemplates = [...DEFAULT_BUSCA_ATIVA_TEMPLATES];
  let sourceOcorrencias: Partial<OcorrenciasDatabase> | null = null;
  let sourceTablets: any = null;
  let sourceTimetable: TimetableWorkspace | null = null;
  let sourceCalendar: SchoolCalendarConfig | null = null;

  if (cloneTemplateConfig) {
    if (templateSchoolId && templateSchoolId !== '__PEI_DEFAULT__') {
      const existingSchools = storageService.getSchools();
      const tplSchool = existingSchools.find(s => s.id === templateSchoolId);
      if (tplSchool?.buscaAtivaTemplates && tplSchool.buscaAtivaTemplates.length > 0) {
        buscaAtivaTemplates = tplSchool.buscaAtivaTemplates.map(t => ({ ...t }));
      }
      const [oc, tab, ws, cal] = await Promise.all([
        firestoreService.getOcorrencias(templateSchoolId, false, targetYear).catch(() => null),
        firestoreService.getTablets(templateSchoolId, false).catch(() => null),
        firestoreService.getTimetableWorkspace(templateSchoolId, targetYear).catch(() => null),
        firestoreService.getSchoolCalendar(templateSchoolId, targetYear).catch(() => null),
      ]);
      sourceOcorrencias = oc;
      sourceTablets = tab;
      sourceTimetable = ws;
      sourceCalendar = cal;
    }
  }

  // 1. Salvar documento da nova escola (incluindo modelos de Busca Ativa e e-mail autorizado do 1º admin)
  const schoolToSave: School = {
    ...newSchool,
    authorizedEmails: finalAuthorizedEmails.length > 0 ? finalAuthorizedEmails : undefined,
    buscaAtivaTemplates: cloneTemplateConfig ? buscaAtivaTemplates : undefined,
  };

  storageService.saveSchool(schoolToSave);
  await firestoreService.saveSchool(schoolToSave);

  if (cloneTemplateConfig) {
    // 2. Clonar horários de sinal PEI + tipos de ocorrência + medidas + auxílios (SEM nenhum dado de aluno/ocorrência real!)
    const gradeHorarios =
      Array.isArray(sourceOcorrencias?.gradeHorarios) && sourceOcorrencias!.gradeHorarios!.length > 0
        ? sourceOcorrencias!.gradeHorarios!
        : GRADE_HORARIOS_PADRAO;

    const aulasPadrao =
      Array.isArray(sourceOcorrencias?.aulas) && sourceOcorrencias!.aulas!.length > 0
        ? sourceOcorrencias!.aulas!
        : gradeHorarios.filter(h => h.tipo === 'aula').map(h => h.nome);

    const ocorrenciasTipos =
      Array.isArray(sourceOcorrencias?.ocorrencias) && sourceOcorrencias!.ocorrencias!.length > 0
        ? sourceOcorrencias!.ocorrencias!
        : [
            'Indisciplina / Conversas paralelas constantes',
            'Uso indevido de celular em sala (Lei Estadual SP)',
            'Desrespeito a colega ou servidor',
            'Descumprimento de atividades pedagógicas',
            'Saída de sala sem autorização',
            'Conflito / Bullying (Atenção Conviva SP)',
            'Dano ao patrimônio escolar',
          ];

    const medidasTipos =
      Array.isArray(sourceOcorrencias?.medidas) && sourceOcorrencias!.medidas!.length > 0
        ? sourceOcorrencias!.medidas!
        : [
            'Diálogo orientador e registro reflexivo',
            'Mediação restaurativa com professor tutor / PAAC',
            'Comunicação formal aos responsáveis legais',
            'Convocação presencial da família',
            'Encaminhamento ao Conviva SP / Equipe Gestora',
          ];

    const auxilioTipos =
      Array.isArray(sourceOcorrencias?.auxilio) && sourceOcorrencias!.auxilio!.length > 0
        ? sourceOcorrencias!.auxilio!
        : ['Coordenação / PAAC', 'Vice-Direção', 'Professor Tutor', 'Mediação Conviva', 'Sem auxílio imediato'];

    const newOcorrenciasDb: OcorrenciasDatabase = {
      estudantes: [],
      professores: [],
      turmasPersonalizadas: [],
      ocorrencias: ocorrenciasTipos,
      medidas: medidasTipos,
      aulas: aulasPadrao,
      gradeHorarios,
      auxilio: auxilioTipos,
      registros: [],
      tratativasFamilia: [],
    };
    salvarCacheOcorrencias(newOcorrenciasDb, schId);
    await firestoreService.saveOcorrencias(newOcorrenciasDb, schId, targetYear);
    clonedSummary.push(
      `Horários de sinal PEI (${gradeHorarios.length} faixas) e ${ocorrenciasTipos.length} tipos de ocorrência`
    );

    // 3. Clonar horários/estrutura base de equipamentos/tablets (SEM reservas antigas)
    const horariosTablets =
      Array.isArray(sourceTablets?.horarios) && sourceTablets.horarios.length > 0
        ? sourceTablets.horarios
        : gradeHorarios.filter(h => h.tipo === 'aula').map(h => `${h.nome} (${h.inicio} - ${h.fim})`);
    const newTabletsPayload = {
      turmas: [],
      horarios: horariosTablets,
      feriados: Array.isArray(sourceTablets?.feriados) ? sourceTablets.feriados : [],
      maxTablets: Number(sourceTablets?.maxTablets) || 23,
      equipamentos: [],
      agendamentos: [],
    };
    salvarCacheTablets(newTabletsPayload, schId);
    await firestoreService.saveTablets(newTabletsPayload, schId);

    // 4. Clonar critérios de ATPC / ATPCA, períodos e matriz curricular base (SEM docentes ou células antigas)
    const defaultWs = storageService.getTimetableWorkspace(schId, targetYear);
    const clonedWorkspace: TimetableWorkspace = {
      ...defaultWs,
      schoolId: schId,
      activeYear: targetYear,
      periods:
        sourceTimetable?.periods && sourceTimetable.periods.length > 0
          ? sourceTimetable.periods.map(p => ({ ...p }))
          : defaultWs.periods,
      atpcaRules:
        sourceTimetable?.atpcaRules && sourceTimetable.atpcaRules.length > 0
          ? sourceTimetable.atpcaRules.map(r => ({ ...r }))
          : defaultWs.atpcaRules,
      criteriaByYear: sourceTimetable?.criteriaByYear
        ? JSON.parse(JSON.stringify(sourceTimetable.criteriaByYear))
        : defaultWs.criteriaByYear,
      gradeCurriculum: sourceTimetable?.gradeCurriculum
        ? JSON.parse(JSON.stringify(sourceTimetable.gradeCurriculum))
        : defaultWs.gradeCurriculum,
      teachers: [],
      matrix: [],
      cells: [],
      substitutions: [],
      substitutionPlans: [],
      updatedAt: new Date().toISOString(),
      updatedBy: operatorName || 'Master Global',
    };
    storageService.saveTimetableWorkspace(clonedWorkspace, false, schId, targetYear);
    await firestoreService.saveTimetableWorkspace(clonedWorkspace, schId, targetYear);
    clonedSummary.push(
      `Critérios de ATPC/ATPCA (${clonedWorkspace.atpcaRules.length} regras) e grade horária base`
    );

    // 5. Clonar calendário letivo base
    const baseCalendar: SchoolCalendarConfig = sourceCalendar
      ? {
          ...JSON.parse(JSON.stringify(sourceCalendar)),
          schoolId: schId,
          year: targetYear,
          updatedAt: new Date().toISOString(),
        }
      : createDefaultSchoolCalendar(targetYear, schId);
    storageService.saveSchoolCalendar(baseCalendar, schId, targetYear);
    await firestoreService.saveSchoolCalendar(baseCalendar, schId, targetYear);
    clonedSummary.push(`Modelos de mensagens de Busca Ativa (${buscaAtivaTemplates.length} templates)`);
  }

  // 6. Criar turmas iniciais padrão se marcado
  if (seedInitialClasses) {
    const seedClasses: SchoolClass[] = [
      { id: `6A-${schId.substring(0, 6)}`, name: '6º Ano A', grade: '6º Ano', shift: 'Integral', totalStudents: 30, presentToday: 0, absentToday: 0, attendanceRateToday: 100, studentsAtRiskCount: 0, schoolId: schId, anoLetivo: targetYear },
      { id: `7A-${schId.substring(0, 6)}`, name: '7º Ano A', grade: '7º Ano', shift: 'Integral', totalStudents: 30, presentToday: 0, absentToday: 0, attendanceRateToday: 100, studentsAtRiskCount: 0, schoolId: schId, anoLetivo: targetYear },
      { id: `8A-${schId.substring(0, 6)}`, name: '8º Ano A', grade: '8º Ano', shift: 'Integral', totalStudents: 30, presentToday: 0, absentToday: 0, attendanceRateToday: 100, studentsAtRiskCount: 0, schoolId: schId, anoLetivo: targetYear },
      { id: `9A-${schId.substring(0, 6)}`, name: '9º Ano A', grade: '9º Ano', shift: 'Integral', totalStudents: 30, presentToday: 0, absentToday: 0, attendanceRateToday: 100, studentsAtRiskCount: 0, schoolId: schId, anoLetivo: targetYear },
      { id: `1EM-${schId.substring(0, 6)}`, name: '1ª Série A', grade: '1ª Série EM', shift: 'Integral', totalStudents: 32, presentToday: 0, absentToday: 0, attendanceRateToday: 100, studentsAtRiskCount: 0, schoolId: schId, anoLetivo: targetYear },
    ];
    storageService.setClasses(seedClasses, schId);
    for (const sc of seedClasses) {
      await firestoreService.saveClass(sc, schId, targetYear);
    }
    clonedSummary.push(`${seedClasses.length} turmas iniciais padrão`);
  }

  // 7. Cadastrar primeiro Administrador Escolar (admin_escola) já vinculado pelo E-mail Google
  let adminCreated: UserAccount | undefined;
  if (normalizedAdminEmail && normalizedAdminEmail.includes('@')) {
    const adminUser = storageService.createUser({
      name: (firstAdminName || newSchool.directorName || 'Direção / Administrador Escolar').trim(),
      username: normalizedAdminEmail,
      email: normalizedAdminEmail,
      role: 'admin_escola',
      schoolId: schId,
      active: true,
    });
    await firestoreService.saveUser(adminUser, schId);
    adminCreated = adminUser;
    clonedSummary.push(`1º Admin Escolar (${normalizedAdminEmail})`);
  }

  clearMultiSchoolHealthCache();

  void registrarAuditoria(
    'IMPLANTOU_NOVA_ESCOLA',
    'painel_master',
    schId,
    `Implantação rápida da unidade ${schoolToSave.name} (Ano ${targetYear}). Itens aplicados: ${clonedSummary.join('; ') || 'cadastro básico'}.`,
    { schoolId: schId }
  );

  return {
    school: schoolToSave,
    clonedSummary,
    adminCreated,
  };
}

// ============================================================================
// 3. EXPORTAÇÃO DE ARQUIVO HISTÓRICO ANUAL (SNAPSHOT JSON) & RESTAURAÇÃO SEGURA
// ============================================================================

export interface AnnualArchiveSnapshotV1 {
  snapshotFormat: 'eduscope360_annual_archive_v1';
  fileName?: string;
  exportedAt: string;
  exportedBy: string;
  schoolId: string;
  schoolName: string;
  schoolCie?: string;
  academicYear: number;
  summary: {
    classes: number;
    students: number;
    users: number;
    attendanceRecords: number;
    gateRecords: number;
    alerts: number;
    interventions: number;
    ocorrencias: number;
    tratativasFamilia: number;
    tabletsAgendamentos: number;
    tabletsEquipamentos: number;
    planningDocs: number;
    planningDeadlines: number;
    curricula?: number;
    teacherAgenda?: number;
    synthesisSheets: number;
    hasCalendar: boolean;
    hasTimetableWorkspace: boolean;
  };
  data: {
    school: School;
    classes: SchoolClass[];
    students: Student[];
    users: UserAccount[];
    attendanceRecords: AttendanceRecord[];
    gateRecords: GateRecord[];
    alerts: ParentAlert[];
    interventions: InterventionCase[];
    ocorrencias: OcorrenciasDatabase | null;
    tablets: any;
    calendar: SchoolCalendarConfig | null;
    teacherSchedules: TeacherScheduleSlot[];
    timetableWorkspace: TimetableWorkspace | null;
    planningDocs: PlanningDocument[];
    planningDeadlines: PlanningDeadline[];
    curricula?: PrioritizedCurriculumEntry[];
    teacherAgenda?: TeacherAgendaEntry[];
    synthesisSheets: BimesterSynthesisSheet[];
  };
}

function slugify(text: string): string {
  return String(text || 'escola')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .slice(0, 48);
}

export async function exportSchoolAnnualSnapshotJson(params: {
  school: School;
  academicYear: number;
  operatorName?: string;
}): Promise<AnnualArchiveSnapshotV1> {
  const { school, academicYear, operatorName } = params;
  const sId = school.id;

  let classes: SchoolClass[] = [];
  let students: Student[] = [];
  let users: UserAccount[] = [];
  let attendanceRecords: AttendanceRecord[] = [];
  let gateRecords: GateRecord[] = [];
  let alerts: ParentAlert[] = [];
  let interventions: InterventionCase[] = [];
  let ocorrencias: OcorrenciasDatabase | null = null;
  let tablets: any = null;
  let calendar: SchoolCalendarConfig | null = null;
  let teacherSchedules: TeacherScheduleSlot[] = [];
  let timetableWorkspace: TimetableWorkspace | null = null;
  let planningDocs: PlanningDocument[] = [];
  let planningDeadlines: PlanningDeadline[] = [];
  let curricula: PrioritizedCurriculumEntry[] = [];
  let teacherAgenda: TeacherAgendaEntry[] = [];
  let synthesisSheets: BimesterSynthesisSheet[] = [];

  if (isDemoModeActive()) {
    const store = getDemoStore();
    classes = [...store.classes];
    students = [...store.students];
    users = store.users.filter(u => u.role !== 'super_admin' && matchesAcademicYear(u.anoLetivo, academicYear));
    attendanceRecords = [...store.attendance];
    gateRecords = [...store.gate];
    alerts = [...store.alerts];
    interventions = [...store.interventions];
    ocorrencias = JSON.parse(JSON.stringify(store.ocorrencias));
    tablets = JSON.parse(JSON.stringify(store.tablets));
    calendar = JSON.parse(JSON.stringify(store.calendar));
    teacherSchedules = [...store.teacherSchedules];
    const wsByYear = store.timetableWorkspaceByYear?.[academicYear] || store.timetableWorkspace;
    timetableWorkspace = JSON.parse(JSON.stringify(wsByYear));
    planningDocs = store.planningDocs.filter(d => matchesAcademicYear(d.anoLetivo, academicYear));
    planningDeadlines = store.deadlines.filter(dl => matchesAcademicYear(dl.anoLetivo, academicYear));
    curricula = store.curricula.filter(c => matchesAcademicYear(c.anoLetivo, academicYear));
    teacherAgenda = store.agendaEntries.filter(a => matchesAcademicYear(a.anoLetivo, academicYear));
    synthesisSheets = store.synthesisSheets.filter(s => matchesAcademicYear(s.anoLetivo, academicYear));
  } else {
    const [
      cls,
      stu,
      usr,
      att,
      gt,
      al,
      iv,
      oc,
      tab,
      cal,
      sched,
      ws,
      pDocs,
      pDeadlines,
      pCurricula,
      pAgenda,
      sSheets,
    ] = await Promise.all([
      firestoreService.getClasses(sId, academicYear).catch(() => []),
      firestoreService.getStudents(sId, academicYear).catch(() => []),
      firestoreService.getUsers(sId).catch(() => []),
      firestoreService.getAttendanceRecords(undefined, sId, true, academicYear).catch(() => []),
      firestoreService.getGateRecords(undefined, sId, academicYear).catch(() => []),
      firestoreService.getAlerts(sId, academicYear).catch(() => []),
      firestoreService.getInterventions(sId, academicYear).catch(() => []),
      firestoreService.getOcorrencias(sId, true, academicYear).catch(() => null),
      firestoreService.getTablets(sId, true, academicYear).catch(() => null),
      firestoreService.getSchoolCalendar(sId, academicYear).catch(() => null),
      firestoreService.getTeacherSchedules(sId, academicYear).catch(() => []),
      firestoreService.getTimetableWorkspace(sId, academicYear).catch(() => null),
      planningFirestoreService.fetchDocuments(sId, true).catch(() => []),
      planningFirestoreService.fetchDeadlines(sId, true).catch(() => []),
      planningFirestoreService.fetchCurricula(sId, true).catch(() => []),
      planningFirestoreService.fetchAgenda(sId, true).catch(() => []),
      sinteseFirestoreService.fetchSheets(sId, true).catch(() => []),
    ]);

    classes = cls;
    students = stu;
    users = usr.filter(u => u.role !== 'super_admin' && matchesAcademicYear(u.anoLetivo, academicYear));
    attendanceRecords = att;
    gateRecords = gt;
    alerts = al;
    interventions = iv;
    ocorrencias = oc;
    tablets = tab;
    calendar = cal;
    teacherSchedules = sched;
    timetableWorkspace = ws;
    planningDocs = pDocs.filter(d => matchesAcademicYear(d.anoLetivo, academicYear));
    planningDeadlines = pDeadlines.filter(d => matchesAcademicYear(d.anoLetivo, academicYear));
    curricula = pCurricula.filter(c => matchesAcademicYear(c.anoLetivo, academicYear));
    teacherAgenda = pAgenda.filter(a => matchesAcademicYear(a.anoLetivo, academicYear));
    synthesisSheets = sSheets.filter(s => matchesAcademicYear(s.anoLetivo, academicYear));
  }

  const snapshot: AnnualArchiveSnapshotV1 = {
    snapshotFormat: 'eduscope360_annual_archive_v1',
    exportedAt: new Date().toISOString(),
    exportedBy: operatorName || 'Master Global',
    schoolId: sId,
    schoolName: school.name,
    schoolCie: school.codeCie,
    academicYear,
    summary: {
      classes: classes.length,
      students: students.length,
      users: users.length,
      attendanceRecords: attendanceRecords.length,
      gateRecords: gateRecords.length,
      alerts: alerts.length,
      interventions: interventions.length,
      ocorrencias: Array.isArray(ocorrencias?.registros) ? ocorrencias!.registros.length : 0,
      tratativasFamilia: Array.isArray(ocorrencias?.tratativasFamilia) ? ocorrencias!.tratativasFamilia.length : 0,
      tabletsAgendamentos: Array.isArray(tablets?.agendamentos) ? tablets.agendamentos.length : 0,
      tabletsEquipamentos: Array.isArray(tablets?.equipamentos) ? tablets.equipamentos.length : 0,
      planningDocs: planningDocs.length,
      planningDeadlines: planningDeadlines.length,
      curricula: curricula.length,
      teacherAgenda: teacherAgenda.length,
      synthesisSheets: synthesisSheets.length,
      hasCalendar: Boolean(calendar),
      hasTimetableWorkspace: Boolean(timetableWorkspace),
    },
    data: {
      school,
      classes,
      students,
      users,
      attendanceRecords,
      gateRecords,
      alerts,
      interventions,
      ocorrencias,
      tablets,
      calendar,
      teacherSchedules,
      timetableWorkspace,
      planningDocs,
      planningDeadlines,
      curricula,
      teacherAgenda,
      synthesisSheets,
    },
  };

  const todayIso = new Date().toISOString().slice(0, 10);
  const fileName = `Arquivo_Historico_${slugify(school.name)}_${academicYear}_${todayIso}.json`;
  snapshot.fileName = fileName;

  const jsonStr = JSON.stringify(snapshot, null, 2);
  const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  void registrarAuditoria(
    'EXPORTOU_ARQUIVO_HISTORICO',
    'painel_master',
    `${sId}_${academicYear}`,
    `Exportação do Arquivo Histórico Anual (.json) de ${school.name} (Ano ${academicYear}): ${classes.length} turmas, ${students.length} alunos, ${attendanceRecords.length} chamadas, ${snapshot.summary.ocorrencias} ocorrências, ${planningDocs.length} planejamentos e ${synthesisSheets.length} sínteses.`,
    { schoolId: sId }
  );

  return snapshot;
}

// ============================================================================
// 4. CONTROLE DE STATUS DOS ANOS LETIVOS (ARQUIVAR 2026 / LIBERAR 2027 / REABRIR 2026)
// ============================================================================

function generateArchiveProtocolCode(year: number): string {
  const randomPart = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `ARQ-${year}-${randomPart}`;
}

export async function archiveAcademicYear2026(params: {
  school: School;
  operatorName: string;
}): Promise<{
  school: School;
  protocol: ArchivedYearProtocolInfo;
  snapshot: AnnualArchiveSnapshotV1;
}> {
  const { school, operatorName } = params;
  // 1. Dispara automaticamente o download do Arquivo Histórico Anual de 2026 (.json) ANTES de arquivar
  const snapshot = await exportSchoolAnnualSnapshotJson({
    school,
    academicYear: 2026,
    operatorName,
  });

  const nowIso = new Date().toISOString();
  const protocolCode = generateArchiveProtocolCode(2026);
  const currentCycle = getSchoolAcademicCycle(school);
  const nextStatus2027: AcademicYearStatus =
    currentCycle.status2027 === 'bloqueado' ? 'bloqueado' : currentCycle.status2027;

  const protocol: ArchivedYearProtocolInfo = {
    protocol: protocolCode,
    archivedAt: nowIso,
    archivedBy: operatorName || 'Direção Escolar',
    fileName: snapshot.fileName,
  };

  const updatedSchool: School = {
    ...school,
    ciclo2026EncerradoEm: nowIso,
    yearStatuses: {
      ...(school.yearStatuses || {}),
      '2026': 'arquivado',
      '2027': nextStatus2027,
    },
    archivedProtocols: {
      ...(school.archivedProtocols || {}),
      '2026': protocol,
    },
  };

  syncSchoolArchivedYears(updatedSchool);
  storageService.saveSchool(updatedSchool);
  await firestoreService.saveSchool(updatedSchool);
  clearMultiSchoolHealthCache();

  void registrarAuditoria(
    'ARQUIVOU_ANO_LETIVO_2026',
    'virada_ano_letivo',
    `${school.id}_2026`,
    `Ano letivo 2026 arquivado em modo somente consulta por ${operatorName}. Protocolo: ${protocolCode}. Backup baixado: ${snapshot.fileName || 'Arquivo_Historico_2026.json'} (${snapshot.summary.classes} turmas, ${snapshot.summary.students} estudantes, ${snapshot.summary.attendanceRecords} chamadas, ${snapshot.summary.ocorrencias} ocorrências).`,
    { schoolId: school.id }
  );

  return { school: updatedSchool, protocol, snapshot };
}

export async function releaseAcademicYear2027(params: {
  school: School;
  operatorName: string;
  perfilAcesso2027?: 'apenas_gestao_master' | 'toda_escola';
  promoteToVigente?: boolean;
}): Promise<School> {
  const { school, operatorName, perfilAcesso2027, promoteToVigente = false } = params;
  const currentCycle = getSchoolAcademicCycle(school);
  const nextStatus2027: AcademicYearStatus = promoteToVigente ? 'vigente' : 'liberado';

  const updatedSchool: School = {
    ...school,
    ano2027Liberado: true,
    anoVigente: promoteToVigente ? 2027 : currentCycle.anoVigente,
    perfilAcesso2027: perfilAcesso2027 || school.perfilAcesso2027 || 'apenas_gestao_master',
    yearStatuses: {
      ...(school.yearStatuses || {}),
      '2026': currentCycle.status2026,
      '2027': nextStatus2027,
    },
  };

  syncSchoolArchivedYears(updatedSchool);
  storageService.saveSchool(updatedSchool);
  await firestoreService.saveSchool(updatedSchool);
  clearMultiSchoolHealthCache();

  void registrarAuditoria(
    promoteToVigente ? 'ATIVOU_ANO_LETIVO_2027_VIGENTE' : 'LIBEROU_ANO_LETIVO_2027',
    'virada_ano_letivo',
    `${school.id}_2027`,
    `Ano letivo 2027 alterado para "${nextStatus2027}" por ${operatorName} (acesso: ${updatedSchool.perfilAcesso2027}).`,
    { schoolId: school.id }
  );

  return updatedSchool;
}

export async function reopenAcademicYear2026(params: {
  school: School;
  operatorName: string;
  justification: string;
}): Promise<School> {
  const { school, operatorName, justification } = params;
  const cleanJustification = justification.trim();
  if (!cleanJustification) {
    throw new Error('Informe a justificativa para reabertura auditada de 2026.');
  }

  const nowIso = new Date().toISOString();
  const currentCycle = getSchoolAcademicCycle(school);
  const prevProtocol = school.archivedProtocols?.['2026'];

  const updatedSchool: School = {
    ...school,
    anoVigente: currentCycle.anoVigente === 2027 ? 2027 : 2026,
    yearStatuses: {
      ...(school.yearStatuses || {}),
      '2026': 'vigente',
      '2027': currentCycle.status2027,
    },
    archivedProtocols: {
      ...(school.archivedProtocols || {}),
      '2026': {
        protocol: prevProtocol?.protocol || generateArchiveProtocolCode(2026),
        archivedAt: prevProtocol?.archivedAt || nowIso,
        archivedBy: prevProtocol?.archivedBy || operatorName,
        fileName: prevProtocol?.fileName,
        reopenedAt: nowIso,
        reopenedBy: operatorName || 'Master Global',
        reopenReason: cleanJustification,
      },
    },
  };

  syncSchoolArchivedYears(updatedSchool);
  storageService.saveSchool(updatedSchool);
  await firestoreService.saveSchool(updatedSchool);
  clearMultiSchoolHealthCache();

  void registrarAuditoria(
    'REABRIU_ANO_LETIVO_2026',
    'virada_ano_letivo',
    `${school.id}_2026`,
    `Reabertura pontual e auditada do Ano Letivo 2026 autorizada por ${operatorName}. Justificativa: ${cleanJustification}.`,
    { schoolId: school.id }
  );

  return updatedSchool;
}

export interface BackupInspectionPreview {
  valid: boolean;
  error?: string;
  format: 'annual_archive_v1' | 'legacy_combined' | 'legacy_ocorrencias' | 'legacy_tablets';
  formatLabel: string;
  fileName: string;
  originSchoolId?: string;
  originSchoolName?: string;
  academicYear?: number;
  exportedAt?: string;
  exportedBy?: string;
  counts: {
    classes: number;
    students: number;
    users: number;
    attendanceRecords: number;
    gateRecords: number;
    alerts: number;
    interventions: number;
    ocorrencias: number;
    tratativasFamilia: number;
    tabletsAgendamentos: number;
    tabletsEquipamentos: number;
    planningDocs: number;
    synthesisSheets: number;
    hasCalendar: boolean;
    hasTimetableWorkspace: boolean;
  };
  rawPayload: any;
}

export function inspectBackupJsonText(rawText: string, fileName: string): BackupInspectionPreview {
  let parsed: any;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      valid: false,
      error: 'O arquivo não contém um JSON válido. Verifique se o arquivo .json não foi corrompido.',
      format: 'annual_archive_v1',
      formatLabel: 'Inválido',
      fileName,
      counts: {
        classes: 0,
        students: 0,
        users: 0,
        attendanceRecords: 0,
        gateRecords: 0,
        alerts: 0,
        interventions: 0,
        ocorrencias: 0,
        tratativasFamilia: 0,
        tabletsAgendamentos: 0,
        tabletsEquipamentos: 0,
        planningDocs: 0,
        synthesisSheets: 0,
        hasCalendar: false,
        hasTimetableWorkspace: false,
      },
      rawPayload: null,
    };
  }

  // Formato 1: Snapshot Histórico Anual completo (v1)
  if (parsed?.snapshotFormat === 'eduscope360_annual_archive_v1' && parsed?.data) {
    const d = parsed.data;
    return {
      valid: true,
      format: 'annual_archive_v1',
      formatLabel: 'Arquivo Histórico Anual Completo (v1)',
      fileName,
      originSchoolId: parsed.schoolId,
      originSchoolName: parsed.schoolName || d.school?.name,
      academicYear: Number(parsed.academicYear) || DEFAULT_ACADEMIC_YEAR,
      exportedAt: parsed.exportedAt,
      exportedBy: parsed.exportedBy,
      counts: {
        classes: Array.isArray(d.classes) ? d.classes.length : 0,
        students: Array.isArray(d.students) ? d.students.length : 0,
        users: Array.isArray(d.users) ? d.users.length : 0,
        attendanceRecords: Array.isArray(d.attendanceRecords) ? d.attendanceRecords.length : 0,
        gateRecords: Array.isArray(d.gateRecords) ? d.gateRecords.length : 0,
        alerts: Array.isArray(d.alerts) ? d.alerts.length : 0,
        interventions: Array.isArray(d.interventions) ? d.interventions.length : 0,
        ocorrencias: Array.isArray(d.ocorrencias?.registros) ? d.ocorrencias.registros.length : 0,
        tratativasFamilia: Array.isArray(d.ocorrencias?.tratativasFamilia) ? d.ocorrencias.tratativasFamilia.length : 0,
        tabletsAgendamentos: Array.isArray(d.tablets?.agendamentos) ? d.tablets.agendamentos.length : 0,
        tabletsEquipamentos: Array.isArray(d.tablets?.equipamentos) ? d.tablets.equipamentos.length : 0,
        planningDocs: Array.isArray(d.planningDocs) ? d.planningDocs.length : 0,
        synthesisSheets: Array.isArray(d.synthesisSheets) ? d.synthesisSheets.length : 0,
        hasCalendar: Boolean(d.calendar),
        hasTimetableWorkspace: Boolean(d.timetableWorkspace),
      },
      rawPayload: parsed,
    };
  }

  // Formato 2: Backups legados (ocorrencias / tablets)
  const rootData = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
  const candOc = rootData?.ocorrencias || rootData?.CACHE_OCORRENCIAS_APP || (Array.isArray(parsed?.registros) ? parsed : null);
  const candTab = rootData?.tablets || rootData?.CACHE_TABLET_APP || (Array.isArray(parsed?.agendamentos) ? parsed : null);

  if (candOc || candTab) {
    const isBoth = Boolean(candOc && candTab);
    return {
      valid: true,
      format: isBoth ? 'legacy_combined' : candOc ? 'legacy_ocorrencias' : 'legacy_tablets',
      formatLabel: isBoth
        ? 'Backup Combinado (Ocorrências + Equipamentos)'
        : candOc
        ? 'Backup de Ocorrências & Convivência'
        : 'Backup de Equipamentos & Tablets',
      fileName,
      originSchoolId: parsed.schoolId,
      originSchoolName: parsed.schoolName,
      exportedAt: parsed.exportedAt || parsed.createdAt,
      counts: {
        classes: 0,
        students: 0,
        users: 0,
        attendanceRecords: 0,
        gateRecords: 0,
        alerts: 0,
        interventions: 0,
        ocorrencias: Array.isArray(candOc?.registros) ? candOc.registros.length : 0,
        tratativasFamilia: Array.isArray(candOc?.tratativasFamilia) ? candOc.tratativasFamilia.length : 0,
        tabletsAgendamentos: Array.isArray(candTab?.agendamentos) ? candTab.agendamentos.length : 0,
        tabletsEquipamentos: Array.isArray(candTab?.equipamentos) ? candTab.equipamentos.length : 0,
        planningDocs: 0,
        synthesisSheets: 0,
        hasCalendar: false,
        hasTimetableWorkspace: false,
      },
      rawPayload: { ocorrencias: candOc || null, tablets: candTab || null },
    };
  }

  return {
    valid: false,
    error:
      'Estrutura de backup não reconhecida. Selecione um Arquivo Histórico Anual (.json) ou backup oficial do sistema.',
    format: 'annual_archive_v1',
    formatLabel: 'Desconhecido',
    fileName,
    counts: {
      classes: 0,
      students: 0,
      users: 0,
      attendanceRecords: 0,
      gateRecords: 0,
      alerts: 0,
      interventions: 0,
      ocorrencias: 0,
      tratativasFamilia: 0,
      tabletsAgendamentos: 0,
      tabletsEquipamentos: 0,
      planningDocs: 0,
      synthesisSheets: 0,
      hasCalendar: false,
      hasTimetableWorkspace: false,
    },
    rawPayload: null,
  };
}

export async function restoreInspectedBackup(params: {
  preview: BackupInspectionPreview;
  targetSchoolId: string;
  targetAcademicYear: number;
  operatorName?: string;
  onProgress?: (label: string) => void;
}): Promise<{ restoredSummary: string[] }> {
  const { preview, targetSchoolId, targetAcademicYear, operatorName, onProgress } = params;
  if (!preview.valid || !preview.rawPayload) {
    throw new Error('Arquivo de backup inválido.');
  }

  const sId = sanitizeDocId(targetSchoolId);
  const year = targetAcademicYear || preview.academicYear || DEFAULT_ACADEMIC_YEAR;
  const restoredSummary: string[] = [];

  if (preview.format === 'annual_archive_v1') {
    const d = preview.rawPayload.data as AnnualArchiveSnapshotV1['data'];

    if (isDemoModeActive()) {
      const store = getDemoStore();
      if (Array.isArray(d.classes) && d.classes.length > 0) {
        store.classes = d.classes.map(c => ({ ...c, schoolId: DEMO_SCHOOL_ID, anoLetivo: year }));
        restoredSummary.push(`${d.classes.length} turmas`);
      }
      if (Array.isArray(d.students) && d.students.length > 0) {
        store.students = d.students.map(s => ({ ...s, schoolId: DEMO_SCHOOL_ID, anoLetivo: year }));
        restoredSummary.push(`${d.students.length} estudantes`);
      }
      if (Array.isArray(d.attendanceRecords) && d.attendanceRecords.length > 0) {
        store.attendance = d.attendanceRecords.map(a => ({ ...a, schoolId: DEMO_SCHOOL_ID, anoLetivo: year }));
        restoredSummary.push(`${d.attendanceRecords.length} chamadas`);
      }
      if (Array.isArray(d.gateRecords) && d.gateRecords.length > 0) {
        store.gate = d.gateRecords.map(g => ({ ...g, schoolId: DEMO_SCHOOL_ID, anoLetivo: year }));
        restoredSummary.push(`${d.gateRecords.length} registros de entradas e saídas`);
      }
      if (Array.isArray(d.alerts) && d.alerts.length > 0) {
        store.alerts = d.alerts.map(a => ({ ...a, schoolId: DEMO_SCHOOL_ID, anoLetivo: year }));
        restoredSummary.push(`${d.alerts.length} alertas`);
      }
      if (Array.isArray(d.interventions) && d.interventions.length > 0) {
        store.interventions = d.interventions.map(i => ({ ...i, schoolId: DEMO_SCHOOL_ID, anoLetivo: year }));
        restoredSummary.push(`${d.interventions.length} casos de busca ativa`);
      }
      if (d.ocorrencias) {
        store.ocorrencias = d.ocorrencias;
        restoredSummary.push(`${d.ocorrencias.registros?.length || 0} ocorrências`);
      }
      if (d.tablets) {
        store.tablets = d.tablets;
        restoredSummary.push(`${d.tablets.agendamentos?.length || 0} agendamentos de equipamentos`);
      }
      if (Array.isArray(d.users) && d.users.length > 0) {
        const restorableUsers = d.users
          .filter(u => u && u.role !== 'super_admin')
          .map(u => ({ ...u, schoolId: DEMO_SCHOOL_ID }));
        if (restorableUsers.length > 0) {
          const masterUsers = store.users.filter(u => u.role === 'super_admin');
          store.users = [...masterUsers, ...restorableUsers];
          restoredSummary.push(`${restorableUsers.length} usuários`);
        }
      }
      if (Array.isArray(d.planningDocs) && d.planningDocs.length > 0) {
        store.planningDocs = d.planningDocs.map(p => ({ ...p, schoolId: DEMO_SCHOOL_ID, anoLetivo: year }));
        restoredSummary.push(`${d.planningDocs.length} planejamentos`);
      }
      if (Array.isArray(d.planningDeadlines) && d.planningDeadlines.length > 0) {
        store.deadlines = d.planningDeadlines.map(dl => ({ ...dl, schoolId: DEMO_SCHOOL_ID, anoLetivo: year }));
        restoredSummary.push(`${d.planningDeadlines.length} prazos de planejamento`);
      }
      if (Array.isArray(d.curricula) && d.curricula.length > 0) {
        store.curricula = d.curricula.map(c => ({ ...c, schoolId: DEMO_SCHOOL_ID, anoLetivo: year }));
        restoredSummary.push(`${d.curricula.length} guias curriculares`);
      }
      if (Array.isArray(d.teacherAgenda) && d.teacherAgenda.length > 0) {
        store.agendaEntries = d.teacherAgenda.map(a => ({ ...a, schoolId: DEMO_SCHOOL_ID, anoLetivo: year }));
        restoredSummary.push(`${d.teacherAgenda.length} registros de agenda docente`);
      }
      if (Array.isArray(d.synthesisSheets) && d.synthesisSheets.length > 0) {
        store.synthesisSheets = d.synthesisSheets.map(s => ({ ...s, schoolId: DEMO_SCHOOL_ID, anoLetivo: year }));
        restoredSummary.push(`${d.synthesisSheets.length} sínteses de conselho`);
      }
    } else {
      firestoreService.clearReadCache();

      if (Array.isArray(d.classes) && d.classes.length > 0) {
        onProgress?.(`Restaurando ${d.classes.length} turmas...`);
        for (const cls of d.classes) {
          await firestoreService.saveClass({ ...cls, schoolId: sId, anoLetivo: year }, sId, year);
        }
        restoredSummary.push(`${d.classes.length} turmas`);
      }

      if (Array.isArray(d.students) && d.students.length > 0) {
        onProgress?.(`Restaurando ${d.students.length} estudantes...`);
        const normalizedStudents = d.students.map(st => ({ ...st, schoolId: sId, anoLetivo: year }));
        await firestoreService.batchSaveStudents(normalizedStudents, sId, year);
        restoredSummary.push(`${d.students.length} estudantes`);
      }

      if (Array.isArray(d.users) && d.users.length > 0) {
        const restorableUsers = d.users.filter(u => u && u.role !== 'super_admin');
        if (restorableUsers.length > 0) {
          onProgress?.(`Restaurando ${restorableUsers.length} servidores/usuários...`);
          for (const usr of restorableUsers) {
            await firestoreService.saveUser({ ...usr, schoolId: sId }, sId);
          }
          restoredSummary.push(`${restorableUsers.length} usuários`);
        }
      }

      if (Array.isArray(d.attendanceRecords) && d.attendanceRecords.length > 0) {
        onProgress?.(`Restaurando ${d.attendanceRecords.length} registros de chamada...`);
        const normalizedAtt = d.attendanceRecords.map(a => ({ ...a, schoolId: sId, anoLetivo: year }));
        await firestoreService.batchSaveAttendance(normalizedAtt, sId, year);
        restoredSummary.push(`${d.attendanceRecords.length} chamadas`);
      }

      if (Array.isArray(d.gateRecords) && d.gateRecords.length > 0) {
        onProgress?.(`Restaurando ${d.gateRecords.length} registros de entradas e saídas...`);
        for (const g of d.gateRecords) {
          await firestoreService.saveGateRecord({ ...g, schoolId: sId, anoLetivo: year }, sId, year);
        }
        restoredSummary.push(`${d.gateRecords.length} registros de entradas e saídas`);
      }

      if (Array.isArray(d.alerts) && d.alerts.length > 0) {
        onProgress?.(`Restaurando ${d.alerts.length} alertas de busca ativa...`);
        for (const a of d.alerts) {
          await firestoreService.saveAlert({ ...a, schoolId: sId, anoLetivo: year }, sId, year);
        }
        restoredSummary.push(`${d.alerts.length} alertas`);
      }

      if (Array.isArray(d.interventions) && d.interventions.length > 0) {
        onProgress?.(`Restaurando ${d.interventions.length} casos de busca ativa...`);
        for (const iv of d.interventions) {
          await firestoreService.saveIntervention({ ...iv, schoolId: sId, anoLetivo: year }, sId, year);
        }
        restoredSummary.push(`${d.interventions.length} casos busca ativa`);
      }

      if (d.ocorrencias) {
        onProgress?.('Restaurando ocorrências e mediações...');
        await firestoreService.saveOcorrencias(d.ocorrencias, sId, year);
        salvarCacheOcorrencias(d.ocorrencias, sId, year);
        restoredSummary.push(`${d.ocorrencias.registros?.length || 0} ocorrências`);
      }

      if (d.tablets) {
        onProgress?.('Restaurando inventário e agendamentos de equipamentos...');
        await firestoreService.saveTablets(d.tablets, sId, year);
        salvarCacheTablets(d.tablets, sId, year);
        restoredSummary.push(`${d.tablets.agendamentos?.length || 0} agendamentos de equipamentos`);
      }

      if (d.calendar) {
        onProgress?.('Restaurando calendário letivo...');
        await firestoreService.saveSchoolCalendar({ ...d.calendar, schoolId: sId, year }, sId, year);
        restoredSummary.push('calendário letivo');
      }

      if (d.timetableWorkspace) {
        onProgress?.('Restaurando grade horária e critérios ATPC/ATPCA...');
        await firestoreService.saveTimetableWorkspace(
          { ...d.timetableWorkspace, schoolId: sId, activeYear: year },
          sId,
          year
        );
        restoredSummary.push('grade horária');
      }

      if (Array.isArray(d.curricula) && d.curricula.length > 0) {
        onProgress?.(`Restaurando ${d.curricula.length} guias curriculares...`);
        for (const curr of d.curricula) {
          await planningFirestoreService.saveCurriculum(sId, { ...curr, schoolId: sId, anoLetivo: year });
        }
        restoredSummary.push(`${d.curricula.length} guias curriculares`);
      }

      if (Array.isArray(d.planningDeadlines) && d.planningDeadlines.length > 0) {
        onProgress?.(`Restaurando ${d.planningDeadlines.length} prazos de planejamento...`);
        for (const deadline of d.planningDeadlines) {
          await planningFirestoreService.saveDeadline(sId, { ...deadline, schoolId: sId, anoLetivo: year });
        }
        restoredSummary.push(`${d.planningDeadlines.length} prazos de planejamento`);
      }

      if (Array.isArray(d.planningDocs) && d.planningDocs.length > 0) {
        onProgress?.(`Restaurando ${d.planningDocs.length} planejamentos pedagógicos...`);
        for (const docItem of d.planningDocs) {
          await planningFirestoreService.saveDocument(sId, { ...docItem, schoolId: sId, anoLetivo: year });
        }
        restoredSummary.push(`${d.planningDocs.length} planejamentos`);
      }

      if (Array.isArray(d.teacherAgenda) && d.teacherAgenda.length > 0) {
        onProgress?.(`Restaurando ${d.teacherAgenda.length} registros de agenda docente...`);
        for (const agendaItem of d.teacherAgenda) {
          await planningFirestoreService.saveAgendaEntry(sId, { ...agendaItem, schoolId: sId, anoLetivo: year });
        }
        restoredSummary.push(`${d.teacherAgenda.length} registros de agenda docente`);
      }

      if (Array.isArray(d.synthesisSheets) && d.synthesisSheets.length > 0) {
        onProgress?.(`Restaurando ${d.synthesisSheets.length} sínteses de conselho de classe...`);
        for (const sheet of d.synthesisSheets) {
          await sinteseFirestoreService.saveSheet(sId, { ...sheet, schoolId: sId, anoLetivo: year });
        }
        restoredSummary.push(`${d.synthesisSheets.length} sínteses de conselho`);
      }
    }
  } else {
    // Backups legados (ocorrências / tablets)
    const { ocorrencias, tablets } = preview.rawPayload;
    if (ocorrencias) {
      onProgress?.('Restaurando ocorrências...');
      if (isDemoModeActive()) {
        getDemoStore().ocorrencias = ocorrencias;
      } else {
        await firestoreService.saveOcorrencias(ocorrencias, sId, year);
        salvarCacheOcorrencias(ocorrencias, sId, year);
      }
      restoredSummary.push(`${ocorrencias.registros?.length || 0} ocorrências`);
    }
    if (tablets) {
      onProgress?.('Restaurando equipamentos/tablets...');
      if (isDemoModeActive()) {
        getDemoStore().tablets = tablets;
      } else {
        await firestoreService.saveTablets(tablets, sId, year);
        salvarCacheTablets(tablets, sId, year);
      }
      restoredSummary.push(`${tablets.agendamentos?.length || 0} agendamentos de equipamentos`);
    }
  }

  clearMultiSchoolHealthCache();

  void registrarAuditoria(
    'RESTAUROU_BACKUP_JSON',
    'painel_master',
    `${sId}_${year}`,
    `Restauração confirmada pelo Master (${operatorName || 'Master Global'}) do arquivo "${preview.fileName}" para escola ${sId} (Ano ${year}): ${restoredSummary.join(', ')}.`,
    { schoolId: sId }
  );

  return { restoredSummary };
}
