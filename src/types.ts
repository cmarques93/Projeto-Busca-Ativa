export type AttendanceStatus =
  | 'presente'
  | 'falta_injustificada'
  | 'falta_justificada'
  | 'atestado_medico'
  | 'atraso';

export type UserRole =
  | 'super_admin' // Proprietário / Acesso Universal ao SaaS (único com permissão para criar novas escolas e gerenciar planos)
  | 'admin_escola' // Administrador da Unidade Escolar (cadastrado para cada escola, gerencia apenas sua unidade)
  | 'admin' // Sinônimo para Administrador Escolar
  | 'gestao_paac' // Coordenação Pedagógica / PAAC
  | 'aoe' // Agente de Organização Escolar (Portaria e Secretaria)
  | 'professor' // Professor(a) Regente
  | 'pendente'; // Solicitação de acesso aguardando aprovação da gestão/master

export interface SchoolModulesConfig {
  diario?: boolean; // Diário de Classe & Chamada em tempo real
  portaria?: boolean; // Controle de Portaria (Entradas e Saídas)
  busca_ativa?: boolean; // Busca Ativa de Alunos & Notificações WhatsApp
  ocorrencias?: boolean; // Livro de Ocorrências & Mediação Escolar
  tablets?: boolean; // Agendamento de Carrinhos de Tablets
  relatorios?: boolean; // Relatórios Oficiais SEDUC & Dossiês
  grade_calendario?: boolean; // Módulo Separado: Grade Curricular, Gerador de Horários & Calendário Letivo
  planejamento?: boolean; // Módulo: Planejamento Pedagógico (Plano de Ensino e Planos de Aula Quinzenais)
  agenda_docente?: boolean; // Módulo: Agenda Docente Livre (Atividades e Funções dos Professores)
  sintese_bimestral?: boolean; // Módulo: Síntese Bimestral (Lançamento de Médias, Sala do Futuro e Conselho de Classe)
  tutoria?: boolean; // Módulo: Tutoria PEI (Acompanhamento de Tutorados, Projeto de Vida e Mediação Conjunta)
  educacao_especial?: boolean; // Módulo: Educação Especial (Inclusão, AEE, PAEE e Guia DUA)
  recursos_ia?: boolean; // Opcional (Plano Premium com IA): libera recursos de IA; padrão false (100% local, sem custos)
}

export function isModuleEnabled(
  school: School | undefined | null,
  moduleKey: keyof SchoolModulesConfig
): boolean {
  if (moduleKey === 'recursos_ia') {
    return school?.modules?.recursos_ia === true;
  }
  if (!school || !school.modules) return true;
  return school.modules[moduleKey] !== false;
}

export function isAiEnabledForSchool(school: School | undefined | null): boolean {
  return school?.modules?.recursos_ia === true;
}

export function normalizeEmail(email: string | null | undefined): string {
  return String(email || '').trim().toLowerCase();
}

export function isValidEmailFormat(email: string | null | undefined): boolean {
  const clean = normalizeEmail(email);
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean) && clean.length <= 200;
}

export function normalizeEmailList(emails?: (string | null | undefined)[]): string[] {
  if (!Array.isArray(emails)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of emails) {
    const clean = normalizeEmail(raw);
    if (clean && isValidEmailFormat(clean) && !seen.has(clean)) {
      seen.add(clean);
      result.push(clean);
    }
  }
  return result;
}

export const DEFAULT_ACADEMIC_YEAR = 2026;

/**
 * Regra estrita de isolamento por Ano Letivo:
 * - Registros legados sem `anoLetivo` explícito (undefined, null ou vazio) pertencem EXCLUSIVAMENTE a 2026.
 * - Para 2027, 2028 e demais ciclos, exige correspondência estrita: Number(docYear) === Number(targetYear).
 */
export function matchesAcademicYear(docYear: unknown, targetYear: number): boolean {
  const numericTarget = Number(targetYear);
  const normalizedTarget =
    Number.isInteger(numericTarget) && numericTarget >= 2024 && numericTarget <= 2100
      ? numericTarget
      : DEFAULT_ACADEMIC_YEAR;

  if (docYear === undefined || docYear === null || (typeof docYear === 'string' && docYear.trim() === '')) {
    return normalizedTarget === DEFAULT_ACADEMIC_YEAR;
  }

  const parsedDocYear = Number(docYear);
  if (!Number.isInteger(parsedDocYear) || parsedDocYear < 2024 || parsedDocYear > 2100) {
    return normalizedTarget === DEFAULT_ACADEMIC_YEAR;
  }

  return parsedDocYear === normalizedTarget;
}

export type SchoolYearAccessProfile = 'apenas_gestao_master' | 'toda_escola';

export type AcademicYearStatus = 'vigente' | 'arquivado' | 'liberado' | 'bloqueado';

export interface ArchivedYearProtocolInfo {
  protocol: string;
  archivedAt: string;
  archivedBy: string;
  fileName?: string;
  reopenedAt?: string;
  reopenedBy?: string;
  reopenReason?: string;
}

export interface School {
  id: string; // Identificador único da escola
  name: string; // Nome oficial da Unidade Escolar
  codeCie?: string; // Código CIE / INEP
  network?: string; // Rede de Ensino (ex: 'Rede Estadual SP', 'Municipal', 'Particular')
  city?: string; // Município / UF
  address?: string; // Endereço completo
  phone?: string; // Telefone institucional
  directorName?: string; // Nome do Diretor(a) responsável
  logoUrl?: string; // URL ou ícone da escola
  active: boolean;
  modules?: SchoolModulesConfig; // Sistemas/módulos liberados para esta escola
  authorizedEmails?: string[]; // Lista de e-mails Google autorizados (institucional e/ou pessoal)
  anoVigente?: number; // Ano Letivo Vigente padrão no login (padrão: 2026)
  ano2027Liberado?: boolean; // Libera alternância para o ambiente de planejamento 2027 (padrão: false)
  perfilAcesso2027?: SchoolYearAccessProfile; // 'apenas_gestao_master' | 'toda_escola'
  ciclo2026EncerradoEm?: string; // ISO timestamp quando o ciclo 2026 foi encerrado
  yearStatuses?: Record<string, AcademicYearStatus>; // Estado explícito por ano letivo: 'vigente' | 'arquivado' | 'liberado' | 'bloqueado'
  archivedProtocols?: Record<string, ArchivedYearProtocolInfo>; // Protocolos auditados de arquivamento/reabertura por ano letivo
  buscaAtivaTemplates?: Array<{
    id: string;
    label: string;
    description?: string;
    body: string;
  }>; // Modelos de mensagens de Busca Ativa / WhatsApp configurados para a unidade
  createdAt?: string;
  notes?: string;
}

export function getAcademicYearStatus(
  school: School | undefined | null,
  year: number
): AcademicYearStatus {
  const explicit = school?.yearStatuses?.[String(year)];
  if (
    explicit === 'vigente' ||
    explicit === 'arquivado' ||
    explicit === 'liberado' ||
    explicit === 'bloqueado'
  ) {
    return explicit;
  }

  const anoVigente =
    typeof school?.anoVigente === 'number' && school.anoVigente >= 2026
      ? school.anoVigente
      : DEFAULT_ACADEMIC_YEAR;

  if (year === 2026) {
    if (Boolean(school?.ciclo2026EncerradoEm) || anoVigente >= 2027) {
      return 'arquivado';
    }
    return 'vigente';
  }

  if (year === 2027) {
    if (anoVigente >= 2027) return 'vigente';
    return school?.ano2027Liberado === true ? 'liberado' : 'bloqueado';
  }

  return year === anoVigente ? 'vigente' : 'bloqueado';
}

export function isAcademicYearArchived(
  school: School | undefined | null,
  year: number
): boolean {
  return getAcademicYearStatus(school, year) === 'arquivado';
}

