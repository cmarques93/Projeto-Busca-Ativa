import {
  School,
  UserAccount,
  UserRole,
  AttendanceStatus,
  GateRecord,
  AttendanceRecord,
  SchoolClass,
  Student,
  ParentAlert,
  InterventionCase,
  MonthlyPedagogicalReport,
  SchoolCalendarConfig,
  TeacherScheduleSlot,
  TimetableWorkspace,
  DEFAULT_ACADEMIC_YEAR,
  normalizeEmail,
} from '../types';
import {
  DEFAULT_SCHOOL_ID,
  DEFAULT_SCHOOLS,
  SECOND_SCHOOL_CLASSES,
  SECOND_SCHOOL_STUDENTS,
  DEFAULT_CLASSES,
  DEFAULT_STUDENTS,
  DEFAULT_ALERTS,
  DEFAULT_INTERVENTIONS,
  DEFAULT_REPORT
} from './fallbackData';
import {
  firestoreService,
  buildDeterministicUserId,
  isSameDay,
  normalizeDateStr,
  sanitizeDocId,
  deduplicateAttendanceRecords,
} from '../lib/firestoreService';
import {
  getActiveAcademicYear,
  setActiveAcademicYear,
  normalizeAcademicYear,
  matchesAcademicYear,
  syncSchoolArchivedYears,
  setActiveSchoolIdForYearGuard,
  assertAcademicYearWritable,
} from '../lib/academicYearState';
export { matchesAcademicYear };
import { generateAtestadoRecordsSequence, generateJustifiedAbsenceSequence } from '../utils/atestadoUtils';
import { createDefaultSchoolCalendar, getCalendarMetricsSummary, calculateCalendarAttendanceRate, registerCalendarReader } from '../utils/calendarUtils';
import {
  DEMO_ACADEMIC_YEAR,
  DEMO_SCHOOL_ID,
  getDemoStore,
  isDemoModeActive,
} from '../lib/demoSimulationStore';
import {
  filterOutLegacySchools,
  isLegacyRemovedSchoolId,
  normalizeActiveSchoolId,
} from '../lib/firestoreSanitizers';
import { getLocalTodayISO as getLocalTodayIso } from '../utils/dateUtils';
import {
  createDefaultTimetableWorkspace,
  convertTimetableCellsToTeacherSchedules
} from '../utils/timetableEngine';
import { syncCentralSchoolPeriodsCache } from '../utils/scheduleUtils';

const demoGlobalMemoryCache = new Map<string, unknown>();
const demoSchoolMemoryCache = new Map<string, unknown>();

export function getRoleLabel(role: UserRole): string {
  switch (role) {
    case 'super_admin':
      return 'Proprietário / Admin Universal (SaaS)';
    case 'admin_escola':
      return 'Administrador da Unidade Escolar';
    case 'admin':
      return 'Administrador da Unidade Escolar';
    case 'gestao_paac':
      return 'Coordenação Pedagógica / PAAC';
    case 'aoe':
      return 'Agente de Organização Escolar (AOE)';
    case 'professor':
      return 'Professor(a) / Docente';
    case 'pendente':
      return 'Aguardando Aprovação';
    default:
      return 'Usuário Escolar';
  }
}

// Cache em memória de alta performance: preserva 100% dos registros na sessão mesmo se o localStorage do navegador atingir o limite de 5MB
const memoryGlobalCache = new Map<string, any>();
const memorySchoolCache = new Map<string, any>();

const LEGACY_SCHOOL_DUPLICATE_KEYS = [
  'school_attendance',
  'school_gate_records',
  'school_students',
  'school_classes',
  'school_alerts',
  'school_interventions',
  'school_monthly_report',
  'school_calendar',
  'school_teacher_schedules',
];

function isQuotaError(err: unknown): boolean {
  if (!err) return false;
  const e = err as { name?: string; code?: number; message?: string };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014 ||
    String(e.message || '').toLowerCase().includes('quota')
  );
}

function purgeLegacyDuplicateStorageKeys(): void {
  try {
    for (const legacyKey of LEGACY_SCHOOL_DUPLICATE_KEYS) {
      localStorage.removeItem(legacyKey);
    }
  } catch {}
}

function sortRecordsMostRecentFirst<T extends Record<string, any>>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const da = String(b?.date || b?.sentAt || b?.recordedAt || b?.createdAt || '');
    const db = String(a?.date || a?.sentAt || a?.recordedAt || a?.createdAt || '');
    return da.localeCompare(db);
  });
}

function tryWriteLocalStorageWithCompaction(scopedKey: string, baseKey: string, data: any): void {
  try {
    localStorage.setItem(scopedKey, JSON.stringify(data));
    return;
  } catch (err) {
    if (!isQuotaError(err)) {
      return;
    }
  }

  // 1. Remove cópias duplicadas legadas (`school_*`) para liberar ~50% do espaço imediatamente
  purgeLegacyDuplicateStorageKeys();
  try {
    localStorage.setItem(scopedKey, JSON.stringify(data));
    return;
  } catch {}

  // 2. Se for log histórico volumoso (frequência, portaria ou alertas), grava no cache local apenas a janela recente
  // (100% dos dados seguem preservados em memorySchoolCache durante a sessão e no Firebase Firestore na nuvem)
  const isHeavyHistoryKey = baseKey === 'attendance' || baseKey === 'gate_records' || baseKey === 'alerts';
  if (isHeavyHistoryKey && Array.isArray(data)) {
    const sorted = sortRecordsMostRecentFirst(data);
    const limits = [2000, 800, 300, 100];
    for (const limit of limits) {
      if (sorted.length <= limit) continue;
      try {
        localStorage.setItem(scopedKey, JSON.stringify(sorted.slice(0, limit)));
        return;
      } catch {}
    }
    try {
      localStorage.removeItem(scopedKey);
    } catch {}
    return;
  }

  // 3. Para dados cadastrais essenciais (turmas, estudantes, calendário, grade), libera espaço de caches voláteis se necessário
  try {
    const activeSchoolId = localStorage.getItem('sigaescola_active_school_id') || DEFAULT_SCHOOL_ID;
    const volatileKeys = [
      `sigaescola_${activeSchoolId}_attendance`,
      `sigaescola_${activeSchoolId}_gate_records`,
      `sigaescola_${activeSchoolId}_alerts`,
    ];
    for (const vk of volatileKeys) {
      if (vk !== scopedKey) {
        localStorage.removeItem(vk);
      }
    }
    localStorage.setItem(scopedKey, JSON.stringify(data));
  } catch {}
}

// Fila assíncrona de persistência no localStorage (evita travar a thread principal com JSON.stringify síncrono a cada clique/sync)
const pendingLocalStorageWrites = new Map<string, () => void>();
let localStorageFlushTimer: number | null = null;
let localStorageIdleHandle: number | null = null;

function flushPendingLocalStorageWritesNow(): void {
  if (localStorageFlushTimer !== null) {
    window.clearTimeout(localStorageFlushTimer);
    localStorageFlushTimer = null;
  }
  if (localStorageIdleHandle !== null && typeof (window as any).cancelIdleCallback === 'function') {
    (window as any).cancelIdleCallback(localStorageIdleHandle);
    localStorageIdleHandle = null;
  }
  if (pendingLocalStorageWrites.size === 0) return;
  const tasks = Array.from(pendingLocalStorageWrites.values());
  pendingLocalStorageWrites.clear();
  for (const task of tasks) {
    try {
      task();
    } catch {}
  }
}

function scheduleLocalStorageWrite(key: string, writer: () => void): void {
  pendingLocalStorageWrites.set(key, writer);
  if (typeof window === 'undefined') {
    flushPendingLocalStorageWritesNow();
    return;
  }
  if (localStorageFlushTimer !== null || localStorageIdleHandle !== null) return;

  const runFlush = () => {
    localStorageFlushTimer = null;
    localStorageIdleHandle = null;
    // Executa 1 chave por slice para não bloquear frames de navegação
    const firstEntry = pendingLocalStorageWrites.entries().next();
    if (firstEntry.done) return;
    const [nextKey, nextWriter] = firstEntry.value;
    pendingLocalStorageWrites.delete(nextKey);
    try {
      nextWriter();
    } catch {}
    if (pendingLocalStorageWrites.size > 0) {
      scheduleNextSlice();
    }
  };

  const scheduleNextSlice = () => {
    if (typeof (window as any).requestIdleCallback === 'function') {
      localStorageIdleHandle = (window as any).requestIdleCallback(runFlush, { timeout: 600 });
    } else {
      localStorageFlushTimer = window.setTimeout(runFlush, 60);
    }
  };

  localStorageFlushTimer = window.setTimeout(() => {
    localStorageFlushTimer = null;
    scheduleNextSlice();
  }, 120);
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPendingLocalStorageWritesNow);
  window.addEventListener('beforeunload', flushPendingLocalStorageWritesNow);
}

// Helper to safely access localStorage (handles SSR, disabled cookies, etc.)
function getStored<T>(key: string, fallback: T): T {
  if (isDemoModeActive()) {
    if (demoGlobalMemoryCache.has(key)) {
      return demoGlobalMemoryCache.get(key) as T;
    }
    if (key === 'school_users') return [...getDemoStore().users] as unknown as T;
    if (key === 'sigaescola_all_schools') return [...getDemoStore().schools] as unknown as T;
    return fallback;
  }
  if (memoryGlobalCache.has(key)) {
    return memoryGlobalCache.get(key) as T;
  }
  try {
    const val = localStorage.getItem(key);
    if (!val) return fallback;
    const parsed = JSON.parse(val) as T;
    memoryGlobalCache.set(key, parsed);
    return parsed;
  } catch (e) {
    console.warn(`Erro ao ler ${key} do localStorage:`, e);
    return fallback;
  }
}

function setStored<T>(key: string, data: T): void {
  if (isDemoModeActive()) {
    if (key === 'sigaescola_all_schools' && Array.isArray(data)) {
      const list = data as unknown as School[];
      if (!list.some(s => s && s.id === DEMO_SCHOOL_ID)) {
        return;
      }
      getDemoStore().schools = list;
    }
    demoGlobalMemoryCache.set(key, data);
    return;
  }
  memoryGlobalCache.set(key, data);
  scheduleLocalStorageWrite(`global:${key}`, () => {
    try {
      localStorage.setItem(key, JSON.stringify(data));
    } catch (e) {
      if (isQuotaError(e)) {
        purgeLegacyDuplicateStorageKeys();
        try {
          localStorage.setItem(key, JSON.stringify(data));
        } catch {}
      } else {
        console.warn(`Erro ao salvar ${key} no localStorage:`, e);
      }
    }
  });
}

// Helper para armazenamento isolado por escola e ano letivo (Multi-Tenant + Ciclo Letivo)
function buildScopedSchoolKey(sId: string, baseKey: string, academicYear?: number): string {
  const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
  if (year === DEFAULT_ACADEMIC_YEAR) {
    return `sigaescola_${sId}_${baseKey}`;
  }
  return `sigaescola_${sId}_y${year}_${baseKey}`;
}

