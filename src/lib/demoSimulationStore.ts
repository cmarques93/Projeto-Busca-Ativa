import type {
  AttendanceRecord,
  BimesterSynthesisSheet,
  DemoViewRole,
  EducacaoEspecialAtendimento,
  EducacaoEspecialPlano,
  GateRecord,
  InternalAnnouncement,
  InterventionCase,
  ParentAlert,
  PlanningDeadline,
  PlanningDocument,
  PrioritizedCurriculumEntry,
  School,
  SchoolCalendarConfig,
  SchoolClass,
  SchoolNotification,
  Student,
  TeacherAgendaEntry,
  TeacherScheduleSlot,
  TimetableGridCell,
  TimetablePeriodDef,
  TimetableTeacherProfile,
  TimetableWorkspace,
  TutoriaCicloConfig,
  TutoriaEscolha,
  TutoriaRegistro,
  TutoriaVaga,
  UserAccount,
} from '../types';
import { GRADE_HORARIOS_PADRAO, type OcorrenciasDatabase } from '../data/ocorrenciasDefaults';
import { createDefaultSchoolCalendar, getLocalTodayISO } from '../utils/calendarUtils';
import { getActiveAcademicYear, matchesAcademicYear, normalizeAcademicYear } from './academicYearState';

export const DEMO_MODE_SESSION_KEY = 'eduscope_demo_mode_2027';
export const DEMO_ROLE_SESSION_KEY = 'eduscope_demo_view_role';
export const DEMO_TEACHER_ID_SESSION_KEY = 'eduscope_demo_simulated_teacher_id';
export const DEMO_MASTER_NAME_SESSION_KEY = 'eduscope_demo_master_name';
export const DEMO_SCHOOL_ID = 'demo-ee-antonio-carlos-2027';
export const DEMO_SCHOOL_NAME = 'EE Prof. Antônio Carlos — PEI (Demonstração 2027)';
export const DEMO_ACADEMIC_YEAR = 2027;

export interface DemoAuditEntry {
  id: string;
  schoolId?: string;
  userId?: string;
  userEmail?: string;
  userRole?: string;
  acao: string;
  modulo: string;
  registroId: string;
  detalhes: string;
  timestamp: string;
}

export interface DemoMemoryDatabase {
  schools: School[];
  users: UserAccount[];
  classes: SchoolClass[];
  classesByYear?: Record<number, SchoolClass[]>;
  students: Student[];
  studentsByYear?: Record<number, Student[]>;
  attendance: AttendanceRecord[];
  attendanceByYear?: Record<number, AttendanceRecord[]>;
  alerts: ParentAlert[];
  interventions: InterventionCase[];
  gate: GateRecord[];
  ocorrencias: OcorrenciasDatabase;
  tablets: any;
  calendar: SchoolCalendarConfig;
  calendarByYear?: Record<number, SchoolCalendarConfig>;
  teacherSchedules: TeacherScheduleSlot[];
  timetableWorkspace: TimetableWorkspace;
  timetableWorkspaceByYear?: Record<number, TimetableWorkspace>;
  announcements: InternalAnnouncement[];
  notifications: SchoolNotification[];
  curricula: PrioritizedCurriculumEntry[];
  deadlines: PlanningDeadline[];
  planningDocs: PlanningDocument[];
  agendaEntries: TeacherAgendaEntry[];
  synthesisSheets: BimesterSynthesisSheet[];
  tutoriaRegistros: TutoriaRegistro[];
  tutoriaVagas: TutoriaVaga[];
  tutoriaEscolhas: TutoriaEscolha[];
  tutoriaCiclo: TutoriaCicloConfig;
  tutoriaCicloByYear?: Record<number, TutoriaCicloConfig>;
  educacaoEspecialPlanos: EducacaoEspecialPlano[];
  educacaoEspecialAtendimentos: EducacaoEspecialAtendimento[];
  auditLogs: DemoAuditEntry[];
}

// =========================================================================
// ESTADO DE SESSÃO (EXCLUSIVO sessionStorage + MEMÓRIA RAM)
// =========================================================================

let memoryDemoFlag: boolean | null = null;
let memoryDemoRole: DemoViewRole = 'admin_escola';
let memoryDemoSimulatedTeacherId: string | null = null;
let memoryDemoStore: DemoMemoryDatabase | null = null;

type SimpleListener = () => void;
const attendanceListeners = new Set<SimpleListener>();
const gateListeners = new Set<SimpleListener>();
const timetableListeners = new Set<SimpleListener>();
const notificationListeners = new Set<SimpleListener>();
const tutoriaListeners = new Set<SimpleListener>();
const tutoriaVagasListeners = new Set<SimpleListener>();
const tutoriaEscolhasListeners = new Set<SimpleListener>();
const tutoriaCicloListeners = new Set<SimpleListener>();
const educacaoEspecialPlanosListeners = new Set<SimpleListener>();
const educacaoEspecialAtendimentosListeners = new Set<SimpleListener>();

function emitListeners(set: Set<SimpleListener>) {
  set.forEach(fn => {
    try {
      fn();
    } catch {
      // noop
    }
  });
}

export function isDemoModeActive(): boolean {
  if (memoryDemoFlag !== null) {
    return memoryDemoFlag;
  }
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const val = window.sessionStorage.getItem(DEMO_MODE_SESSION_KEY);
      memoryDemoFlag = val === 'true';
      return memoryDemoFlag;
    }
  } catch {
    // noop
  }
  memoryDemoFlag = false;
  return false;
}

export function getDemoViewRole(): DemoViewRole {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const raw = window.sessionStorage.getItem(DEMO_ROLE_SESSION_KEY);
      if (raw === 'admin_escola' || raw === 'gestao_paac' || raw === 'aoe' || raw === 'professor') {
        memoryDemoRole = raw;
        return raw;
      }
    }
  } catch {
    // noop
  }
  return memoryDemoRole;
}

export function getDemoSimulatedTeacherId(): string | null {
  if (memoryDemoSimulatedTeacherId) {
    return memoryDemoSimulatedTeacherId;
  }
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const raw = window.sessionStorage.getItem(DEMO_TEACHER_ID_SESSION_KEY);
      if (raw && raw.trim()) {
        memoryDemoSimulatedTeacherId = raw.trim();
        return memoryDemoSimulatedTeacherId;
      }
    }
  } catch {
    // noop
  }
  return null;
}

export function setDemoSimulatedTeacherId(teacherId: string | null): string | null {
  const clean = teacherId && teacherId.trim() ? teacherId.trim() : null;
  memoryDemoSimulatedTeacherId = clean;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      if (clean) {
        window.sessionStorage.setItem(DEMO_TEACHER_ID_SESSION_KEY, clean);
      } else {
        window.sessionStorage.removeItem(DEMO_TEACHER_ID_SESSION_KEY);
      }
    }
  } catch {
    // noop
  }
  return clean;
}

export function setDemoViewRole(role: DemoViewRole): DemoViewRole {
  memoryDemoRole = role;
  if (role !== 'professor') {
    setDemoSimulatedTeacherId(null);
  }
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(DEMO_ROLE_SESSION_KEY, role);
    }
  } catch {
    // noop
  }
  return role;
}

export function getDemoSchool(): School {
  return getDemoStore().schools[0];
}

export interface DemoSimulatedTeacherOption {
  id: string;
  name: string;
  username: string;
  email: string;
  roleLabel: string;
  isAeeSpecialist: boolean;
  area?: string;
  disciplines: string[];
  linkedClassIds: string[];
  notes?: string;
}

export function getDemoSimulatedTeachers(): DemoSimulatedTeacherOption[] {
  const store = getDemoStore();
  const activeYear = getActiveAcademicYear();
  const ws = store.timetableWorkspaceByYear?.[activeYear] || store.timetableWorkspace;
  const teacherProfileById = new Map<string, TimetableTeacherProfile>();
  const teacherProfileByName = new Map<string, TimetableTeacherProfile>();
  (ws?.teachers || []).forEach(tp => {
    if (tp.id) teacherProfileById.set(tp.id, tp);
    if (tp.userId) teacherProfileById.set(tp.userId, tp);
    if (tp.name) teacherProfileByName.set(tp.name.trim().toLowerCase(), tp);
  });

  const activeProfUsers = (store.users || []).filter(
    u => u.role === 'professor' && u.active !== false
  );
  // Prioriza docentes sem duplicar e-mail/nome caso o mesmo docente tenha sido renovado de 2026 para 2027
  const uniqueProfMap = new Map<string, UserAccount>();
  activeProfUsers.forEach(u => {
    const key = (u.email || u.name || u.id).trim().toLowerCase();
    const existing = uniqueProfMap.get(key);
    if (!existing || (u.anoLetivo || 2026) >= (existing.anoLetivo || 2026)) {
      uniqueProfMap.set(key, u);
    }
  });

  return Array.from(uniqueProfMap.values())
    .map(u => {
      const profile =
        teacherProfileById.get(u.id) ||
        teacherProfileByName.get(u.name.trim().toLowerCase());
      const area = u.area || profile?.area || (u.isAeeSpecialist ? 'AEE' : undefined);
      const disciplines =
        Array.isArray(u.disciplines) && u.disciplines.length > 0
          ? u.disciplines
          : Array.isArray(profile?.disciplines) && profile!.disciplines.length > 0
          ? profile!.disciplines
          : u.isAeeSpecialist
          ? ['Sala de Recursos / AEE']
          : [];

      const classIdSet = new Set<string>();
      const normName = u.name.trim().toLowerCase();
      (ws?.matrix || []).forEach(m => {
        if (m.classId && m.teacherName.trim().toLowerCase() === normName) {
          classIdSet.add(m.classId);
        }
      });
      (ws?.cells || []).forEach(c => {
        if (c.classId && c.teacherName.trim().toLowerCase() === normName) {
          classIdSet.add(c.classId);
        }
      });
      (store.teacherSchedules || []).forEach(s => {
        if (s.classId && (s.teacherId === u.id || s.teacherName.trim().toLowerCase() === normName)) {
          classIdSet.add(s.classId);
        }
      });

      return {
        id: u.id,
        name: u.name,
        username: u.username,
        email: u.email || `${u.username}@demo2027.edu.br`,
        roleLabel: u.roleLabel || (u.isAeeSpecialist ? 'Professor(a) Especialista AEE' : 'Professor(a)'),
        isAeeSpecialist: u.isAeeSpecialist === true,
        area,
        disciplines,
        linkedClassIds: Array.from(classIdSet),
        notes: u.notes,
      };
    });
}

export function getDemoStore(): DemoMemoryDatabase {
  if (!memoryDemoStore) {
    let savedMasterName: string | undefined;
    try {
      savedMasterName = window.sessionStorage.getItem(DEMO_MASTER_NAME_SESSION_KEY) || undefined;
    } catch {
      savedMasterName = undefined;
    }
    memoryDemoStore = buildDemo2027Database(savedMasterName);
  }
  return memoryDemoStore;
}

export function activateDemoMode(masterUserName?: string): DemoMemoryDatabase {
  memoryDemoFlag = true;
  memoryDemoRole = 'admin_escola';
  memoryDemoSimulatedTeacherId = null;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(DEMO_MODE_SESSION_KEY, 'true');
      window.sessionStorage.setItem(DEMO_ROLE_SESSION_KEY, 'admin_escola');
      window.sessionStorage.removeItem(DEMO_TEACHER_ID_SESSION_KEY);
      if (masterUserName) {
        window.sessionStorage.setItem(DEMO_MASTER_NAME_SESSION_KEY, masterUserName);
      }
    }
  } catch {
    // noop
  }
  memoryDemoStore = buildDemo2027Database(masterUserName);
  return memoryDemoStore;
}

export function deactivateDemoMode(): void {
  memoryDemoFlag = false;
  memoryDemoRole = 'admin_escola';
  memoryDemoSimulatedTeacherId = null;
  memoryDemoStore = null;
  attendanceListeners.clear();
  gateListeners.clear();
  timetableListeners.clear();
  notificationListeners.clear();
  tutoriaListeners.clear();
  tutoriaVagasListeners.clear();
  tutoriaEscolhasListeners.clear();
  tutoriaCicloListeners.clear();
  educacaoEspecialPlanosListeners.clear();
  educacaoEspecialAtendimentosListeners.clear();
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(DEMO_MODE_SESSION_KEY);
      window.sessionStorage.removeItem(DEMO_ROLE_SESSION_KEY);
      window.sessionStorage.removeItem(DEMO_TEACHER_ID_SESSION_KEY);
      window.sessionStorage.removeItem(DEMO_MASTER_NAME_SESSION_KEY);
    }
  } catch {
    // noop
  }
}

// =========================================================================
// ASSINATURAS LOCAIS EM MEMÓRIA (SUBSTITUEM onSnapshot NO MODO SIMULAÇÃO)
// =========================================================================

export function subscribeDemoAttendance(
  cb: (records: AttendanceRecord[]) => void,
  dateFilter?: string,
  academicYear?: number
): () => void {
  const push = () => {
    const store = getDemoStore();
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const all = store.attendanceByYear?.[targetYear] ?? (targetYear === 2026 ? store.attendance : []);
    cb(dateFilter ? all.filter(r => r.date === dateFilter) : [...all]);
  };
  push();
  attendanceListeners.add(push);
  return () => attendanceListeners.delete(push);
}

export function subscribeDemoGate(
  cb: (records: GateRecord[]) => void,
  dateFilter?: string,
  academicYear?: number
): () => void {
  const push = () => {
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const all = getDemoStore().gate.filter(r => matchesAcademicYear(r.anoLetivo, targetYear));
    cb(dateFilter ? all.filter(r => r.date === dateFilter) : [...all]);
  };
  push();
  gateListeners.add(push);
  return () => gateListeners.delete(push);
}

export function subscribeDemoTimetable(
  cb: (workspace: TimetableWorkspace | null) => void,
  academicYear?: number
): () => void {
  const push = () => {
    const store = getDemoStore();
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const ws = store.timetableWorkspaceByYear?.[targetYear] || (targetYear === 2026 ? store.timetableWorkspace : null);
    cb(ws);
  };
  push();
  timetableListeners.add(push);
  return () => timetableListeners.delete(push);
}

export function subscribeDemoNotifications(cb: (notifications: SchoolNotification[]) => void): () => void {
  const push = () => {
    const sorted = [...getDemoStore().notifications].sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
    cb(sorted);
  };
  push();
  notificationListeners.add(push);
  return () => notificationListeners.delete(push);
}

export function notifyDemoAttendanceUpdated() {
  emitListeners(attendanceListeners);
}

export function notifyDemoGateUpdated() {
  emitListeners(gateListeners);
}

export function notifyDemoTimetableUpdated() {
  emitListeners(timetableListeners);
}

export function notifyDemoNotificationsUpdated() {
  emitListeners(notificationListeners);
}

export function subscribeDemoTutoria(cb: (records: TutoriaRegistro[]) => void): () => void {
  const push = () => {
    const sorted = [...(getDemoStore().tutoriaRegistros || [])].sort((a, b) =>
      String(b.data || '').localeCompare(String(a.data || ''))
    );
    cb(sorted);
  };
  push();
  tutoriaListeners.add(push);
  return () => tutoriaListeners.delete(push);
}

export function notifyDemoTutoriaUpdated() {
  emitListeners(tutoriaListeners);
}

export function subscribeDemoTutoriaVagas(cb: (items: TutoriaVaga[]) => void): () => void {
  const push = () => {
    cb([...(getDemoStore().tutoriaVagas || [])]);
  };
  push();
  tutoriaVagasListeners.add(push);
  return () => tutoriaVagasListeners.delete(push);
}

export function notifyDemoTutoriaVagasUpdated() {
  emitListeners(tutoriaVagasListeners);
}

export function subscribeDemoTutoriaEscolhas(cb: (items: TutoriaEscolha[]) => void): () => void {
  const push = () => {
    cb([...(getDemoStore().tutoriaEscolhas || [])]);
  };
  push();
  tutoriaEscolhasListeners.add(push);
  return () => tutoriaEscolhasListeners.delete(push);
}

export function notifyDemoTutoriaEscolhasUpdated() {
  emitListeners(tutoriaEscolhasListeners);
}

export function subscribeDemoTutoriaCiclo(cb: (ciclo: TutoriaCicloConfig) => void): () => void {
  const push = () => {
    cb({ ...getDemoStore().tutoriaCiclo });
  };
  push();
  tutoriaCicloListeners.add(push);
  return () => tutoriaCicloListeners.delete(push);
}

export function notifyDemoTutoriaCicloUpdated() {
  emitListeners(tutoriaCicloListeners);
}

export function subscribeDemoEducacaoEspecialPlanos(
  cb: (items: EducacaoEspecialPlano[]) => void
): () => void {
  const push = () => {
    cb([...(getDemoStore().educacaoEspecialPlanos || [])]);
  };
  push();
  educacaoEspecialPlanosListeners.add(push);
  return () => educacaoEspecialPlanosListeners.delete(push);
}

export function notifyDemoEducacaoEspecialPlanosUpdated() {
  emitListeners(educacaoEspecialPlanosListeners);
}

export function subscribeDemoEducacaoEspecialAtendimentos(
  cb: (items: EducacaoEspecialAtendimento[]) => void
): () => void {
  const push = () => {
    const sorted = [...(getDemoStore().educacaoEspecialAtendimentos || [])].sort((a, b) =>
      String(b.data || '').localeCompare(String(a.data || ''))
    );
    cb(sorted);
  };
  push();
  educacaoEspecialAtendimentosListeners.add(push);
  return () => educacaoEspecialAtendimentosListeners.delete(push);
}

export function notifyDemoEducacaoEspecialAtendimentosUpdated() {
  emitListeners(educacaoEspecialAtendimentosListeners);
}

// =========================================================================
// GERADOR DETERMINÍSTICO COMPLETO — EE PROF. ANTÔNIO CARLOS — PEI (DEMO 2027)
// =========================================================================

function getRecentSchoolDates(count: number): string[] {
  const result: string[] = [];
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  let guard = 0;
  while (result.length < count && guard < 30) {
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      result.unshift(`${y}-${m}-${day}`);
    }
    d.setDate(d.getDate() - 1);
    guard++;
  }
  return result.length > 0 ? result : [getLocalTodayISO()];
}

function formatBRDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  if (!y || !m || !d) return iso;
  return `${d}/${m}/${y}`;
}

function addDaysISO(baseIso: string, deltaDays: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1, 12, 0, 0);
  dt.setDate(dt.getDate() + deltaDays);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

const FIRST_NAMES_F = [
  'Alice', 'Beatriz', 'Camila', 'Clara', 'Eduarda', 'Emanuely', 'Fernanda', 'Gabriela',
  'Helena', 'Isabela', 'Júlia', 'Larissa', 'Laura', 'Letícia', 'Lívia', 'Lorena',
  'Luiza', 'Manuela', 'Maria Clara', 'Maria Eduarda', 'Mariana', 'Melissa', 'Natália', 'Nicole',
  'Olívia', 'Rafaela', 'Rebeca', 'Sofia', 'Valentina', 'Yasmin',
];

const FIRST_NAMES_M = [
  'Arthur', 'Bernardo', 'Bruno', 'Caio', 'Cauã', 'Daniel', 'Davi', 'Eduardo',
  'Enzo', 'Felipe', 'Gabriel', 'Guilherme', 'Gustavo', 'Heitor', 'Henrique', 'Igor',
  'João Pedro', 'João Vitor', 'Kaio', 'Leonardo', 'Lorenzo', 'Lucas', 'Matheus', 'Miguel',
  'Murilo', 'Nicolas', 'Pedro Henrique', 'Rafael', 'Samuel', 'Vinícius',
];