export function getSchoolAcademicCycle(school?: School | null): {
  anoVigente: number;
  ano2027Liberado: boolean;
  perfilAcesso2027: SchoolYearAccessProfile;
  status2026: AcademicYearStatus;
  status2027: AcademicYearStatus;
} {
  const status2026 = getAcademicYearStatus(school, 2026);
  const status2027 = getAcademicYearStatus(school, 2027);
  const anoVigente =
    status2027 === 'vigente'
      ? 2027
      : typeof school?.anoVigente === 'number' && school.anoVigente >= 2026
      ? school.anoVigente
      : DEFAULT_ACADEMIC_YEAR;
  const ano2027Liberado =
    status2027 === 'liberado' || status2027 === 'vigente' || school?.ano2027Liberado === true;
  const perfilAcesso2027: SchoolYearAccessProfile =
    school?.perfilAcesso2027 === 'toda_escola' ? 'toda_escola' : 'apenas_gestao_master';
  return { anoVigente, ano2027Liberado, perfilAcesso2027, status2026, status2027 };
}

export type MasterOperationalRole = 'super_admin' | 'gestao_paac' | 'admin_escola' | 'professor';

export type DemoViewRole = 'admin_escola' | 'gestao_paac' | 'aoe' | 'professor';

export function canUserAccessYear2027(
  school: School | undefined | null,
  user: { role?: UserRole; isUniversal?: boolean; isMasterAccount?: boolean } | undefined | null
): boolean {
  if (!user) return false;
  const cycle = getSchoolAcademicCycle(school);
  if (cycle.status2027 === 'vigente' || cycle.anoVigente >= 2027) return true;
  if (cycle.status2027 === 'bloqueado' && !cycle.ano2027Liberado) return false;
  if (cycle.perfilAcesso2027 === 'toda_escola') return true;
  return (
    user.isMasterAccount === true ||
    user.isUniversal === true ||
    user.role === 'super_admin' ||
    user.role === 'admin_escola' ||
    user.role === 'admin' ||
    user.role === 'gestao_paac'
  );
}

export interface UserAccount {
  id: string;
  name: string;
  username: string;
  email?: string; // E-mail Google cadastrado (sempre minúsculo e sem espaços)
  uid?: string; // UID do Firebase Auth vinculado no 1º acesso
  linkedFromId?: string; // ID do pré-cadastro vinculado no 1º acesso
  linkedToUid?: string; // UID vinculado gravado no documento provisório de pré-cadastro
  photoURL?: string; // URL da foto de perfil retornada pelo Google Auth
  role: UserRole;
  roleLabel: string;
  createdAt: string;
  updatedAt?: string;
  lastLogin?: string;
  active: boolean;
  ativo?: boolean; // Espelho de compatibilidade com regras/consultas em português (sempre sincronizado com active)
  statusAprovacao?: 'pendente' | 'aprovado' | 'recusado' | string; // Fluxo de solicitação e aprovação de acesso
  requestedAt?: string; // Data/hora da solicitação de acesso
  notes?: string;
  schoolId?: string; // Vínculo da escola à qual pertence
  anoLetivo?: number; // Ano letivo de lotação do servidor (legados sem campo pertencem a 2026 via matchesAcademicYear)
  renovadoDeUserId?: string; // ID do registro de origem quando renovado de 2026 para 2027
  renovadoEm?: string; // ISO timestamp da renovação anual
  defaultSchoolId?: string; // Escola padrão ao entrar para o usuário Master Global
  isUniversal?: boolean; // Se true, tem acesso universal (proprietário)
  isAeeSpecialist?: boolean; // Professor Especialista / AEE ou PAEE (acesso completo ao módulo Educação Especial)
  area?: string; // Área de conhecimento (ex: LGG, MAT, CHS, CNT, AEE)
  disciplines?: string[]; // Componentes curriculares vinculados ao docente
  weeklyLimit?: number; // Limite semanal de aulas atribuíveis (ex: 32)
}

export type SessionAuthMethod = 'google_individual';

export interface UserSession {
  id?: string;
  uid?: string;
  username: string;
  name: string;
  email?: string;
  role: UserRole;
  roleLabel: string;
  baseRole?: UserRole; // Perfil real autenticado (ex: 'super_admin' mesmo quando atuando em papel operacional)
  isMasterAccount?: boolean; // True sempre que a conta Google autenticada for Master Global
  actingAsRole?: MasterOperationalRole; // Papel operacional ativo quando o Master alterna de função na escola
  defaultSchoolId?: string; // Escola padrão vinculada ao Master ao entrar
  schoolId?: string; // ID da escola ativa na sessão
  schoolName?: string; // Nome da escola ativa
  isUniversal?: boolean; // Se true, está operando no modo Master Global SaaS
  isAeeSpecialist?: boolean; // True se o docente for Professor Especialista / AEE ou PAEE
  area?: string; // Área de conhecimento do docente
  disciplines?: string[]; // Disciplinas vinculadas ao docente
  linkedClassIds?: string[]; // Turmas vinculadas ao docente na grade ativa
  simulatedMasterName?: string; // Nome real do Master quando atuando em simulação de docente/perfil
  authMethod?: SessionAuthMethod; // Origem da autenticação (Google individual)
  googleVerifiedForSensitiveData?: boolean; // True quando sessão Google individual foi confirmada (LGPD)
  googleAccountEmail?: string; // E-mail Google verificado associado à sessão ativa
}

export type GateMovementType = 'entrada_tardia' | 'saida_antecipada';

export interface GateRecord {
  id: string;
  studentId: string;
  studentName: string;
  classId: string;
  className: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  type: GateMovementType;
  classPeriodId?: string;
  classPeriodName?: string;
  classPeriodType?: 'aula' | 'intervalo';
  reason: string;
  guardianOrAuthorizedPerson: string;
  guardianPhone?: string;
  recordedBy: string;
  notes?: string;
  isRetroactive?: boolean;
  registeredAt?: string;
  schoolId?: string;
  anoLetivo?: number;
}

export type SchoolCalendarEventType =
  | 'feriado'
  | 'recesso'
  | 'ferias'
  | 'sabado_letivo'
  | 'conselho_classe'
  | 'reuniao_pedagogica'
  | 'reposicao';

export interface SchoolBimester {
  id: '1B' | '2B' | '3B' | '4B';
  name: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
}

export interface SchoolCalendarEvent {
  id: string;
  date: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD (para férias ou recessos contínuos)
  title: string;
  type: SchoolCalendarEventType;
  countsAsSchoolDay?: boolean;
  equivalentWeekday?: number; // 1=Segunda ... 5=Sexta (usado em Sábados Letivos / Reposições)
  notes?: string;
}

export interface SchoolCalendarConfig {
  schoolId?: string;
  year: number;
  bimesters: SchoolBimester[];
  events: SchoolCalendarEvent[];
  updatedAt?: string;
  updatedBy?: string;
}

export interface TeacherScheduleSlot {
  id: string;
  schoolId?: string;
  teacherId?: string;
  teacherName: string;
  classId: string;
  className?: string;
  dayOfWeek: number; // 1 = Segunda ... 5 = Sexta, 6 = Sábado
  periodId: string;
  periodName: string;
  subject?: string;
  hasPlatform?: boolean;
  platformName?: string;
  equipmentType?: string;
}

export type EquipmentCondition = 'em_uso' | 'quebrado' | 'em_manutencao';

export type EquipmentCheckoutStatus =
  | 'aguardando_retirada'
  | 'retirado'
  | 'devolvido_ok'
  | 'devolvido_avaria';

export interface EquipmentItem {
  id: string;
  nome: string;
  tipo: string;
  patrimonio?: string;
  condicao: EquipmentCondition;
  observacao?: string;
  atualizadoEm?: string;
  atualizadoPor?: string;
}

