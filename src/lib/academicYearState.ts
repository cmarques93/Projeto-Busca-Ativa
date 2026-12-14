import { DEFAULT_ACADEMIC_YEAR, isAcademicYearArchived, matchesAcademicYear, type School } from '../types';
import { DEMO_ACADEMIC_YEAR, DEMO_SCHOOL_ID, isDemoModeActive } from './demoSimulationStore';

export { isAcademicYearArchived, matchesAcademicYear };

const ACTIVE_YEAR_STORAGE_KEY = 'sigaescola_active_academic_year';

let memoryActiveAcademicYear: number | null = null;
let memoryDemoAcademicYear: number | null = null;

// Mapa em memória dos anos letivos marcados como 'arquivado' por escola (bloqueio de escrita operacional)
const archivedYearsBySchool = new Map<string, Set<number>>();
let lastActiveSchoolIdForGuard: string = '';

export function normalizeAcademicYear(value?: unknown): number {
  const num = Number(value);
  if (Number.isInteger(num) && num >= 2024 && num <= 2100) {
    return num;
  }
  return DEFAULT_ACADEMIC_YEAR;
}

export function resetDemoAcademicYear(year?: number): void {
  memoryDemoAcademicYear = normalizeAcademicYear(year ?? DEMO_ACADEMIC_YEAR);
}

export function getActiveAcademicYear(): number {
  if (isDemoModeActive()) {
    return memoryDemoAcademicYear ?? DEMO_ACADEMIC_YEAR;
  }
  if (memoryActiveAcademicYear !== null) {
    return memoryActiveAcademicYear;
  }
  try {
    const raw = localStorage.getItem(ACTIVE_YEAR_STORAGE_KEY);
    if (raw) {
      const parsed = normalizeAcademicYear(raw);
      memoryActiveAcademicYear = parsed;
      return parsed;
    }
  } catch {
    // noop
  }
  memoryActiveAcademicYear = DEFAULT_ACADEMIC_YEAR;
  return DEFAULT_ACADEMIC_YEAR;
}

export function setActiveAcademicYear(year: number): number {
  const normalized = normalizeAcademicYear(year);
  if (isDemoModeActive()) {
    memoryDemoAcademicYear = normalized;
    return normalized;
  }
  memoryActiveAcademicYear = normalized;
  try {
    localStorage.setItem(ACTIVE_YEAR_STORAGE_KEY, String(normalized));
  } catch {
    // noop
  }
  return normalized;
}

/**
 * Sincroniza o registro em memória dos anos letivos arquivados (somente consulta) de uma escola,
 * alimentando a trava centralizada de escrita operacional em storageService / firestoreService.
 */
export function syncSchoolArchivedYears(school?: School | null): void {
  if (!school?.id) return;
  const set = new Set<number>();
  const candidateYears = new Set<number>([2026, 2027, 2028]);
  if (school.yearStatuses) {
    Object.keys(school.yearStatuses).forEach(k => {
      const n = Number(k);
      if (Number.isInteger(n) && n >= 2024 && n <= 2100) candidateYears.add(n);
    });
  }
  candidateYears.forEach(y => {
    if (isAcademicYearArchived(school, y)) {
      set.add(y);
    }
  });
  archivedYearsBySchool.set(school.id, set);
  lastActiveSchoolIdForGuard = school.id;
}

export function setActiveSchoolIdForYearGuard(schoolId?: string): void {
  if (schoolId) {
    lastActiveSchoolIdForGuard = schoolId;
  }
}

export function isAcademicYearWriteLocked(schoolId?: string, year?: number): boolean {
  const effectiveSchoolId = isDemoModeActive()
    ? DEMO_SCHOOL_ID
    : schoolId || lastActiveSchoolIdForGuard;
  if (!effectiveSchoolId) return false;
  const effectiveYear = normalizeAcademicYear(year ?? getActiveAcademicYear());
  const archivedSet = archivedYearsBySchool.get(effectiveSchoolId);
  if (!archivedSet) return false;
  return archivedSet.has(effectiveYear);
}

export function notifyArchivedYearWriteBlocked(year?: number, actionLabel?: string): void {
  const effectiveYear = normalizeAcademicYear(year ?? getActiveAcademicYear());
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('sigaescola-archived-write-blocked', {
        detail: {
          year: effectiveYear,
          actionLabel: actionLabel || 'Alteração operacional',
        },
      })
    );
  }
}

/**
 * Retorna true se a escrita for permitida no ano alvo; retorna false e dispara aviso se o ano estiver arquivado.
 */
export function assertAcademicYearWritable(
  schoolId?: string,
  year?: number,
  actionLabel?: string
): boolean {
  if (isAcademicYearWriteLocked(schoolId, year)) {
    notifyArchivedYearWriteBlocked(year, actionLabel);
    return false;
  }
  return true;
}

// matchesAcademicYear é importado e re-exportado de ../types (regra estrita: legados sem anoLetivo pertencem apenas a 2026; 2027/2028 exigem Number(anoLetivo) === Number(targetYear)).

/**
 * Gera IDs determinísticos em `system_data` preservando os IDs legados em 2026
 * e isolando em documentos próprios para 2027+.
 */
export function getYearScopedSystemDocId(
  basePrefix: string,
  schoolId: string,
  defaultSchoolId: string,
  academicYear: number,
  sanitizeFn: (raw: string) => string
): string {
  const year = normalizeAcademicYear(academicYear);
  const cleanSchool = sanitizeFn(schoolId || defaultSchoolId);
  if (year === DEFAULT_ACADEMIC_YEAR) {
    return schoolId && schoolId !== defaultSchoolId ? `${basePrefix}_${cleanSchool}` : basePrefix;
  }
  return `${basePrefix}_${cleanSchool}_${year}`;
}