function getStoredSchool<T>(baseKey: string, fallback: T, schoolId?: string, academicYear?: number): T {
  const demoActive = isDemoModeActive();
  const sId = demoActive ? DEMO_SCHOOL_ID : (schoolId || storageService.getActiveSchoolId());
  const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
  const scopedKey = buildScopedSchoolKey(sId, baseKey, year);

  if (demoActive || sId === DEMO_SCHOOL_ID) {
    if (demoSchoolMemoryCache.has(scopedKey)) {
      return demoSchoolMemoryCache.get(scopedKey) as T;
    }
    const store = getDemoStore();
    if (baseKey === 'classes') {
      const list = store.classesByYear?.[year] ?? (year === 2026 ? store.classes : []);
      return [...list] as unknown as T;
    }
    if (baseKey === 'students') {
      const list = store.studentsByYear?.[year] ?? (year === 2026 ? store.students : []);
      return [...list] as unknown as T;
    }
    if (baseKey === 'attendance') {
      const list = store.attendanceByYear?.[year] ?? (year === 2026 ? store.attendance : []);
      return [...list] as unknown as T;
    }
    if (baseKey === 'alerts') return store.alerts.filter(a => matchesAcademicYear(a.anoLetivo, year)) as unknown as T;
    if (baseKey === 'interventions') return store.interventions.filter(i => matchesAcademicYear(i.anoLetivo, year)) as unknown as T;
    if (baseKey === 'gate_records') return store.gate.filter(g => matchesAcademicYear(g.anoLetivo, year)) as unknown as T;
    if (baseKey === 'calendar') {
      const calByYear = store.calendarByYear?.[year];
      if (calByYear) return calByYear as unknown as T;
      return (year === 2026 ? store.calendar : fallback) as unknown as T;
    }
    if (baseKey === 'teacher_schedules') return [...store.teacherSchedules] as unknown as T;
    if (baseKey === 'timetable_workspace') {
      const byYear = store.timetableWorkspaceByYear?.[year];
      if (byYear) return byYear as unknown as T;
      if (year === 2026) return { ...store.timetableWorkspace, activeYear: year } as unknown as T;
      return fallback;
    }
    return fallback;
  }

  if (memorySchoolCache.has(scopedKey)) {
    return memorySchoolCache.get(scopedKey) as T;
  }

  try {
    const val = localStorage.getItem(scopedKey);
    if (val) {
      const parsed = JSON.parse(val) as T;
      memorySchoolCache.set(scopedKey, parsed);
      if (year === DEFAULT_ACADEMIC_YEAR && sId === DEFAULT_SCHOOL_ID && localStorage.getItem(`school_${baseKey}`) !== null) {
        try {
          localStorage.removeItem(`school_${baseKey}`);
        } catch {}
      }
      return parsed;
    }
    if (year === DEFAULT_ACADEMIC_YEAR && sId === DEFAULT_SCHOOL_ID) {
      const legacyKey = `school_${baseKey}`;
      const legacyVal = localStorage.getItem(legacyKey);
      if (legacyVal) {
        const parsed = JSON.parse(legacyVal) as T;
        memorySchoolCache.set(scopedKey, parsed);
        scheduleLocalStorageWrite(scopedKey, () => {
          tryWriteLocalStorageWithCompaction(scopedKey, baseKey, parsed);
          try {
            localStorage.removeItem(legacyKey);
          } catch {}
        });
        return parsed;
      }
    }
    return fallback;
  } catch (e) {
    console.warn(`Erro ao ler ${scopedKey} do localStorage:`, e);
    return fallback;
  }
}

function setStoredSchool<T>(baseKey: string, data: T, schoolId?: string, academicYear?: number): void {
  const demoActive = isDemoModeActive();
  if (demoActive && schoolId && schoolId !== DEMO_SCHOOL_ID) {
    return;
  }
  const sId = demoActive ? DEMO_SCHOOL_ID : (schoolId || storageService.getActiveSchoolId());
  const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
  const scopedKey = buildScopedSchoolKey(sId, baseKey, year);

  if (demoActive || sId === DEMO_SCHOOL_ID) {
    demoSchoolMemoryCache.set(scopedKey, data);
    const store = getDemoStore();
    if (baseKey === 'timetable_workspace' && data) {
      const ws = { ...(data as unknown as TimetableWorkspace), activeYear: year };
      if (!store.timetableWorkspaceByYear) store.timetableWorkspaceByYear = {};
      store.timetableWorkspaceByYear[year] = ws;
      if (year === getActiveAcademicYear()) {
        store.timetableWorkspace = ws;
      }
      return;
    }
    if (baseKey === 'classes' && Array.isArray(data)) {
      if (!store.classesByYear) store.classesByYear = { 2026: [...store.classes], 2027: [] };
      store.classesByYear[year] = [...(data as unknown as SchoolClass[])];
      if (year === getActiveAcademicYear()) store.classes = [...(data as unknown as SchoolClass[])];
      return;
    }
    if (baseKey === 'students' && Array.isArray(data)) {
      if (!store.studentsByYear) store.studentsByYear = { 2026: [...store.students], 2027: [] };
      store.studentsByYear[year] = [...(data as unknown as Student[])];
      if (year === getActiveAcademicYear()) store.students = [...(data as unknown as Student[])];
      return;
    }
    if (baseKey === 'attendance' && Array.isArray(data)) {
      if (!store.attendanceByYear) store.attendanceByYear = { 2026: [...store.attendance], 2027: [] };
      store.attendanceByYear[year] = [...(data as unknown as AttendanceRecord[])];
      if (year === getActiveAcademicYear()) store.attendance = [...(data as unknown as AttendanceRecord[])];
      return;
    }
    if (baseKey === 'calendar' && data) {
      if (!store.calendarByYear) store.calendarByYear = { 2026: store.calendar };
      store.calendarByYear[year] = data as unknown as SchoolCalendarConfig;
      if (year === getActiveAcademicYear()) store.calendar = data as unknown as SchoolCalendarConfig;
      return;
    }
    if (baseKey === 'alerts' && Array.isArray(data)) {
      const others = store.alerts.filter(a => !matchesAcademicYear(a.anoLetivo, year));
      store.alerts = [...others, ...(data as unknown as ParentAlert[]).map(a => ({ ...a, anoLetivo: year }))];
    } else if (baseKey === 'interventions' && Array.isArray(data)) {
      const others = store.interventions.filter(i => !matchesAcademicYear(i.anoLetivo, year));
      store.interventions = [...others, ...(data as unknown as InterventionCase[]).map(i => ({ ...i, anoLetivo: year }))];
    } else if (baseKey === 'gate_records' && Array.isArray(data)) {
      const others = store.gate.filter(g => !matchesAcademicYear(g.anoLetivo, year));
      store.gate = [...others, ...(data as unknown as GateRecord[]).map(g => ({ ...g, anoLetivo: year }))];
    } else if (baseKey === 'teacher_schedules' && Array.isArray(data)) {
      store.teacherSchedules = [...(data as unknown as TeacherScheduleSlot[])];
    }
    return;
  }

  memorySchoolCache.set(scopedKey, data);

  scheduleLocalStorageWrite(scopedKey, () => {
    if (year === DEFAULT_ACADEMIC_YEAR && sId === DEFAULT_SCHOOL_ID) {
      try {
        localStorage.removeItem(`school_${baseKey}`);
      } catch {}
    }
    tryWriteLocalStorageWithCompaction(scopedKey, baseKey, data);
  });
}