const LAST_NAMES = [
  'Silva', 'Santos', 'Oliveira', 'Souza', 'Rodrigues', 'Ferreira', 'Alves', 'Pereira',
  'Lima', 'Gomes', 'Costa', 'Ribeiro', 'Martins', 'Carvalho', 'Almeida', 'Lopes',
  'Soares', 'Fernandes', 'Vieira', 'Barbosa', 'Rocha', 'Dias', 'Nascimento', 'Andrade',
  'Moreira', 'Nunes', 'Marques', 'Machado', 'Mendes', 'Freitas',
];

const GUARDIAN_FIRST_NAMES = [
  'Adriana', 'Alessandra', 'Aline', 'Andréia', 'Carla', 'Cláudia', 'Cristiane', 'Daniela',
  'Elaine', 'Fabiana', 'Flávia', 'Gisele', 'Juliana', 'Karina', 'Luciana', 'Márcia',
  'Patrícia', 'Renata', 'Rosângela', 'Sandra', 'Simone', 'Tatiane', 'Vanessa', 'Viviane',
  'Alexandre', 'Carlos', 'Cláudio', 'Edson', 'Fábio', 'Marcelo', 'Marcos', 'Paulo',
  'Ricardo', 'Roberto', 'Rodrigo', 'Sérgio',
];

const NEIGHBORHOODS = [
  'Jardim Primavera', 'Vila Nova Esperança', 'Parque das Flores', 'Centro',
  'Jardim Bela Vista', 'Vila São José', 'Residencial Paineiras', 'Jardim Alvorada',
];

const STREETS = [
  'Rua das Acácias', 'Av. Brasil Central', 'Rua José Bonifácio', 'Rua Tiradentes',
  'Rua das Palmeiras', 'Av. Independência', 'Rua Santos Dumont', 'Rua Sete de Setembro',
  'Rua Monteiro Lobato', 'Rua Castro Alves',
];

const DUA_PROFILES = [
  {
    factor: 'Inclusão / DUA — TEA Nível 1',
    note: 'Estudante com plano DUA ativo (TEA Nível 1). Priorizar rotina visual estruturada, enunciados objetivos e assento próximo à lousa.',
  },
  {
    factor: 'Inclusão / DUA — TDAH',
    note: 'Acompanhamento DUA (TDAH). Avaliações com tempo estendido, fragmentação de tarefas e feedback positivo frequente.',
  },
  {
    factor: 'Inclusão / DUA — Dislexia',
    note: 'Plano DUA (Dislexia). Utilizar fonte ampliada, apoio oral em provas dissertativas e mapa mental para revisão.',
  },
  {
    factor: 'Inclusão / DUA — Deficiência Auditiva Leve',
    note: 'Plano DUA (Deficiência Auditiva). Assento na primeira fileira, apoio visual nos slides e transcrição dos vídeos.',
  },
  {
    factor: 'Inclusão / DUA — Baixa Visão',
    note: 'Plano DUA (Baixa Visão). Material impresso ampliado (fonte 16pt) e alto contraste em atividades digitais.',
  },
  {
    factor: 'Inclusão / DUA — Altas Habilidades',
    note: 'Plano DUA (Enriquecimento Curricular). Propor desafios de aprofundamento em projetos interdisciplinares e monitoria entre pares.',
  },
];