export type RiskLevel = 'baixo' | 'moderado' | 'alto' | 'critico';
export type StudentStatus =
  | 'regular'
  | 'alerta'
  | 'evasao_iminente'
  | 'em_busca_ativa'
  | 'reintegrado'
  | 'transferido'
  | 'concluinte';

export interface Student {
  id: string;
  name: string;
  ra: string; // Registro do Aluno
  classId: string;
  className: string;
  tutor?: string; // Professor(a) Tutor(a) responsável pelo estudante
  guardianName: string;
  guardianPhone: string;
  guardianRelationship: string;
  authorizedGuardians?: {
    name: string;
    relationship: string;
    phone?: string;
  }[];
  address: string;
  neighborhood: string;
  status: StudentStatus;
  riskLevel: RiskLevel;
  totalSchoolDays: number;
  totalAbsences: number;
  consecutiveAbsences: number;
  attendanceRate: number; // 0 - 100%
  vulnerabilityFactors: string[];
  duaEnabled?: boolean; // Sinalização discreta de Inclusão / Educação Especial (DUA)
  duaNeeds?: string; // Necessidades específicas / adaptação curricular (sem exigir laudo médico)
  duaTags?: string[]; // Recursos rápidos (ex: adaptação de avaliação, apoio PAEE/cuidador, recursos visuais)
  phoneOutdated?: boolean; // Sinaliza telefone inválido / sem WhatsApp para atualização cadastral pela Secretaria/AOE
  phoneOutdatedAt?: string; // Data/hora em que foi marcado como desatualizado
  phoneOutdatedNote?: string; // Observação sobre o telefone inválido
  lastAttendanceDate: string;
  activeInterventionId?: string;
  notes?: string;
  schoolId?: string;
  anoLetivo?: number;
  transferredAt?: string; // YYYY-MM-DD
  transferDestination?: string; // Escola ou rede de destino
  transferReason?: string; // Motivo/observação da transferência
  previousClassId?: string; // Turma de origem antes da transferência
  previousClassName?: string; // Nome da turma de origem
  promotedFromStudentId?: string; // ID do registro de origem na progressão de série (ex: 2026 -> 2027)
  promotedFromClassName?: string; // Nome da turma no ano anterior
  graduatedAt?: string; // Data ISO quando marcado como concluinte (3ª Série EM)
}

export interface AttendanceRecord {
  id: string;
  studentId: string;
  studentName: string;
  classId: string;
  className?: string;
  date: string; // YYYY-MM-DD
  status: AttendanceStatus;
  durationDays?: number; // Duração em dias (1, 2, 3...) quando a falta/justificativa for superior a 1 dia
  justification?: string;
  justificationDays?: number; // Quantidade total de dias da justificativa prévia
  justificationDayCurrent?: number; // Dia atual da justificativa (ex: 1 para 1º dia, 2 para 2º dia, etc.)
  justificationDaysRemaining?: number; // Quantidade de dias que faltam para finalizar a justificativa
  justificationStartDate?: string; // Data de início da justificativa (YYYY-MM-DD)
  justificationEndDate?: string; // Data final da justificativa (YYYY-MM-DD)
  medicalCertificate?: string; // Informações do atestado médico (dias e motivo)
  medicalDays?: number; // Quantidade total de dias do atestado
  medicalDayCurrent?: number; // Dia atual do atestado (ex: 1 para 1º dia, 2 para 2º dia, etc.)
  medicalDaysRemaining?: number; // Quantidade de dias que faltam para finalizar o tempo do atestado
  medicalStartDate?: string; // Data de início do atestado (YYYY-MM-DD)
  medicalEndDate?: string; // Data final do atestado (YYYY-MM-DD)
  isCountedAsAbsence?: boolean; // false para atestado médico (não contabiliza ausência), true para falta justificada/injustificada
  recordedBy: string;
  recordedAt?: string;
  createdAt?: string;
  schoolId?: string;
  anoLetivo?: number;
}

/**
 * Entrada individual por estudante dentro do documento consolidado de chamada por turma/dia (anoLetivo >= 2027).
 */
export interface ConsolidatedAttendanceStudentEntry {
  studentId: string;
  studentName: string;
  status: AttendanceStatus;
  durationDays?: number;
  justification?: string;
  justificationDays?: number;
  justificationDayCurrent?: number;
  justificationDaysRemaining?: number;
  justificationStartDate?: string;
  justificationEndDate?: string;
  medicalCertificate?: string;
  medicalDays?: number;
  medicalDayCurrent?: number;
  medicalDaysRemaining?: number;
  medicalStartDate?: string;
  medicalEndDate?: string;
  isCountedAsAbsence?: boolean;
  recordedBy?: string;
  recordedAt?: string;
}

/**
 * Documento consolidado (1 documento por turma/dia) utilizado na coleção `attendance_records`
 * a partir de anoLetivo >= 2027 para economia massiva de leituras/escritas no Firestore.
 * ID determinístico: `${anoLetivo}_${classId}_${date}` (ou com prefixo da escola em multi-tenant).
 */
export interface ConsolidatedAttendanceDayDoc {
  id: string;
  format: 'class_day_v2';
  schoolId: string;
  anoLetivo: number;
  classId: string;
  className?: string;
  date: string; // YYYY-MM-DD
  records: Record<string, ConsolidatedAttendanceStudentEntry>;
  updatedBy: string;
  updatedAt: string;
}

export type AlertChannel = 'whatsapp' | 'sms' | 'ligacao' | 'notificacao_push';
export type AlertTrigger =
  | '1_falta'
  | '2_faltas_consecutivas'
  | '3_faltas_consecutivas'
  | 'mais_de_3_conselho_tutelar'
  | 'dias_alternados_baixa_frequencia'
  | '5_faltas_mes'
  | 'frequencia_abaixo_75'
  | 'falta_reincidente_sexta_segunda'
  | 'alerta_manual';

export type AlertStatus = 'enviado' | 'entregue' | 'lido' | 'respondido' | 'falha';

export interface ParentAlert {
  id: string;
  studentId: string;
  studentName: string;
  classId: string;
  className: string;
  guardianName: string;
  guardianPhone: string;
  channel: AlertChannel;
  triggerReason: AlertTrigger;
  triggerLabel: string;
  messageContent: string;
  status: AlertStatus;
  sentAt: string;
  readAt?: string;
  guardianFeedback?: string;
  autoGenerated: boolean;
  schoolId?: string;
  anoLetivo?: number;
}

export type InterventionStage =
  | 'alerta_inicial'
  | 'contato_telefonico_whatsapp'
  | 'reuniao_pais'
  | 'encaminhado_cras_conselho'
  | 'reintegrado'
  | 'encerrado';

export interface InterventionActionLog {
  id: string;
  date: string;
  action: string;
  author: string;
  notes: string;
  result: string;
}

export interface InterventionCase {
  id: string;
  studentId: string;
  studentName: string;
  classId: string;
  className: string;
  guardianName: string;
  guardianPhone: string;
  priority: 'media' | 'alta' | 'urgente_conselho';
  stage: InterventionStage;
  stageUpdatedAt?: string; // YYYY-MM-DD — data da última mudança de estágio para cálculo de SLA
  openedAt: string;
  lastUpdatedAt: string;
  assignedPedagogue: string;
  reason: string;
  actionLog: InterventionActionLog[];
  actionPlan: string[];
  targetReturnDate?: string;
  resolvedDate?: string;
  schoolId?: string;
  anoLetivo?: number;
}

export interface SchoolClass {
  id: string;
  name: string;
  grade: string;
  shift: 'Manhã' | 'Tarde' | 'Integral' | 'Noite' | 'manha' | 'tarde' | 'integral' | 'noite';
  totalStudents: number;
  presentToday?: number;
  absentToday?: number;
  attendanceRateToday?: number;
  studentsAtRiskCount?: number;
  attendanceRate?: number;
  room?: string;
  description?: string;
  schoolId?: string;
  anoLetivo?: number;
}