export const storageService = {
  // === LIMPEZA DE CACHES VOLÁTEIS DO MODO SIMULAÇÃO ===
  clearDemoCaches: (): void => {
    demoGlobalMemoryCache.clear();
    demoSchoolMemoryCache.clear();
  },

  /**
   * Remove automaticamente do cache local (localStorage + memória) qualquer estudante de 2027
   * clonado automaticamente ou vazado de 2026 (sem anoLetivo === 2027), preservando 100% de 2026.
   */
  purgeAutoClonedStudents2027FromLocalCache: (schoolId?: string): number => {
    let removedCount = 0;
    const SENTINEL_KEY = 'sigaescola_purged_2027_auto_cloned_students_v1';
    const isOneTimeFullCacheCleanNeeded = (() => {
      try {
        return typeof localStorage !== 'undefined' && !localStorage.getItem(SENTINEL_KEY);
      } catch {
        return false;
      }
    })();

    const isAutoClonedOrLeaked2027 = (student: Student | null | undefined): boolean => {
      if (!student || typeof student !== 'object') return true;
      // Regra estrita: qualquer registro sem anoLetivo === 2027 não pertence a 2027
      if (!matchesAcademicYear(student.anoLetivo, 2027)) return true;
      const sid = String(student.id || '');
      if (sid.startsWith('y2027_') || sid.startsWith('demo_') || sid.startsWith('sim_')) return true;
      return false;
    };

    try {
      // 1. Limpa chaves em memória para 2027
      for (const [memKey, val] of Array.from(memorySchoolCache.entries())) {
        if (!memKey.endsWith('_y2027_students')) continue;
        if (schoolId && memKey !== `sigaescola_${schoolId}_y2027_students`) continue;
        if (Array.isArray(val)) {
          if (isOneTimeFullCacheCleanNeeded) {
            removedCount += val.length;
            memorySchoolCache.set(memKey, []);
          } else {
            const filtered = val.filter(st => !isAutoClonedOrLeaked2027(st as Student));
            removedCount += val.length - filtered.length;
            memorySchoolCache.set(memKey, filtered);
          }
        }
      }

      // 2. Limpa chaves persistidas no localStorage (somente _y2027_students — nunca toca 2026)
      if (typeof localStorage !== 'undefined') {
        const keysToInspect: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (!k) continue;
          if (k.startsWith('sigaescola_') && k.endsWith('_y2027_students')) {
            if (!schoolId || k === `sigaescola_${schoolId}_y2027_students`) {
              keysToInspect.push(k);
            }
          }
        }
        for (const k of keysToInspect) {
          try {
            const raw = localStorage.getItem(k);
            if (!raw) continue;
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) {
              localStorage.removeItem(k);
              memorySchoolCache.delete(k);
              continue;
            }
            if (isOneTimeFullCacheCleanNeeded) {
              removedCount += parsed.length;
              localStorage.removeItem(k);
              memorySchoolCache.set(k, []);
            } else {
              const cleaned = parsed.filter((st: Student) => !isAutoClonedOrLeaked2027(st));
              if (cleaned.length !== parsed.length) {
                removedCount += parsed.length - cleaned.length;
                if (cleaned.length === 0) {
                  localStorage.removeItem(k);
                } else {
                  localStorage.setItem(k, JSON.stringify(cleaned));
                }
                memorySchoolCache.set(k, cleaned);
              }
            }
          } catch {
            localStorage.removeItem(k);
            memorySchoolCache.delete(k);
          }
        }
        if (isOneTimeFullCacheCleanNeeded && !schoolId) {
          localStorage.setItem(SENTINEL_KEY, new Date().toISOString());
        }
      }
    } catch {
      // noop
    }
    return removedCount;
  },

  /**
   * Zera explicitamente todos os estudantes de um ano letivo futuro (>= 2027) no cache local e na simulação.
   * Nunca opera sobre o ano letivo de 2026 (proteção rígida contra perda histórica).
   */
  clearStudentsForAcademicYear: (schoolId?: string, academicYear: number = 2027): number => {
    const year = normalizeAcademicYear(academicYear);
    if (year <= DEFAULT_ACADEMIC_YEAR) {
      return 0;
    }
    const demoActive = isDemoModeActive();
    const sId = demoActive ? DEMO_SCHOOL_ID : (schoolId || storageService.getActiveSchoolId());
    const scopedKey = buildScopedSchoolKey(sId, 'students', year);

    if (demoActive || sId === DEMO_SCHOOL_ID) {
      const store = getDemoStore();
      if (!store.studentsByYear) store.studentsByYear = { 2026: [...store.students], 2027: [] };
      const prevCount = (store.studentsByYear[year] || []).length;
      store.studentsByYear[year] = [];
      if (getActiveAcademicYear() === year) {
        store.students = [];
      }
      demoSchoolMemoryCache.set(scopedKey, []);
      return prevCount;
    }

    const prevList = storageService.getStudents(undefined, sId, year);
    pendingLocalStorageWrites.delete(scopedKey);
    memorySchoolCache.set(scopedKey, []);
    try {
      localStorage.removeItem(scopedKey);
    } catch {
      // noop
    }
    return prevList.length;
  },

  // === CICLO LETIVO ATIVO (2026 Vigente / 2027 Planejamento) ===
  getActiveAcademicYear: (): number => getActiveAcademicYear(),

  setActiveAcademicYear: (year: number): number => setActiveAcademicYear(year),

  // === GESTÃO MULTI-ESCOLAS (SaaS Multi-Tenant) ===
  getActiveSchoolId: (): string => {
    if (isDemoModeActive()) {
      return DEMO_SCHOOL_ID;
    }
    try {
      const stored = localStorage.getItem('sigaescola_active_school_id');
      return normalizeActiveSchoolId(stored, DEFAULT_SCHOOL_ID);
    } catch {
      return DEFAULT_SCHOOL_ID;
    }
  },

  setActiveSchoolId: (schoolId: string): void => {
    if (isDemoModeActive()) {
      setActiveSchoolIdForYearGuard(DEMO_SCHOOL_ID);
      return;
    }
    setActiveSchoolIdForYearGuard(schoolId);
    try {
      localStorage.setItem('sigaescola_active_school_id', schoolId);
    } catch {}
  },

  getSchools: (): School[] => {
    if (isDemoModeActive()) {
      const demoSchools = [...getDemoStore().schools];
      demoSchools.forEach(s => syncSchoolArchivedYears(s));
      return demoSchools;
    }
    let schools = getStored<School[]>('sigaescola_all_schools', []);
    // Remove escola fictícia de demonstração caso estivesse em cache antigo
    schools = filterOutLegacySchools(schools);
    if (schools.length === 0) {
      schools = DEFAULT_SCHOOLS;
      setStored('sigaescola_all_schools', schools);
    } else if (!schools.some(s => s.id === DEFAULT_SCHOOL_ID)) {
      schools = [DEFAULT_SCHOOLS[0], ...schools];
      setStored('sigaescola_all_schools', schools);
    }
    schools.forEach(s => syncSchoolArchivedYears(s));
    return schools;
  },

  setSchools: (schools: School[]): void => {
    if (isDemoModeActive()) {
      if (Array.isArray(schools) && schools.some(s => s && s.id === DEMO_SCHOOL_ID)) {
        getDemoStore().schools = [...schools];
        schools.forEach(s => syncSchoolArchivedYears(s));
      }
      return;
    }
    const clean = filterOutLegacySchools(schools);
    const finalList = clean.length > 0 ? clean : DEFAULT_SCHOOLS;
    finalList.forEach(s => syncSchoolArchivedYears(s));
    setStored('sigaescola_all_schools', finalList);
  },

  getActiveSchool: (schoolId?: string): School => {
    if (isDemoModeActive()) {
      const demo = getDemoStore().schools[0];
      syncSchoolArchivedYears(demo);
      return demo;
    }
    const targetId = schoolId || storageService.getActiveSchoolId();
    const schools = storageService.getSchools();
    const found = schools.find(s => s.id === targetId) || DEFAULT_SCHOOLS[0];
    syncSchoolArchivedYears(found);
    return found;
  },

  saveSchool: (school: School): School => {
    const schools = storageService.getSchools();
    const idx = schools.findIndex(s => s.id === school.id);
    if (idx >= 0) {
      schools[idx] = school;
    } else {
      schools.push(school);
    }
    syncSchoolArchivedYears(school);
    setStored('sigaescola_all_schools', schools);
    firestoreService.saveSchool(school).catch(err => console.warn('Erro ao salvar escola no Firestore:', err));
    return school;
  },

  deleteSchool: (schoolId: string): boolean => {
    let schools = storageService.getSchools().filter(s => s.id !== schoolId);
    if (schools.length === 0) schools = DEFAULT_SCHOOLS;
    setStored('sigaescola_all_schools', schools);
    firestoreService.deleteSchool(schoolId).catch(err => console.warn('Erro ao deletar escola no Firestore:', err));
    return true;
  },

  // === SETTERS PARA SINCRONIZAÇÃO COM A NUVEM (Com isolamento por escola e ano letivo) ===
  setUsers: (incomingUsers: UserAccount[]): void => {
    if (!Array.isArray(incomingUsers)) return;
    const existing = getStored<UserAccount[]>('school_users', []);
    const byId = new Map<string, UserAccount>();

    for (const u of existing) {
      if (u && u.id && !u.id.includes('cecilia') && !u.id.includes('usr-cec') && u.id !== 'usr-admin-arlindo' && u.id !== 'usr-master') {
        byId.set(u.id, { ...u, email: u.email ? normalizeEmail(u.email) : undefined });
      }
    }
    for (const u of incomingUsers) {
      if (u && u.id && !u.id.includes('cecilia') && !u.id.includes('usr-cec') && u.id !== 'usr-admin-arlindo' && u.id !== 'usr-master') {
        const prev = byId.get(u.id);
        const isMaster = u.role === 'super_admin' || u.isUniversal === true;
        const normEmail = normalizeEmail(u.email || prev?.email);
        byId.set(u.id, {
          ...prev,
          ...u,
          email: normEmail || undefined,
          username: normEmail || u.username || prev?.username || '',
          schoolId: isMaster
            ? undefined
            : (u.schoolId || prev?.schoolId || DEFAULT_SCHOOL_ID),
          isUniversal: isMaster ? true : undefined,
        });
      }
    }

    // Deduplica pares (pré-cadastro + vinculado por UID)
    const linkedFromIds = new Set<string>();
    for (const u of byId.values()) {
      if (u.linkedFromId) linkedFromIds.add(u.linkedFromId);
    }
    const deduped = Array.from(byId.values()).filter(u => !linkedFromIds.has(u.id));

    setStored('school_users', deduped);
  },
  setClasses: (classes: SchoolClass[], schoolId?: string, academicYear?: number): void => {
    setStoredSchool('classes', classes, schoolId, academicYear);
  },
  setStudents: (students: Student[], schoolId?: string, academicYear?: number): void => {
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const strictYearStudents = Array.isArray(students)
      ? students.filter(s => matchesAcademicYear(s?.anoLetivo, year))
      : [];
    setStoredSchool('students', strictYearStudents, schoolId, year);
  },
  setAttendanceRecords: (records: AttendanceRecord[], schoolId?: string, academicYear?: number): void => {
    setStoredSchool('attendance', deduplicateAttendanceRecords(records), schoolId, academicYear);
  },
  setAlerts: (alerts: ParentAlert[], schoolId?: string, academicYear?: number): void => {
    setStoredSchool('alerts', alerts, schoolId, academicYear);
  },
  setInterventions: (interventions: InterventionCase[], schoolId?: string, academicYear?: number): void => {
    setStoredSchool('interventions', interventions, schoolId, academicYear);
  },
  setGateRecords: (records: GateRecord[], schoolId?: string, academicYear?: number): void => {
    setStoredSchool('gate_records', records, schoolId, academicYear);
  },

  // === CALENDÁRIO ESCOLAR LETIVO (Isolado por Escola + Ano Letivo) ===
  hasConfiguredSchoolCalendar: (schoolId?: string, academicYear?: number): boolean => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const stored = getStoredSchool<SchoolCalendarConfig | null>('calendar', null, sId, year);
    return Boolean(stored && Array.isArray(stored.bimesters) && stored.bimesters.length > 0);
  },

  getSchoolCalendar: (schoolId?: string, academicYear?: number): SchoolCalendarConfig => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const fallback = createDefaultSchoolCalendar(year, sId);
    const stored = getStoredSchool<SchoolCalendarConfig | null>('calendar', null, sId, year);
    if (stored && Array.isArray(stored.bimesters)) {
      return { ...stored, schoolId: sId, year: stored.year || year };
    }
    return fallback;
  },

  setSchoolCalendar: (calendar: SchoolCalendarConfig, schoolId?: string, academicYear?: number): void => {
    const sId = schoolId || calendar.schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? calendar.year ?? getActiveAcademicYear());
    setStoredSchool('calendar', { ...calendar, schoolId: sId, year }, sId, year);
  },

  saveSchoolCalendar: (calendar: SchoolCalendarConfig, schoolId?: string, academicYear?: number): SchoolCalendarConfig => {
    const sId = schoolId || calendar.schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? calendar.year ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, year, 'Alterar calendário letivo')) {
      return storageService.getSchoolCalendar(sId, year);
    }
    const updated: SchoolCalendarConfig = {
      ...calendar,
      year,
      schoolId: sId,
      updatedAt: new Date().toISOString(),
    };
    setStoredSchool('calendar', updated, sId, year);

    const summary = getCalendarMetricsSummary(updated);
    const effectiveDays = Math.max(1, summary.elapsedSchoolDays);
    const students = storageService.getStudents(undefined, sId, year);
    const changedStudents: Student[] = [];
    const updatedStudents = students.map(st => {
      const absences = st.totalAbsences || 0;
      const newRate = Math.max(0, Math.min(100, Math.round(((effectiveDays - absences) / effectiveDays) * 100)));
      const next: Student = {
        ...st,
        anoLetivo: year,
        totalSchoolDays: effectiveDays,
        attendanceRate: st.attendanceRate !== undefined ? newRate : 100,
      };
      if (st.status !== 'transferido') {
        if (next.consecutiveAbsences >= 4 || next.attendanceRate < 75) {
          next.riskLevel = 'critico';
          next.status = 'evasao_iminente';
        } else if (next.consecutiveAbsences >= 2 || next.attendanceRate < 80) {
          next.riskLevel = 'alto';
          next.status = 'alerta';
        } else {
          next.riskLevel = 'baixo';
          next.status = 'regular';
        }
      }
      if (next.totalSchoolDays !== st.totalSchoolDays || next.attendanceRate !== st.attendanceRate) {
        changedStudents.push(next);
      }
      return next;
    });

    if (changedStudents.length > 0) {
      setStoredSchool('students', updatedStudents, sId, year);
      firestoreService.batchSaveStudents(changedStudents, sId, year).catch(err => console.warn('Erro ao recalcular estudantes pelo calendário no Firestore:', err));
    }

    firestoreService.saveSchoolCalendar(updated, sId, year).catch(err => console.warn('Erro ao salvar calendário no Firestore:', err));
    return updated;
  },

  // === GRADE HORÁRIA DOCENTE (Isolada por Escola + Ano Letivo) ===
  getTeacherSchedules: (schoolId?: string, academicYear?: number): TeacherScheduleSlot[] => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    return getStoredSchool<TeacherScheduleSlot[]>('teacher_schedules', [], sId, year);
  },

  setTeacherSchedules: (slots: TeacherScheduleSlot[], schoolId?: string, academicYear?: number): void => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    setStoredSchool('teacher_schedules', Array.isArray(slots) ? slots : [], sId, year);
  },

  saveTeacherSchedules: (slots: TeacherScheduleSlot[], schoolId?: string, academicYear?: number): TeacherScheduleSlot[] => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, year, 'Alterar grade docente')) {
      return storageService.getTeacherSchedules(sId, year);
    }
    const normalized = (slots || []).map(s => ({ ...s, schoolId: sId }));
    setStoredSchool('teacher_schedules', normalized, sId, year);
    firestoreService.saveTeacherSchedules(normalized, sId, year).catch(err => console.warn('Erro ao salvar grade docente no Firestore:', err));
    return normalized;
  },

  // === WORKSPACE DE GRADE CURRICULAR & GERADOR DE HORÁRIOS (Isolado por Escola + Ano Letivo) ===
  getTimetableWorkspace: (schoolId?: string, academicYear?: number): TimetableWorkspace => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const stored = getStoredSchool<TimetableWorkspace | null>('timetable_workspace', null, sId, year);
    if (stored && stored.criteriaByYear && Array.isArray(stored.periods)) {
      return { ...stored, schoolId: sId, activeYear: year };
    }
    const classes = storageService.getClasses(sId, year);
    const users = storageService.getUsers(sId, year);
    const existingSlots = storageService.getTeacherSchedules(sId, year);
    const created = createDefaultTimetableWorkspace(sId, classes, users, existingSlots);
    return {
      ...created,
      activeYear: year,
    };
  },

  setTimetableWorkspace: (workspace: TimetableWorkspace, schoolId?: string, academicYear?: number): void => {
    const sId = schoolId || workspace.schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? workspace.activeYear ?? getActiveAcademicYear());
    setStoredSchool('timetable_workspace', { ...workspace, schoolId: sId, activeYear: year }, sId, year);
    if (
      sId === storageService.getActiveSchoolId() &&
      year === getActiveAcademicYear() &&
      Array.isArray(workspace.periods) &&
      workspace.periods.length > 0
    ) {
      syncCentralSchoolPeriodsCache(
        workspace.periods.map(p => ({
          id: p.id,
          nome: p.label,
          inicio: p.start,
          fim: p.end,
          tipo: p.isBreak ? 'intervalo' : 'aula',
        }))
      );
    }
  },

  saveTimetableWorkspace: (
    workspace: TimetableWorkspace,
    syncToTeacherSchedules: boolean = true,
    schoolId?: string,
    academicYear?: number
  ): TimetableWorkspace => {
    const sId = schoolId || workspace.schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? workspace.activeYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, year, 'Alterar grade e horários')) {
      return storageService.getTimetableWorkspace(sId, year);
    }
    const updated: TimetableWorkspace = {
      ...workspace,
      activeYear: year,
      schoolId: sId,
      updatedAt: new Date().toISOString(),
    };
    setStoredSchool('timetable_workspace', updated, sId, year);
    if (
      sId === storageService.getActiveSchoolId() &&
      year === getActiveAcademicYear() &&
      Array.isArray(updated.periods) &&
      updated.periods.length > 0
    ) {
      syncCentralSchoolPeriodsCache(
        updated.periods.map(p => ({
          id: p.id,
          nome: p.label,
          inicio: p.start,
          fim: p.end,
          tipo: p.isBreak ? 'intervalo' : 'aula',
        }))
      );
    }
    firestoreService
      .saveTimetableWorkspace(updated, sId, year)
      .catch(err => console.warn('Erro ao salvar workspace de horários no Firestore:', err));

    if (syncToTeacherSchedules) {
      const syncedSlots = convertTimetableCellsToTeacherSchedules(updated);
      storageService.saveTeacherSchedules(syncedSlots, sId, year);
    }
    return updated;
  },

  // === USUÁRIOS & ACESSOS (Login Exclusivo por E-mail Google + Suporte a Quadro por Ano Letivo) ===
  getUsers: (schoolId?: string, academicYear?: number): UserAccount[] => {
    const storedUsers = getStored<UserAccount[]>('school_users', []);
    const byId = new Map<string, UserAccount>();

    for (const u of storedUsers) {
      if (!u || !u.id || u.id.includes('cecilia') || u.id.includes('usr-cec') || u.id === 'usr-admin-arlindo' || u.id === 'usr-master') continue;
      if (['usr-gestao', 'usr-aoe', 'usr-professor'].includes(u.id)) continue;

      const isMaster = u.role === 'super_admin' || u.isUniversal === true;
      const normEmail = normalizeEmail(u.email);
      byId.set(u.id, {
        ...u,
        email: normEmail || undefined,
        isUniversal: isMaster ? true : undefined,
        schoolId: isMaster ? undefined : (u.schoolId || DEFAULT_SCHOOL_ID),
      });
    }

    const linkedFromIds = new Set<string>();
    for (const u of byId.values()) {
      if (u.linkedFromId) linkedFromIds.add(u.linkedFromId);
    }

    let allUsers = Array.from(byId.values())
      .filter(u => !linkedFromIds.has(u.id))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

    if (schoolId) {
      allUsers = allUsers.filter(u =>
        !u.isUniversal &&
        u.role !== 'super_admin' &&
        (u.schoolId || DEFAULT_SCHOOL_ID) === schoolId
      );
    }
    if (academicYear !== undefined) {
      const targetYear = normalizeAcademicYear(academicYear);
      allUsers = allUsers.filter(u =>
        u.isUniversal ||
        u.role === 'super_admin' ||
        matchesAcademicYear(u.anoLetivo, targetYear)
      );
    }
    return allUsers;
  },

  getUserById: (id: string): UserAccount | undefined => {
    const users = storageService.getUsers();
    return users.find(u => u.id === id);
  },

  createUser: (data: {
    name: string;
    email: string;
    username?: string;
    role: UserRole;
    notes?: string;
    schoolId?: string;
    isUniversal?: boolean;
    active?: boolean;
    ativo?: boolean;
    anoLetivo?: number;
    isAeeSpecialist?: boolean;
    area?: UserAccount['area'];
    disciplines?: string[];
    weeklyLimit?: number;
    renovadoDeUserId?: string;
    renovadoEm?: string;
  }): UserAccount => {
    const cleanName = data.name.trim();
    const cleanEmail = normalizeEmail(data.email).trim().toLowerCase();
    const cleanUsername = data.username?.trim() || cleanEmail || cleanName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '.');
    const isUniv = data.isUniversal || data.role === 'super_admin';
    const targetSchoolId = isUniv ? undefined : (data.schoolId || storageService.getActiveSchoolId());
    const isActive = data.active !== false && data.ativo !== false;

    const newUser: UserAccount = {
      id: buildDeterministicUserId(cleanEmail || cleanUsername, data.anoLetivo),
      name: cleanName,
      username: cleanUsername,
      email: cleanEmail,
      role: data.role,
      roleLabel: getRoleLabel(data.role),
      createdAt: new Date().toISOString(),
      active: isActive,
      ativo: isActive,
      notes: data.notes?.trim() || '',
      schoolId: targetSchoolId,
      isUniversal: isUniv || undefined,
      ...(data.anoLetivo !== undefined ? { anoLetivo: normalizeAcademicYear(data.anoLetivo) } : {}),
      ...(data.isAeeSpecialist ? { isAeeSpecialist: true } : {}),
      ...(data.area ? { area: data.area } : {}),
      ...(Array.isArray(data.disciplines) && data.disciplines.length > 0 ? { disciplines: data.disciplines } : {}),
      ...(typeof data.weeklyLimit === 'number' && data.weeklyLimit > 0 ? { weeklyLimit: data.weeklyLimit } : {}),
      ...(data.renovadoDeUserId ? { renovadoDeUserId: data.renovadoDeUserId } : {}),
      ...(data.renovadoEm ? { renovadoEm: data.renovadoEm } : {}),
    };

    const users = storageService.getUsers();
    users.push(newUser);
    setStored('school_users', users);

    firestoreService.saveUser(newUser, targetSchoolId).catch(err => console.warn('Erro ao salvar usuário no Firestore:', err));

    return newUser;
  },

  updateUser: (id: string, updates: Partial<UserAccount>): UserAccount | null => {
    const users = storageService.getUsers();
    const idx = users.findIndex(u => u.id === id);
    if (idx === -1) return null;

    const nextRole = updates.role || users[idx].role;
    const isMaster = nextRole === 'super_admin' || updates.isUniversal === true;
    const rawNextEmail = updates.email !== undefined ? updates.email : users[idx].email;
    const nextEmail = rawNextEmail ? normalizeEmail(rawNextEmail).trim().toLowerCase() : '';
    const nextActive =
      updates.active !== undefined
        ? updates.active
        : updates.ativo !== undefined
        ? updates.ativo
        : users[idx].active !== false && users[idx].ativo !== false;

    users[idx] = {
      ...users[idx],
      ...updates,
      email: nextEmail || undefined,
      username: nextEmail || updates.username || users[idx].username,
      role: nextRole,
      roleLabel: updates.role ? getRoleLabel(updates.role) : users[idx].roleLabel,
      active: nextActive,
      ativo: nextActive,
      schoolId: isMaster ? undefined : (updates.schoolId !== undefined ? updates.schoolId : users[idx].schoolId),
      isUniversal: isMaster ? true : undefined,
    };
    setStored('school_users', users);

    firestoreService.saveUser(users[idx]).catch(err => console.warn('Erro ao atualizar usuário no Firestore:', err));

    return users[idx];
  },

  deleteUser: (userId: string): boolean => {
    const all = storageService.getUsers();
    const target = all.find(u => u.id === userId);
    const remaining = all.filter(u => u.id !== userId);
    setStored('school_users', remaining);

    firestoreService.deleteUser(userId, target?.linkedFromId).catch(err => console.warn('Erro ao deletar usuário do Firestore:', err));

    return true;
  },

  recordUserLogin: (userId: string): void => {
    try {
      const now = new Date().toISOString();
      const users = storageService.getUsers();
      const idx = users.findIndex(u => u.id === userId);
      if (idx !== -1) {
        users[idx].lastLogin = now;
        setStored('school_users', users);
        firestoreService.saveUser(users[idx]).catch(err => console.warn('Erro ao atualizar lastLogin no Firestore:', err));
      }
    } catch (e) {
      console.warn('Erro ao registrar lastLogin:', e);
    }
  },

  // === TURMAS (Isoladas por Escola + Ano Letivo) ===
  getClasses: (schoolId?: string, academicYear?: number): SchoolClass[] => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const fallback = year !== DEFAULT_ACADEMIC_YEAR
      ? []
      : (isLegacyRemovedSchoolId(sId) ? SECOND_SCHOOL_CLASSES : DEFAULT_CLASSES);
    const list = getStoredSchool<SchoolClass[]>('classes', fallback, sId, year);
    return Array.isArray(list) ? list.filter(c => matchesAcademicYear(c?.anoLetivo, year)) : [];
  },

  createClass: (cls: SchoolClass, schoolId?: string, academicYear?: number): SchoolClass => {
    const sId = schoolId || cls.schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(cls.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, year, 'Cadastrar turma')) {
      return cls;
    }
    const clsWithSchool: SchoolClass = { ...cls, schoolId: sId, anoLetivo: year };
    const classes = storageService.getClasses(sId, year);
    const existingIdx = classes.findIndex(c => c.id === cls.id);
    if (existingIdx >= 0) {
      classes[existingIdx] = clsWithSchool;
    } else {
      classes.push(clsWithSchool);
    }
    setStoredSchool('classes', classes, sId, year);

    firestoreService.saveClass(clsWithSchool, sId, year).catch(err => console.warn('Erro ao salvar turma no Firestore:', err));

    return clsWithSchool;
  },

  updateClass: (clsId: string, updates: Partial<SchoolClass>, schoolId?: string, academicYear?: number): SchoolClass | null => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(updates.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, year, 'Editar turma')) {
      return null;
    }
    const classes = storageService.getClasses(sId, year);
    const idx = classes.findIndex(c => c.id === clsId);
    if (idx === -1) return null;
    classes[idx] = { ...classes[idx], ...updates, schoolId: sId, anoLetivo: year };
    setStoredSchool('classes', classes, sId, year);

    firestoreService.saveClass(classes[idx], sId, year).catch(err => console.warn('Erro ao atualizar turma no Firestore:', err));

    return classes[idx];
  },

  deleteClass: (clsId: string, schoolId?: string, academicYear?: number): void => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, year, 'Excluir turma')) {
      return;
    }
    const classes = storageService.getClasses(sId, year).filter(c => c.id !== clsId);
    setStoredSchool('classes', classes, sId, year);

    const classStudents = storageService.getStudents(undefined, sId, year).filter(s => s.classId === clsId && s.status !== 'transferido');
    if (classStudents.length > 0) {
      const idsToRemove = new Set(classStudents.map(s => s.id));
      const remainingStudents = storageService.getStudents(undefined, sId, year).filter(s => !idsToRemove.has(s.id));
      setStoredSchool('students', remainingStudents, sId, year);

      for (const st of classStudents) {
        firestoreService.deleteStudent(st.id).catch(() => {});
      }
    }

    firestoreService.deleteClass(clsId).catch(err => console.warn('Erro ao deletar turma no Firestore:', err));
  },

  // === ESTUDANTES (Isolados por Escola + Ano Letivo) ===
  getStudents: (classId?: string, schoolId?: string, academicYear?: number): Student[] => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const fallback = year !== DEFAULT_ACADEMIC_YEAR
      ? []
      : (isLegacyRemovedSchoolId(sId) ? SECOND_SCHOOL_STUDENTS : DEFAULT_STUDENTS);
    const rawStudents = getStoredSchool<Student[]>('students', fallback, sId, year);
    const students = Array.isArray(rawStudents)
      ? rawStudents.filter(s => matchesAcademicYear(s?.anoLetivo, year))
      : [];
    if (classId) {
      return students.filter(s => s.classId === classId);
    }
    return students;
  },

  getStudentById: (id: string, schoolId?: string): Student | undefined => {
    const students = storageService.getStudents(undefined, schoolId);
    return students.find(s => s.id === id);
  },

  getStudentDetails: (studentId: string, schoolId?: string): any => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const student = storageService.getStudentById(studentId, sId);
    if (!student) return null;
    const history = storageService.getAttendanceRecords(undefined, undefined, sId)
      .filter(r => r.studentId === studentId)
      .sort((a, b) => b.date.localeCompare(a.date));
    const alerts = storageService.getAlerts(sId)
      .filter(a => a.studentId === studentId)
      .sort((a, b) => b.sentAt.localeCompare(a.sentAt));
    const intervention = storageService.getInterventions(sId).find(i => i.studentId === studentId);

    return {
      student,
      attendanceHistory: history,
      alerts,
      intervention
    };
  },

  createStudent: (data: Partial<Student>, schoolId?: string, academicYear?: number): Student => {
    const sId = schoolId || data.schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(data.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    const students = storageService.getStudents(undefined, sId, year);
    const id = data.id || `std-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`;
    const newStudent: Student = {
      id,
      name: data.name || '',
      ra: data.ra || '',
      classId: data.classId || '',
      className: data.className || '',
      tutor: data.tutor || '',
      guardianName: data.guardianName || '',
      guardianPhone: data.guardianPhone || '',
      guardianRelationship: data.guardianRelationship || 'Responsável',
      address: data.address || '',
      neighborhood: data.neighborhood || '',
      status: data.status || 'regular',
      riskLevel: data.riskLevel || 'baixo',
      totalSchoolDays: data.totalSchoolDays ?? Math.max(1, getCalendarMetricsSummary(storageService.getSchoolCalendar(sId, year)).elapsedSchoolDays),
      totalAbsences: data.totalAbsences ?? 0,
      consecutiveAbsences: data.consecutiveAbsences ?? 0,
      attendanceRate: data.attendanceRate ?? 100,
      vulnerabilityFactors: data.vulnerabilityFactors || [],
      duaEnabled: data.duaEnabled,
      duaNeeds: data.duaNeeds || '',
      duaTags: data.duaTags || [],
      lastAttendanceDate: data.lastAttendanceDate || getLocalTodayIso(),
      notes: data.notes || '',
      schoolId: sId,
      anoLetivo: year,
    };
    if (!assertAcademicYearWritable(sId, year, 'Cadastrar estudante')) {
      return newStudent;
    }
    students.push(newStudent);
    setStoredSchool('students', students, sId, year);

    firestoreService.saveStudent(newStudent, sId, year).catch(err => console.warn('Erro ao salvar estudante no Firestore:', err));

    return newStudent;
  },

  updateStudent: (studentId: string, updates: Partial<Student>, schoolId?: string, academicYear?: number): Student | null => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(updates.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, year, 'Editar estudante')) {
      return null;
    }
    const students = storageService.getStudents(undefined, sId, year);
    const idx = students.findIndex(s => s.id === studentId);
    if (idx === -1) return null;
    const prevPhone = (students[idx].guardianPhone || '').trim();
    const nextPhone =
      updates.guardianPhone !== undefined ? String(updates.guardianPhone || '').trim() : prevPhone;
    const shouldClearOutdated =
      updates.phoneOutdated === undefined &&
      updates.guardianPhone !== undefined &&
      nextPhone.length >= 8 &&
      nextPhone !== prevPhone;

    students[idx] = {
      ...students[idx],
      ...updates,
      ...(shouldClearOutdated
        ? { phoneOutdated: false, phoneOutdatedAt: undefined, phoneOutdatedNote: undefined }
        : {}),
      schoolId: sId,
      anoLetivo: year,
    };
    setStoredSchool('students', students, sId, year);

    firestoreService.saveStudent(students[idx], sId, year).catch(err => console.warn('Erro ao atualizar estudante no Firestore:', err));

    return students[idx];
  },

  deleteStudent: (studentId: string, schoolId?: string): void => {
    const sId = schoolId || storageService.getActiveSchoolId();
    if (!assertAcademicYearWritable(sId, getActiveAcademicYear(), 'Excluir estudante')) {
      return;
    }
    const students = storageService.getStudents(undefined, sId).filter(s => s.id !== studentId);
    setStoredSchool('students', students, sId);

    // Histórico de alertas, chamadas, ocorrências e casos de busca ativa permanece preservado para consultas futuras da escola (ex: transferências)

    // Sincroniza remoção do cadastro ativo em nuvem no Firestore
    firestoreService.deleteStudent(studentId).catch(err => console.warn('Erro ao deletar estudante no Firestore:', err));
  },

  transferStudent: (
    studentId: string,
    details?: { transferredAt?: string; transferDestination?: string; transferReason?: string },
    schoolId?: string
  ): Student | null => {
    const sId = schoolId || storageService.getActiveSchoolId();
    if (!assertAcademicYearWritable(sId, getActiveAcademicYear(), 'Transferir estudante')) {
      return null;
    }
    const students = storageService.getStudents(undefined, sId);
    const idx = students.findIndex(s => s.id === studentId);
    if (idx === -1) return null;

    const current = students[idx];
    const today = getLocalTodayIso();
    const updated: Student = {
      ...current,
      status: 'transferido',
      previousClassId: current.previousClassId || current.classId,
      previousClassName: current.previousClassName || current.className,
      transferredAt: details?.transferredAt || today,
      transferDestination: details?.transferDestination?.trim() || '',
      transferReason: details?.transferReason?.trim() || '',
      schoolId: sId,
    };

    students[idx] = updated;
    setStoredSchool('students', students, sId);

    firestoreService.saveStudent(updated, sId).catch(err => console.warn('Erro ao registrar transferência no Firestore:', err));
    return updated;
  },

  reactivateStudent: (
    studentId: string,
    targetClassId?: string,
    schoolId?: string
  ): Student | null => {
    const sId = schoolId || storageService.getActiveSchoolId();
    if (!assertAcademicYearWritable(sId, getActiveAcademicYear(), 'Reativar estudante')) {
      return null;
    }
    const students = storageService.getStudents(undefined, sId);
    const idx = students.findIndex(s => s.id === studentId);
    if (idx === -1) return null;

    const current = students[idx];
    const classes = storageService.getClasses(sId);
    const desiredClassId = targetClassId || current.previousClassId || current.classId;
    const matchedClass = classes.find(c => c.id === desiredClassId) || classes[0];

    const newStatus =
      current.consecutiveAbsences >= 4 || current.attendanceRate < 75
        ? 'evasao_iminente'
        : current.consecutiveAbsences >= 2 || current.attendanceRate < 80
        ? 'alerta'
        : 'reintegrado';

    const updated: Student = {
      ...current,
      status: newStatus,
      classId: matchedClass ? matchedClass.id : desiredClassId,
      className: matchedClass ? matchedClass.name : (current.previousClassName || current.className),
      transferredAt: undefined,
      transferDestination: undefined,
      transferReason: undefined,
      schoolId: sId,
    };

    students[idx] = updated;
    setStoredSchool('students', students, sId);

    firestoreService.saveStudent(updated, sId).catch(err => console.warn('Erro ao reativar estudante no Firestore:', err));
    return updated;
  },

  batchCreateStudents: (newStudents: Partial<Student>[], schoolId?: string, academicYear?: number): number => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, year, 'Importar estudantes em lote')) {
      return 0;
    }
    const existing = storageService.getStudents(undefined, sId, year);
    const createdList: Student[] = [];
    let count = 0;
    for (const data of newStudents) {
      const id = data.id || `std-${Date.now()}-${count}-${Math.random().toString(36).substring(2, 5)}`;
      const s: Student = {
        id,
        name: data.name || '',
        ra: data.ra || '',
        classId: data.classId || '',
        className: data.className || '',
        tutor: data.tutor || '',
        guardianName: data.guardianName || '',
        guardianPhone: data.guardianPhone || '',
        guardianRelationship: data.guardianRelationship || 'Responsável',
        address: data.address || '',
        neighborhood: data.neighborhood || '',
        status: data.status || 'regular',
        riskLevel: data.riskLevel || 'baixo',
        totalSchoolDays: data.totalSchoolDays ?? Math.max(1, getCalendarMetricsSummary(storageService.getSchoolCalendar(sId, year)).elapsedSchoolDays),
        totalAbsences: data.totalAbsences ?? 0,
        consecutiveAbsences: data.consecutiveAbsences ?? 0,
        attendanceRate: data.attendanceRate ?? 100,
        vulnerabilityFactors: data.vulnerabilityFactors || [],
        duaEnabled: data.duaEnabled,
        duaNeeds: data.duaNeeds || '',
        duaTags: data.duaTags || [],
        lastAttendanceDate: data.lastAttendanceDate || getLocalTodayIso(),
        notes: data.notes || '',
        schoolId: sId,
        anoLetivo: year,
      };
      existing.push(s);
      createdList.push(s);
      count++;
    }
    setStoredSchool('students', existing, sId, year);

    firestoreService.batchSaveStudents(createdList, sId, year).catch(err => console.warn('Erro ao salvar lote de estudantes no Firestore:', err));

    return count;
  },

  /**
   * Aplica em lote o Diff da Lista Piloto SED (novas matrículas, remanejamentos preservando histórico
   * e confirmação de transferências/inativos) isolado por escola e ano letivo selecionado.
   */
  applySedPilotDiff: (
    params: {
      toCreate: Partial<Student>[];
      toReassign: {
        studentId: string;
        newClassId: string;
        newClassName: string;
        updatedName?: string;
        updatedPhone?: string;
        updatedGuardian?: string;
        updatedTutor?: string;
        reactivateIfTransferred?: boolean;
      }[];
      toTransfer: {
        studentId: string;
        transferReason?: string;
      }[];
      toUpdateExisting?: {
        studentId: string;
        updatedPhone?: string;
        updatedGuardian?: string;
        updatedTutor?: string;
      }[];
    },
    schoolId?: string,
    academicYear?: number
  ): {
    createdCount: number;
    reassignedCount: number;
    transferredCount: number;
    updatedCount: number;
  } => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, year, 'Atualizar Lista Piloto SED')) {
      return { createdCount: 0, reassignedCount: 0, transferredCount: 0, updatedCount: 0 };
    }
    const students = [...storageService.getStudents(undefined, sId, year)];
    const changedStudentsMap = new Map<string, Student>();
    const today = getLocalTodayIso();
    const defaultDays = Math.max(
      1,
      getCalendarMetricsSummary(storageService.getSchoolCalendar(sId, year)).elapsedSchoolDays
    );

    let createdCount = 0;
    let reassignedCount = 0;
    let transferredCount = 0;
    let updatedCount = 0;

    // 1. Novos alunos matriculados
    params.toCreate.forEach((data, idx) => {
      const id = data.id || `std-sed-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 5)}`;
      const created: Student = {
        id,
        name: (data.name || '').trim(),
        ra: (data.ra || '').trim(),
        classId: data.classId || '',
        className: data.className || '',
        tutor: data.tutor || '',
        guardianName: data.guardianName || 'Responsável',
        guardianPhone: data.guardianPhone || '',
        guardianRelationship: data.guardianRelationship || 'Responsável',
        address: data.address || 'Conforme matrícula SED',
        neighborhood: data.neighborhood || '',
        status: 'regular',
        riskLevel: 'baixo',
        totalSchoolDays: defaultDays,
        totalAbsences: 0,
        consecutiveAbsences: 0,
        attendanceRate: 100,
        vulnerabilityFactors: data.vulnerabilityFactors || [],
        duaEnabled: data.duaEnabled,
        duaNeeds: data.duaNeeds || '',
        duaTags: data.duaTags || [],
        lastAttendanceDate: today,
        notes: data.notes || `Importado via Lista Piloto SED (${year}).`,
        schoolId: sId,
        anoLetivo: year,
      };
      students.push(created);
      changedStudentsMap.set(created.id, created);
      createdCount++;
    });

    // 2. Alunos remanejados de turma (mesmo ID/RA -> preserva 100% do histórico pedagógico e disciplinar)
    params.toReassign.forEach(item => {
      const idx = students.findIndex(s => s.id === item.studentId);
      if (idx === -1) return;
      const cur = students[idx];
      const nextStatus =
        cur.status === 'transferido' && item.reactivateIfTransferred !== false
          ? 'reintegrado'
          : cur.status;
      const updated: Student = {
        ...cur,
        previousClassId: cur.classId || cur.previousClassId,
        previousClassName: cur.className || cur.previousClassName,
        classId: item.newClassId,
        className: item.newClassName,
        name: item.updatedName?.trim() || cur.name,
        guardianPhone: item.updatedPhone?.trim() || cur.guardianPhone,
        guardianName: item.updatedGuardian?.trim() || cur.guardianName,
        tutor: item.updatedTutor?.trim() || cur.tutor,
        status: nextStatus,
        ...(nextStatus !== 'transferido'
          ? { transferredAt: undefined, transferDestination: undefined, transferReason: undefined }
          : {}),
        schoolId: sId,
        anoLetivo: year,
      };
      students[idx] = updated;
      changedStudentsMap.set(updated.id, updated);
      reassignedCount++;
    });

    // 3. Alunos confirmados como transferidos / inativos (preservando todo o histórico escolar)
    params.toTransfer.forEach(item => {
      const idx = students.findIndex(s => s.id === item.studentId);
      if (idx === -1) return;
      const cur = students[idx];
      if (cur.status === 'transferido') return;
      const updated: Student = {
        ...cur,
        status: 'transferido',
        previousClassId: cur.previousClassId || cur.classId,
        previousClassName: cur.previousClassName || cur.className,
        transferredAt: today,
        transferReason:
          item.transferReason?.trim() ||
          `Não listado na atualização da Lista Piloto SED (${today.split('-').reverse().join('/')}).`,
        schoolId: sId,
        anoLetivo: year,
      };
      students[idx] = updated;
      changedStudentsMap.set(updated.id, updated);
      transferredCount++;
    });

    // 4. Atualizações opcionais de contato/tutor em alunos mantidos na mesma turma
    (params.toUpdateExisting || []).forEach(item => {
      const idx = students.findIndex(s => s.id === item.studentId);
      if (idx === -1) return;
      const cur = students[idx];
      const nextPhone = item.updatedPhone?.trim();
      const nextGuardian = item.updatedGuardian?.trim();
      const nextTutor = item.updatedTutor?.trim();
      const hasChange =
        (nextPhone && nextPhone !== cur.guardianPhone) ||
        (nextGuardian && nextGuardian !== cur.guardianName) ||
        (nextTutor && nextTutor !== cur.tutor);
      if (!hasChange) return;
      const updated: Student = {
        ...cur,
        guardianPhone: nextPhone || cur.guardianPhone,
        guardianName: nextGuardian || cur.guardianName,
        tutor: nextTutor || cur.tutor,
        schoolId: sId,
        anoLetivo: year,
      };
      students[idx] = updated;
      changedStudentsMap.set(updated.id, updated);
      updatedCount++;
    });

    setStoredSchool('students', students, sId, year);
    const modifiedList = Array.from(changedStudentsMap.values());
    if (modifiedList.length > 0) {
      firestoreService
        .batchSaveStudents(modifiedList, sId, year)
        .catch(err => console.warn('Erro ao sincronizar Diff da Lista Piloto SED no Firestore:', err));
      window.dispatchEvent(new CustomEvent('sigaescola-data-synced', { detail: { scope: 'students' } }));
    }

    return { createdCount, reassignedCount, transferredCount, updatedCount };
  },

  // === FREQUÊNCIA ===
  recordAttendance: async (
    items: {
      studentId: string;
      status: AttendanceStatus;
      notes?: string;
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
      studentName?: string;
      className?: string;
    }[],
    classId: string,
    recordedBy: string,
    date?: string
  ): Promise<any> => {
    const sId = storageService.getActiveSchoolId();
    const activeYear = getActiveAcademicYear();
    if (!assertAcademicYearWritable(sId, activeYear, 'Lançar frequência')) {
      return { success: false, cloudSynced: false, count: 0, newRecords: [], blockedByArchive: true };
    }
    const records = storageService.getAttendanceRecords(undefined, undefined, sId);
    const recordDate = normalizeDateStr(date) || date || getLocalTodayIso();
    const allStudents = storageService.getStudents(undefined, sId);
    const allClasses = storageService.getClasses(sId);
    const targetClass = allClasses.find(c => c.id === classId || c.name === classId);
    const nowIso = new Date().toISOString();

    let newRecords: AttendanceRecord[] = [];

    if (items.length === 0 && classId) {
      // Marcador de turma lançada caso a turma não tenha estudantes ainda
      newRecords = [{
        id: sanitizeDocId(`att-cls-${sId}-${classId}-${recordDate}`),
        studentId: `cls-marker-${classId}`,
        studentName: `Turma ${targetClass?.name || classId} (Chamada Concluída)`,
        classId,
        className: targetClass?.name || classId,
        date: recordDate,
        status: 'presente',
        durationDays: 1,
        isCountedAsAbsence: false,
        recordedBy,
        recordedAt: nowIso,
        justification: 'Frequência da turma registrada',
        schoolId: sId,
        anoLetivo: activeYear,
      }];
    } else {
      items.forEach(item => {
        const student = allStudents.find(s => s.id === item.studentId);
        const duration = item.medicalDays || (item.durationDays && item.durationDays > 1 ? item.durationDays : 1);
        const resolvedClassId = classId || student?.classId || targetClass?.id || 'turma';
        const resolvedClassName = item.className || student?.className || targetClass?.name || '';

        if (item.status === 'atestado_medico') {
          const atestadoSeq = generateAtestadoRecordsSequence({
            studentId: item.studentId,
            studentName: item.studentName || student?.name || 'Estudante',
            classId: resolvedClassId,
            className: resolvedClassName,
            startDate: item.medicalStartDate || recordDate,
            recordDate: recordDate,
            totalDays: duration,
            justification: item.justification,
            medicalCertificateNote: item.medicalCertificate,
            recordedBy,
          }).map(rec => ({ ...rec, schoolId: sId, anoLetivo: activeYear, recordedAt: nowIso }));
          newRecords.push(...atestadoSeq);
        } else if (item.status === 'falta_justificada' && duration > 1) {
          const justifiedSeq = generateJustifiedAbsenceSequence({
            studentId: item.studentId,
            studentName: item.studentName || student?.name || 'Estudante',
            classId: resolvedClassId,
            className: resolvedClassName,
            startDate: item.justificationStartDate || recordDate,
            recordDate: recordDate,
            totalDays: duration,
            justification: item.justification,
            recordedBy,
          }).map(rec => ({ ...rec, schoolId: sId, anoLetivo: activeYear, recordedAt: nowIso }));
          newRecords.push(...justifiedSeq);
        } else {
          const isCountedAsAbsence = item.status === 'falta_injustificada' || item.status === 'falta_justificada';
          newRecords.push({
            id: sanitizeDocId(`att-${sId}-${item.studentId}-${recordDate}`),
            studentId: item.studentId,
            studentName: item.studentName || student?.name || 'Estudante',
            classId: resolvedClassId,
            className: resolvedClassName,
            date: recordDate,
            status: item.status,
            durationDays: duration,
            justificationDays: item.status === 'falta_justificada' ? duration : undefined,
            justificationDayCurrent: item.status === 'falta_justificada' ? 1 : undefined,
            justificationDaysRemaining: item.status === 'falta_justificada' ? 0 : undefined,
            justification: item.justification || item.notes || '',
            medicalCertificate: item.medicalCertificate,
            medicalDays: item.medicalDays,
            isCountedAsAbsence,
            recordedBy,
            recordedAt: nowIso,
            schoolId: sId,
            anoLetivo: activeYear,
          });
        }
      });
    }

    // Replace existing records for same student & dates of newRecords
    const datesAndStudents = new Set(newRecords.map(nr => `${nr.studentId}__${normalizeDateStr(nr.date) || nr.date}`));
    const filteredRecords = records.filter(r => {
      const key = `${r.studentId}__${normalizeDateStr(r.date) || r.date}`;
      if (datesAndStudents.has(key)) return false;
      if (isSameDay(r.date, recordDate) && (r.classId === classId && r.studentId.startsWith('cls-marker-'))) return false;
      return true;
    });
    filteredRecords.push(...newRecords);
    setStoredSchool('attendance', deduplicateAttendanceRecords(filteredRecords), sId);

    // Update students absence counts based on real filteredRecords
    const updatedStudents: Student[] = [];
    allStudents.forEach(st => {
      const item = items.find(i => i.studentId === st.id);
      if (item) {
        // Obter todo o histórico real do estudante em filteredRecords
        const studentHistory = filteredRecords
          .filter(r => r.studentId === st.id)
          .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

        // Contabiliza total de ausências reais
        const absenceRecords = studentHistory.filter(
          r => r.status === 'falta_injustificada' || r.status === 'falta_justificada' || r.status === 'atestado_medico'
        );
        st.totalAbsences = absenceRecords.reduce((acc, r) => acc + (r.durationDays || 1), 0);

        // Contabiliza faltas consecutivas a partir da data mais recente
        let cons = 0;
        for (const r of studentHistory) {
          if (r.status === 'falta_injustificada' || r.status === 'falta_justificada' || r.status === 'atestado_medico') {
            cons += (r.durationDays || 1);
          } else if (r.status === 'presente' || (r.status as any) === 'atraso') {
            break;
          }
        }
        st.consecutiveAbsences = cons;

        // Atualiza última data de presença
        const lastPres = studentHistory.find(r => r.status === 'presente' || (r.status as any) === 'atraso');
        if (lastPres) {
          st.lastAttendanceDate = lastPres.date;
        }

        const activeCalendar = storageService.getSchoolCalendar(sId);
        const { attendanceRate, effectiveSchoolDays } = calculateCalendarAttendanceRate(
          st.totalAbsences,
          activeCalendar,
          st.totalSchoolDays
        );
        st.totalSchoolDays = effectiveSchoolDays;
        st.attendanceRate = attendanceRate;
        if (st.status !== 'transferido' && st.status !== 'concluinte') {
          if (st.consecutiveAbsences >= 4 || st.attendanceRate < 75) {
            st.riskLevel = 'critico';
            st.status = 'evasao_iminente';
          } else if (st.consecutiveAbsences >= 2 || st.attendanceRate < 80) {
            st.riskLevel = 'alto';
            st.status = 'alerta';
          } else {
            st.riskLevel = 'baixo';
            st.status = 'regular';
          }
        }
        updatedStudents.push(st);
      }
    });
    if (updatedStudents.length > 0) {
      setStoredSchool('students', allStudents, sId, activeYear);
    }

    // Sincroniza em nuvem no Firestore de forma garantida e aguardada (formato consolidado 1 doc/turma/dia em 2027+)
    let cloudSynced = false;
    let cloudError: string | undefined;
    try {
      await firestoreService.batchSaveAttendance(newRecords, sId, activeYear);
      cloudSynced = true;
      if (updatedStudents.length > 0) {
        await firestoreService.batchSaveStudents(updatedStudents, sId, activeYear);
      }
    } catch (err: any) {
      cloudSynced = false;
      cloudError = err?.message || 'Erro ao enviar frequência para o Firebase.';
      console.error('Erro ao sincronizar chamadas no Firestore:', err);
    }

    return { success: true, cloudSynced, cloudError, count: newRecords.length, newRecords };
  },

  syncLateArrivalToAttendance: async (
    student: Student,
    dateStr: string,
    time: string,
    reason: string,
    recordedBy: string,
    schoolId?: string
  ): Promise<{ updatedAttendance: boolean; removedAlertsCount: number; cloudSynced: boolean }> => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const activeYear = getActiveAcademicYear();
    const cleanDate = normalizeDateStr(dateStr) || dateStr || getLocalTodayIso();
    const allRecords = storageService.getAttendanceRecords(undefined, undefined, sId);
    const nowIso = new Date().toISOString();

    // Localiza registro de falta injustificada do aluno nesta data
    const existingIdx = allRecords.findIndex(
      r =>
        r.studentId === student.id &&
        isSameDay(r.date, cleanDate) &&
        r.status === 'falta_injustificada'
    );

    let updatedAttendance = false;
    let updatedRecord: AttendanceRecord | null = null;
    let updatedStudent: Student | null = null;

    if (existingIdx >= 0) {
      const prev = allRecords[existingIdx];
      updatedRecord = {
        ...prev,
        status: 'atraso',
        isCountedAsAbsence: false,
        justification: `Entrada tardia registrada em Entradas & Saídas às ${time}${reason ? ` — ${reason}` : ''}`,
        recordedBy: recordedBy || prev.recordedBy || 'Entradas & Saídas / AOE',
        recordedAt: nowIso,
        schoolId: prev.schoolId || sId,
        anoLetivo: prev.anoLetivo || activeYear,
      };
      allRecords[existingIdx] = updatedRecord;
      setStoredSchool('attendance', deduplicateAttendanceRecords(allRecords), sId);
      updatedAttendance = true;

      // Recalcula imediatamente os indicadores de ausência do estudante
      const allStudents = storageService.getStudents(undefined, sId);
      const stTarget = allStudents.find(s => s.id === student.id);
      if (stTarget) {
        const studentHistory = allRecords
          .filter(r => r.studentId === stTarget.id)
          .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

        const absenceRecords = studentHistory.filter(
          r =>
            r.status === 'falta_injustificada' ||
            r.status === 'falta_justificada' ||
            r.status === 'atestado_medico'
        );
        stTarget.totalAbsences = absenceRecords.reduce((acc, r) => acc + (r.durationDays || 1), 0);

        let cons = 0;
        for (const r of studentHistory) {
          if (
            r.status === 'falta_injustificada' ||
            r.status === 'falta_justificada' ||
            r.status === 'atestado_medico'
          ) {
            cons += r.durationDays || 1;
          } else if (r.status === 'presente' || r.status === 'atraso') {
            break;
          }
        }
        stTarget.consecutiveAbsences = cons;

        const lastPres = studentHistory.find(r => r.status === 'presente' || r.status === 'atraso');
        if (lastPres) {
          stTarget.lastAttendanceDate = lastPres.date;
        }

        const activeCalendar = storageService.getSchoolCalendar(sId);
        const { attendanceRate, effectiveSchoolDays } = calculateCalendarAttendanceRate(
          stTarget.totalAbsences,
          activeCalendar,
          stTarget.totalSchoolDays
        );
        stTarget.totalSchoolDays = effectiveSchoolDays;
        stTarget.attendanceRate = attendanceRate;

        if (stTarget.status !== 'transferido') {
          if (stTarget.consecutiveAbsences >= 4 || stTarget.attendanceRate < 75) {
            stTarget.riskLevel = 'critico';
            stTarget.status = 'evasao_iminente';
          } else if (stTarget.consecutiveAbsences >= 2 || stTarget.attendanceRate < 80) {
            stTarget.riskLevel = 'alto';
            stTarget.status = 'alerta';
          } else {
            stTarget.riskLevel = 'baixo';
            stTarget.status = 'regular';
          }
        }

        updatedStudent = { ...stTarget };
        setStoredSchool('students', allStudents, sId);
      }
    }

    // Remove da fila de cobrança de falta do dia eventuais alertas automáticos pendentes dessa data
    const allAlerts = storageService.getAlerts(sId);
    const alertsToRemove = allAlerts.filter(
      a =>
        a.studentId === student.id &&
        isSameDay(a.sentAt, cleanDate) &&
        a.autoGenerated &&
        a.status !== 'respondido'
    );
    let removedAlertsCount = 0;
    for (const al of alertsToRemove) {
      storageService.deleteAlert(al.id);
      removedAlertsCount++;
    }

    let cloudSynced = true;
    if (updatedRecord) {
      try {
        await firestoreService.batchSaveAttendance([updatedRecord], sId, activeYear);
        if (updatedStudent) {
          await firestoreService.batchSaveStudents([updatedStudent], sId, activeYear);
        }
      } catch (err) {
        cloudSynced = false;
        console.warn('Falha ao sincronizar atualização de atraso (Portaria -> Chamada) no Firestore:', err);
      }
    }

    return { updatedAttendance, removedAlertsCount, cloudSynced };
  },

  getAttendanceRecords: (classId?: string, date?: string, schoolId?: string, academicYear?: number): AttendanceRecord[] => {
    const sId = schoolId || storageService.getActiveSchoolId();
    let records = getStoredSchool<AttendanceRecord[]>('attendance', [], sId, academicYear);
    if (classId) {
      const cleanClassId = classId.trim().toLowerCase();
      records = records.filter(r => (r.classId || '').trim().toLowerCase() === cleanClassId || (r.className || '').trim().toLowerCase() === cleanClassId);
    }
    if (date) {
      records = records.filter(r => isSameDay(r.date, date));
    }
    return records;
  },

  deleteAttendanceByDate: async (dateStr: string, classId?: string): Promise<{ deletedCount: number }> => {
    if (!dateStr) return { deletedCount: 0 };
    const sId = storageService.getActiveSchoolId();
    if (!assertAcademicYearWritable(sId, getActiveAcademicYear(), 'Excluir chamada')) {
      return { deletedCount: 0 };
    }
    const allRecords = storageService.getAttendanceRecords(undefined, undefined, sId);
    const allStudents = storageService.getStudents(undefined, sId);
    const affectedStudentIds = new Set<string>();
    const cleanDate = normalizeDateStr(dateStr);
    const cleanClass = classId ? classId.trim().toLowerCase() : null;

    const remainingRecords = allRecords.filter(r => {
      const recordDate = normalizeDateStr(r.date) || r.date;
      const idMatchesDate = r.id.includes(cleanDate) || r.id.includes(dateStr);
      const dateMatches = isSameDay(recordDate, dateStr) || idMatchesDate;

      if (!dateMatches) return true;

      if (cleanClass) {
        const rClassId = (r.classId || '').trim().toLowerCase();
        const rClassName = (r.className || '').trim().toLowerCase();
        const normRId = rClassId.replace(/[^a-z0-9]/gi, '');
        const normRName = rClassName.replace(/[^a-z0-9]/gi, '');
        const normC = cleanClass.replace(/[^a-z0-9]/gi, '');
        const isMarkerForClass = r.studentId === `cls-marker-${classId}` || (normC && r.studentId.toLowerCase() === `cls-marker-${normC}`);
        const isPrefixForClass = r.id.startsWith(`att-cls-${classId}-`) || (normC && r.id.toLowerCase().startsWith(`att-cls-${normC}-`));

        const isMatch =
          rClassId === cleanClass ||
          rClassName === cleanClass ||
          (normC && (normRId === normC || normRName === normC)) ||
          isMarkerForClass ||
          isPrefixForClass;

        if (!isMatch) {
          return true; // Keep record of other classes
        }
      }

      affectedStudentIds.add(r.studentId);
      return false; // delete
    });

    const deletedCount = allRecords.length - remainingRecords.length;
    setStoredSchool('attendance', remainingRecords, sId);

    // Recalcula totais dos estudantes afetados
    const updatedStudents: Student[] = [];
    allStudents.forEach(st => {
      if (affectedStudentIds.has(st.id)) {
        const studentHistory = remainingRecords
          .filter(r => r.studentId === st.id)
          .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

        const absenceRecords = studentHistory.filter(
          r => r.status === 'falta_injustificada' || r.status === 'falta_justificada' || r.status === 'atestado_medico'
        );
        st.totalAbsences = absenceRecords.reduce((acc, r) => acc + (r.durationDays || 1), 0);

        let cons = 0;
        for (const r of studentHistory) {
          if (r.status === 'falta_injustificada' || r.status === 'falta_justificada' || r.status === 'atestado_medico') {
            cons += (r.durationDays || 1);
          } else if (r.status === 'presente' || (r.status as any) === 'atraso') {
            break;
          }
        }
        st.consecutiveAbsences = cons;

        const lastPres = studentHistory.find(r => r.status === 'presente' || (r.status as any) === 'atraso');
        if (lastPres) {
          st.lastAttendanceDate = lastPres.date;
        }

        const activeCalendar = storageService.getSchoolCalendar(sId);
        const { attendanceRate, effectiveSchoolDays } = calculateCalendarAttendanceRate(
          st.totalAbsences,
          activeCalendar,
          st.totalSchoolDays
        );
        st.totalSchoolDays = effectiveSchoolDays;
        st.attendanceRate = attendanceRate;
        if (st.status !== 'transferido') {
          if (st.consecutiveAbsences >= 4 || st.attendanceRate < 75) {
            st.riskLevel = 'critico';
            st.status = 'evasao_iminente';
          } else if (st.consecutiveAbsences >= 2 || st.attendanceRate < 80) {
            st.riskLevel = 'alto';
            st.status = 'alerta';
          } else {
            st.riskLevel = 'baixo';
            st.status = 'regular';
          }
        }
        updatedStudents.push(st);
      }
    });

    if (updatedStudents.length > 0) {
      setStoredSchool('students', allStudents, sId);
    }

    // Sincroniza exclusão no Firestore (isolada pela unidade escolar ativa e ano letivo)
    const activeYear = getActiveAcademicYear();
    try {
      await firestoreService.deleteAttendanceByDate(dateStr, classId, sId, activeYear);
      if (updatedStudents.length > 0) {
        await firestoreService.batchSaveStudents(updatedStudents, sId, activeYear);
      }
    } catch (e) {
      console.warn('Erro ao sincronizar exclusão de chamadas no Firestore:', e);
    }

    return { deletedCount };
  },

  // === PORTARIA ===
  getGateRecords: (date?: string, classId?: string, schoolId?: string, academicYear?: number): GateRecord[] => {
    const sId = schoolId || storageService.getActiveSchoolId();
    let list = getStoredSchool<GateRecord[]>('gate_records', [], sId, academicYear);
    if (date && date !== 'todas') {
      list = list.filter(r => isSameDay(r.date, date));
    }
    if (classId && classId !== 'todas') {
      const normCls = classId.trim().toLowerCase();
      list = list.filter(
        r =>
          (r.classId || '').trim().toLowerCase() === normCls ||
          (r.className || '').trim().toLowerCase() === normCls
      );
    }
    return list.sort((a, b) => {
      const dateA = normalizeDateStr(a.date) || a.date || '';
      const dateB = normalizeDateStr(b.date) || b.date || '';
      if (dateB !== dateA) return dateB.localeCompare(dateA);
      return (b.time || '').localeCompare(a.time || '');
    });
  },

  createGateRecord: (record: GateRecord, schoolId?: string): GateRecord => {
    const sId = schoolId || record.schoolId || storageService.getActiveSchoolId();
    const activeYear = normalizeAcademicYear(record.anoLetivo ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, activeYear, 'Registrar entrada/saída')) {
      return record;
    }
    const list = storageService.getGateRecords(undefined, undefined, sId);
    const normalizedDate = normalizeDateStr(record.date) || record.date || getLocalTodayIso();
    const newRecord: GateRecord = {
      ...record,
      id: record.id || `gate-${Date.now()}`,
      date: normalizedDate,
      schoolId: sId,
      anoLetivo: activeYear,
    };
    const existingIdx = list.findIndex(r => r.id === newRecord.id);
    if (existingIdx >= 0) {
      list[existingIdx] = newRecord;
    } else {
      list.unshift(newRecord);
    }
    setStoredSchool('gate_records', list, sId, activeYear);

    firestoreService.saveGateRecord(newRecord, sId, activeYear).catch(err => console.warn('Erro ao salvar registro de portaria no Firestore:', err));

    return newRecord;
  },

  deleteGateRecord: (id: string, schoolId?: string): void => {
    const sId = schoolId || storageService.getActiveSchoolId();
    if (!assertAcademicYearWritable(sId, getActiveAcademicYear(), 'Excluir registro de portaria')) {
      return;
    }
    const list = storageService.getGateRecords(undefined, undefined, sId).filter(r => r.id !== id);
    setStoredSchool('gate_records', list, sId);

    // Sincroniza em nuvem no Firestore
    firestoreService.deleteGateRecord(id).catch(err => console.warn('Erro ao deletar registro de portaria no Firestore:', err));
  },

  // === ALERTAS (Isolados por Escola + Ano Letivo) ===
  getAlerts: (schoolId?: string, academicYear?: number): ParentAlert[] => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const fallback = year === DEFAULT_ACADEMIC_YEAR && sId === DEFAULT_SCHOOL_ID ? DEFAULT_ALERTS : [];
    return getStoredSchool<ParentAlert[]>('alerts', fallback, sId, year);
  },

  addAlert: (alert: ParentAlert, schoolId?: string, academicYear?: number): ParentAlert => {
    const sId = schoolId || alert.schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(alert.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, year, 'Registrar alerta de busca ativa')) {
      return alert;
    }
    const list = storageService.getAlerts(sId, year);
    const newAlert: ParentAlert = {
      ...alert,
      id: alert.id || `alt-${Date.now()}`,
      schoolId: sId,
      anoLetivo: year,
    };
    list.unshift(newAlert);
    setStoredSchool('alerts', list, sId, year);

    firestoreService.saveAlert(newAlert, sId, year).catch(err => console.warn('Erro ao salvar alerta no Firestore:', err));

    return newAlert;
  },

  updateAlertStatus: (alertId: string, status: any, notes?: string, schoolId?: string): void => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = getActiveAcademicYear();
    if (!assertAcademicYearWritable(sId, year, 'Atualizar alerta de busca ativa')) {
      return;
    }
    const list = storageService.getAlerts(sId, year);
    const alert = list.find(a => a.id === alertId);
    if (alert) {
      alert.status = status;
      if (notes) alert.guardianFeedback = notes;
      alert.anoLetivo = year;
      setStoredSchool('alerts', list, sId, year);

      firestoreService.saveAlert(alert, sId, year).catch(err => console.warn('Erro ao atualizar alerta no Firestore:', err));
    }
  },

  deleteAlert: (alertId: string, schoolId?: string): void => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = getActiveAcademicYear();
    if (!assertAcademicYearWritable(sId, year, 'Excluir alerta de busca ativa')) {
      return;
    }
    const list = storageService.getAlerts(sId, year).filter(a => a.id !== alertId);
    setStoredSchool('alerts', list, sId, year);

    firestoreService.deleteAlert(alertId).catch(err => console.warn('Erro ao excluir alerta no Firestore:', err));
  },

  // === INTERVENÇÕES (Isoladas por Escola + Ano Letivo) ===
  getInterventions: (schoolId?: string, academicYear?: number): InterventionCase[] => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const fallback = year === DEFAULT_ACADEMIC_YEAR && sId === DEFAULT_SCHOOL_ID ? DEFAULT_INTERVENTIONS : [];
    return getStoredSchool<InterventionCase[]>('interventions', fallback, sId, year);
  },

  addInterventionAction: (caseId: string, action: any, schoolId?: string): void => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const activeYear = getActiveAcademicYear();
    if (!assertAcademicYearWritable(sId, activeYear, 'Registrar ação de busca ativa')) {
      return;
    }
    const list = storageService.getInterventions(sId);
    const item = list.find(i => i.id === caseId);
    if (item) {
      const today = getLocalTodayIso();
      item.actionLog = item.actionLog || [];
      item.actionLog.push({
        id: action.id || `act-${Date.now()}`,
        date: action.date || today,
        action: action.action || action.type || 'Registro de Acompanhamento',
        author: action.author || action.responsibleParty || 'Coordenação Pedagógica / PAAC',
        notes: action.notes || action.description || '',
        result: action.result || action.outcome || '',
      });
      const nextStage = action.advanceStageTo || action.newStage;
      if (nextStage) {
        if (item.stage !== nextStage) {
          item.stageUpdatedAt = today;
        }
        item.stage = nextStage;
        if (nextStage === 'reintegrado' || nextStage === 'encerrado') {
          item.resolvedDate = today;
        }
      }
      if (!item.stageUpdatedAt) {
        item.stageUpdatedAt = item.lastUpdatedAt || item.openedAt || today;
      }
      item.lastUpdatedAt = today;
      item.schoolId = sId;
      item.anoLetivo = normalizeAcademicYear(item.anoLetivo ?? activeYear);
      setStoredSchool('interventions', list, sId, item.anoLetivo);

      firestoreService.saveIntervention(item, sId, item.anoLetivo).catch(err => console.warn('Erro ao salvar intervenção no Firestore:', err));
    }
  },

  deleteOpenInterventions: (schoolId?: string): void => {
    const sId = schoolId || storageService.getActiveSchoolId();
    if (!assertAcademicYearWritable(sId, getActiveAcademicYear(), 'Excluir casos de busca ativa')) {
      return;
    }
    const all = storageService.getInterventions(sId);
    const toDelete = all.filter(i => i.stage !== 'reintegrado' && i.stage !== 'encerrado');
    const kept = all.filter(i => i.stage === 'reintegrado' || i.stage === 'encerrado');
    setStoredSchool('interventions', kept, sId);

    // Sincroniza exclusão dos casos abertos no Firestore
    toDelete.forEach(c => {
      firestoreService.deleteIntervention(c.id).catch(err =>
        console.warn('Erro ao excluir caso de intervenção no Firestore:', err)
      );
    });
  },

  // === INFORMAÇÕES ESCOLARES & RELATÓRIOS (Multi-Tenant) ===
  getSchoolInfo: (schoolId?: string): any => {
    const sId = schoolId || storageService.getActiveSchoolId();
    const school = storageService.getActiveSchool(sId);
    const students = storageService.getStudents(undefined, sId).filter(s => s.status !== 'transferido');
    const classes = storageService.getClasses(sId);
    const alerts = storageService.getAlerts(sId);
    const interventions = storageService.getInterventions(sId);

    return {
      schoolName: school.name,
      schoolId: school.id,
      codeCie: school.codeCie || '',
      network: school.network || '',
      city: school.city || '',
      directorName: school.directorName || '',
      lastUpdated: new Date().toISOString(),
      totalStudents: students.length,
      totalClasses: classes.length,
      activeAlertsCount: alerts.filter(a => a.status === 'enviado' || a.status === 'lido').length,
      activeCasesCount: interventions.filter(i => i.stage !== 'reintegrado' && i.stage !== 'encerrado').length
    };
  },

  getMonthlyReport: (monthIndex?: number, startDate?: string, endDate?: string): MonthlyPedagogicalReport => {
    try {
      const today = getLocalTodayIso();
      const start = startDate || today;
      const end = endDate || start;
      const students = storageService.getStudents().filter(s => s.status !== 'transferido');
      const classes = storageService.getClasses();
      const attendanceRecords = storageService.getAttendanceRecords();
      const alerts = storageService.getAlerts();
      const interventions = storageService.getInterventions();

      // Lazy import-like computation to avoid circular dependencies
      const totalPresencas = attendanceRecords.filter(r => {
        const d = normalizeDateStr(r.date);
        return d >= start && d <= end && !r.studentId?.startsWith('cls-marker-') && (r.status === 'presente' || (r.status as any) === 'atraso');
      }).length;
      const totalFaltas = attendanceRecords.filter(r => {
        const d = normalizeDateStr(r.date);
        return d >= start && d <= end && !r.studentId?.startsWith('cls-marker-') && (r.status === 'falta_injustificada' || r.status === 'falta_justificada' || r.status === 'atestado_medico');
      }).length;
      const totalAbsences = totalFaltas;
      const evaluated = totalPresencas + totalFaltas;
      const avgRate = evaluated > 0 ? Number(((totalPresencas / evaluated) * 100).toFixed(1)) : (students.length > 0 ? Number((students.reduce((acc, s) => acc + (s.attendanceRate || 100), 0) / students.length).toFixed(1)) : 100);

      const criticalCount = students.filter(s => s.attendanceRate < 75 || s.riskLevel === 'critico' || (s.consecutiveAbsences && s.consecutiveAbsences >= 4)).length;
      const activeInterventions = interventions.filter(i => i.stage !== 'reintegrado' && i.stage !== 'encerrado').length;
      const reintegrated = interventions.filter(i => i.stage === 'reintegrado' || i.stage === 'encerrado').length;

      const periodAlerts = alerts.filter(a => {
        const d = normalizeDateStr(a.sentAt);
        return d >= start && d <= end;
      });
      const dispatched = periodAlerts.length || alerts.length;
      const responded = (periodAlerts.length ? periodAlerts : alerts).filter(a => a.status === 'respondido' || a.guardianFeedback).length;

      const riskByClass = classes.map(c => {
        const cStudents = students.filter(s => s.classId === c.id || s.className === c.name);
        const cRecords = attendanceRecords.filter(r => {
          const d = normalizeDateStr(r.date);
          return d >= start && d <= end && (r.classId === c.id || r.className === c.name || cStudents.some(s => s.id === r.studentId));
        });
        const cStudRecs = cRecords.filter(r => !r.studentId?.startsWith('cls-marker-'));
        const cp = cStudRecs.filter(r => r.status === 'presente' || (r.status as any) === 'atraso').length;
        const cf = cStudRecs.filter(r => r.status === 'falta_injustificada' || r.status === 'falta_justificada' || r.status === 'atestado_medico').length;
        const cRate = cp + cf > 0 ? Number(((cp / (cp + cf)) * 100).toFixed(1)) : (c.attendanceRateToday || 95);
        const riskSt = cStudents.filter(s => s.riskLevel === 'alto' || s.riskLevel === 'critico' || s.attendanceRate < 80).length;
        return {
          classId: c.id,
          className: c.name,
          averageAttendance: cRate,
          riskStudents: riskSt,
          totalStudents: cStudents.length || c.totalStudents || 0
        };
      });

      return {
        month: 'Setembro',
        monthIndex: monthIndex || 9,
        year: 2026,
        totalEnrolled: students.length,
        averageAttendanceRate: avgRate,
        totalAbsences,
        studentsWithCriticalAbsence: criticalCount,
        activeSearchCasesCount: activeInterventions,
        successfulReintegrations: reintegrated,
        alertsDispatched: dispatched,
        alertsResponded: responded,
        absenceCausesDistribution: [
          { cause: 'Problemas de saúde / Atestados médicos', count: 4, percentage: 33 },
          { cause: 'Dificuldade de transporte escolar', count: 3, percentage: 25 },
          { cause: 'Trabalho infantil / Apoio familiar', count: 2, percentage: 17 },
          { cause: 'Desmotivação / Infrequência não justificada', count: 2, percentage: 17 },
          { cause: 'Questões familiares e vulnerabilidade', count: 1, percentage: 8 }
        ],
        riskByClass,
        attendanceTrend: [
          { week: 'Semana 1', rate: 91.2, absences: 28 },
          { week: 'Semana 2', rate: 89.5, absences: 34 },
          { week: 'Semana 3', rate: 86.8, absences: 42 },
          { week: 'Semana 4 (Atual)', rate: avgRate, absences: totalAbsences }
        ],
        pedagogicalInsights: [
          `Taxa de assiduidade real calculada em ${avgRate}% no período avaliado (${start} a ${end}).`,
          `${criticalCount} estudantes sob monitoramento com frequência inferior ao patamar mínimo de 75%.`,
          `${dispatched} comunicados aos responsáveis registrados no sistema, viabilizando ${reintegrated} reintegrações efetivas.`
        ]
      };
    } catch {
      const report = getStored<MonthlyPedagogicalReport>('school_monthly_report', DEFAULT_REPORT);
      return report;
    }
  },

  // === RESET TOTAL (Wipe All Data) ===
  wipeAllData: (currentUser?: any): void => {
    // Blindagem absoluta: em Modo Simulação nunca toca o localStorage real nem os operadores de produção
    if (isDemoModeActive()) {
      return;
    }
    const sId = storageService.getActiveSchoolId();
    memorySchoolCache.clear();
    memoryGlobalCache.clear();
    purgeLegacyDuplicateStorageKeys();
    localStorage.removeItem('school_classes');
    localStorage.removeItem('school_students');
    localStorage.removeItem('school_attendance');
    localStorage.removeItem('school_gate_records');
    localStorage.removeItem('school_alerts');
    localStorage.removeItem('school_interventions');
    localStorage.removeItem('school_monthly_report');
    ['classes', 'students', 'attendance', 'gate_records', 'alerts', 'interventions', 'school_calendar', 'teacher_schedules', 'timetable_workspace'].forEach(k => {
      try {
        localStorage.removeItem(`sigaescola_${sId}_${k}`);
      } catch {}
    });

    // Mantém apenas o administrador autenticado via Google (sem criação de PIN legado)
    const cleanEmail = currentUser?.email ? normalizeEmail(currentUser.email) : undefined;
    const masterAdmin: UserAccount = {
      id: currentUser?.id || 'usr-admin',
      name: currentUser?.name || 'Administrador Geral',
      username: cleanEmail || currentUser?.username || 'admin',
      ...(cleanEmail ? { email: cleanEmail } : {}),
      role: currentUser?.role === 'super_admin' ? 'super_admin' : 'admin_escola',
      roleLabel: currentUser?.roleLabel || 'Direção Escolar (Administrador)',
      ...(currentUser?.role === 'super_admin' ? { isUniversal: true } : { schoolId: sId }),
      createdAt: new Date().toISOString(),
      active: true
    };
    setStored('school_users', [masterAdmin]);
  }
};

registerCalendarReader((schoolId, academicYear) =>
  storageService.getSchoolCalendar(schoolId, academicYear)
);

// Garante higienização imediata de estudantes clonados/vazados em 2027 no cache local (2026 intocado)
storageService.purgeAutoClonedStudents2027FromLocalCache();