function buildDemo2027Database(masterUserName?: string): DemoMemoryDatabase {
  const todayIso = getLocalTodayISO();
  const recentDates = getRecentSchoolDates(5);
  const latestDate = recentDates[recentDates.length - 1] || todayIso;
  const nowIso = new Date().toISOString();

  // 1. Escola Fictícia Completa (2027)
  const demoSchool: School = {
    id: DEMO_SCHOOL_ID,
    name: DEMO_SCHOOL_NAME,
    codeCie: '920271',
    network: 'Rede Estadual SP — Programa Ensino Integral (PEI)',
    city: 'São Paulo / SP',
    directorName: 'Prof.ª Márcia Helena Ribeiro',
    phone: '(11) 3492-2027',
    active: true,
    createdAt: '2026-11-01T08:00:00.000Z',
    anoVigente: 2026,
    ano2027Liberado: true,
    perfilAcesso2027: 'toda_escola',
    yearStatuses: {
      '2026': 'vigente',
      '2027': 'liberado',
    },
    modules: {
      diario: true,
      portaria: true,
      busca_ativa: true,
      ocorrencias: true,
      tablets: true,
      relatorios: true,
      grade_calendario: true,
      planejamento: true,
      agenda_docente: true,
      sintese_bimestral: true,
      tutoria: true,
      educacao_especial: true,
    },
  };

  // 2. Equipe Escolar Fictícia (para Comunicados, Ocorrências, Grade, Tutoria, Educação Especial e Perfis)
  const demoProfessors = [
    {
      id: 'demo-prof-1',
      name: 'Prof.ª Ana Paula Ferreira',
      area: 'LGG',
      disciplines: ['Língua Portuguesa', 'Redação e Leitura'],
      email: 'ana.ferreira@demo2027.edu.br',
      assignedClassIds: ['demo-cls-6a', 'demo-cls-8a', 'demo-cls-9a'],
    },
    {
      id: 'demo-prof-2',
      name: 'Prof. Carlos Eduardo Nogueira',
      area: 'MAT',
      disciplines: ['Matemática', 'Educação Financeira'],
      email: 'carlos.nogueira@demo2027.edu.br',
      assignedClassIds: ['demo-cls-7b', 'demo-cls-9a', 'demo-cls-1ema'],
    },
    {
      id: 'demo-prof-3',
      name: 'Prof.ª Juliana Mendes Prado',
      area: 'CHS',
      disciplines: ['História', 'Projeto de Vida'],
      email: 'juliana.prado@demo2027.edu.br',
      assignedClassIds: ['demo-cls-8a', 'demo-cls-9a', 'demo-cls-1ema', 'demo-cls-2emb'],
    },
    {
      id: 'demo-prof-4',
      name: 'Prof. Rodrigo Augusto Lima',
      area: 'CNT',
      disciplines: ['Ciências', 'Biologia'],
      email: 'rodrigo.lima@demo2027.edu.br',
      assignedClassIds: ['demo-cls-6a', 'demo-cls-7b', 'demo-cls-9a'],
    },
    {
      id: 'demo-prof-5',
      name: 'Prof.ª Camila Beatriz Souza',
      area: 'CHS',
      disciplines: ['Geografia', 'Sociologia'],
      email: 'camila.souza@demo2027.edu.br',
      assignedClassIds: ['demo-cls-6a', 'demo-cls-7b', 'demo-cls-2emb'],
    },
    {
      id: 'demo-prof-6',
      name: 'Prof. Marcelo Henrique Dias',
      area: 'LGG',
      disciplines: ['Língua Inglesa', 'Arte'],
      email: 'marcelo.dias@demo2027.edu.br',
      assignedClassIds: ['demo-cls-6a', 'demo-cls-7b', 'demo-cls-1ema', 'demo-cls-2emb'],
    },
    {
      id: 'demo-prof-7',
      name: 'Prof.ª Patrícia Oliveira Castro',
      area: 'CNT',
      disciplines: ['Física', 'Química'],
      email: 'patricia.castro@demo2027.edu.br',
      assignedClassIds: ['demo-cls-8a', 'demo-cls-1ema', 'demo-cls-2emb'],
    },
    {
      id: 'demo-prof-8',
      name: 'Prof. Fernando César Alves',
      area: 'INOVA',
      disciplines: ['Educação Física', 'Tecnologia e Inovação'],
      email: 'fernando.alves@demo2027.edu.br',
      assignedClassIds: ['demo-cls-6a', 'demo-cls-7b', 'demo-cls-8a', 'demo-cls-2emb'],
    },
  ];

  // Mantemos o nome canônico da docente principal (demo-prof-1) para coerência total no seletor "Professor Simulado"
  const primaryTeacherName = demoProfessors[0].name;
  const _masterContextRef = masterUserName;
  void _masterContextRef;

  const demoUsers: UserAccount[] = [
    {
      id: 'demo-usr-dir',
      name: 'Prof.ª Márcia Helena Ribeiro',
      username: 'marcia.ribeiro',
      email: 'direcao@demo2027.edu.br',
      role: 'admin_escola',
      roleLabel: 'Direção / Admin Escola',
      createdAt: '2026-11-01T08:00:00.000Z',
      active: true,
      schoolId: DEMO_SCHOOL_ID,
    },
    {
      id: 'demo-usr-paac',
      name: 'Prof. Ricardo Tadeu Vasconcelos',
      username: 'ricardo.paac',
      email: 'paac@demo2027.edu.br',
      role: 'gestao_paac',
      roleLabel: 'Gestão / PAAC',
      createdAt: '2026-11-01T08:00:00.000Z',
      active: true,
      schoolId: DEMO_SCHOOL_ID,
    },
    {
      id: 'demo-usr-aoe-1',
      name: 'Sandra Regina da Costa',
      username: 'sandra.aoe',
      email: 'aoe1@demo2027.edu.br',
      role: 'aoe',
      roleLabel: 'AOE / Secretaria',
      createdAt: '2026-11-01T08:00:00.000Z',
      active: true,
      schoolId: DEMO_SCHOOL_ID,
    },
    {
      id: 'demo-usr-aoe-2',
      name: 'Marcos Vinícius Correia',
      username: 'marcos.aoe',
      email: 'aoe2@demo2027.edu.br',
      role: 'aoe',
      roleLabel: 'AOE / Entradas & Saídas',
      createdAt: '2026-11-01T08:00:00.000Z',
      active: true,
      schoolId: DEMO_SCHOOL_ID,
    },
    // Professores principais no topo para facilitar testes rápidos no seletor "Professor Simulado"
    ...demoProfessors.slice(0, 3).map(p => ({
      id: p.id,
      name: p.name,
      username: p.email.split('@')[0],
      email: p.email,
      role: 'professor' as const,
      roleLabel: 'Professor(a)',
      area: p.area,
      disciplines: p.disciplines,
      createdAt: '2026-11-01T08:00:00.000Z',
      active: true,
      schoolId: DEMO_SCHOOL_ID,
    })),
    {
      id: 'demo-usr-aee',
      name: 'Prof.ª Simone Aparecida Luz',
      username: 'simone.aee',
      email: 'aee.especialista@demo2027.edu.br',
      role: 'professor',
      roleLabel: 'Professor(a) Especialista AEE',
      area: 'AEE',
      disciplines: ['Sala de Recursos / AEE'],
      createdAt: '2026-11-01T08:00:00.000Z',
      active: true,
      schoolId: DEMO_SCHOOL_ID,
      isAeeSpecialist: true,
      notes: 'Sala de Recursos Multifuncionais / AEE e articulação PAEE',
    },
    ...demoProfessors.slice(3).map(p => ({
      id: p.id,
      name: p.name,
      username: p.email.split('@')[0],
      email: p.email,
      role: 'professor' as const,
      roleLabel: 'Professor(a)',
      area: p.area,
      disciplines: p.disciplines,
      createdAt: '2026-11-01T08:00:00.000Z',
      active: true,
      schoolId: DEMO_SCHOOL_ID,
    })),
  ];

  // 3. 6 Turmas Exatas solicitadas: 6º A, 7º B, 8º A, 9º A, 1ª Série A e 2ª Série B
  const classSpecs = [
    { id: 'demo-cls-6a', name: '6º A', grade: '6º Ano', room: 'Sala 01', shift: 'Integral' as const },
    { id: 'demo-cls-7b', name: '7º B', grade: '7º Ano', room: 'Sala 04', shift: 'Integral' as const },
    { id: 'demo-cls-8a', name: '8º A', grade: '8º Ano', room: 'Sala 07', shift: 'Integral' as const },
    { id: 'demo-cls-9a', name: '9º A', grade: '9º Ano', room: 'Sala 10', shift: 'Integral' as const },
    { id: 'demo-cls-1ema', name: '1ª Série A', grade: '1ª Série EM', room: 'Sala 14', shift: 'Integral' as const },
    { id: 'demo-cls-2emb', name: '2ª Série B', grade: '2ª Série EM', room: 'Sala 18', shift: 'Integral' as const },
  ];

  const classes: SchoolClass[] = classSpecs.map(spec => ({
    id: spec.id,
    name: spec.name,
    grade: spec.grade,
    shift: spec.shift,
    room: spec.room,
    totalStudents: 20,
    presentToday: 18,
    absentToday: 2,
    attendanceRateToday: 90,
    attendanceRate: 91.5,
    studentsAtRiskCount: 1,
    schoolId: DEMO_SCHOOL_ID,
    anoLetivo: DEMO_ACADEMIC_YEAR,
  }));

  // 4. 120 Estudantes Fictícios (20 por turma) com RAs, tutores, responsáveis, telefones, Inclusão/DUA e 6 alunos em risco de busca ativa
  const students: Student[] = [];
  // 1 aluno em risco de busca ativa em cada uma das 6 turmas = exatamente 6 estudantes em risco
  const atRiskConfigs: Record<string, { consecutive: number; totalAbs: number; rate: number; risk: 'critico' | 'alto'; status: 'evasao_iminente' | 'em_busca_ativa'; reason: string }> = {
    'demo-cls-6a': { consecutive: 5, totalAbs: 11, rate: 68, risk: 'critico', status: 'evasao_iminente', reason: '5 faltas consecutivas injustificadas relatadas pela AOE; dificuldade de transporte escolar.' },
    'demo-cls-7b': { consecutive: 4, totalAbs: 9, rate: 71, risk: 'critico', status: 'em_busca_ativa', reason: '4 faltas seguidas sem justificativa familiar após retorno de avaliação diagnóstica.' },
    'demo-cls-8a': { consecutive: 3, totalAbs: 8, rate: 74, risk: 'alto', status: 'em_busca_ativa', reason: '3 faltas consecutivas e histórico de ausências às segundas e sextas-feiras.' },
    'demo-cls-9a': { consecutive: 5, totalAbs: 12, rate: 64, risk: 'critico', status: 'evasao_iminente', reason: '5 faltas seguidas; família relatou mudança recente de bairro e necessidade de acompanhamento.' },
    'demo-cls-1ema': { consecutive: 4, totalAbs: 10, rate: 70, risk: 'critico', status: 'em_busca_ativa', reason: '4 faltas consecutivas sem resposta ao primeiro contato telefônico.' },
    'demo-cls-2emb': { consecutive: 3, totalAbs: 9, rate: 73, risk: 'alto', status: 'em_busca_ativa', reason: '3 faltas seguidas e queda na participação nas aulas do período integral.' },
  };

  let globalStudentIdx = 0;
  classSpecs.forEach((cls, clsIdx) => {
    for (let i = 0; i < 20; i++) {
      globalStudentIdx++;
      const isFemale = (globalStudentIdx + clsIdx) % 2 === 0;
      const firstList = isFemale ? FIRST_NAMES_F : FIRST_NAMES_M;
      const firstName = firstList[(globalStudentIdx * 3 + clsIdx * 5) % firstList.length];
      const last1 = LAST_NAMES[(globalStudentIdx * 7 + clsIdx) % LAST_NAMES.length];
      const last2 = LAST_NAMES[(globalStudentIdx * 11 + i * 2 + 3) % LAST_NAMES.length];
      const fullName = `${firstName} ${last1}${last2 !== last1 ? ` ${last2}` : ''}`;

      const guardianFirst = GUARDIAN_FIRST_NAMES[(globalStudentIdx * 5 + clsIdx) % GUARDIAN_FIRST_NAMES.length];
      const guardianRelation = globalStudentIdx % 4 === 0 ? 'Pai' : globalStudentIdx % 7 === 0 ? 'Avó / Responsável' : 'Mãe';
      const guardianName = `${guardianFirst} ${last1}`;
      const phoneMid = String(94100 + ((globalStudentIdx * 137) % 5800)).padStart(5, '0');
      const phoneEnd = String(1100 + ((globalStudentIdx * 293) % 8800)).padStart(4, '0');
      const guardianPhone = `(11) ${phoneMid}-${phoneEnd}`;

      const tutorProf = demoProfessors[(clsIdx + i) % demoProfessors.length].name;
      const raNumber = `000112027${String(globalStudentIdx).padStart(4, '0')}-${(globalStudentIdx % 9) + 1}`;
      const street = STREETS[(globalStudentIdx + clsIdx) % STREETS.length];
      const neighborhood = NEIGHBORHOODS[(globalStudentIdx * 2 + clsIdx) % NEIGHBORHOODS.length];
      const address = `${street}, ${120 + globalStudentIdx * 7}`;

      const studentId = `demo-stu-${clsIdx + 1}-${String(i + 1).padStart(2, '0')}`;
      const isAtRisk = i === 2; // 1 por turma = 6 estudantes em risco de busca ativa
      const isDua = i === 4 || i === 13; // 2 por turma = 12 estudantes sinalizados com Inclusão/DUA

      const riskCfg = isAtRisk ? atRiskConfigs[cls.id] : null;
      const duaProfile = isDua ? DUA_PROFILES[(clsIdx * 2 + (i === 13 ? 1 : 0)) % DUA_PROFILES.length] : null;

      const vulnerabilityFactors: string[] = [];
      if (duaProfile) vulnerabilityFactors.push(duaProfile.factor);
      if (isAtRisk) vulnerabilityFactors.push('Infrequência recorrente (Busca Ativa)');

      const baseAbsences = isAtRisk ? riskCfg!.totalAbs : (i % 6 === 0 ? 3 : i % 4 === 0 ? 1 : 0);
      const totalSchoolDays = 35;
      const attendanceRate = isAtRisk
        ? riskCfg!.rate
        : Math.max(85, Math.round(((totalSchoolDays - baseAbsences) / totalSchoolDays) * 100));

      students.push({
        id: studentId,
        name: fullName,
        ra: raNumber,
        classId: cls.id,
        className: cls.name,
        tutor: tutorProf,
        guardianName,
        guardianPhone,
        guardianRelationship: guardianRelation,
        address,
        neighborhood,
        status: isAtRisk ? riskCfg!.status : (baseAbsences >= 3 ? 'alerta' : 'regular'),
        riskLevel: isAtRisk ? riskCfg!.risk : (baseAbsences >= 3 ? 'moderado' : 'baixo'),
        totalSchoolDays,
        totalAbsences: baseAbsences,
        consecutiveAbsences: isAtRisk ? riskCfg!.consecutive : 0,
        attendanceRate,
        vulnerabilityFactors,
        duaEnabled: Boolean(duaProfile),
        duaNeeds: duaProfile ? duaProfile.note : '',
        duaTags: duaProfile
          ? [
              duaProfile.factor.replace(/^Inclusão \/ DUA\s*—\s*/i, ''),
              'Adaptação de avaliação',
              'Recursos visuais / fonte ampliada',
            ]
          : [],
        lastAttendanceDate: isAtRisk ? addDaysISO(recentDates[0] || todayIso, -2) : latestDate,
        activeInterventionId: isAtRisk ? `demo-int-${clsIdx + 1}` : undefined,
        notes: duaProfile
          ? duaProfile.note
          : isAtRisk
            ? riskCfg!.reason
            : undefined,
        schoolId: DEMO_SCHOOL_ID,
        anoLetivo: DEMO_ACADEMIC_YEAR,
      });
    }
  });

  // Vincula tutorados estratégicos (com ocorrências, busca ativa e DUA) aos 3 professores principais
  const prof1TutorIndices = [2, 4, 9, 31, 45, 66];
  prof1TutorIndices.forEach(idx => {
    if (students[idx]) {
      students[idx].tutor = primaryTeacherName;
    }
  });
  const prof2TutorIndices = [22, 24, 33, 62, 82];
  prof2TutorIndices.forEach(idx => {
    if (students[idx]) {
      students[idx].tutor = demoProfessors[1].name;
    }
  });
  const prof3TutorIndices = [42, 44, 84, 102, 104];
  prof3TutorIndices.forEach(idx => {
    if (students[idx]) {
      students[idx].tutor = demoProfessors[2].name;
    }
  });

  const atRiskStudents = students.filter(s => s.riskLevel === 'critico' || s.riskLevel === 'alto');

  // 5. Registros recentes da chamada da AOE (últimos 5 dias letivos)
  const attendance: AttendanceRecord[] = [];
  recentDates.forEach((dateStr, dIdx) => {
    students.forEach((stu, sIdx) => {
      const isRiskStu = stu.riskLevel === 'critico' || stu.riskLevel === 'alto';
      let status: AttendanceRecord['status'] = 'presente';
      let justification: string | undefined;
      let medicalCertificate: string | undefined;
      let isCountedAsAbsence = false;

      if (isRiskStu) {
        // Garante faltas consecutivas nos últimos dias (3 a 5 faltas seguidas conforme configuração)
        const needed = stu.consecutiveAbsences || 3;
        const missingFromIdx = Math.max(0, recentDates.length - needed);
        if (dIdx >= missingFromIdx) {
          status = 'falta_injustificada';
          isCountedAsAbsence = true;
        }
      } else if ((sIdx + dIdx * 7) % 29 === 0) {
        status = 'atestado_medico';
        medicalCertificate = 'Atestado médico odontológico / clínico entregue na secretaria (1 dia)';
        isCountedAsAbsence = false;
      } else if ((sIdx + dIdx * 11) % 37 === 0) {
        status = 'falta_justificada';
        justification = 'Responsável informou compromisso familiar pela secretaria';
        isCountedAsAbsence = true;
      } else if ((sIdx + dIdx * 13) % 41 === 0) {
        status = 'atraso';
        isCountedAsAbsence = false;
      }

      attendance.push({
        id: `demo-att-${dateStr}-${stu.id}`,
        studentId: stu.id,
        studentName: stu.name,
        classId: stu.classId,
        className: stu.className,
        date: dateStr,
        status,
        justification,
        medicalCertificate,
        isCountedAsAbsence,
        recordedBy: 'Sandra Regina da Costa (AOE)',
        recordedAt: `${dateStr}T08:15:00.000Z`,
        createdAt: `${dateStr}T08:15:00.000Z`,
        schoolId: DEMO_SCHOOL_ID,
        anoLetivo: DEMO_ACADEMIC_YEAR,
      });
    });
  });

  // Atualiza os indicadores de hoje nas 6 turmas com base na chamada mais recente
  classes.forEach(cls => {
    const classStudents = students.filter(s => s.classId === cls.id);
    const latestRecs = attendance.filter(r => r.classId === cls.id && r.date === latestDate);
    const absentToday = latestRecs.filter(r => r.status === 'falta_injustificada' || r.status === 'falta_justificada').length;
    const presentToday = Math.max(0, classStudents.length - absentToday);
    cls.totalStudents = classStudents.length;
    cls.presentToday = presentToday;
    cls.absentToday = absentToday;
    cls.attendanceRateToday = classStudents.length > 0 ? Math.round((presentToday / classStudents.length) * 100) : 100;
    cls.studentsAtRiskCount = classStudents.filter(s => s.riskLevel === 'critico' || s.riskLevel === 'alto').length;
    cls.attendanceRate = Math.round(
      (classStudents.reduce((acc, s) => acc + s.attendanceRate, 0) / Math.max(1, classStudents.length)) * 10
    ) / 10;
  });

  // 6. Casos de Busca Ativa (6 estudantes em risco) + Alertas WhatsApp
  const interventions: InterventionCase[] = atRiskStudents.map((stu, idx) => {
    const stage: InterventionCase['stage'] =
      idx === 0 || idx === 3
        ? 'contato_telefonico_whatsapp'
        : idx === 1
        ? 'reuniao_pais'
        : idx === 4
        ? 'encaminhado_cras_conselho'
        : 'alerta_inicial';
    // Caso 0 fica parado há 10 dias corridos (~7 dias letivos) em Contato sem resposta para demonstrar o alerta SLA
    const isDemoSlaOverdue = idx === 0;
    const stageSince = isDemoSlaOverdue ? addDaysISO(latestDate, -10) : addDaysISO(latestDate, -2);
    return {
      id: stu.activeInterventionId || `demo-int-${idx + 1}`,
      studentId: stu.id,
      studentName: stu.name,
      classId: stu.classId,
      className: stu.className,
      guardianName: stu.guardianName,
      guardianPhone: stu.guardianPhone,
      priority: stu.riskLevel === 'critico' ? 'urgente_conselho' : 'alta',
      stage,
      stageUpdatedAt: stageSince,
      openedAt: isDemoSlaOverdue ? addDaysISO(latestDate, -12) : addDaysISO(latestDate, -3),
      lastUpdatedAt: stageSince,
      assignedPedagogue: 'Prof. Ricardo Tadeu Vasconcelos (PAAC)',
      reason: stu.notes || 'Infrequência consecutiva detectada na chamada diária da AOE.',
      actionLog: [
        {
          id: `demo-log-${idx + 1}-1`,
          date: isDemoSlaOverdue ? addDaysISO(latestDate, -11) : addDaysISO(latestDate, -2),
          action: 'Alerta automático de busca ativa disparado',
          author: 'Sandra Regina da Costa (AOE)',
          notes: `Estudante completou ${stu.consecutiveAbsences} faltas consecutivas na turma ${stu.className}.`,
          result: 'Encaminhado ao PAAC para contato com a família.',
        },
        {
          id: `demo-log-${idx + 1}-2`,
          date: stageSince,
          action: 'Tentativa de contato via WhatsApp e ligação',
          author: 'Prof. Ricardo Tadeu Vasconcelos (PAAC)',
          notes: `Contato realizado com ${stu.guardianName} (${stu.guardianPhone}).`,
          result: isDemoSlaOverdue
            ? 'Sem atendimento telefônico e sem resposta no WhatsApp até o momento.'
            : idx % 2 === 1
            ? 'Responsável confirmou reunião presencial na escola.'
            : 'Aguardando retorno da família; nova tentativa agendada.',
        },
      ],
      actionPlan: [
        'Realizar acolhimento com professor tutor no retorno',
        'Alinhar plano de reposição de atividades com a coordenação',
        'Monitorar frequência diária pelos próximos 15 dias letivos',
      ],
      targetReturnDate: addDaysISO(latestDate, 2),
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
    };
  });

  const alerts: ParentAlert[] = atRiskStudents.map((stu, idx) => ({
    id: `demo-alert-${idx + 1}`,
    studentId: stu.id,
    studentName: stu.name,
    classId: stu.classId,
    className: stu.className,
    guardianName: stu.guardianName,
    guardianPhone: stu.guardianPhone,
    channel: 'whatsapp',
    triggerReason: stu.consecutiveAbsences >= 4 ? 'mais_de_3_conselho_tutelar' : '3_faltas_consecutivas',
    triggerLabel: `${stu.consecutiveAbsences} faltas consecutivas`,
    messageContent: `Olá ${stu.guardianName}, aqui é da equipe de Busca Ativa da EE Prof. Antônio Carlos (PEI). Notamos que ${stu.name} (${stu.className}) completou ${stu.consecutiveAbsences} faltas seguidas. Gostaríamos de conversar para apoiar o retorno às aulas.`,
    status: idx % 2 === 0 ? 'lido' : 'enviado',
    sentAt: `${latestDate}T09:10:00.000Z`,
    readAt: idx % 2 === 0 ? `${latestDate}T09:42:00.000Z` : undefined,
    guardianFeedback: idx % 2 === 0 ? 'Responsável respondeu que comparecerá amanhã às 08h30.' : undefined,
    autoGenerated: true,
    schoolId: DEMO_SCHOOL_ID,
    anoLetivo: DEMO_ACADEMIC_YEAR,
  }));

  // 7. 5 Registros de Portaria (entradas tardias / saídas antecipadas)
  const gate: GateRecord[] = [
    {
      id: 'demo-gate-1',
      studentId: students[5].id,
      studentName: students[5].name,
      classId: students[5].classId,
      className: students[5].className,
      date: latestDate,
      time: '07:22',
      type: 'entrada_tardia',
      classPeriodId: '1',
      classPeriodName: '1ª Aula',
      classPeriodType: 'aula',
      reason: 'Atraso no transporte coletivo urbano',
      guardianOrAuthorizedPerson: students[5].guardianName,
      guardianPhone: students[5].guardianPhone,
      recordedBy: 'Marcos Vinícius Correia (AOE)',
      notes: 'Estudante encaminhado para sala com autorização de entrada.',
      registeredAt: `${latestDate}T07:23:00.000Z`,
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
    },
    {
      id: 'demo-gate-2',
      studentId: students[26].id,
      studentName: students[26].name,
      classId: students[26].classId,
      className: students[26].className,
      date: latestDate,
      time: '07:38',
      type: 'entrada_tardia',
      classPeriodId: '1',
      classPeriodName: '1ª Aula',
      classPeriodType: 'aula',
      reason: 'Consulta odontológica de rotina pela manhã',
      guardianOrAuthorizedPerson: students[26].guardianName,
      guardianPhone: students[26].guardianPhone,
      recordedBy: 'Marcos Vinícius Correia (AOE)',
      notes: 'Declaração de comparecimento apresentada na secretaria.',
      registeredAt: `${latestDate}T07:39:00.000Z`,
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
    },
    {
      id: 'demo-gate-3',
      studentId: students[48].id,
      studentName: students[48].name,
      classId: students[48].classId,
      className: students[48].className,
      date: latestDate,
      time: '11:10',
      type: 'saida_antecipada',
      classPeriodId: '6',
      classPeriodName: '6ª Aula',
      classPeriodType: 'aula',
      reason: 'Mal-estar estomacal — responsável veio retirar',
      guardianOrAuthorizedPerson: students[48].guardianName,
      guardianPhone: students[48].guardianPhone,
      recordedBy: 'Sandra Regina da Costa (AOE)',
      notes: 'Documento do responsável conferido na portaria.',
      registeredAt: `${latestDate}T11:12:00.000Z`,
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
    },
    {
      id: 'demo-gate-4',
      studentId: students[70].id,
      studentName: students[70].name,
      classId: students[70].classId,
      className: students[70].className,
      date: recentDates[recentDates.length - 2] || latestDate,
      time: '13:30',
      type: 'saida_antecipada',
      classPeriodId: '8',
      classPeriodName: '8ª Aula',
      classPeriodType: 'aula',
      reason: 'Exame médico agendado no posto de saúde',
      guardianOrAuthorizedPerson: students[70].guardianName,
      guardianPhone: students[70].guardianPhone,
      recordedBy: 'Marcos Vinícius Correia (AOE)',
      notes: 'Autorização assinada pelo responsável no livro de portaria.',
      registeredAt: `${recentDates[recentDates.length - 2] || latestDate}T13:31:00.000Z`,
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
    },
    {
      id: 'demo-gate-5',
      studentId: students[103].id,
      studentName: students[103].name,
      classId: students[103].classId,
      className: students[103].className,
      date: recentDates[recentDates.length - 2] || latestDate,
      time: '07:18',
      type: 'entrada_tardia',
      classPeriodId: '1',
      classPeriodName: '1ª Aula',
      classPeriodType: 'aula',
      reason: 'Chuva forte na região — atraso no deslocamento',
      guardianOrAuthorizedPerson: students[103].guardianName,
      guardianPhone: students[103].guardianPhone,
      recordedBy: 'Marcos Vinícius Correia (AOE)',
      notes: 'Liberado para entrada imediata na 1ª aula.',
      registeredAt: `${recentDates[recentDates.length - 2] || latestDate}T07:19:00.000Z`,
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
    },
  ];

  // 8. 4 Ocorrências de exemplo + Tratativas com a Família
  const ocorrencias: OcorrenciasDatabase = {
    estudantes: students.map(s => ({
      nome: s.name,
      turma: s.className,
      tutor: s.tutor || 'Equipe Pedagógica',
    })),
    professores: demoProfessors.map(p => ({
      nome: p.name,
      pin: '',
      perfil: 'professor',
    })),
    turmasPersonalizadas: classes.map(c => c.name),
    ocorrencias: [
      'Indisciplina Leve: Conversas paralelas, uso indevido de celular, não realização de atividades.',
      'Desrespeito: Com colegas, com o professor ou com funcionários.',
      'Agressão verbal: Ofensas, xingamentos, ameaças ou humilhações.',
      'Uso inadequado de dispositivos eletrônicos: Celulares ou aparelhos sem autorização pedagógica.',
      'Descumprimento de combinados do Programa Ensino Integral (PEI).',
      'Saída de sala de aula sem autorização docente.',
    ],
    medidas: [
      'Advertência Verbal: Conversa individual com o estudante.',
      'Mediação Restaurativa com Tutor e PAAC.',
      'Advertência Escrita: Notificação formal anexada ao prontuário do estudante.',
      'Convocação dos Responsáveis para alinhamento pedagógico.',
      'Encaminhamento à Gestão: Avaliação pela direção ou coordenação pedagógica.',
    ],
    aulas: [
      '1ª AULA', '2ª AULA', '3ª AULA', '4ª AULA', '5ª AULA',
      '6ª AULA', '7ª AULA', '8ª AULA', '9ª AULA', 'INTERVALO', 'ALMOÇO', 'TUTORIA',
    ],
    gradeHorarios: GRADE_HORARIOS_PADRAO,
    auxilio: ['NENHUM AUXÍLIO', 'GESTÃO', 'COORDENAÇÃO', 'GESTÃO E COORDENAÇÃO'],
    registros: [
      {
        id: 'demo-oc-001',
        data: formatBRDate(latestDate),
        aula: '3ª AULA',
        turma: students[9].className,
        estudante: students[9].name,
        tutor: students[9].tutor,
        professor: demoProfessors[0].name,
        ocorrencia: 'Uso inadequado de dispositivos eletrônicos: Celulares ou aparelhos sem autorização pedagógica.',
        medida: 'Advertência Verbal: Conversa individual com o estudante.',
        auxilio: 'COORDENAÇÃO',
        descricao: 'Estudante manteve aparelho celular fora da caixa de guarda durante atividade de interpretação textual após duas orientações verbais.',
        mediacao: 'Conversa restaurativa realizada pelo PAAC; combinado de entrega voluntária no início do turno.',
        mediador: 'Prof. Ricardo Tadeu Vasconcelos',
        status: 'Concluído',
        criadoEm: `${latestDate}T09:05:00.000Z`,
        horarioRegistro: '09:05',
        dataPreenchimento: formatBRDate(latestDate),
        timestampPreenchimento: Date.now() - 3600 * 1000 * 3,
      },
      {
        id: 'demo-oc-002',
        data: formatBRDate(latestDate),
        aula: '5ª AULA',
        turma: students[31].className,
        estudante: students[31].name,
        tutor: students[31].tutor,
        professor: demoProfessors[1].name,
        ocorrencia: 'Indisciplina Leve: Conversas paralelas, uso indevido de celular, não realização de atividades.',
        medida: 'Mediação Restaurativa com Tutor e PAAC.',
        auxilio: 'GESTÃO E COORDENAÇÃO',
        descricao: 'Recusa recorrente em realizar os exercícios propostos na plataforma de Matemática, interrompendo os colegas de mesa.',
        status: 'Pendente',
        criadoEm: `${latestDate}T10:50:00.000Z`,
        horarioRegistro: '10:50',
        dataPreenchimento: formatBRDate(latestDate),
        timestampPreenchimento: Date.now() - 3600 * 1000 * 2,
      },
      {
        id: 'demo-oc-003',
        data: formatBRDate(recentDates[recentDates.length - 2] || latestDate),
        aula: 'INTERVALO',
        turma: students[66].className,
        estudante: students[66].name,
        tutor: students[66].tutor,
        professor: demoProfessors[2].name,
        ocorrencia: 'Agressão verbal: Ofensas, xingamentos, ameaças ou humilhações.',
        medida: 'Convocação dos Responsáveis para alinhamento pedagógico.',
        auxilio: 'GESTÃO',
        descricao: 'Desentendimento verbal no pátio durante o intervalo da manhã com colega da turma vizinha.',
        mediacao: 'Círculo restaurativo realizado com os dois estudantes e seus tutores. Responsáveis informados por telefone.',
        mediador: 'Prof.ª Márcia Helena Ribeiro',
        status: 'Concluído',
        criadoEm: `${recentDates[recentDates.length - 2] || latestDate}T09:40:00.000Z`,
        horarioRegistro: '09:40',
        dataPreenchimento: formatBRDate(recentDates[recentDates.length - 2] || latestDate),
        timestampPreenchimento: Date.now() - 3600 * 1000 * 26,
      },
      {
        id: 'demo-oc-004',
        data: formatBRDate(recentDates[recentDates.length - 3] || latestDate),
        aula: '6ª AULA',
        turma: students[88].className,
        estudante: students[88].name,
        tutor: students[88].tutor,
        professor: demoProfessors[3].name,
        ocorrencia: 'Saída de sala de aula sem autorização docente.',
        medida: 'Encaminhamento à Gestão: Avaliação pela direção ou coordenação pedagógica.',
        auxilio: 'COORDENAÇÃO',
        descricao: 'Ausentou-se da aula prática no laboratório de Ciências sem solicitar autorização ao professor.',
        status: 'Em Mediação',
        criadoEm: `${recentDates[recentDates.length - 3] || latestDate}T11:25:00.000Z`,
        horarioRegistro: '11:25',
        dataPreenchimento: formatBRDate(recentDates[recentDates.length - 3] || latestDate),
        timestampPreenchimento: Date.now() - 3600 * 1000 * 50,
      },
      {
        id: 'demo-oc-005',
        data: formatBRDate(recentDates[recentDates.length - 4] || latestDate),
        aula: '5ª AULA',
        turma: students[31].className,
        estudante: students[31].name,
        tutor: students[31].tutor,
        professor: demoProfessors[0].name,
        ocorrencia: 'Uso inadequado de dispositivos eletrônicos: Celulares ou aparelhos sem autorização pedagógica.',
        medida: 'Advertência Verbal: Conversa individual com o estudante.',
        auxilio: 'NENHUM AUXÍLIO',
        descricao: 'Uso reiterado de celular durante a 5ª aula de Língua Portuguesa após duas solicitações para guardar o aparelho.',
        status: 'Concluído',
        criadoEm: `${recentDates[recentDates.length - 4] || latestDate}T10:35:00.000Z`,
        horarioRegistro: '10:35',
        dataPreenchimento: formatBRDate(recentDates[recentDates.length - 4] || latestDate),
        timestampPreenchimento: Date.now() - 3600 * 1000 * 74,
      },
      {
        id: 'demo-oc-006',
        data: formatBRDate(recentDates[recentDates.length - 5] || latestDate),
        aula: '6ª AULA',
        turma: students[31].className,
        estudante: students[31].name,
        tutor: students[31].tutor,
        professor: demoProfessors[2].name,
        ocorrencia: 'Agressão verbal: Ofensas, xingamentos, ameaças ou humilhações.',
        medida: 'Mediação Restaurativa com Tutor e PAAC.',
        auxilio: 'GESTÃO',
        descricao: 'Desentendimento verbal com colega durante atividade em grupo na 6ª aula, exigindo intervenção do PAAC.',
        mediacao: 'Escuta ativa realizada com os envolvidos; acordado acompanhamento próximo com a tutora PEI.',
        mediador: 'Prof. Ricardo Tadeu Vasconcelos',
        status: 'Em Andamento',
        criadoEm: `${recentDates[recentDates.length - 5] || latestDate}T11:30:00.000Z`,
        horarioRegistro: '11:30',
        dataPreenchimento: formatBRDate(recentDates[recentDates.length - 5] || latestDate),
        timestampPreenchimento: Date.now() - 3600 * 1000 * 98,
      },
    ],
    tratativasFamilia: [
      {
        id: 'demo-trat-1',
        data: formatBRDate(recentDates[recentDates.length - 2] || latestDate),
        estudante: students[66].name,
        tratativa: 'Reunião presencial com o responsável na sala da direção. Pactuado acompanhamento semanal com a tutora e reforço dos combinados de convivência.',
        mediador: 'Prof.ª Márcia Helena Ribeiro',
      },
      {
        id: 'demo-trat-2',
        data: formatBRDate(latestDate),
        estudante: students[9].name,
        tratativa: 'Contato telefônico preventivo com a mãe informando sobre o uso do celular em sala; família apoiou os combinados do regimento escolar.',
        mediador: 'Prof. Ricardo Tadeu Vasconcelos',
      },
    ],
  };

  // 9. Agendamentos de Tablets & Inventário de Equipamentos (2027)
  const horariosTablets = [
    '1ª Aula - (07h as 7h45)',
    '2ª Aula - (07h45 as 8h30)',
    '3ª Aula - (08h30 as 9h15)',
    '4ª Aula - (09h35 as 10h20)',
    '5ª Aula - (10h20 as 11h05)',
    '6ª Aula - (11h05 as 11h50)',
    '7ª Aula - (12h40 as 13h25)',
    '8ª Aula - (13h25 as 14h10)',
    '9ª Aula - (14h10 as 14h55)',
  ];

  const tablets = {
    agendamentos: [
      {
        id: 'demo-tab-1',
        data: latestDate,
        aula: horariosTablets[1],
        horario: horariosTablets[1],
        professor: demoProfessors[1].name,
        turma: '7º B',
        tablets: 10,
        quantity: 10,
        quantidade: 10,
        equipmentType: 'Chromebook',
        tipoEquipamento: 'Chromebook',
        checkoutStatus: 'retirado',
        retiradoEm: nowIso,
        retiradoPor: 'PROATEC (Demo)',
        quantidadeRetirada: 10,
        observacao: 'Atividade na plataforma Khan Academy — Frações e Proporções',
        anoLetivo: DEMO_ACADEMIC_YEAR,
        criadoEm: nowIso,
      },
      {
        id: 'demo-tab-2',
        data: latestDate,
        aula: horariosTablets[3],
        horario: horariosTablets[3],
        professor: demoProfessors[0].name,
        turma: '9º A',
        tablets: 12,
        quantity: 12,
        quantidade: 12,
        equipmentType: 'Carrinho de Tablets 01',
        tipoEquipamento: 'Carrinho de Tablets 01',
        checkoutStatus: 'aguardando_retirada',
        observacao: 'Produção textual colaborativa e revisão Redação Paulista',
        anoLetivo: DEMO_ACADEMIC_YEAR,
        criadoEm: nowIso,
      },
      {
        id: 'demo-tab-3',
        data: latestDate,
        aula: horariosTablets[6],
        horario: horariosTablets[6],
        professor: demoProfessors[7].name,
        turma: '1ª Série A',
        tablets: 1,
        quantity: 1,
        quantidade: 1,
        equipmentType: 'Projetor / Caixa de Som',
        tipoEquipamento: 'Projetor / Caixa de Som',
        checkoutStatus: 'aguardando_retirada',
        observacao: 'Oficina de Programação e Robótica — Tecnologia e Inovação',
        anoLetivo: DEMO_ACADEMIC_YEAR,
        criadoEm: nowIso,
      },
      {
        id: 'demo-tab-4',
        data: addDaysISO(latestDate, 1),
        aula: horariosTablets[2],
        horario: horariosTablets[2],
        professor: demoProfessors[3].name,
        turma: '8º A',
        tablets: 12,
        quantity: 12,
        quantidade: 12,
        equipmentType: 'Carrinho de Tablets 01',
        tipoEquipamento: 'Carrinho de Tablets 01',
        checkoutStatus: 'aguardando_retirada',
        observacao: 'Simulador interativo de ecossistemas e cadeias alimentares',
        anoLetivo: DEMO_ACADEMIC_YEAR,
        criadoEm: nowIso,
      },
      {
        id: 'demo-tab-5',
        data: addDaysISO(latestDate, 1),
        aula: horariosTablets[4],
        horario: horariosTablets[4],
        professor: demoProfessors[2].name,
        turma: '2ª Série B',
        tablets: 10,
        quantity: 10,
        quantidade: 10,
        equipmentType: 'Chromebook',
        tipoEquipamento: 'Chromebook',
        checkoutStatus: 'aguardando_retirada',
        observacao: 'Pesquisa guiada de fontes históricas e linha do tempo digital',
        anoLetivo: DEMO_ACADEMIC_YEAR,
        criadoEm: nowIso,
      },
    ],
    horarios: horariosTablets,
    professores: demoProfessors.map(p => p.name),
    turmas: classes.map(c => c.name),
    feriados: [
      { data: '2027-02-09', motivo: 'Carnaval 2027' },
      { data: '2027-03-26', motivo: 'Sexta-feira Santa 2027' },
      { data: '2027-04-21', motivo: 'Dia de Tiradentes' },
      { data: '2027-05-27', motivo: 'Corpus Christi 2027' },
      { data: '2027-09-07', motivo: 'Independência do Brasil' },
      { data: '2027-10-12', motivo: 'Nossa Senhora Aparecida' },
    ],
    equipamentos: [
      ...Array.from({ length: 16 }, (_, idx) => ({
        id: `demo-eq-tab-${String(idx + 1).padStart(2, '0')}`,
        nome: `Tablet Carrinho 01 — ${String(idx + 1).padStart(2, '0')}`,
        tipo: 'Carrinho de Tablets 01',
        patrimonio: `PAT-2027-T${String(idx + 1).padStart(3, '0')}`,
        condicao: idx >= 14 ? 'em_manutencao' : 'em_uso',
        observacao: idx >= 14 ? 'Troca de película e conector USB-C' : 'Carrinho 01 — Operacional',
      })),
      ...Array.from({ length: 12 }, (_, idx) => ({
        id: `demo-eq-chr-${String(idx + 1).padStart(2, '0')}`,
        nome: `Chromebook PEI ${String(idx + 1).padStart(2, '0')}`,
        tipo: 'Chromebook',
        patrimonio: `PAT-2027-C${String(idx + 1).padStart(3, '0')}`,
        condicao: 'em_uso',
        observacao: 'Carrinho 02 — Carregamento verificado',
      })),
      ...Array.from({ length: 3 }, (_, idx) => ({
        id: `demo-eq-proj-${String(idx + 1).padStart(2, '0')}`,
        nome: `Kit Projetor + Caixa de Som ${String(idx + 1).padStart(2, '0')}`,
        tipo: 'Projetor / Caixa de Som',
        patrimonio: `PAT-2027-P${String(idx + 1).padStart(3, '0')}`,
        condicao: 'em_uso',
        observacao: 'Sala de Recursos Audiovisuais',
      })),
    ],
  };

  // 10. Calendário Letivo 2027 Preenchido
  const baseCal2027 = createDefaultSchoolCalendar(DEMO_ACADEMIC_YEAR, DEMO_SCHOOL_ID);
  const calendar: SchoolCalendarConfig = {
    ...baseCal2027,
    schoolId: DEMO_SCHOOL_ID,
    year: DEMO_ACADEMIC_YEAR,
    bimesters: [
      { id: '1B', name: '1º Bimestre', startDate: '2027-02-01', endDate: '2027-04-16' },
      { id: '2B', name: '2º Bimestre', startDate: '2027-04-19', endDate: '2027-07-02' },
      { id: '3B', name: '3º Bimestre', startDate: '2027-07-26', endDate: '2027-10-01' },
      { id: '4B', name: '4º Bimestre', startDate: '2027-10-04', endDate: '2027-12-17' },
    ],
    events: [
      { id: 'evt-2027-planejamento', date: '2027-01-28', endDate: '2027-01-29', title: 'Planejamento Escolar Inicial 2027', type: 'reuniao_pedagogica', countsAsSchoolDay: false },
      { id: 'evt-2027-carnaval', date: '2027-02-08', endDate: '2027-02-10', title: 'Recesso de Carnaval 2027', type: 'recesso', countsAsSchoolDay: false },
      { id: 'evt-2027-paixao', date: '2027-03-26', title: 'Sexta-feira Santa', type: 'feriado', countsAsSchoolDay: false },
      { id: 'evt-2027-conselho-1b', date: '2027-04-16', title: 'Conselho de Classe e Série — 1º Bimestre', type: 'conselho_classe', countsAsSchoolDay: true },
      { id: 'evt-2027-tiradentes', date: '2027-04-21', title: 'Dia de Tiradentes', type: 'feriado', countsAsSchoolDay: false },
      { id: 'evt-2027-trabalho', date: '2027-05-01', title: 'Dia do Trabalho', type: 'feriado', countsAsSchoolDay: false },
      { id: 'evt-2027-sabado-familia', date: '2027-05-15', title: 'Sábado Letivo — Horário de Segunda-feira (Dia da Família)', type: 'sabado_letivo', countsAsSchoolDay: true, equivalentWeekday: 1 },
      { id: 'evt-2027-corpus', date: '2027-05-27', title: 'Corpus Christi', type: 'feriado', countsAsSchoolDay: false },
      { id: 'evt-2027-conselho-2b', date: '2027-07-02', title: 'Conselho de Classe e Série — 2º Bimestre', type: 'conselho_classe', countsAsSchoolDay: true },
      { id: 'evt-2027-ferias-julho', date: '2027-07-05', endDate: '2027-07-23', title: 'Férias Escolares de Julho 2027', type: 'ferias', countsAsSchoolDay: false },
      { id: 'evt-2027-indep', date: '2027-09-07', title: 'Independência do Brasil', type: 'feriado', countsAsSchoolDay: false },
      { id: 'evt-2027-conselho-3b', date: '2027-10-01', title: 'Conselho de Classe e Série — 3º Bimestre', type: 'conselho_classe', countsAsSchoolDay: true },
      { id: 'evt-2027-aparecida', date: '2027-10-12', title: 'Nossa Senhora Aparecida', type: 'feriado', countsAsSchoolDay: false },
      { id: 'evt-2027-prof', date: '2027-10-15', title: 'Dia do Professor — Recesso Escolar', type: 'recesso', countsAsSchoolDay: false },
      { id: 'evt-2027-finados', date: '2027-11-02', title: 'Finados', type: 'feriado', countsAsSchoolDay: false },
      { id: 'evt-2027-proclamacao', date: '2027-11-15', title: 'Proclamação da República', type: 'feriado', countsAsSchoolDay: false },
      { id: 'evt-2027-consciencia', date: '2027-11-20', title: 'Dia da Consciência Negra', type: 'feriado', countsAsSchoolDay: false },
      { id: 'evt-2027-conselho-final', date: '2027-12-17', title: 'Conselho Final 2027 e Encerramento do Ano Letivo', type: 'conselho_classe', countsAsSchoolDay: true },
    ],
    updatedAt: nowIso,
    updatedBy: 'Sistema Demo 2027',
  };

  // 11. Grade Horária / TimetableWorkspace 2027 + TeacherSchedules
  const periods: TimetablePeriodDef[] = [
    { number: 1, id: 'p1', label: '1ª Aula', start: '07:00', end: '07:45' },
    { number: 2, id: 'p2', label: '2ª Aula', start: '07:45', end: '08:30' },
    { number: 3, id: 'p3', label: '3ª Aula', start: '08:30', end: '09:15' },
    { number: 0, id: 'b1', label: 'Intervalo', start: '09:15', end: '09:35', isBreak: true },
    { number: 4, id: 'p4', label: '4ª Aula', start: '09:35', end: '10:20' },
    { number: 5, id: 'p5', label: '5ª Aula', start: '10:20', end: '11:05' },
    { number: 6, id: 'p6', label: '6ª Aula', start: '11:05', end: '11:50' },
    { number: 0, id: 'b2', label: 'Almoço', start: '11:50', end: '12:40', isBreak: true },
    { number: 7, id: 'p7', label: '7ª Aula', start: '12:40', end: '13:25' },
    { number: 8, id: 'p8', label: '8ª Aula', start: '13:25', end: '14:10' },
    { number: 9, id: 'p9', label: '9ª Aula', start: '14:10', end: '14:55' },
  ];

  const teacherProfiles: TimetableTeacherProfile[] = [
    ...demoProfessors.map(p => ({
      id: p.id,
      userId: p.id,
      name: p.name,
      role: 'professor' as const,
      area: p.area,
      areas: [p.area],
      disciplines: p.disciplines,
      multiplicaPeriods: [],
      dailyLimit: 7,
    })),
    {
      id: 'demo-usr-aee',
      userId: 'demo-usr-aee',
      name: 'Prof.ª Simone Aparecida Luz',
      role: 'professor',
      area: 'AEE',
      areas: ['AEE'],
      disciplines: ['Sala de Recursos / AEE'],
      multiplicaPeriods: [],
      dailyLimit: 7,
    },
  ];

  const lessonPeriods = periods.filter(p => !p.isBreak);
  const cells: TimetableGridCell[] = [];
  const teacherSchedules: TeacherScheduleSlot[] = [];

  for (let dow = 1; dow <= 5; dow++) {
    lessonPeriods.forEach((p, pIdx) => {
      classes.forEach((cls, cIdx) => {
        // Seleciona apenas professores atribuídos a esta turma para que o escopo DUA/Planejamento por turma seja realista
        const eligibleProfs = demoProfessors.filter(dp => dp.assignedClassIds.includes(cls.id));
        const pool = eligibleProfs.length > 0 ? eligibleProfs : demoProfessors;
        const prof = pool[(dow + pIdx + cIdx) % pool.length];
        const disc = prof.disciplines?.[pIdx % (prof.disciplines?.length || 1)] || 'Língua Portuguesa';
        cells.push({
          id: `${dow}|${p.id}|${cls.id}`,
          dayOfWeek: dow,
          periodId: p.id,
          periodNumber: p.number,
          periodLabel: p.label,
          classId: cls.id,
          className: cls.name,
          teacherName: prof.name,
          discipline: disc,
          category: 'manual',
        });
        teacherSchedules.push({
          id: `demo-ts-${dow}-${p.id}-${cls.id}`,
          schoolId: DEMO_SCHOOL_ID,
          teacherId: prof.id,
          teacherName: prof.name,
          classId: cls.id,
          className: cls.name,
          dayOfWeek: dow,
          periodId: p.id,
          periodName: p.label,
          subject: disc,
        });
      });
    });
  }

  // Substituições futuras/hoje conectadas entre docentes demo para validação imediata de alertas e aceites
  const nextSchoolDay = (() => {
    const dt = new Date(`${todayIso}T12:00:00`);
    dt.setDate(dt.getDate() + 1);
    while (dt.getDay() === 0 || dt.getDay() === 6) {
      dt.setDate(dt.getDate() + 1);
    }
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return { iso: `${y}-${m}-${d}`, dow: dt.getDay() || 1 };
  })();
  const todayDow = (() => {
    const dow = new Date(`${todayIso}T12:00:00`).getDay();
    return dow >= 1 && dow <= 5 ? dow : 1;
  })();

  const seededSubstitutions = [
    {
      id: 'demo-sub-001',
      date: todayIso,
      dayOfWeek: todayDow,
      periodId: 'p4',
      periodNumber: 4,
      periodLabel: '4ª Aula',
      classId: 'demo-cls-9a',
      className: '9º A',
      discipline: 'Língua Portuguesa',
      absentTeacherName: demoProfessors[0].name,
      absentTeacherArea: 'LGG',
      substituteTeacherName: demoProfessors[1].name,
      substituteTeacherArea: 'MAT',
      sameArea: false,
      reason: 'Formação técnica externa / orientação de estudos',
      activityInstructions:
        'Aplicar atividade impressa de leitura e interpretação de crônica (folhas na pasta do 9º A na sala da coordenação). Garantir enunciado simplificado ao estudante com Guia DUA.',
      activityResources: 'Pasta 9º A (Coordenação) + Caderno de Atividades p. 18-19',
      activityUpdatedBy: demoProfessors[0].name,
      activityUpdatedAt: nowIso,
      notifiedAt: nowIso,
      status: 'confirmada' as const,
      recordedBy: 'Prof. Ricardo Tadeu Vasconcelos',
      recordedAt: nowIso,
    },
    {
      id: 'demo-sub-002',
      date: nextSchoolDay.iso,
      dayOfWeek: nextSchoolDay.dow,
      periodId: 'p3',
      periodNumber: 3,
      periodLabel: '3ª Aula',
      classId: 'demo-cls-1ema',
      className: '1ª Série A',
      discipline: 'Ciências',
      absentTeacherName: demoProfessors[3].name,
      absentTeacherArea: 'CNT',
      substituteTeacherName: demoProfessors[2].name,
      substituteTeacherArea: 'CHS',
      sameArea: false,
      reason: 'Consulta médica agendada',
      activityInstructions:
        'Roteiro interdisciplinar sobre impactos socioambientais e leitura dirigida de infográfico no caderno digital.',
      activityResources: 'Roteiro impresso (mesa PAAC) + Slides na TV da Sala 14',
      activityUpdatedBy: demoProfessors[3].name,
      activityUpdatedAt: nowIso,
      notifiedAt: nowIso,
      status: 'confirmada' as const,
      recordedBy: 'Prof. Ricardo Tadeu Vasconcelos',
      recordedAt: nowIso,
    },
    {
      id: 'demo-sub-003',
      date: nextSchoolDay.iso,
      dayOfWeek: nextSchoolDay.dow,
      periodId: 'p6',
      periodNumber: 6,
      periodLabel: '6ª Aula',
      classId: 'demo-cls-8a',
      className: '8º A',
      discipline: 'Geografia',
      absentTeacherName: demoProfessors[4].name,
      absentTeacherArea: 'CHS',
      substituteTeacherName: demoProfessors[0].name,
      substituteTeacherArea: 'LGG',
      sameArea: true,
      reason: 'Reunião na Diretoria de Ensino',
      activityInstructions:
        'Produção de parágrafo-síntese a partir de mapa temático sobre urbanização brasileira (atividade em duplas).',
      activityResources: 'Atlas escolar (Sala 07) + roteiro no quadro',
      activityUpdatedBy: demoProfessors[4].name,
      activityUpdatedAt: nowIso,
      notifiedAt: nowIso,
      status: 'confirmada' as const,
      recordedBy: 'Prof.ª Márcia Helena Ribeiro',
      recordedAt: nowIso,
    },
  ];

  const timetableWorkspace: TimetableWorkspace = {
    schoolId: DEMO_SCHOOL_ID,
    activeYear: DEMO_ACADEMIC_YEAR,
    criteriaByYear: {
      2027: {
        year: 2027,
        legislationRef: 'Diretrizes Curriculares PEI 2027 (Simulação)',
        preservedFixedTerms: ['Tutoria', 'Eletivas', 'Clube Juvenil'],
        conflictExceptionTerms: ['Intervalo', 'Almoço'],
        noteDisciplines: ['Tecnologia e Inovação', 'Matemática', 'Redação e Leitura'],
        platformKeywords: ['Khan', 'Redação', 'Alura', 'CMSP'],
        maxCartsSimultaneous: 2,
        khanThirdCartWhenEduProfFree: false,
        exclusiveGroups: [],
        maxSameSubjectPerDay: 2,
        defaultTeacherDailyLimit: 7,
        preferDoubleLessonsNote: true,
        preferDoubleLessonsEma: false,
        enablePreBlockContinuityLock: true,
        availableAoeAgents: 2,
        areaColors: {
          LGG: '#2563eb',
          MAT: '#7c3aed',
          CHS: '#d97706',
          CNT: '#059669',
          INOVA: '#0891b2',
          AEE: '#9333ea',
        },
        areaCompatibility: {
          LGG: ['LGG', 'CHS'],
          MAT: ['MAT', 'CNT'],
          CHS: ['CHS', 'LGG'],
          CNT: ['CNT', 'MAT'],
          INOVA: ['INOVA', 'MAT', 'LGG'],
          AEE: ['AEE', 'LGG', 'CHS'],
        },
        updatedAt: nowIso,
        updatedBy: 'Sistema Demo 2027',
      },
    },
    atpcaRules: [
      { id: 'atpca-lgg', area: 'LGG', dayOfWeek: 2, periodNumbers: [1, 2], label: 'ATPCA Linguagens' },
      { id: 'atpca-mat', area: 'MAT', dayOfWeek: 3, periodNumbers: [1, 2], label: 'ATPCA Matemática' },
      { id: 'atpca-chs', area: 'CHS', dayOfWeek: 4, periodNumbers: [1, 2], label: 'ATPCA Humanas' },
      { id: 'atpca-cnt', area: 'CNT', dayOfWeek: 5, periodNumbers: [1, 2], label: 'ATPCA Natureza' },
    ],
    teachers: teacherProfiles,
    matrix: classes.flatMap(cls =>
      demoProfessors
        .filter(dp => dp.assignedClassIds.includes(cls.id))
        .map((prof, idx) => ({
          id: `demo-mat-${cls.id}-${idx}`,
          category: 'rest' as const,
          classId: cls.id,
          className: cls.name,
          gradeSeries: cls.grade,
          discipline: prof.disciplines?.[0] || 'Língua Portuguesa',
          teacherName: prof.name,
          weeklyLessons: 4,
        }))
    ),
    periods,
    cells,
    substitutions: seededSubstitutions,
    substitutionPlans: [],
    updatedAt: nowIso,
    updatedBy: 'Sistema Demo 2027',
  };

  // 12. Mural de Comunicados Internos (Demonstração 2027)
  const announcements: InternalAnnouncement[] = [
    {
      id: 'demo-ann-1',
      schoolId: DEMO_SCHOOL_ID,
      title: 'Conselho Participativo e Revisão dos Planos DUA — 1º Bimestre 2027',
      message: 'Solicitamos a todos os docentes a atualização das adaptações curriculares dos 12 estudantes com plano DUA até sexta-feira, antes da pauta do Conselho de Classe.',
      category: 'urgente',
      audience: 'todos',
      expiresAt: addDaysISO(latestDate, 14),
      createdAt: `${latestDate}T07:30:00.000Z`,
      createdByUid: 'demo-usr-dir',
      createdByOperatorId: 'demo-usr-dir',
      createdByName: 'Prof.ª Márcia Helena Ribeiro',
      createdByRole: 'admin_escola',
      active: true,
      receipts: [
        {
          id: 'demo-usr-paac',
          announcementId: 'demo-ann-1',
          schoolId: DEMO_SCHOOL_ID,
          uid: 'demo-usr-paac',
          operatorId: 'demo-usr-paac',
          nome: 'Prof. Ricardo Tadeu Vasconcelos',
          perfil: 'gestao_paac',
          roleLabel: 'Gestão / PAAC',
          confirmedAt: `${latestDate}T08:05:00.000Z`,
        },
        {
          id: 'demo-usr-aoe-1',
          announcementId: 'demo-ann-1',
          schoolId: DEMO_SCHOOL_ID,
          uid: 'demo-usr-aoe-1',
          operatorId: 'demo-usr-aoe-1',
          nome: 'Sandra Regina da Costa',
          perfil: 'aoe',
          roleLabel: 'AOE / Secretaria',
          confirmedAt: `${latestDate}T08:12:00.000Z`,
        },
        {
          id: 'demo-prof-2',
          announcementId: 'demo-ann-1',
          schoolId: DEMO_SCHOOL_ID,
          uid: 'demo-prof-2',
          operatorId: 'demo-prof-2',
          nome: demoProfessors[1].name,
          perfil: 'professor',
          roleLabel: 'Professor(a)',
          confirmedAt: `${latestDate}T08:25:00.000Z`,
        },
      ],
    },
    {
      id: 'demo-ann-2',
      schoolId: DEMO_SCHOOL_ID,
      title: 'Calendário de Sábado Letivo — Dia da Família na Escola (15/05/2027)',
      message: 'As oficinas das turmas de Ensino Fundamental II e Médio deverão ser cadastradas no planejamento pedagógico até o final do mês.',
      category: 'pedagogico',
      audience: 'professores',
      expiresAt: addDaysISO(latestDate, 30),
      createdAt: `${recentDates[recentDates.length - 2] || latestDate}T11:00:00.000Z`,
      createdByUid: 'demo-usr-paac',
      createdByOperatorId: 'demo-usr-paac',
      createdByName: 'Prof. Ricardo Tadeu Vasconcelos',
      createdByRole: 'gestao_paac',
      active: true,
      receipts: [
        {
          id: 'demo-prof-3',
          announcementId: 'demo-ann-2',
          schoolId: DEMO_SCHOOL_ID,
          uid: 'demo-prof-3',
          operatorId: 'demo-prof-3',
          nome: demoProfessors[2].name,
          perfil: 'professor',
          roleLabel: 'Professor(a)',
          confirmedAt: `${latestDate}T07:50:00.000Z`,
        },
      ],
    },
  ];

  // 13. Central de Notificações (Demonstração 2027) — incluindo notificações direcionadas individualmente por docente (id/e-mail/nome)
  const notifications: SchoolNotification[] = [
    {
      id: 'demo-notif-1',
      schoolId: DEMO_SCHOOL_ID,
      category: 'busca_ativa',
      priority: 'alta',
      title: '6 estudantes em risco de Busca Ativa',
      message: 'A chamada da AOE identificou 6 estudantes com 3 a 5 faltas consecutivas nas turmas 6º A, 7º B, 8º A, 9º A, 1ª Série A e 2ª Série B.',
      createdBy: 'Sandra Regina da Costa',
      createdByRole: 'aoe',
      createdAt: `${latestDate}T08:30:00.000Z`,
      targetRoles: ['admin_escola', 'gestao_paac', 'aoe'],
      actionModule: 'busca_ativa',
      actionSubTab: 'casos',
      actionLabel: 'Abrir Busca Ativa',
    },
    {
      id: 'demo-notif-2',
      schoolId: DEMO_SCHOOL_ID,
      category: 'ocorrencia',
      priority: 'media',
      title: 'Ocorrência aguardando mediação (7º B)',
      message: `${students[31].name} possui registro recente encaminhado para mediação com tutor e PAAC.`,
      createdBy: demoProfessors[1].name,
      createdByRole: 'professor',
      createdAt: `${latestDate}T10:52:00.000Z`,
      targetRoles: ['admin_escola', 'gestao_paac'],
      actionModule: 'ocorrencias',
      actionSubTab: 'mediacao',
      actionLabel: 'Abrir Mediação',
    },
    // Direcionadas exclusivamente à Prof.ª Ana Paula Ferreira (demo-prof-1)
    {
      id: 'demo-notif-prof1-tut',
      schoolId: DEMO_SCHOOL_ID,
      category: 'ocorrencia',
      priority: 'alta',
      title: `Tutorado com nova ocorrência: ${students[31].name}`,
      message: `Seu tutorado ${students[31].name} (7º B) recebeu registro pedagógico e aguarda acolhimento conjunto na Tutoria.`,
      createdBy: 'Prof. Ricardo Tadeu Vasconcelos',
      createdByRole: 'gestao_paac',
      createdAt: `${latestDate}T11:10:00.000Z`,
      targetUserIds: [demoProfessors[0].id],
      targetUserEmails: [demoProfessors[0].email],
      targetUserNames: [demoProfessors[0].name],
      actionModule: 'tutoria',
      actionLabel: 'Abrir Tutoria',
      referenceId: students[31].id,
    },
    {
      id: 'demo-notif-prof1-sub',
      schoolId: DEMO_SCHOOL_ID,
      category: 'substituicao',
      priority: 'media',
      title: 'Substituição escalada — 8º A (6ª Aula)',
      message: `Você foi escalada para substituir ${demoProfessors[4].name} (Geografia) no 8º A em ${formatBRDate(nextSchoolDay.iso)}. Roteiro já anexado.`,
      createdBy: 'Prof.ª Márcia Helena Ribeiro',
      createdByRole: 'admin_escola',
      createdAt: `${latestDate}T09:15:00.000Z`,
      targetUserIds: [demoProfessors[0].id],
      targetUserEmails: [demoProfessors[0].email],
      targetUserNames: [demoProfessors[0].name],
      actionModule: 'substituicoes',
      actionLabel: 'Ver Substituição',
      referenceId: 'demo-sub-003',
    },
    // Direcionadas exclusivamente ao Prof. Carlos Eduardo Nogueira (demo-prof-2)
    {
      id: 'demo-notif-prof2-sub',
      schoolId: DEMO_SCHOOL_ID,
      category: 'substituicao',
      priority: 'alta',
      title: 'Substituição hoje — 9º A (4ª Aula)',
      message: `Você foi escalado para substituir ${demoProfessors[0].name} (Língua Portuguesa) no 9º A hoje na 4ª aula. Atividade disponível na Coordenação.`,
      createdBy: 'Prof. Ricardo Tadeu Vasconcelos',
      createdByRole: 'gestao_paac',
      createdAt: `${latestDate}T07:50:00.000Z`,
      targetUserIds: [demoProfessors[1].id],
      targetUserEmails: [demoProfessors[1].email],
      targetUserNames: [demoProfessors[1].name],
      actionModule: 'substituicoes',
      actionLabel: 'Confirmar Ciência',
      referenceId: 'demo-sub-001',
    },
    {
      id: 'demo-notif-prof2-plan',
      schoolId: DEMO_SCHOOL_ID,
      category: 'planejamento',
      priority: 'media',
      title: 'Devolutiva do Plano de Ensino (1ª Série A)',
      message: 'A Coordenação revisou seu Plano de Ensino de Matemática (1ª Série A) e solicitou um ajuste antes da validação.',
      createdBy: 'Prof. Ricardo Tadeu Vasconcelos',
      createdByRole: 'gestao_paac',
      createdAt: `${latestDate}T10:05:00.000Z`,
      targetUserIds: [demoProfessors[1].id],
      targetUserEmails: [demoProfessors[1].email],
      targetUserNames: [demoProfessors[1].name],
      actionModule: 'planejamento',
      actionSubTab: 'meu_guia',
      actionLabel: 'Abrir Planejamento',
    },
    // Direcionadas exclusivamente à Prof.ª Juliana Mendes Prado (demo-prof-3)
    {
      id: 'demo-notif-prof3-sub',
      schoolId: DEMO_SCHOOL_ID,
      category: 'substituicao',
      priority: 'alta',
      title: 'Substituição escalada — 1ª Série A (3ª Aula)',
      message: `Você foi escalada para substituir ${demoProfessors[3].name} (Ciências) na 1ª Série A em ${formatBRDate(nextSchoolDay.iso)}.`,
      createdBy: 'Prof. Ricardo Tadeu Vasconcelos',
      createdByRole: 'gestao_paac',
      createdAt: `${latestDate}T09:40:00.000Z`,
      targetUserIds: [demoProfessors[2].id],
      targetUserEmails: [demoProfessors[2].email],
      targetUserNames: [demoProfessors[2].name],
      actionModule: 'substituicoes',
      actionLabel: 'Ver Substituição',
      referenceId: 'demo-sub-002',
    },
    {
      id: 'demo-notif-prof3-tut',
      schoolId: DEMO_SCHOOL_ID,
      category: 'busca_ativa',
      priority: 'alta',
      title: `Tutorado em Busca Ativa: ${students[42].name}`,
      message: `Seu tutorado ${students[42].name} (${students[42].className}) atingiu critério de atenção de frequência. Reforce o acolhimento na Tutoria.`,
      createdBy: 'Prof. Ricardo Tadeu Vasconcelos',
      createdByRole: 'gestao_paac',
      createdAt: `${latestDate}T11:25:00.000Z`,
      targetUserIds: [demoProfessors[2].id],
      targetUserEmails: [demoProfessors[2].email],
      targetUserNames: [demoProfessors[2].name],
      actionModule: 'tutoria',
      actionLabel: 'Abrir Tutoria',
      referenceId: students[42].id,
    },
    // Direcionadas exclusivamente à Prof.ª Simone Aparecida Luz [AEE] (demo-usr-aee)
    {
      id: 'demo-notif-aee-paee',
      schoolId: DEMO_SCHOOL_ID,
      category: 'planejamento',
      priority: 'alta',
      title: 'Revisão de Plano PAEE — 2ª Série B',
      message: 'O Plano PAEE da 2ª Série B está marcado como "Em revisão" antes do Pré-Conselho do 1º Bimestre.',
      createdBy: 'Prof.ª Márcia Helena Ribeiro',
      createdByRole: 'admin_escola',
      createdAt: `${latestDate}T08:45:00.000Z`,
      targetUserIds: ['demo-usr-aee'],
      targetUserEmails: ['aee.especialista@demo2027.edu.br'],
      targetUserNames: ['Prof.ª Simone Aparecida Luz'],
      actionModule: 'educacao_especial',
      actionLabel: 'Abrir Educação Especial',
    },
  ];

  // 14. Planejamento Pedagógico + Agenda Docente + Síntese Bimestral (2027)
  const deadlines: PlanningDeadline[] = [
    {
      id: 'demo-dl-1',
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
      bimestre: '1B',
      tipoDocumento: 'plano_ensino',
      titulo: 'Plano de Ensino — 1º Bimestre 2027',
      periodoInicio: '2027-02-01',
      periodoFim: '2027-04-16',
      dataLimiteEntrega: addDaysISO(latestDate, 7),
      ativo: true,
      criadoPor: 'Prof. Ricardo Tadeu Vasconcelos',
      atualizadoEm: nowIso,
    },
  ];

  const planningDocs: PlanningDocument[] = [
    {
      id: 'demo-pdoc-1',
      schoolId: DEMO_SCHOOL_ID,
      tipo: 'plano_ensino',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      bimestre: '1B',
      componenteCurricular: 'Língua Portuguesa',
      anoSerie: '9º Ano',
      turmaId: 'demo-cls-9a',
      turmaNome: '9º A',
      professorId: 'demo-prof-1',
      professorNome: primaryTeacherName,
      prazoId: 'demo-dl-1',
      status: 'validado',
      validadoPor: 'Prof. Ricardo Tadeu Vasconcelos',
      validadoPorRole: 'PAAC / Coordenação',
      validadoEm: nowIso,
      validacaoHashSha256: 'A94F8C2E1B70D53A6E91F0C42B83D715E40A92C6F831B4D759C20E6A14F8B392',
      validacaoCodigoCurto: 'A94F-8C2E-1B70-D53A',
      validacaoProtocolo: `VAL-${DEMO_ACADEMIC_YEAR}-A94F8C2E`,
      enviadoEm: nowIso,
      criadoEm: nowIso,
      atualizadoEm: nowIso,
      planoEnsino: {
        periodoInicio: '2027-02-01',
        periodoFim: '2027-04-16',
        linhas: [
          {
            id: 'demo-row-1',
            aulaNumero: '01',
            isAvaliacaoMarco: false,
            dataPrevista: '01/02 (Seg)',
            conteudo: 'Acolhimento diagnóstico e leitura crítica de crônicas contemporâneas',
            estrategiasDidaticas: 'Roda de leitura compartilhada e levantamento de repertório da turma.',
            recursosPedagogicos: 'Material Digital SEDUC-SP, livro didático e caderno.',
            avaliacao: 'Diagnóstico inicial de fluência leitora e participação oral.',
            ministrada: true,
            focoSaresp: true,
          },
          {
            id: 'demo-row-2',
            aulaNumero: '02',
            isAvaliacaoMarco: false,
            dataPrevista: '03/02 (Qua)',
            conteudo: 'Estrutura argumentativa e tese em artigos de opinião',
            estrategiasDidaticas: 'Análise guiada de texto jornalístico em duplas com marcação de argumentos.',
            recursosPedagogicos: 'Texto impresso, lousa e projetor.',
            avaliacao: 'Identificação de tese e argumentos em exercício dirigido.',
            ministrada: true,
            focoSaresp: true,
            focoSaeb: true,
          },
          {
            id: 'demo-row-3',
            aulaNumero: '03',
            isAvaliacaoMarco: false,
            dataPrevista: '05/02 (Sex)',
            conteudo: 'Coesão referencial e operadores argumentativos na produção textual',
            estrategiasDidaticas: 'Oficina de reescrita colaborativa com banco de conectivos.',
            recursosPedagogicos: 'Material Digital, fichas de conectivos e caderno.',
            avaliacao: 'Produção de parágrafo argumentativo com uso adequado de conectivos.',
            ministrada: false,
            focoSaeb: true,
            focoProvaPaulista: true,
          },
          {
            id: 'demo-row-4',
            aulaNumero: '04',
            isAvaliacaoMarco: false,
            dataPrevista: '11/02 (Qui)',
            conteudo: 'Inferência de sentidos, ironia e humor em tirinhas e charges',
            estrategiasDidaticas: 'Estações de leitura com discussão em pequenos grupos e sistematização coletiva.',
            recursosPedagogicos: 'Coletânea de charges, tablets e caderno.',
            avaliacao: 'Resolução comentada de questões no formato SARESP/SAEB.',
            ministrada: false,
            focoSaresp: true,
            focoSaeb: true,
          },
          {
            id: 'demo-row-5',
            aulaNumero: '05',
            isAvaliacaoMarco: false,
            dataPrevista: '15/02 (Seg)',
            conteudo: 'Produção e revisão por pares do artigo de opinião bimestral',
            estrategiasDidaticas: 'Escrita orientada com rubrica de autoavaliação e revisão em duplas.',
            recursosPedagogicos: 'Folha pautada, rubrica impressa e dicionário.',
            avaliacao: 'Entrega da versão final do artigo de opinião conforme rubrica.',
            ministrada: false,
            focoProvaPaulista: true,
          },
          {
            id: 'demo-row-marco-1',
            aulaNumero: '',
            isAvaliacaoMarco: true,
            dataPrevista: '09/04 (Sex)',
            conteudo: 'Prova Bimestral — 1º Bimestre 2027',
            estrategiasDidaticas: 'Aplicação de avaliação escrita individual com questões objetivas e dissertativas.',
            recursosPedagogicos: 'Avaliação impressa com adaptação DUA para estudantes sinalizados.',
            avaliacao: 'Nota bimestral composta pelo desempenho nas habilidades prioritárias.',
            ministrada: false,
          },
        ],
      },
    },
    {
      id: 'demo-pdoc-3',
      schoolId: DEMO_SCHOOL_ID,
      tipo: 'plano_aula_quinzenal',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      bimestre: '1B',
      componenteCurricular: 'Língua Portuguesa',
      anoSerie: '9º Ano',
      turmaId: 'demo-cls-9a',
      turmaNome: '9º A',
      professorId: 'demo-prof-1',
      professorNome: primaryTeacherName,
      status: 'rascunho',
      criadoEm: nowIso,
      atualizadoEm: nowIso,
      planoAulaQuinzenal: {
        quinzenaNumero: 1,
        periodoData: '01/02 a 12/02',
        numeroAulasPrevistas: '06 aulas',
        aprendizagemEssencial:
          'Analisar tese, argumentos e efeitos de sentido em crônicas e artigos de opinião contemporâneos.',
        habilidadesPrevias:
          'Identificação do tema central, distinção entre fato e opinião e reconhecimento de elementos coesivos básicos.',
        estrategias:
          'Leitura compartilhada, análise guiada em duplas, mapa de argumentos na lousa e oficina de escrita orientada.',
        aulasDesenvolvimento: [
          {
            id: 'demo-q-lesson-1',
            aulaNumero: '01',
            titulo: 'Acolhimento diagnóstico e leitura crítica de crônicas contemporâneas',
            objetivos:
              'Identificar tema, ponto de vista e recursos expressivos em crônicas contemporâneas, desenvolvendo fluência leitora e repertório argumentativo.',
            etapas: [
              {
                id: 'demo-q-st-1',
                titulo: '1. Etapa de Sensibilização',
                tempoSugerido: '5 minutos',
                topicos: 'Roda inicial com manchetes e crônicas curtas do cotidiano escolar.',
              },
              {
                id: 'demo-q-st-2',
                titulo: '2. Problematização e Análise',
                tempoSugerido: '15 minutos',
                topicos: 'Leitura coletiva destacando tema, ponto de vista do autor e expressões-chave.',
              },
              {
                id: 'demo-q-st-3',
                titulo: '3. Mediação e Sistematização',
                tempoSugerido: '15 minutos',
                topicos: 'Registro esquemático das marcas de opinião e repertório cultural no caderno.',
              },
              {
                id: 'demo-q-st-4',
                titulo: '4. Consolidação e Verificação',
                tempoSugerido: '10 minutos',
                topicos: 'Socialização oral em duplas e síntese final com foco em fluência leitora.',
              },
            ],
          },
        ],
        avaliacao:
          'Avaliação formativa por meio da participação nas leituras, registro no caderno e exercício diagnóstico de interpretação.',
        adaptacaoCurricular: '',
      },
    },
    {
      id: 'demo-pdoc-4',
      schoolId: DEMO_SCHOOL_ID,
      tipo: 'plano_ensino',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      bimestre: '1B',
      componenteCurricular: 'Matemática',
      anoSerie: '1ª Série EM',
      turmaId: 'demo-cls-1ema',
      turmaNome: '1ª Série A',
      professorId: 'demo-prof-2',
      professorNome: demoProfessors[1].name,
      prazoId: 'demo-dl-1',
      status: 'ajuste_solicitado',
      comentarioCoordenacao: 'Detalhar as estratégias DUA para resolução de problemas em etapas.',
      enviadoEm: nowIso,
      criadoEm: nowIso,
      atualizadoEm: nowIso,
    },
    {
      id: 'demo-pdoc-5',
      schoolId: DEMO_SCHOOL_ID,
      tipo: 'plano_ensino',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      bimestre: '1B',
      componenteCurricular: 'História',
      anoSerie: '8º Ano',
      turmaId: 'demo-cls-8a',
      turmaNome: '8º A',
      professorId: 'demo-prof-3',
      professorNome: demoProfessors[2].name,
      prazoId: 'demo-dl-1',
      status: 'validado',
      validadoPor: 'Prof. Ricardo Tadeu Vasconcelos',
      validadoPorRole: 'PAAC / Coordenação',
      validadoEm: nowIso,
      validacaoHashSha256: 'C41E7B0D29F4A18C6D3E9B2F704A81C5D2E6F3A9B8C1D4E7F0A2B5C8D1E4F7A0',
      validacaoCodigoCurto: 'C41E-7B0D-29F4-A18C',
      validacaoProtocolo: `VAL-${DEMO_ACADEMIC_YEAR}-C41E7B0D`,
      enviadoEm: nowIso,
      criadoEm: nowIso,
      atualizadoEm: nowIso,
    },
  ];

  const agendaEntries: TeacherAgendaEntry[] = [
    {
      id: 'demo-ag-1',
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
      professorId: 'demo-prof-1',
      professorNome: primaryTeacherName,
      data: latestDate,
      periodId: 'p2',
      periodNumber: 2,
      horaInicio: '07:45',
      horaFim: '08:30',
      periodoLabel: '2ª Aula',
      descricaoLivre: 'Roda de leitura e diagnóstico de fluência leitora (9º A — com adaptação DUA).',
      local: 'Sala 10',
      concluido: false,
      criadoEm: nowIso,
      atualizadoEm: nowIso,
    },
    {
      id: 'demo-ag-2',
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
      professorId: 'demo-prof-1',
      professorNome: primaryTeacherName,
      data: latestDate,
      periodId: 'p5',
      periodNumber: 5,
      horaInicio: '10:20',
      horaFim: '11:05',
      periodoLabel: '5ª Aula',
      descricaoLivre: 'Alinhamento de Tutoria e acompanhamento do estudante em busca ativa.',
      local: 'Sala dos Professores',
      concluido: false,
      criadoEm: nowIso,
      atualizadoEm: nowIso,
    },
    {
      id: 'demo-ag-3',
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
      professorId: 'demo-prof-2',
      professorNome: demoProfessors[1].name,
      data: latestDate,
      periodId: 'p3',
      periodNumber: 3,
      horaInicio: '08:30',
      horaFim: '09:15',
      periodoLabel: '3ª Aula',
      descricaoLivre: 'Oficina de resolução de problemas com Khan Academy (7º B) e preparo da substituição na 4ª aula.',
      local: 'Sala 04',
      concluido: false,
      criadoEm: nowIso,
      atualizadoEm: nowIso,
    },
    {
      id: 'demo-ag-4',
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
      professorId: 'demo-prof-3',
      professorNome: demoProfessors[2].name,
      data: latestDate,
      periodId: 'p4',
      periodNumber: 4,
      horaInicio: '09:35',
      horaFim: '10:20',
      periodoLabel: '4ª Aula',
      descricaoLivre: 'Debate orientado sobre fontes históricas (8º A) e revisão dos Projetos de Vida da 2ª Série B.',
      local: 'Sala 07',
      concluido: false,
      criadoEm: nowIso,
      atualizadoEm: nowIso,
    },
    {
      id: 'demo-ag-5',
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
      professorId: 'demo-usr-aee',
      professorNome: 'Prof.ª Simone Aparecida Luz',
      data: latestDate,
      periodId: 'p7',
      periodNumber: 7,
      horaInicio: '12:40',
      horaFim: '13:25',
      periodoLabel: '7ª Aula',
      descricaoLivre: 'Atendimento AEE na Sala de Recursos e articulação do PAEE da 2ª Série B.',
      local: 'Sala de Recursos / AEE',
      concluido: false,
      criadoEm: nowIso,
      atualizadoEm: nowIso,
    },
  ];

  // Síntese Bimestral pré-populada para 9º A (1º Bimestre 2027)
  const nineAStudents = students.filter(s => s.classId === 'demo-cls-9a');
  const sampleNotas: BimesterSynthesisSheet['notas'] = {};
  nineAStudents.forEach((stu, idx) => {
    const isLow = stu.riskLevel === 'critico' || idx % 7 === 0;
    sampleNotas[stu.id] = {
      lingua_portuguesa: { valor: isLow ? '4.5' : String(Math.min(10, 6.5 + (idx % 4))), notaNumerica: isLow ? 4.5 : Math.min(10, 6.5 + (idx % 4)), faltas: isLow ? 6 : idx % 3 },
      matematica: { valor: isLow ? '4.0' : String(Math.min(10, 6.0 + ((idx + 1) % 4))), notaNumerica: isLow ? 4.0 : Math.min(10, 6.0 + ((idx + 1) % 4)), faltas: isLow ? 7 : idx % 2 },
      historia: { valor: isLow ? '5.0' : String(Math.min(10, 7.0 + (idx % 3))), notaNumerica: isLow ? 5.0 : Math.min(10, 7.0 + (idx % 3)), faltas: isLow ? 5 : idx % 2 },
      ciencias: { valor: isLow ? '4.5' : String(Math.min(10, 6.5 + ((idx + 2) % 4))), notaNumerica: isLow ? 4.5 : Math.min(10, 6.5 + ((idx + 2) % 4)), faltas: isLow ? 6 : idx % 2 },
    };
  });

  const synthesisSheets: BimesterSynthesisSheet[] = [
    {
      id: `sb_${DEMO_ACADEMIC_YEAR}_1B_demo-cls-9a`,
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
      bimestre: '1B',
      classId: 'demo-cls-9a',
      className: '9º A',
      gradeSeries: '9º Ano',
      mediaCorte: 5.0,
      disciplinas: [
        { key: 'lingua_portuguesa', nome: 'Língua Portuguesa', area: 'Linguagens', aulasDadas: 24, professorNome: primaryTeacherName, salaDoFuturoLancado: true, ordem: 1 },
        { key: 'matematica', nome: 'Matemática', area: 'Matemática e Ciências da Natureza', aulasDadas: 24, professorNome: demoProfessors[1].name, salaDoFuturoLancado: true, ordem: 2 },
        { key: 'historia', nome: 'História', area: 'Humanas', aulasDadas: 16, professorNome: demoProfessors[2].name, salaDoFuturoLancado: false, ordem: 3 },
        { key: 'ciencias', nome: 'Ciências', area: 'Matemática e Ciências da Natureza', aulasDadas: 16, professorNome: demoProfessors[3].name, salaDoFuturoLancado: false, ordem: 4 },
      ],
      notas: sampleNotas,
      conselhoNotas: {},
      atualizadoPor: 'Sistema Demo 2027',
      criadoEm: nowIso,
      atualizadoEm: nowIso,
    },
  ];

  const sampleAuditStudent = students[0];
  const sampleAuditStudent2 = students[1] || students[0];
  const nowMs = Date.now();
  const seededAuditLogs: DemoAuditEntry[] = [
    {
      id: 'demo-audit-01',
      schoolId: DEMO_SCHOOL_ID,
      userId: 'demo-usr-admin',
      userEmail: 'direcao.demo@escola.sp.gov.br',
      userRole: 'admin_escola',
      acao: 'CONFIRMACAO_SESSAO_GOOGLE',
      modulo: 'autenticacao',
      registroId: DEMO_SCHOOL_ID,
      detalhes: '[Operador: Direção Escolar (Demo) | Acesso: modo_simulacao] Sessão institucional iniciada no ambiente demonstrativo 2027.',
      timestamp: new Date(nowMs - 1000 * 60 * 12).toISOString(),
    },
    {
      id: 'demo-audit-02',
      schoolId: DEMO_SCHOOL_ID,
      userId: 'demo-usr-paac',
      userEmail: 'coordenacao.paac@escola.sp.gov.br',
      userRole: 'gestao_paac',
      acao: 'VALIDOU_PLANEJAMENTO',
      modulo: 'planejamento_pedagogico',
      registroId: planningDocs[0]?.id || 'demo-plan-01',
      detalhes: '[Operador: Coordenação Pedagógica / PAAC | Acesso: modo_simulacao] Validação institucional de Plano de Ensino com assinatura SHA-256.',
      timestamp: new Date(nowMs - 1000 * 60 * 48).toISOString(),
    },
    {
      id: 'demo-audit-03',
      schoolId: DEMO_SCHOOL_ID,
      userId: 'demo-usr-paac',
      userEmail: 'coordenacao.paac@escola.sp.gov.br',
      userRole: 'gestao_paac',
      acao: 'VISUALIZOU_DOSSIE',
      modulo: 'busca_ativa',
      registroId: sampleAuditStudent?.id || 'demo-stu-1',
      detalhes: `[Operador: Coordenação Pedagógica / PAAC | Acesso: modo_simulacao] Abertura do Dossiê 360° do estudante ${sampleAuditStudent?.name || 'Estudante Demo'} (${sampleAuditStudent?.className || '9º A'}).`,
      timestamp: new Date(nowMs - 1000 * 60 * 115).toISOString(),
    },
    {
      id: 'demo-audit-04',
      schoolId: DEMO_SCHOOL_ID,
      userId: 'demo-usr-aoe',
      userEmail: 'aoe.secretaria@escola.sp.gov.br',
      userRole: 'aoe',
      acao: 'EDITOU_ATESTADO_MEDICO',
      modulo: 'diario_frequencia',
      registroId: sampleAuditStudent2?.id || 'demo-stu-2',
      detalhes: `[Operador: Agente de Organização Escolar (AOE) | Acesso: modo_simulacao] Lançamento de justificativa/atestado no diário do estudante ${sampleAuditStudent2?.name || 'Estudante Demo 2'}.`,
      timestamp: new Date(nowMs - 1000 * 60 * 60 * 5).toISOString(),
    },
    {
      id: 'demo-audit-05',
      schoolId: DEMO_SCHOOL_ID,
      userId: 'demo-usr-paac',
      userEmail: 'coordenacao.paac@escola.sp.gov.br',
      userRole: 'gestao_paac',
      acao: 'EDITOU_MEDIACAO_FAMILIAR',
      modulo: 'ocorrencias_convivencia',
      registroId: ocorrencias.registros[0]?.id || 'demo-oc-1',
      detalhes: `[Operador: Coordenação Pedagógica / PAAC | Acesso: modo_simulacao] Registro de mediação restaurativa e tratativa com responsável legal.`,
      timestamp: new Date(nowMs - 1000 * 60 * 60 * 24).toISOString(),
    },
    {
      id: 'demo-audit-06',
      schoolId: DEMO_SCHOOL_ID,
      userId: 'demo-usr-admin',
      userEmail: 'direcao.demo@escola.sp.gov.br',
      userRole: 'admin_escola',
      acao: 'EXPORTOU_PDF',
      modulo: 'sintese_bimestral',
      registroId: synthesisSheets[0]?.id || 'sb_2027_1B_demo-cls-9a',
      detalhes: '[Operador: Direção Escolar (Demo) | Acesso: modo_simulacao] Exportação da Ata do Conselho de Classe e Mapa de Rendimento do 1º Bimestre.',
      timestamp: new Date(nowMs - 1000 * 60 * 60 * 36).toISOString(),
    },
  ];

  // 16. Registros de Tutoria PEI (2027) — Projetos de Vida, atendimentos regulares, sigiloso e acolhimento vinculado à ocorrência
  const tutStu1 = students[9]; // Possui ocorrência demo-oc-001
  const tutStu2 = students[31]; // Possui ocorrências demo-oc-002, demo-oc-005 e demo-oc-006
  const tutStu3 = students[2]; // Estudante em Busca Ativa
  const tutStu4 = students[4]; // Estudante DUA / Inclusão
  const tutStu5 = students[66]; // Possui ocorrência demo-oc-003
  const tutStu6 = students[45]; // Estudante regular com plano de estudos

  const tutoriaRegistros: TutoriaRegistro[] = [
    {
      id: 'demo-tut-001',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      schoolId: DEMO_SCHOOL_ID,
      studentId: tutStu1.id,
      studentName: tutStu1.name,
      classId: tutStu1.classId,
      className: tutStu1.className,
      tutorId: 'demo-prof-1',
      tutorName: primaryTeacherName,
      data: latestDate,
      dimensao: 'academica',
      resumo: 'Escuta ativa após ocorrência em sala sobre uso do celular. Estudante reconheceu distração e demonstrou interesse em organizar rotina de estudos.',
      combinados: 'Deixar o celular guardado na mochila durante as aulas e revisar anotações de Língua Portuguesa 20 min por dia.',
      metaProjetoVida: 'Ingressar em curso técnico de Desenvolvimento de Sistemas na ETEC e melhorar média de Português para 8,0.',
      proximoRetorno: addDaysISO(latestDate, 7),
      sigiloso: false,
      ocorrenciaId: 'demo-oc-001',
      createdBy: primaryTeacherName,
      createdAt: `${latestDate}T13:15:00.000Z`,
      updatedAt: `${latestDate}T13:15:00.000Z`,
    },
    {
      id: 'demo-tut-002',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      schoolId: DEMO_SCHOOL_ID,
      studentId: tutStu2.id,
      studentName: tutStu2.name,
      classId: tutStu2.classId,
      className: tutStu2.className,
      tutorId: 'demo-prof-1',
      tutorName: primaryTeacherName,
      data: recentDates[recentDates.length - 2] || latestDate,
      dimensao: 'pessoal',
      resumo: 'Conversa reservada de acolhimento sobre ansiedade e conflitos recentes com colegas na 6ª aula. Estudante relatou sobrecarga familiar em casa.',
      combinados: 'Sinalizar à tutoria ou PAAC antes de reagir em situações de conflito; retomar diálogo semanal às quartas-feiras.',
      metaProjetoVida: 'Desenvolver autocontrole emocional e concluir o Ensino Fundamental com protagonismo na eletiva de Esportes.',
      proximoRetorno: addDaysISO(latestDate, 5),
      sigiloso: true,
      ocorrenciaId: 'demo-oc-006',
      createdBy: primaryTeacherName,
      createdAt: `${recentDates[recentDates.length - 2] || latestDate}T14:10:00.000Z`,
      updatedAt: `${recentDates[recentDates.length - 2] || latestDate}T14:10:00.000Z`,
    },
    {
      id: 'demo-tut-003',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      schoolId: DEMO_SCHOOL_ID,
      studentId: tutStu3.id,
      studentName: tutStu3.name,
      classId: tutStu3.classId,
      className: tutStu3.className,
      tutorId: 'demo-prof-1',
      tutorName: primaryTeacherName,
      data: recentDates[recentDates.length - 3] || latestDate,
      dimensao: 'pessoal',
      resumo: 'Acolhimento inicial articulado com a Busca Ativa para mapear barreiras de frequência escolar no turno integral.',
      combinados: 'Check-in diário de presença na 1ª aula e acompanhamento conjunto com a família e PAAC.',
      metaProjetoVida: 'Garantir presença mínima acima de 85% neste bimestre e participar do clube juvenil de Fotografia.',
      proximoRetorno: addDaysISO(latestDate, 3),
      sigiloso: false,
      createdBy: primaryTeacherName,
      createdAt: `${recentDates[recentDates.length - 3] || latestDate}T10:20:00.000Z`,
      updatedAt: `${recentDates[recentDates.length - 3] || latestDate}T10:20:00.000Z`,
    },
    {
      id: 'demo-tut-004',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      schoolId: DEMO_SCHOOL_ID,
      studentId: tutStu4.id,
      studentName: tutStu4.name,
      classId: tutStu4.classId,
      className: tutStu4.className,
      tutorId: 'demo-prof-1',
      tutorName: primaryTeacherName,
      data: recentDates[recentDates.length - 4] || latestDate,
      dimensao: 'academica',
      resumo: 'Alinhamento das adaptações DUA nas avaliações bimestrais e checagem de conforto na rotina das salas ambientes.',
      combinados: 'Utilizar roteiro visual de tarefas semanais e revisar dúvidas de Matemática com apoio de monitoria entre pares.',
      metaProjetoVida: 'Consolidar autonomia na leitura de enunciados e apresentar trabalho na feira de Ciências.',
      proximoRetorno: addDaysISO(latestDate, 10),
      sigiloso: false,
      createdBy: primaryTeacherName,
      createdAt: `${recentDates[recentDates.length - 4] || latestDate}T11:05:00.000Z`,
      updatedAt: `${recentDates[recentDates.length - 4] || latestDate}T11:05:00.000Z`,
    },
    {
      id: 'demo-tut-005',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      schoolId: DEMO_SCHOOL_ID,
      studentId: tutStu5.id,
      studentName: tutStu5.name,
      classId: tutStu5.classId,
      className: tutStu5.className,
      tutorId: 'demo-prof-1',
      tutorName: primaryTeacherName,
      data: recentDates[recentDates.length - 2] || latestDate,
      dimensao: 'profissional',
      resumo: 'Acompanhamento pós-círculo restaurativo e definição de metas vocacionais para o Ensino Médio.',
      combinados: 'Participar da oficina de orientação profissional e manter diálogo respeitoso nos intervalos.',
      metaProjetoVida: 'Preparar-se para vestibulinho de Enfermagem e atuar como líder de acolhimento da turma.',
      proximoRetorno: addDaysISO(latestDate, 14),
      sigiloso: false,
      ocorrenciaId: 'demo-oc-003',
      createdBy: primaryTeacherName,
      createdAt: `${recentDates[recentDates.length - 2] || latestDate}T15:00:00.000Z`,
      updatedAt: `${recentDates[recentDates.length - 2] || latestDate}T15:00:00.000Z`,
    },
    {
      id: 'demo-tut-006',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      schoolId: DEMO_SCHOOL_ID,
      studentId: tutStu6.id,
      studentName: tutStu6.name,
      classId: tutStu6.classId,
      className: tutStu6.className,
      tutorId: 'demo-prof-1',
      tutorName: primaryTeacherName,
      data: recentDates[recentDates.length - 5] || latestDate,
      dimensao: 'profissional',
      resumo: 'Mapeamento de interesses acadêmicos e organização de cronograma semanal de estudos para provas externas.',
      combinados: 'Resolver 2 simulados quinzenais de Linguagens e Matemática e registrar avanços no caderno de Projeto de Vida.',
      metaProjetoVida: 'Prestar vestibular para Engenharia Ambiental em universidade pública estadual.',
      proximoRetorno: addDaysISO(latestDate, 12),
      sigiloso: false,
      createdBy: primaryTeacherName,
      createdAt: `${recentDates[recentDates.length - 5] || latestDate}T09:30:00.000Z`,
      updatedAt: `${recentDates[recentDates.length - 5] || latestDate}T09:30:00.000Z`,
    },
    // Registros de Tutoria vinculados ao Prof. Carlos Eduardo Nogueira (demo-prof-2)
    {
      id: 'demo-tut-007',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      schoolId: DEMO_SCHOOL_ID,
      studentId: students[22].id,
      studentName: students[22].name,
      classId: students[22].classId,
      className: students[22].className,
      tutorId: 'demo-prof-2',
      tutorName: demoProfessors[1].name,
      data: latestDate,
      dimensao: 'academica',
      resumo: 'Escuta ativa sobre faltas recentes e plano de recomposição de aprendizagens em Matemática e Educação Financeira.',
      combinados: 'Entregar lista semanal de exercícios guiados e acompanhar frequência junto à família.',
      metaProjetoVida: 'Concluir o Ensino Fundamental com domínio de raciocínio lógico e participar da OBMEP.',
      proximoRetorno: addDaysISO(latestDate, 6),
      sigiloso: false,
      createdBy: demoProfessors[1].name,
      createdAt: `${latestDate}T11:20:00.000Z`,
      updatedAt: `${latestDate}T11:20:00.000Z`,
    },
    {
      id: 'demo-tut-008',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      schoolId: DEMO_SCHOOL_ID,
      studentId: students[62].id,
      studentName: students[62].name,
      classId: students[62].classId,
      className: students[62].className,
      tutorId: 'demo-prof-2',
      tutorName: demoProfessors[1].name,
      data: recentDates[recentDates.length - 2] || latestDate,
      dimensao: 'pessoal',
      resumo: 'Acolhimento pós-mudança de bairro com articulação junto ao PAAC para regularizar comparecimento diário.',
      combinados: 'Informar antecipadamente dificuldades de deslocamento e realizar check-in às segundas-feiras.',
      metaProjetoVida: 'Cursar Administração ou Contabilidade após o Ensino Médio.',
      proximoRetorno: addDaysISO(latestDate, 4),
      sigiloso: true,
      createdBy: demoProfessors[1].name,
      createdAt: `${recentDates[recentDates.length - 2] || latestDate}T13:45:00.000Z`,
      updatedAt: `${recentDates[recentDates.length - 2] || latestDate}T13:45:00.000Z`,
    },
    // Registros de Tutoria vinculados à Prof.ª Juliana Mendes Prado (demo-prof-3)
    {
      id: 'demo-tut-009',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      schoolId: DEMO_SCHOOL_ID,
      studentId: students[42].id,
      studentName: students[42].name,
      classId: students[42].classId,
      className: students[42].className,
      tutorId: 'demo-prof-3',
      tutorName: demoProfessors[2].name,
      data: latestDate,
      dimensao: 'pessoal',
      resumo: 'Diálogo acolhedor sobre ausências às segundas e sextas-feiras e revisão do Projeto de Vida no 8º A.',
      combinados: 'Construir agenda visual semanal e participar do Clube Juvenil de Debate.',
      metaProjetoVida: 'Estudar Direito ou Jornalismo e desenvolver oratória em apresentações escolares.',
      proximoRetorno: addDaysISO(latestDate, 5),
      sigiloso: false,
      createdBy: demoProfessors[2].name,
      createdAt: `${latestDate}T14:20:00.000Z`,
      updatedAt: `${latestDate}T14:20:00.000Z`,
    },
    {
      id: 'demo-tut-010',
      anoLetivo: DEMO_ACADEMIC_YEAR,
      schoolId: DEMO_SCHOOL_ID,
      studentId: students[102].id,
      studentName: students[102].name,
      classId: students[102].classId,
      className: students[102].className,
      tutorId: 'demo-prof-3',
      tutorName: demoProfessors[2].name,
      data: recentDates[recentDates.length - 3] || latestDate,
      dimensao: 'profissional',
      resumo: 'Orientação vocacional para a 2ª Série B e alinhamento de rotina de estudos para vestibulares.',
      combinados: 'Participar dos simulados de Ciências Humanas e organizar fichamentos quinzenais.',
      metaProjetoVida: 'Ingressar em Pedagogia ou História em universidade pública.',
      proximoRetorno: addDaysISO(latestDate, 9),
      sigiloso: false,
      createdBy: demoProfessors[2].name,
      createdAt: `${recentDates[recentDates.length - 3] || latestDate}T15:10:00.000Z`,
      updatedAt: `${recentDates[recentDates.length - 3] || latestDate}T15:10:00.000Z`,
    },
  ];

  // 16. Dia da Escolha de Tutores (Vagas configuradas, escolhas pendentes e estudantes sem escolha)
  const demoVagasBase: Array<{ id: string; name: string; area: string; limite: number }> = [
    ...demoProfessors.map((p, idx) => ({
      id: p.id,
      name: p.name,
      area: p.area,
      // Prof. Fernando (idx 7) começa com 3 vagas e 3 ocupadas para demonstrar "Vagas esgotadas"
      limite: idx === 7 ? 3 : 18,
    })),
  ];

  const demoEscolhaSeedSpecs: Array<{
    studentIdx: number;
    tutorIdx: number;
    status: 'pendente_auditoria' | 'ajustado';
    minutesAgo: number;
    obs?: string;
  }> = [
    { studentIdx: 0, tutorIdx: 0, status: 'pendente_auditoria', minutesAgo: 95 },
    { studentIdx: 1, tutorIdx: 0, status: 'pendente_auditoria', minutesAgo: 90 },
    { studentIdx: 3, tutorIdx: 0, status: 'pendente_auditoria', minutesAgo: 84 },
    { studentIdx: 5, tutorIdx: 1, status: 'pendente_auditoria', minutesAgo: 78 },
    { studentIdx: 6, tutorIdx: 1, status: 'pendente_auditoria', minutesAgo: 73 },
    { studentIdx: 7, tutorIdx: 1, status: 'pendente_auditoria', minutesAgo: 68 },
    { studentIdx: 8, tutorIdx: 2, status: 'pendente_auditoria', minutesAgo: 62 },
    { studentIdx: 10, tutorIdx: 2, status: 'pendente_auditoria', minutesAgo: 57 },
    { studentIdx: 11, tutorIdx: 3, status: 'pendente_auditoria', minutesAgo: 52 },
    { studentIdx: 12, tutorIdx: 3, status: 'pendente_auditoria', minutesAgo: 47 },
    { studentIdx: 13, tutorIdx: 4, status: 'pendente_auditoria', minutesAgo: 42 },
    { studentIdx: 14, tutorIdx: 4, status: 'pendente_auditoria', minutesAgo: 38 },
    { studentIdx: 15, tutorIdx: 5, status: 'pendente_auditoria', minutesAgo: 34 },
    { studentIdx: 16, tutorIdx: 6, status: 'pendente_auditoria', minutesAgo: 29 },
    // 3 escolhas preenchendo totalmente o Prof. Fernando (último da lista demoProfessors) -> "Vagas esgotadas"
    { studentIdx: 17, tutorIdx: demoVagasBase.length - 1, status: 'pendente_auditoria', minutesAgo: 25 },
    { studentIdx: 18, tutorIdx: demoVagasBase.length - 1, status: 'pendente_auditoria', minutesAgo: 21 },
    { studentIdx: 19, tutorIdx: demoVagasBase.length - 1, status: 'pendente_auditoria', minutesAgo: 17 },
    // 1 escolha ajustada em pré-conferência pela Gestão/Vice-Direção
    {
      studentIdx: 20,
      tutorIdx: 0,
      status: 'ajustado',
      minutesAgo: 12,
      obs: 'Ajuste preventivo solicitado pela família para acompanhamento próximo em Linguagens.',
    },
  ];

  const tutoriaEscolhas: TutoriaEscolha[] = demoEscolhaSeedSpecs
    .filter(spec => Boolean(students[spec.studentIdx] && demoVagasBase[spec.tutorIdx]))
    .map(spec => {
      const stu = students[spec.studentIdx];
      const tut = demoVagasBase[spec.tutorIdx];
      const chosenIso = new Date(Date.now() - spec.minutesAgo * 60 * 1000).toISOString();
      return {
        id: `esc_${DEMO_ACADEMIC_YEAR}_${stu.id}`,
        schoolId: DEMO_SCHOOL_ID,
        anoLetivo: DEMO_ACADEMIC_YEAR,
        studentId: stu.id,
        studentName: stu.name,
        classId: stu.classId,
        className: stu.className,
        tutorId: tut.id,
        tutorName: tut.name,
        status: spec.status,
        escolhidoEm: chosenIso,
        registradoPor: 'Estação Assistida — Tablet 01 (PAAC)',
        observacaoAuditoria: spec.obs,
        updatedAt: chosenIso,
      };
    });

  const ocupacaoPorTutor = new Map<string, number>();
  tutoriaEscolhas.forEach(e => {
    ocupacaoPorTutor.set(e.tutorId, (ocupacaoPorTutor.get(e.tutorId) || 0) + 1);
  });

  const tutoriaVagas: TutoriaVaga[] = demoVagasBase.map(v => ({
    id: `vag_${DEMO_ACADEMIC_YEAR}_${v.id}`,
    schoolId: DEMO_SCHOOL_ID,
    anoLetivo: DEMO_ACADEMIC_YEAR,
    tutorId: v.id,
    tutorName: v.name,
    area: v.area,
    limiteVagas: v.limite,
    ativo: true,
    vagasOcupadas: ocupacaoPorTutor.get(v.id) || 0,
    updatedAt: nowIso,
    updatedBy: 'Prof.ª Márcia Helena Ribeiro',
  }));

  const tutoriaCiclo: TutoriaCicloConfig = {
    id: `ciclo_${DEMO_ACADEMIC_YEAR}`,
    schoolId: DEMO_SCHOOL_ID,
    anoLetivo: DEMO_ACADEMIC_YEAR,
    status: 'aberto_para_escolha',
    abertoEm: `${latestDate}T07:30:00.000Z`,
    updatedAt: nowIso,
    updatedBy: 'Prof.ª Márcia Helena Ribeiro',
  };

  // =========================================================================
  // MÓDULO EDUCAÇÃO ESPECIAL (INCLUSÃO, AEE, PAEE E GUIA DUA — DEMO 2027)
  // 6 planos PAEE vinculados a estudantes já sinalizados com DUA (1 por turma)
  // =========================================================================
  const duaSeedStudents = students.filter(s => s.duaEnabled === true);
  const paeeSeedTemplates = [
    {
      apoiosAtivos: ['Sala de Recursos / AEE', 'Adaptação Curricular'],
      potencialidades: 'Excelente memória visual, facilidade com recursos gráficos, organização lógica e interesse por jogos de tabuleiro e robótica.',
      barreiras: 'Sobrecarga sensorial em ambientes muito ruidosos e dificuldade em iniciar atividades com comandos longos e abertos.',
      estrategiasDua: ['Apoio visual', 'Enunciados curtos', 'Tempo estendido'],
      estrategiasAvaliacao: 'Antecipar a rotina da aula na lousa, fragmentar questões em itens curtos com exemplo-modelo e conceder 30% de tempo adicional nas provas.',
      metas: [
        { bimestre: '1B' as const, objetivo: 'Utilizar roteiro visual diário com autonomia nas trocas de sala ambiente.', status: 'atingida' as const },
        { bimestre: '2B' as const, objetivo: 'Produzir respostas estruturadas em tópicos com mediação mínima em LP e Ciências.', status: 'em_andamento' as const },
        { bimestre: '3B' as const, objetivo: 'Participar de apresentações em dupla utilizando mapa mental como apoio.', status: 'em_andamento' as const },
        { bimestre: '4B' as const, objetivo: 'Consolidar organização de caderno e agenda de entregas bimestrais.', status: 'em_andamento' as const },
      ],
      cronograma: [
        { diaSemana: 'Segunda', horario: '13:30 - 14:20', local: 'Sala de Recursos / AEE', tipo: 'AEE / Sala de Recursos' as const },
        { diaSemana: 'Quarta', horario: '13:30 - 14:20', local: 'Sala de Recursos / AEE', tipo: 'AEE / Sala de Recursos' as const },
      ],
      observacoesSigilosas: 'Família participativa; devolutiva bimestral combinada com a mãe às quintas-feiras pela manhã.',
    },
    {
      apoiosAtivos: ['Sala de Recursos / AEE', 'Adaptação Curricular'],
      potencialidades: 'Participação oral expressiva, criatividade em atividades práticas e boa liderança em dinâmicas de grupo.',
      barreiras: 'Manutenção do foco em tarefas extensas de cópia e gestão do tempo durante avaliações escritas.',
      estrategiasDua: ['Tempo estendido', 'Enunciados curtos', 'Avaliação oral / pareada'],
      estrategiasAvaliacao: 'Dividir avaliações em dois blocos curtos, oferecer checklist de verificação por etapa e permitir complementação oral quando necessário.',
      metas: [
        { bimestre: '1B' as const, objetivo: 'Aplicar técnica de checklist em etapas para concluir atividades em sala.', status: 'atingida' as const },
        { bimestre: '2B' as const, objetivo: 'Ampliar autonomia na revisão de cálculos e interpretação de problemas.', status: 'em_andamento' as const },
        { bimestre: '3B' as const, objetivo: 'Reduzir entregas pendentes em Matemática e Língua Portuguesa.', status: 'em_andamento' as const },
        { bimestre: '4B' as const, objetivo: 'Desenvolver rotina autônoma de estudos para avaliações externas.', status: 'em_andamento' as const },
      ],
      cronograma: [
        { diaSemana: 'Terça', horario: '14:20 - 15:10', local: 'Sala de Recursos / AEE', tipo: 'AEE / Sala de Recursos' as const },
        { diaSemana: 'Quinta', horario: '10:20 - 11:10', local: 'Sala 04', tipo: 'Apoio em Sala' as const },
      ],
      observacoesSigilosas: 'Responsável relatou melhora significativa na rotina de estudos em casa após envio do roteiro semanal.',
    },
    {
      apoiosAtivos: ['Sala de Recursos / AEE', 'Tecnologia Assistiva', 'Adaptação Curricular'],
      potencialidades: 'Ótima compreensão oral, raciocínio lógico-matemático preservado e interesse por música e áudio-histórias.',
      barreiras: 'Decodificação lenta de textos densos sem espaçamento adequado e fadiga em provas extensas de leitura silenciosa.',
      estrategiasDua: ['Fonte ampliada', 'Mediação de leitura', 'Tempo estendido', 'Avaliação oral / pareada'],
      estrategiasAvaliacao: 'Imprimir materiais em fonte Arial/Verdana 14pt com espaçamento 1,5, realizar leitura mediada dos enunciados e priorizar questões objetivas claras.',
      metas: [
        { bimestre: '1B' as const, objetivo: 'Utilizar leitor de tela/apoio de áudio e régua de leitura em textos longos.', status: 'atingida' as const },
        { bimestre: '2B' as const, objetivo: 'Ampliar fluência leitora com apoio de mapas conceituais e palavras-chave.', status: 'em_andamento' as const },
        { bimestre: '3B' as const, objetivo: 'Elaborar produções textuais guiadas por roteiro de perguntas.', status: 'em_andamento' as const },
        { bimestre: '4B' as const, objetivo: 'Realizar revisões bimestrais autônomas com recursos de tecnologia assistiva.', status: 'em_andamento' as const },
      ],
      cronograma: [
        { diaSemana: 'Segunda', horario: '14:20 - 15:10', local: 'Sala de Recursos / AEE', tipo: 'AEE / Sala de Recursos' as const },
        { diaSemana: 'Quinta', horario: '14:20 - 15:10', local: 'Sala de Recursos / AEE', tipo: 'AEE / Sala de Recursos' as const },
      ],
      observacoesSigilosas: 'Articulação realizada com a família para uso contínuo de audiolivros nas leituras literárias.',
    },
    {
      apoiosAtivos: ['Sala de Recursos / AEE', 'Tecnologia Assistiva', 'Intérprete de Libras'],
      potencialidades: 'Atenção visual apurada, facilidade com linguagem gráfica, artes visuais e atividades experimentais em laboratório.',
      barreiras: 'Acompanhamento de explicações exclusivamente orais quando o docente fala de costas para a turma ou em vídeos sem legenda.',
      estrategiasDua: ['Apoio visual', 'Enunciados curtos', 'Mediação de leitura'],
      estrategiasAvaliacao: 'Garantir assento na primeira fileira com boa visibilidade labial/visual, disponibilizar roteiro escrito/slides e vídeos sempre legendados.',
      metas: [
        { bimestre: '1B' as const, objetivo: 'Consolidar uso de glossário visual bilíngue nos componentes de Ciências e História.', status: 'atingida' as const },
        { bimestre: '2B' as const, objetivo: 'Ampliar participação ativa nos debates em grupo com mediação visual.', status: 'em_andamento' as const },
        { bimestre: '3B' as const, objetivo: 'Construir portfólio ilustrado dos conteúdos prioritários do 9º ano.', status: 'em_andamento' as const },
        { bimestre: '4B' as const, objetivo: 'Fortalecer autonomia na transição pedagógica para o Ensino Médio.', status: 'em_andamento' as const },
      ],
      cronograma: [
        { diaSemana: 'Terça', horario: '13:30 - 14:20', local: 'Sala de Recursos / AEE', tipo: 'AEE / Sala de Recursos' as const },
        { diaSemana: 'Sexta', horario: '09:30 - 10:20', local: 'Sala 10', tipo: 'Apoio em Sala' as const },
      ],
      observacoesSigilosas: 'Família acompanhada pela coordenação; alinhada participação em oficina de recursos visuais.',
    },
    {
      apoiosAtivos: ['Sala de Recursos / AEE', 'Tecnologia Assistiva', 'Adaptação Curricular'],
      potencialidades: 'Raciocínio crítico elevado, ótima argumentação oral e protagonismo em projetos de leitura compartilhada.',
      barreiras: 'Leitura de materiais impressos com fonte pequena ou baixo contraste e visualização da lousa à distância.',
      estrategiasDua: ['Fonte ampliada', 'Apoio visual', 'Tempo estendido'],
      estrategiasAvaliacao: 'Disponibilizar provas e textos em fonte 16pt/18pt negrito com alto contraste, posicionamento próximo à lousa e uso de tablet com zoom.',
      metas: [
        { bimestre: '1B' as const, objetivo: 'Utilizar material digital com alto contraste e lupa eletrônica no tablet escolar.', status: 'atingida' as const },
        { bimestre: '2B' as const, objetivo: 'Organizar anotações de Física e Matemática com apoio de caderno pautado ampliado.', status: 'em_andamento' as const },
        { bimestre: '3B' as const, objetivo: 'Participar dos simulados bimestrais com caderno de questões ampliado.', status: 'em_andamento' as const },
        { bimestre: '4B' as const, objetivo: 'Avaliar adequação ergonômica e recursos assistivos para o próximo ano.', status: 'em_andamento' as const },
      ],
      cronograma: [
        { diaSemana: 'Quarta', horario: '14:20 - 15:10', local: 'Sala de Recursos / AEE', tipo: 'AEE / Sala de Recursos' as const },
        { diaSemana: 'Sexta', horario: '13:30 - 14:20', local: 'Sala de Recursos / AEE', tipo: 'Contraturno' as const },
      ],
      observacoesSigilosas: 'Devolutiva com a família confirmou adaptação confortável ao caderno ampliado e iluminação da sala 14.',
    },
    {
      apoiosAtivos: ['Professor Auxiliar / PAEE', 'Sala de Recursos / AEE', 'Adaptação Curricular'],
      potencialidades: 'Interesse por tecnologia, habilidades de pesquisa investigativa e excelente desempenho em desafios práticos guiados.',
      barreiras: 'Organização sequencial de projetos longos e necessidade de mediação para manter ritmo em atividades escritas extensas.',
      estrategiasDua: ['Tempo estendido', 'Apoio visual', 'Avaliação oral / pareada', 'Enunciados curtos'],
      estrategiasAvaliacao: 'Articular roteiros quinzenais com o PAEE, oferecer exemplos resolvidos passo a passo e permitir avaliação pareada ou por portfólio.',
      metas: [
        { bimestre: '1B' as const, objetivo: 'Estabelecer parceria produtiva com o PAEE na organização semanal de entregas.', status: 'atingida' as const },
        { bimestre: '2B' as const, objetivo: 'Aprofundar produção de sínteses em Linguagens e Ciências Humanas.', status: 'em_andamento' as const },
        { bimestre: '3B' as const, objetivo: 'Desenvolver projeto autoral na eletiva com mediação reduzida.', status: 'em_andamento' as const },
        { bimestre: '4B' as const, objetivo: 'Consolidar estratégias autônomas de estudo para a 3ª Série do Ensino Médio.', status: 'em_andamento' as const },
      ],
      cronograma: [
        { diaSemana: 'Segunda', horario: '08:40 - 10:20', local: 'Sala 18', tipo: 'Apoio em Sala' as const },
        { diaSemana: 'Quinta', horario: '13:30 - 14:20', local: 'Sala de Recursos / AEE', tipo: 'AEE / Sala de Recursos' as const },
      ],
      observacoesSigilosas: 'Reunião com responsáveis agendada para acompanhamento do plano de transição pós-EM.',
    },
  ];

  // Seleciona 1 estudante DUA de cada turma (6 planos PAEE ativos)
  const selectedDuaForPaee = classSpecs
    .map(cls => duaSeedStudents.find(s => s.classId === cls.id))
    .filter((s): s is Student => Boolean(s));

  const educacaoEspecialPlanos: EducacaoEspecialPlano[] = selectedDuaForPaee.map((stu, idx) => {
    const tpl = paeeSeedTemplates[idx % paeeSeedTemplates.length];
    return {
      id: `paee_${DEMO_ACADEMIC_YEAR}_${stu.id}`,
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
      studentId: stu.id,
      studentName: stu.name,
      classId: stu.classId,
      className: stu.className,
      ra: stu.ra,
      status: idx === 5 ? 'em_revisao' : 'ativo',
      apoiosAtivos: tpl.apoiosAtivos,
      potencialidades: tpl.potencialidades,
      barreiras: tpl.barreiras,
      estrategiasDua: tpl.estrategiasDua,
      estrategiasAvaliacao: tpl.estrategiasAvaliacao,
      metasBimestrais: tpl.metas,
      cronogramaAee: tpl.cronograma,
      profissionalResponsavel: 'Prof.ª Simone Aparecida Luz (AEE)',
      observacoesSigilosas: tpl.observacoesSigilosas,
      createdAt: `${addDaysISO(latestDate, -25)}T10:00:00.000Z`,
      updatedAt: `${addDaysISO(latestDate, -(idx % 4))}T14:30:00.000Z`,
      updatedBy: 'Prof.ª Simone Aparecida Luz',
    };
  });

  const educacaoEspecialAtendimentos: EducacaoEspecialAtendimento[] = [];
  educacaoEspecialPlanos.forEach((plano, idx) => {
    educacaoEspecialAtendimentos.push({
      id: `aee-demo-${idx + 1}-a`,
      schoolId: DEMO_SCHOOL_ID,
      anoLetivo: DEMO_ACADEMIC_YEAR,
      studentId: plano.studentId,
      studentName: plano.studentName,
      classId: plano.classId,
      className: plano.className,
      tipo: 'aee_sala_recursos',
      data: addDaysISO(latestDate, -(idx + 1)),
      presenca: 'presente',
      objetivo: 'Mediação pedagógica com recursos visuais e organização de estratégias DUA para a quinzena.',
      evolucao: 'Estudante demonstrou ótimo engajamento, completou o roteiro adaptado com autonomia progressiva e trouxe dúvidas pontuais das atividades de sala.',
      encaminhamentos: 'Compartilhar modelo de ficha resumida no Guia DUA da turma.',
      sigiloso: false,
      registradoPor: 'Prof.ª Simone Aparecida Luz',
      registradoPorId: 'demo-usr-aee',
      createdAt: `${addDaysISO(latestDate, -(idx + 1))}T15:00:00.000Z`,
      updatedAt: `${addDaysISO(latestDate, -(idx + 1))}T15:00:00.000Z`,
    });

    if (idx < 4) {
      educacaoEspecialAtendimentos.push({
        id: `aee-demo-${idx + 1}-fam`,
        schoolId: DEMO_SCHOOL_ID,
        anoLetivo: DEMO_ACADEMIC_YEAR,
        studentId: plano.studentId,
        studentName: plano.studentName,
        classId: plano.classId,
        className: plano.className,
        tipo: idx === 3 ? 'rede_apoio' : 'devolutiva_familia',
        data: addDaysISO(latestDate, -(idx + 4)),
        presenca: 'nao_se_aplica',
        objetivo:
          idx === 3
            ? 'Alinhamento intersetorial de recursos pedagógicos e acessibilidade comunicacional.'
            : 'Devolutiva bimestral do Plano PAEE e escuta ativa com os responsáveis.',
        evolucao:
          idx === 3
            ? 'Definidas orientações práticas de apoio visual e rotina compartilhada para aplicação em sala.'
            : 'Responsável validou as metas do 1º/2º bimestre, relatou boa adaptação escolar e concordou com o cronograma de contraturno.',
        participantes:
          idx === 3
            ? 'Prof.ª Simone Aparecida Luz (AEE), Prof. Ricardo (PAAC) e equipe de apoio educacional'
            : `Responsável legal, Prof.ª Simone Aparecida Luz (AEE) e Prof. Ricardo (PAAC)`,
        encaminhamentos: 'Reavaliar metas ao final do bimestre junto ao Pré-Conselho.',
        sigiloso: true,
        registradoPor: 'Prof.ª Simone Aparecida Luz',
        registradoPorId: 'demo-usr-aee',
        createdAt: `${addDaysISO(latestDate, -(idx + 4))}T16:15:00.000Z`,
        updatedAt: `${addDaysISO(latestDate, -(idx + 4))}T16:15:00.000Z`,
      });
    }
  });

  const classes2026 = classes.map(c => ({ ...c, anoLetivo: 2026 }));
  const students2026 = students.map(s => ({ ...s, anoLetivo: 2026 }));
  const attendance2026 = attendance.map(a => ({ ...a, anoLetivo: 2026 }));
  const calendar2026: SchoolCalendarConfig = { ...calendar, year: 2026 };
  const timetableWorkspace2026: TimetableWorkspace = {
    ...timetableWorkspace,
    activeYear: 2026,
  };

  // =========================================================================
  // BASE PREPARATÓRIA 2027 (Progressão coerente e isolada de 2026)
  // =========================================================================
  const nextSeriesMap: Record<string, { id: string; name: string; room?: string }> = {
    'demo-cls-6a': { id: 'demo-cls-2027-7a', name: '7º Ano A', room: 'Sala 05' },
    'demo-cls-7b': { id: 'demo-cls-2027-8b', name: '8º Ano B', room: 'Sala 07' },
    'demo-cls-8a': { id: 'demo-cls-2027-9a', name: '9º Ano A', room: 'Sala 10' },
    'demo-cls-9a': { id: 'demo-cls-2027-1ema', name: '1ª Série EM A', room: 'Sala 14' },
    'demo-cls-1ema': { id: 'demo-cls-2027-2ema', name: '2ª Série EM A', room: 'Sala 17' },
    'demo-cls-2emb': { id: 'demo-cls-2027-3emb', name: '3ª Série EM B', room: 'Sala 19' },
  };
  const className2026To2027 = new Map<string, string>();
  const classId2026To2027 = new Map<string, { id: string; name: string }>();

  const classes2027: SchoolClass[] = classes2026.map(cls => {
    const mapped = nextSeriesMap[cls.id] || {
      id: `${cls.id}-2027`,
      name: cls.name,
      room: cls.room,
    };
    className2026To2027.set(cls.name, mapped.name);
    classId2026To2027.set(cls.id, { id: mapped.id, name: mapped.name });
    return {
      ...cls,
      id: mapped.id,
      name: mapped.name,
      room: mapped.room || cls.room,
      anoLetivo: 2027,
    };
  });

  // Ano letivo 2027 inicia estritamente com 0 estudantes (nenhuma cópia automática de 2026)
  const students2027: Student[] = [];
  const attendance2027: AttendanceRecord[] = [];

  const calendar2027: SchoolCalendarConfig = createDefaultSchoolCalendar(2027, DEMO_SCHOOL_ID);

  const timetableWorkspace2027: TimetableWorkspace = {
    ...timetableWorkspace,
    activeYear: 2027,
    matrix: (timetableWorkspace.matrix || []).map(m => {
      const mappedCls = classId2026To2027.get(m.classId);
      return {
        ...m,
        id: `y2027_${m.id}`,
        classId: mappedCls?.id || m.classId,
        className: mappedCls?.name || m.className,
      };
    }),
    cells: (timetableWorkspace.cells || []).map(c => {
      const mappedCls = classId2026To2027.get(c.classId);
      return {
        ...c,
        id: `y2027_${c.id}`,
        classId: mappedCls?.id || c.classId,
        className: mappedCls?.name || c.className,
      };
    }),
    substitutions: (timetableWorkspace.substitutions || []).slice(0, 2).map(s => {
      const mappedCls = classId2026To2027.get(s.classId);
      return {
        ...s,
        id: `y2027_${s.id}`,
        classId: mappedCls?.id || s.classId,
        className: mappedCls?.name || s.className,
      };
    }),
  };

  // Coleções de 2026 preservadas integralmente; coleções dependentes de estudantes em 2027 iniciam zeradas
  const alerts2026 = alerts.map(a => ({ ...a, anoLetivo: 2026 }));
  const alerts2027: ParentAlert[] = [];

  const interventions2026 = interventions.map(i => ({ ...i, anoLetivo: 2026 }));
  const interventions2027: InterventionCase[] = [];

  const gate2026 = gate.map(g => ({ ...g, anoLetivo: 2026 }));
  const gate2027: GateRecord[] = [];

  const ocorrencias2026Regs = (ocorrencias.registros || []).map(r => ({
    ...r,
    anoLetivo: 2026,
  }));
  const ocorrencias2027Regs: OcorrenciasDatabase['registros'] = [];
  const tratativas2026 = (ocorrencias.tratativasFamilia || []).map(t => ({
    ...t,
    anoLetivo: 2026,
  }));
  const tratativas2027: NonNullable<OcorrenciasDatabase['tratativasFamilia']> = [];
  const ocorrenciasDualYear: OcorrenciasDatabase = {
    ...ocorrencias,
    registros: [...ocorrencias2026Regs, ...ocorrencias2027Regs],
    tratativasFamilia: [...tratativas2026, ...tratativas2027],
  };

  const tabletAgs2026 = (tablets.agendamentos || []).map((ag: any) => ({
    ...ag,
    anoLetivo: 2026,
  }));
  const tabletAgs2027 = (tablets.agendamentos || []).slice(0, 4).map((ag: any) => ({
    ...ag,
    id: `y2027_${ag.id}`,
    turma: className2026To2027.get(ag.turma) || ag.turma,
    anoLetivo: 2027,
  }));
  const tabletsDualYear = {
    ...tablets,
    agendamentos: [...tabletAgs2026, ...tabletAgs2027],
  };

  const deadlinesDualYear: PlanningDeadline[] = [
    ...deadlines.map(d => ({ ...d, id: `y2026_${d.id}`, anoLetivo: 2026 })),
    ...deadlines.map(d => ({ ...d, anoLetivo: 2027 })),
  ];
  const planningDocsDualYear: PlanningDocument[] = [
    ...planningDocs.map(d => ({ ...d, id: `y2026_${d.id}`, anoLetivo: 2026 })),
    ...planningDocs.slice(0, 4).map(d => {
      const mappedCls = d.turmaId ? classId2026To2027.get(d.turmaId) : undefined;
      return {
        ...d,
        turmaId: mappedCls?.id || d.turmaId,
        turmaNome: mappedCls?.name || className2026To2027.get(d.turmaNome) || d.turmaNome,
        anoLetivo: 2027,
      };
    }),
  ];
  const agendaEntriesDualYear: TeacherAgendaEntry[] = [
    ...agendaEntries.map(e => ({ ...e, id: `y2026_${e.id}`, anoLetivo: 2026 })),
    ...agendaEntries.slice(0, 4).map(e => ({
      ...e,
      local: e.local ? (className2026To2027.get(e.local) || e.local) : e.local,
      anoLetivo: 2027,
    })),
  ];
  const synthesisSheetsDualYear: BimesterSynthesisSheet[] = [
    ...synthesisSheets.map(s => ({
      ...s,
      id: s.id.replace(`_${DEMO_ACADEMIC_YEAR}_`, '_2026_'),
      anoLetivo: 2026,
    })),
  ];
  const tutoriaRegistrosDualYear: TutoriaRegistro[] = [
    ...tutoriaRegistros.map(r => ({ ...r, id: `y2026_${r.id}`, anoLetivo: 2026 })),
  ];
  const tutoriaVagasDualYear: TutoriaVaga[] = [
    ...tutoriaVagas.map(v => ({ ...v, id: `y2026_${v.id}`, anoLetivo: 2026 })),
    ...tutoriaVagas.map(v => ({ ...v, anoLetivo: 2027 })),
  ];
  const tutoriaEscolhasDualYear: TutoriaEscolha[] = [
    ...tutoriaEscolhas.map(e => ({ ...e, id: `y2026_${e.id}`, anoLetivo: 2026 })),
  ];
  const tutoriaCiclo2026: TutoriaCicloConfig = {
    ...tutoriaCiclo,
    id: 'ciclo_2026',
    anoLetivo: 2026,
  };
  const tutoriaCiclo2027: TutoriaCicloConfig = {
    ...tutoriaCiclo,
    id: 'ciclo_2027',
    anoLetivo: 2027,
  };
  const educacaoEspecialPlanosDualYear: EducacaoEspecialPlano[] = [
    ...educacaoEspecialPlanos.map(p => ({
      ...p,
      id: p.id.replace(`_${DEMO_ACADEMIC_YEAR}_`, '_2026_'),
      anoLetivo: 2026,
    })),
  ];
  const educacaoEspecialAtendimentosDualYear: EducacaoEspecialAtendimento[] = [
    ...educacaoEspecialAtendimentos.map(a => ({ ...a, id: `y2026_${a.id}`, anoLetivo: 2026 })),
  ];
  const notificationsDualYear: SchoolNotification[] = [
    ...notifications.map(n => ({ ...n, id: `y2026_${n.id}`, anoLetivo: 2026 })),
    ...notifications.slice(0, 4).map(n => ({
      ...n,
      id: `y2027_${n.id}`,
      title: n.title.includes('2027') ? n.title : `[2027] ${n.title}`,
      anoLetivo: 2027,
    })),
  ];

  return {
    schools: [demoSchool],
    users: demoUsers,
    classes: classes2026,
    classesByYear: { 2026: classes2026, 2027: classes2027 },
    students: students2026,
    studentsByYear: { 2026: students2026, 2027: students2027 },
    attendance: attendance2026,
    attendanceByYear: { 2026: attendance2026, 2027: attendance2027 },
    alerts: [...alerts2026, ...alerts2027],
    interventions: [...interventions2026, ...interventions2027],
    gate: [...gate2026, ...gate2027],
    ocorrencias: ocorrenciasDualYear,
    tablets: tabletsDualYear,
    calendar: calendar2026,
    calendarByYear: { 2026: calendar2026, 2027: calendar2027 },
    teacherSchedules,
    timetableWorkspace: timetableWorkspace2026,
    timetableWorkspaceByYear: {
      2026: timetableWorkspace2026,
      2027: timetableWorkspace2027,
    },
    announcements,
    notifications: notificationsDualYear,
    curricula: [],
    deadlines: deadlinesDualYear,
    planningDocs: planningDocsDualYear,
    agendaEntries: agendaEntriesDualYear,
    synthesisSheets: synthesisSheetsDualYear,
    tutoriaRegistros: tutoriaRegistrosDualYear,
    tutoriaVagas: tutoriaVagasDualYear,
    tutoriaEscolhas: tutoriaEscolhasDualYear,
    tutoriaCiclo: tutoriaCiclo2026,
    tutoriaCicloByYear: {
      2026: tutoriaCiclo2026,
      2027: tutoriaCiclo2027,
    },
    educacaoEspecialPlanos: educacaoEspecialPlanosDualYear,
    educacaoEspecialAtendimentos: educacaoEspecialAtendimentosDualYear,
    auditLogs: seededAuditLogs,
  };
}