export interface CriticalStudentInfo {
  id: string;
  name: string;
  ra: string;
  classId: string;
  className: string;
  attendanceRate: number;
  consecutiveAbsences: number;
  riskLevel: RiskLevel;
  hasDisciplinaryOccurrence: boolean;
  totalOccurrences: number;
  interventionStage?: string;
  guardianName?: string;
  guardianPhone?: string;
}

export interface MonthlyPedagogicalReport {
  month: string;
  monthIndex: number; // 1-12
  year: number;
  totalEnrolled: number;
  averageAttendanceRate: number;
  totalAbsences: number;
  studentsWithCriticalAbsence: number; // < 75%
  businessDaysCount?: number;
  criticalStudentsList?: CriticalStudentInfo[];
  activeSearchCasesCount: number;
  successfulReintegrations: number;
  alertsDispatched: number;
  alertsResponded: number;
  absenceCausesDistribution: { cause: string; count: number; percentage: number }[];
  riskByClass: { classId: string; className: string; averageAttendance: number; riskStudents: number; totalStudents: number; isLaunched?: boolean; presentCount?: number; absentCount?: number }[];
  attendanceTrend: { week: string; rate: number; absences: number }[];
  pedagogicalInsights: string[];
}

export interface SeducContingencyReport {
  schoolName: string;
  officialHeader: string;
  subHeader: string;
  reportTitle: string;
  date: string;
  formattedDate: string;
  summary: {
    totalStudents: number;
    totalPresent: number;
    totalFaltaJustificada: number;
    totalFaltaInjustificada: number;
    totalAtestados: number;
    totalAtrasos: number;
    overallAttendanceRate: number;
  };
  classReports: {
    classId: string;
    className: string;
    shift: string;
    grade: string;
    totalEnrolled: number;
    presentCount: number;
    faltaJustificadaCount: number;
    faltaInjustificadaCount: number;
    atestadoMedicoCount: number;
    atrasoCount: number;
    attendanceRate: number;
    absentStudents: {
      id: string;
      name: string;
      ra: string;
      status: AttendanceStatus;
      isAbsent: boolean;
      isCountedAsAbsence: boolean;
      justification: string;
      medicalCertificate: string;
      consecutiveAbsences: number;
      totalAbsences: number;
      attendanceRate: number;
      guardianName: string;
      guardianPhone: string;
      gateRecord: { type: GateMovementType; time: string; reason: string } | null;
    }[];
  }[];
}

export interface StudentOccurrenceReportItem {
  id: string;
  data: string;
  aula: string;
  professor: string;
  turma: string;
  ocorrencia: string;
  descricao?: string;
  medida: string;
  mediacao?: string;
  mediador?: string;
  status: string;
}

export interface FamilyInteractionReportItem {
  id?: string;
  data: string;
  estudante: string;
  tratativa: string;
  mediador: string;
}

export interface OfficialSchoolMonitoringReport extends SeducContingencyReport {
  commercialSystemName?: string;
}

export interface GoogleSheetsConfig {
  spreadsheetId: string | null;
  spreadsheetUrl: string | null;
  title: string | null;
  lastSync: string | null;
  connectedUserEmail?: string | null;
  syncedCounts?: {
    students: number;
    attendance: number;
    interventions: number;
    gateRecords: number;
    alerts: number;
  };
}

// === MÓDULO DE GRADE CURRICULAR, GERADOR DE HORÁRIOS & CRITÉRIOS ANUAIS ===
export type CurriculumMatrixCategory = 'note' | 'ema' | 'rest';

export type SimultaneityRuleMode = 'exclusive' | 'together';

export interface ExclusiveGroupCriteria {
  id: string;
  name: string; // Ex: "Laboratório de Ciências" ou "Educação Física Conjunta"
  mode?: SimultaneityRuleMode; // 'exclusive' (limite simultâneo) | 'together' (precisam acontecer juntas)
  keyword: string; // Palavra-chave / disciplina principal
  disciplines?: string[]; // Disciplinas selecionadas da Matriz Curricular
  targetGradeSeries?: string[]; // Opcional: Anos/Séries específicos (vazio = todas as turmas com a disciplina)
  maxSimultaneous: number; // Usado quando mode === 'exclusive' (Ex: 1 turma por horário na escola)
  colorHex: string; // Ex: "#6aa84f"
}

export interface CustomSchoolCriteriaRule {
  id: string;
  title: string; // Ex: "Quadra Poliesportiva - Turno Manhã"
  category: 'espaco_fisico' | 'componente_curricular' | 'turno' | 'pedagogico' | 'outro';
  shift?: 'todos' | 'manha' | 'tarde' | 'integral' | 'noite';
  discipline?: string;
  description: string;
  configuredByMaster?: boolean;
  active: boolean;
  createdAt?: string;
  createdBy?: string;
}

export interface AnnualTimetableCriteria {
  year: number;
  legislationRef: string; // Ex: "Diretrizes Curriculares 2026"
  notes?: string;
  preservedFixedTerms: string[]; // Termos/disciplinas fixas preservadas na limpeza
  conflictExceptionTerms: string[]; // Exceções de choque (ex: intervalos, atividades conjuntas)
  noteDisciplines: string[]; // Disciplinas que usam Notebook / Carrinho de Equipamentos
  noteDisciplineWeeklyLimits?: Record<string, number>; // Quantas aulas semanais (1..carga da matriz) de cada disciplina exigem Notebook/Chromebook
  platformKeywords: string[]; // Palavras-chave que ativam trava de plataforma no módulo de Equipamentos
  maxCartsSimultaneous: number; // Quantidade máxima de turmas/equipamentos simultâneos na escola (sincronizado ao estoque real)
  khanThirdCartWhenEduProfFree: boolean; // Campo legado mantido desativado para retrocompatibilidade
  exclusiveGroups: ExclusiveGroupCriteria[]; // Grupos de simultaneidade (exclusividade ou aulas conjuntas)
  maxSameSubjectPerDay: number; // Máx. aulas da mesma disciplina por dia na mesma turma
  maxConsecutiveSameSubject?: number; // Máx. aulas seguidas da mesma disciplina na mesma turma (padrão 2)
  defaultTeacherDailyLimit: number; // Limite padrão de aulas por dia por professor
  preferDoubleLessonsNote: boolean; // Priorizar aulas geminadas para disciplinas com notebook/equipamentos
  preferDoubleLessonsEma: boolean; // Priorizar aulas geminadas para grupos de simultaneidade
  enablePreBlockContinuityLock: boolean; // Trava pré-Multiplica/ATPCA: evita 1 aula isolada logo antes de bloqueio
  availableAoeAgents: number; // Quantidade de agentes AOE para logística de corredor (padrão 2)
  areaColors: Record<string, string>;
  areaCompatibility: Record<string, string[]>;
  customRules?: CustomSchoolCriteriaRule[]; // Critérios personalizados da escola (espaço físico, turno, componente)
  masterConfiguredFields?: string[]; // Parâmetros definidos pelo Master Global
  masterConfiguredAt?: string;
  masterConfiguredBy?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface AtpcaBlockRule {
  id: string;
  area: string; // Ex: "LGG", "MAT", "CHS", "CNT"
  dayOfWeek: number; // 1 = Segunda ... 5 = Sexta
  periodNumbers: number[]; // Ex: [1, 2]
  label?: string;
}

export interface MultiplicaSlot {
  id: string;
  dayOfWeek: number; // 1 = Segunda ... 5 = Sexta
  startTime: string; // Horário de relógio "HH:MM" (ex: "13:00")
  endTime: string;   // Horário de relógio "HH:MM" (ex: "14:30")
}

export interface TimetableTeacherProfile {
  id: string;
  userId?: string; // Vínculo direto com UserAccount da escola
  name: string;
  role?: UserRole; // 'professor' | 'gestao_paac'
  area: string; // Área principal — ex: "LGG", "MAT", "CHS", "CNT", "INOVA"
  areas?: string[]; // Todas as áreas de atuação do docente (afinidade pedagógica nas substituições)
  disciplines?: string[]; // Disciplinas cadastradas na Matriz Curricular que este docente pode lecionar
  multiplicaDay?: number; // Retrocompatibilidade (1..5)
  multiplicaPeriods: number[]; // Aulas assimiladas ou legado
  multiplicaStartTime?: string; // Horário de início no relógio "HH:MM"
  multiplicaEndTime?: string; // Horário de término no relógio "HH:MM"
  multiplicaSlots?: MultiplicaSlot[]; // Lista flexível de dias e horários de relógio do Multiplica
  dailyLimit: number; // Ex: 7
  weeklyLimit?: number; // Limite semanal de aulas (padrão 32)
}

export type CurriculumPedagogicalBlock = 'bncc_fgb' | 'parte_diversificada_itinerario';

export interface GradeCurriculumEntry {
  id: string;
  schoolId?: string; // Isolamento multi-tenant
  gradeSeries: string; // Ex: "6º Ano", "7º Ano", "8º Ano", "9º Ano", "1ª Série", "2ª Série", "3ª Série"
  areaConhecimento?: string; // Ex: "Linguagens", "Matemática", "Ciências da Natureza", "Ciências Humanas", "Ensino Religioso", "Parte Diversificada", "Itinerário Formativo"
  componenteCurricular?: string; // Nome canônico do componente curricular (espelhado em discipline)
  discipline: string; // Retrocompatibilidade com Grade Horária, Planejamento Quinzenal e Síntese Bimestral
  aulasSemanais?: number; // Carga semanal inteira >= 0 (espelhada em weeklyLessons)
  weeklyLessons: number; // Quantidade de aulas por semana (>= 0)
  blocoPedagogico?: CurriculumPedagogicalBlock; // Inferido pela Área de Conhecimento (BNCC/FGB vs Parte Diversificada/Itinerário)
  anoLetivo?: number; // Isolamento por ano letivo (compatível com matchesAcademicYear)
  usesEquipment?: boolean; // Metadado legado preservado para compatibilidade com Agendamento de Equipamentos
  equipmentType?: string; // Metadado legado preservado para compatibilidade com Agendamento de Equipamentos
}

export type MatrixAttributionStatus = 'atribuido' | 'aguardando_docente';

export interface CurriculumMatrixItem {
  id: string;
  category: CurriculumMatrixCategory;
  classId: string;
  className: string;
  gradeSeries?: string;
  discipline: string;
  teacherId?: string | null; // null quando status === 'aguardando_docente'
  teacherName: string;
  status?: MatrixAttributionStatus; // 'atribuido' | 'aguardando_docente'
  weeklyLessons: number;
  hasPlatform?: boolean;
  platformName?: string;
  equipmentType?: string;
}

export interface TimetablePeriodDef {
  number: number; // 1..9 (0 para intervalos/almoço)
  id: string;
  label: string; // Ex: "1ª Aula", "Intervalo", "Almoço"
  start: string; // HH:MM
  end: string; // HH:MM
  isBreak?: boolean;
}

export interface TimetableGridCell {
  id: string; // `${dayOfWeek}|${periodId}|${classId}`
  dayOfWeek: number; // 1..5
  periodId: string;
  periodNumber: number; // 1..9 (0 se intervalo)
  periodLabel: string;
  classId: string;
  className: string;
  teacherId?: string | null;
  teacherName?: string;
  awaitingTeacher?: boolean; // true quando a aula foi alocada na grade aguardando docente
  discipline?: string;
  fixedLabel?: string;
  institutionalSlotId?: string; // Vínculo com Horário Fixo Institucional PEI configurado no Gerenciador Central
  atpcgConcomitant?: boolean; // true quando o horário fixo é Clube Juvenil com ATPCG concomitante para docentes
  category?: 'fixed' | 'note' | 'ema' | 'rest' | 'manual';
  colorHex?: string;
  locked?: boolean;
  hasPlatform?: boolean;
  platformName?: string;
  equipmentType?: string;
}

export type InstitutionalFixedSlotType =
  | 'tutoria'
  | 'clube_juvenil'
  | 'atpcg_concomitante_clube'
  | 'outro';

export interface InstitutionalFixedSlot {
  id: string;
  type: InstitutionalFixedSlotType;
  label: string; // Ex: "Tutoria", "Clube Juvenil", "Clube Juvenil · ATPCG Docente", ou personalizado
  dayOfWeek: number; // 1 = Segunda ... 5 = Sexta
  periodNumbers: number[]; // Ex: [8, 9]
  atpcgConcomitant?: boolean; // Quando ativo, docentes cumprem ATPCG concomitante ao Clube Juvenil
  blocksAllTeachers?: boolean; // Bloqueia toda a equipe docente de aulas regulares e substituições neste horário
  notes?: string;
  active?: boolean;
}

export interface TeacherSubstitutionRecord {
  id: string;
  date: string; // YYYY-MM-DD
  dayOfWeek: number; // 1..5
  periodId: string;
  periodNumber: number; // 1..9
  periodLabel: string;
  classId: string;
  className: string;
  discipline: string;
  absentTeacherName: string;
  absentTeacherArea: string;
  substituteTeacherName: string;
  substituteTeacherArea: string;
  sameArea: boolean;
  reason?: string;
  notes?: string;
  activityInstructions?: string; // O que trabalhar na substituição (roteiro deixado pelo professor ausente)
  activityResources?: string; // Material, livro, páginas, plataforma ou link de apoio
  activityUpdatedBy?: string;
  activityUpdatedAt?: string;
  notifiedAt?: string; // Data/hora em que o substituto foi notificado
  acknowledgedBySubstituteAt?: string; // Data/hora em que o substituto confirmou ciência
  status: 'confirmada' | 'cancelada';
  recordedBy?: string;
  recordedAt: string;
}

export interface AbsentTeacherLessonPlan {
  id: string;
  date: string; // YYYY-MM-DD
  dayOfWeek: number; // 1..5
  periodId: string;
  periodNumber: number;
  periodLabel: string;
  classId: string;
  className: string;
  discipline: string;
  teacherName: string;
  activityInstructions: string; // O que é para ser trabalhado na substituição
  activityResources?: string; // Material / livro / plataforma / folha na coordenação
  updatedBy: string;
  updatedAt: string;
}

export interface AoeConsolidatedSlot {
  id: string;
  classId: string;
  className: string;
  dayOfWeek: number; // 1..5
  periodId: string;
  periodNumber: number;
  periodLabel: string;
  start: string;
  end: string;
  discipline: string;
  teacherId?: string | null;
  teacherName: string;
  awaitingTeacher?: boolean;
  fixedLabel?: string;
  atpcgConcomitant?: boolean;
}

export interface TimetablePublishedStats {
  totalLessons: number;
  assignedLessons: number;
  awaitingTeacherLessons: number;
  classesCount: number;
  teachersCount: number;
  conflictsAtPublish: number;
  pendingMatrixAtPublish: number;
}

export interface TimetableWorkspace {
  schoolId: string;
  activeYear: number;
  criteriaByYear: Record<number, AnnualTimetableCriteria>;
  atpcaRules: AtpcaBlockRule[];
  fixedInstitutionalSlots?: InstitutionalFixedSlot[]; // Horários Fixos Institucionais PEI (Tutoria, Clube Juvenil, ATPCG concomitante, outros)
  teachers: TimetableTeacherProfile[];
  gradeCurriculum?: GradeCurriculumEntry[]; // Matriz Curricular padronizada por Ano/Série
  matrix: CurriculumMatrixItem[]; // Cargas expandidas por turma (vínculo docente)
  periods: TimetablePeriodDef[];
  cells: TimetableGridCell[];
  substitutions?: TeacherSubstitutionRecord[];
  substitutionPlans?: AbsentTeacherLessonPlan[]; // Roteiros deixados por professores ausentes para substituição
  publishedAt?: string;
  publishedBy?: string;
  publishedProtocol?: string;
  publishedYear?: number;
  publishedStats?: TimetablePublishedStats;
  aoeDailyFlowSnapshot?: AoeConsolidatedSlot[]; // Grade consolidada por turma/aula/dia para o Fluxo AOE (Frequência Diária)
  updatedAt?: string;
  updatedBy?: string;
}

// =========================================================================
// MÓDULO DE PLANEJAMENTO PEDAGÓGICO (CURRÍCULO PRIORIZADO + 2 DOCUMENTOS)
// =========================================================================

export type BimesterId = '1B' | '2B' | '3B' | '4B';

export type PlanningDocType =
  | 'plano_ensino'
  | 'plano_aula_quinzenal';

export type PlanningDocStatus =
  | 'rascunho'
  | 'enviado'
  | 'ajuste_solicitado'
  | 'validado';

export interface CurriculumSkillItem {
  codigo: string;
  descricao: string;
  apoioInstrumental?: boolean;
  focoSaresp?: boolean;
  descritorSaresp?: string;
  focoSaeb?: boolean;
  descritorSaeb?: string;
  focoProvaPaulista?: boolean;
  descritorProvaPaulista?: string;
}

export interface MaterialDigitalVideo {
  titulo: string;
  url?: string;
  orientacao?: string;
}

export interface MaterialDigitalConducaoBlock {
  slides: string; // Ex: "Slide 3", "Slides 4 a 6"
  tempo?: string; // Ex: "5 minutos"
  dinamica: string;
}

export interface MaterialDigitalLessonData {
  arquivoOrigem: string;
  atualizadoEm: string;
  totalSlides?: number;
  tituloSlide?: string;
  habilidade?: string;
  conteudosSlide: string[];
  objetivosSlide: string[];
  paraComecar?: string;
  tecnicasAtivas: string[];
  focoConteudoResumo: string[];
  videos: MaterialDigitalVideo[];
  pauseResponda: string[];
  naPratica?: string;
  encerramento?: string;
  resumo?: string;
  trilhaExercicios?: string;
  livroReferencias: string[];
  referencias: string[];
  conducaoProfessor: MaterialDigitalConducaoBlock[];
}

export interface PrioritizedCurriculumLesson {
  numero: string; // Ex: "01", "02"
  titulo: string; // Ex: "A formação histórico-geográfica do território brasileiro"
  conteudo: string;
  objetivos: string;
  habilidadePaulista?: string;
  cobrancaSaresp?: boolean;
  descritorSaresp?: string;
  cobrancaSaeb?: boolean;
  descritorSaeb?: string;
  cobrancaProvaPaulista?: boolean;
  descritorProvaPaulista?: string;
  recursosSugeridos?: string;
  livroEstudanteRef?: string;
  materialDigital?: MaterialDigitalLessonData;
}

export interface PrioritizedCurriculumEntry {
  id: string;
  schoolId: string;
  anoLetivo: number;
  bimestre: BimesterId;
  anoSerie: string; // Ex: "7º Ano", "9º Ano", "1ª Série EM"
  componenteCurricular: string; // Ex: "História", "Matemática"
  arquivoOrigem?: string;
  aprendizagensEssenciais: CurriculumSkillItem[];
  habilidadesPrevias: CurriculumSkillItem[];
  habilidadesCurriculoPaulista: CurriculumSkillItem[];
  temasBimestre: string[];
  aulas: PrioritizedCurriculumLesson[];
  observacoes?: string;
  publicadoPor?: string;
  criadoEm?: string;
  atualizadoEm: string;
}

export interface PlanningDeadline {
  id: string;
  schoolId: string;
  anoLetivo: number;
  bimestre: BimesterId;
  tipoDocumento: PlanningDocType;
  titulo: string; // Ex: "Plano de Ensino - 3º Bimestre" ou "1ª Quinzena - 3º Bimestre"
  quinzenaNumero?: number; // 1, 2, 3, 4, 5...
  periodoInicio?: string; // YYYY-MM-DD
  periodoFim?: string; // YYYY-MM-DD
  dataLimiteEntrega: string; // YYYY-MM-DD
  ativo: boolean;
  criadoPor?: string;
  atualizadoEm: string;
}

// 1. Plano de Ensino (Tabela de 6 colunas + marcos avaliativos)
export interface PlanoEnsinoRow {
  id: string;
  aulaNumero: string; // "01", "02" ou vazio para marco avaliativo
  isAvaliacaoMarco?: boolean; // true para Prova Bimestral / Prova Paulista
  dataPrevista: string; // Ex: "04/08 (Ter) e 05/08 (Qua)"
  conteudo: string;
  estrategiasDidaticas: string;
  recursosPedagogicos: string;
  avaliacao: string;
  ministrada?: boolean;
  focoSaresp?: boolean;
  focoSaeb?: boolean;
  focoProvaPaulista?: boolean;
  descritorAvaliacaoExterna?: string;
}

export interface PlanoEnsinoPayload {
  periodoInicio: string; // YYYY-MM-DD
  periodoFim: string; // YYYY-MM-DD
  linhas: PlanoEnsinoRow[];
}

// 2. Plano de Aula Quinzenal (Modelo oficial com AE, Habilidades Prévias, SARESP/SAEB/Prova Paulista, Etapas e Adaptação Curricular)
export interface PlanoAulaStep {
  id: string;
  titulo: string; // Ex: "1. Etapa de Sensibilização"
  tempoSugerido: string; // Ex: "5 minutos"
  topicos: string; // Bullet points / descrição
}

export interface PlanoAulaDevelopmentLesson {
  id: string;
  aulaNumero: string; // Ex: "01"
  titulo: string;
  objetivos: string;
  cobrancaSaresp?: boolean;
  descritorSaresp?: string;
  cobrancaSaeb?: boolean;
  descritorSaeb?: string;
  cobrancaProvaPaulista?: boolean;
  descritorProvaPaulista?: string;
  habilidadePaulista?: string;
  etapas: PlanoAulaStep[];
}

export interface PlanoAulaQuinzenalPayload {
  quinzenaNumero: number;
  periodoData: string; // Ex: "05 e 06/08" ou "03/08 a 14/08"
  numeroAulasPrevistas: string;
  aprendizagemEssencial: string;
  habilidadesPrevias: string;
  estrategias: string;
  aulasDesenvolvimento: PlanoAulaDevelopmentLesson[];
  avaliacao: string;
  adaptacaoCurricular: string;
}

export interface PlanningDocument {
  id: string;
  schoolId: string;
  tipo: PlanningDocType;
  anoLetivo: number;
  bimestre: BimesterId;
  componenteCurricular: string;
  anoSerie: string;
  turmaId?: string;
  turmaNome: string;
  professorId?: string;
  professorNome: string;
  curriculoRefId?: string;
  prazoId?: string;
  status: PlanningDocStatus;
  comentarioCoordenacao?: string;
  validadoPor?: string;
  validadoPorRole?: string;
  validadoEm?: string;
  validacaoHashSha256?: string;
  validacaoCodigoCurto?: string;
  validacaoProtocolo?: string;
  enviadoEm?: string;
  criadoEm: string;
  atualizadoEm: string;
  planoEnsino?: PlanoEnsinoPayload;
  planoAulaQuinzenal?: PlanoAulaQuinzenalPayload;
}

// =========================================================================
// MÓDULO DE AGENDA DOCENTE (PREENCHIMENTO LIVRE PELO PROFESSOR)
// =========================================================================

export interface TeacherAgendaCurriculumLink {
  curriculoId?: string;
  componenteCurricular: string;
  anoSerie: string;
  bimestre: BimesterId;
  aulaNumero?: string;
  aulaTitulo?: string;
  aprendizagemCodigo?: string;
  focoSaresp?: boolean;
  focoSaeb?: boolean;
  focoProvaPaulista?: boolean;
}

export interface TeacherAgendaEntry {
  id: string;
  schoolId: string;
  anoLetivo?: number;
  professorId?: string;
  professorNome: string;
  data: string; // YYYY-MM-DD (data principal ou início)
  diaSemana?: number; // 1 = Segunda ... 6 = Sábado (quando recorrente)
  recorrente?: boolean;
  periodId?: string; // ID do período na grade de aulas da escola (ex: "p1", "p2")
  periodNumber?: number; // Número da aula na grade (1..9, 0 para intervalo/extra)
  horaInicio: string; // HH:MM (preenchido automaticamente pelo período da grade)
  horaFim?: string; // HH:MM (preenchido automaticamente pelo período da grade)
  periodoLabel?: string; // Ex: "1ª Aula", "2ª Aula", "Intervalo", "Almoço"
  descricaoLivre: string; // Texto 100% livre preenchido pelo professor
  local?: string; // Ex: "Sala dos Professores", "Laboratório", "7º Ano A"
  curriculoVinculo?: TeacherAgendaCurriculumLink; // Vínculo opcional com aula/AE do Currículo Priorizado
  concluido?: boolean;
  criadoEm: string;
  atualizadoEm: string;
}

// =========================================================================
// MÓDULO DE SÍNTESE BIMESTRAL (MÉDIAS, SALA DO FUTURO & CONSELHO DE CLASSE)
// =========================================================================

export type GradeSpecialCode = 'ET' | 'EP' | 'ES' | 'EN' | 'NC' | 'TR' | 'RE' | 'ND';

export interface BimesterGradeCell {
  valor: string; // Ex: "7.5", "4.0", "10", "ET", "EP", "NC", "TR", "RE", "ND" ou ""
  notaNumerica?: number | null; // 0..10 quando numérica, null quando código especial/vazio
  codigoEspecial?: GradeSpecialCode | null;
  faltas?: number | null; // Faltas bimestrais no componente curricular
  ac?: number | null; // Ausências Compensadas (AC) no componente curricular
  recuperacao?: string; // Opcional: nota pós-recuperação
  atualizadoPor?: string;
  atualizadoEm?: string;
}

export type SynthesisAreaGroup =
  | 'Linguagens'
  | 'Matemática e Ciências da Natureza'
  | 'Humanas'
  | 'Parte Diversificada';

export interface BimesterDisciplineMeta {
  key: string; // Chave normalizada segura para Firestore (ex: "lingua_portuguesa", "matematica")
  nome: string; // Nome exibido (ex: "Língua Portuguesa")
  area?: SynthesisAreaGroup; // Área de conhecimento para agrupamento visual no cabeçalho
  aulasDadas?: number | null; // Quantidade de aulas dadas no bimestre (usado no cálculo de % de faltas)
  professorNome?: string; // Professor atribuído em Equipe / Grade
  salaDoFuturoLancado?: boolean;
  salaDoFuturoPor?: string;
  salaDoFuturoEm?: string;
  fechado?: boolean;
  ordem?: number;
}

export type CouncilStudentStatus =
  | 'pleno'
  | 'satisfatorio'
  | 'atencao'
  | 'critico'
  | 'transferido'
  | 'remanejado';

export interface CouncilGradeAdjustment {
  notaOriginal: string; // Nota original lançada pelo professor (preservada)
  notaOriginalNumerica?: number | null;
  notaAjustada: string; // Nota deliberada pelo Conselho de Classe
  notaAjustadaNumerica?: number | null;
  codigoEspecial?: GradeSpecialCode | null;
  justificativa: string; // Justificativa obrigatória do colegiado
  ajustadoPor: string;
  ajustadoEm: string;
}

export interface BimesterStudentCouncilNote {
  situacao?: CouncilStudentStatus;
  encaminhamentos?: string[];
  observacao?: string;
  metasProximoBimestre?: string;
  faltasCompensadas?: number;
  ajustesNotas?: Record<string, CouncilGradeAdjustment | null>;
  atualizadoPor?: string;
  atualizadoEm?: string;
}

export interface BimesterSynthesisSheet {
  id: string; // `sb_${anoLetivo}_${bimestre}_${classId}`
  schoolId: string;
  anoLetivo: number;
  bimestre: BimesterId;
  classId: string;
  className: string;
  gradeSeries?: string;
  mediaCorte: number; // Padrão 5.0 (SEDUC-SP)
  fechado?: boolean;
  fechadoPor?: string;
  fechadoEm?: string;
  disciplinas: BimesterDisciplineMeta[];
  notas: Record<string, Record<string, BimesterGradeCell>>; // notas[studentId][disciplineKey]
  conselhoNotas?: Record<string, BimesterStudentCouncilNote>; // conselhoNotas[studentId]
  atualizadoPor?: string;
  criadoEm: string;
  atualizadoEm: string;
}

// =========================================================================
// MÓDULO TRANSVERSAL: CENTRAL DE ALERTAS & NOTIFICAÇÕES EM TEMPO REAL
// =========================================================================

export type NotificationCategory =
  | 'ocorrencia'
  | 'mediacao'
  | 'substituicao'
  | 'planejamento'
  | 'busca_ativa'
  | 'portaria'
  | 'equipamentos'
  | 'sintese'
  | 'comunicado'
  | 'tutoria';

export type NotificationPriority = 'alta' | 'media' | 'baixa';

export interface SchoolNotification {
  id: string;
  schoolId: string;
  anoLetivo?: number;
  category: NotificationCategory;
  priority: NotificationPriority;
  title: string;
  message: string;
  createdBy: string;
  createdByRole?: UserRole;
  createdAt: string; // ISO timestamp
  targetRoles?: UserRole[];
  targetUserNames?: string[]; // Nomes específicos (ex: professor autor da ocorrência, tutor, substituto)
  targetUserIds?: string[]; // IDs específicos de usuários destinatários
  targetUserEmails?: string[]; // E-mails específicos de usuários destinatários
  excludeActorName?: string; // Evita auto-notificar quem acabou de criar o registro
  actionModule?: string; // 'ocorrencias' | 'planejamento' | 'substituicoes' | 'busca_ativa' | 'diario' | 'tablets' | 'sintese_bimestral' | 'grade_calendario'
  actionSubTab?: string; // ex: 'devolutivas', 'mediacao', 'casos', 'portaria', 'meu_guia', 'coordenacao'
  actionLabel?: string; // Texto curto do botão de ação (ex: "Abrir Mediação")
  referenceId?: string;
  readBy?: Record<string, string>; // userKey -> ISO timestamp
  dismissedBy?: Record<string, string>; // userKey -> ISO timestamp
}

export interface SmartReminderItem {
  id: string;
  category: NotificationCategory;
  priority: NotificationPriority;
  title: string;
  message: string;
  dueLabel?: string; // Ex: "Vence amanhã", "Atrasado há 2 dias", "Hoje"
  actionModule: string;
  actionSubTab?: string;
  actionLabel: string;
}

export type AnnouncementCategory = 'urgente' | 'pedagogico' | 'administrativo';

export type AnnouncementAudience = 'todos' | 'professores' | 'gestao_secretaria';

export interface AnnouncementReadReceipt {
  id: string; // Chave estável do operador (ackId)
  announcementId: string;
  schoolId: string;
  uid: string;
  operatorId?: string;
  nome: string;
  perfil: UserRole;
  roleLabel?: string;
  confirmedAt: string; // ISO timestamp
}

export interface InternalAnnouncement {
  id: string;
  schoolId: string;
  title: string;
  message: string;
  category: AnnouncementCategory;
  audience: AnnouncementAudience;
  expiresAt: string; // YYYY-MM-DD
  createdAt: string; // ISO timestamp
  createdByUid: string;
  createdByOperatorId?: string;
  createdByName: string;
  createdByRole: UserRole;
  active: boolean;
  receipts?: AnnouncementReadReceipt[];
}

// =========================================================================
// MÓDULO: TUTORIA PEI (ACOMPANHAMENTO DE TUTORADOS E PROJETO DE VIDA)
// =========================================================================

export type TutoriaDimensao = 'pessoal' | 'academica' | 'profissional';

export interface TutoriaRegistro {
  id: string;
  anoLetivo: number;
  schoolId: string;
  studentId: string;
  studentName: string;
  classId: string;
  className: string;
  tutorId?: string;
  tutorName: string;
  data: string; // YYYY-MM-DD
  dimensao: TutoriaDimensao;
  resumo: string;
  combinados: string;
  metaProjetoVida?: string;
  proximoRetorno?: string; // YYYY-MM-DD
  sigiloso: boolean;
  ocorrenciaId?: string;
  createdBy?: string;
  createdAt: string; // ISO timestamp
  updatedAt: string; // ISO timestamp
}

export type TutoriaCicloStatus =
  | 'configurando'
  | 'aberto_para_escolha'
  | 'em_auditoria'
  | 'finalizado';

export interface TutoriaVaga {
  id: string;
  schoolId: string;
  anoLetivo: number;
  tutorId: string;
  tutorName: string;
  area?: string;
  limiteVagas: number;
  ativo: boolean;
  vagasOcupadas?: number;
  updatedAt?: string;
  updatedBy?: string;
}

export type TutoriaEscolhaStatus = 'pendente_auditoria' | 'validado' | 'ajustado';

export interface TutoriaEscolha {
  id: string;
  schoolId: string;
  anoLetivo: number;
  studentId: string;
  studentName: string;
  classId: string;
  className: string;
  tutorId: string;
  tutorName: string;
  status: TutoriaEscolhaStatus;
  escolhidoEm: string; // ISO timestamp
  registradoPor: string;
  validadoPor?: string;
  validadoEm?: string;
  observacaoAuditoria?: string;
  updatedAt?: string;
}

export interface TutoriaCicloConfig {
  id: string;
  schoolId: string;
  anoLetivo: number;
  status: TutoriaCicloStatus;
  abertoEm?: string;
  encerradoEm?: string;
  finalizadoEm?: string;
  finalizadoPor?: string;
  totalEfetivados?: number;
  updatedAt: string;
  updatedBy?: string;
}

/**
 * Edição manual direta do vínculo de Professor Tutor do estudante é restrita
 * EXCLUSIVAMENTE aos perfis de Admin Geral (admin_escola / admin / super_admin).
 */
export function canEditStudentTutor(role?: UserRole | null): boolean {
  return role === 'admin_escola' || role === 'super_admin' || role === 'admin';
}

function normalizeTutorNameCompare(raw?: string | null): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(prof\.?a?|professor(?:a)?)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Controla visibilidade de registros de tutoria marcados como sigilosos:
 * - Não sigilosos: visíveis a qualquer perfil autorizado.
 * - Sigilosos: visíveis APENAS ao próprio Tutor autor, Gestão/PAAC e Admin Geral.
 */
export function canViewConfidentialTutoria(
  record: Pick<TutoriaRegistro, 'sigiloso' | 'tutorId' | 'tutorName'>,
  user?: { id?: string; name?: string; role?: UserRole } | null
): boolean {
  if (!record.sigiloso) return true;
  if (!user) return false;
  if (
    user.role === 'gestao_paac' ||
    user.role === 'admin_escola' ||
    user.role === 'admin' ||
    user.role === 'super_admin'
  ) {
    return true;
  }
  if (record.tutorId && user.id && record.tutorId === user.id) {
    return true;
  }
  const recName = normalizeTutorNameCompare(record.tutorName);
  const usrName = normalizeTutorNameCompare(user.name);
  if (!recName || !usrName) return false;
  if (recName === usrName || recName.includes(usrName) || usrName.includes(recName)) {
    return true;
  }
  const recTokens = recName.split(' ').filter(t => t.length >= 3);
  const usrTokens = usrName.split(' ').filter(t => t.length >= 3);
  if (recTokens.length >= 2 && usrTokens.length >= 2) {
    const matches = recTokens.filter(t => usrTokens.includes(t)).length;
    if (matches >= 2) return true;
  }
  return false;
}

// =========================================================================
// MÓDULO: EDUCAÇÃO ESPECIAL (INCLUSÃO, AEE, PAEE E GUIA DUA)
// =========================================================================

export type EducacaoEspecialPlanoStatus = 'ativo' | 'em_revisao' | 'concluido';

export type EducacaoEspecialMetaStatus = 'em_andamento' | 'atingida' | 'revisar';

export interface EducacaoEspecialMetaBimestral {
  bimestre: '1B' | '2B' | '3B' | '4B';
  objetivo: string;
  status: EducacaoEspecialMetaStatus;
}

export interface EducacaoEspecialCronogramaItem {
  diaSemana: string; // Ex: 'Segunda', 'Quarta'
  horario: string; // Ex: '13:30 - 14:20'
  local: string; // Ex: 'Sala de Recursos / AEE'
  tipo: 'AEE / Sala de Recursos' | 'Apoio em Sala' | 'Contraturno' | 'Articulação Pedagógica';
}

export interface EducacaoEspecialPlano {
  id: string;
  schoolId: string;
  anoLetivo: number;
  studentId: string;
  studentName: string;
  classId: string;
  className: string;
  ra?: string;
  status: EducacaoEspecialPlanoStatus;
  apoiosAtivos: string[];
  potencialidades: string;
  barreiras: string;
  estrategiasDua: string[];
  estrategiasAvaliacao: string;
  metasBimestrais: EducacaoEspecialMetaBimestral[];
  cronogramaAee: EducacaoEspecialCronogramaItem[];
  profissionalResponsavel?: string;
  observacoesSigilosas?: string; // Restrito à Gestão e AEE (nunca visível ao professor regular)
  createdAt: string;
  updatedAt: string;
  updatedBy?: string;
}

export type EducacaoEspecialAtendimentoTipo =
  | 'aee_sala_recursos'
  | 'devolutiva_familia'
  | 'rede_apoio'
  | 'articulacao_docente';

export type EducacaoEspecialPresencaStatus =
  | 'presente'
  | 'ausente'
  | 'justificada'
  | 'nao_se_aplica';

export interface EducacaoEspecialAtendimento {
  id: string;
  schoolId: string;
  anoLetivo: number;
  studentId: string;
  studentName: string;
  classId: string;
  className: string;
  tipo: EducacaoEspecialAtendimentoTipo;
  data: string; // YYYY-MM-DD
  presenca: EducacaoEspecialPresencaStatus;
  objetivo: string;
  evolucao: string;
  participantes?: string;
  encaminhamentos?: string;
  sigiloso: boolean;
  registradoPor: string;
  registradoPorId?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Controle estrito de acesso ao módulo Educação Especial (LGPD/ECA):
 * - Gestão (admin_escola, admin, gestao_paac, super_admin) e Professor Especialista (isAeeSpecialist):
 *   acesso completo (PAEE, Diário AEE, Devolutivas e Guia DUA).
 * - Professores regulares: somente aba "Guia DUA" (somente leitura) para as suas turmas.
 */
export function canManageEducacaoEspecial(
  user?: { role?: UserRole; isAeeSpecialist?: boolean; isUniversal?: boolean } | null
): boolean {
  if (!user) return false;
  if (
    user.isUniversal === true ||
    user.role === 'super_admin' ||
    user.role === 'admin_escola' ||
    user.role === 'admin' ||
    user.role === 'gestao_paac'
  ) {
    return true;
  }
  return user.isAeeSpecialist === true;
}



