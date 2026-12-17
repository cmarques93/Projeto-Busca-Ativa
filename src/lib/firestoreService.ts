import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  getDocFromServer,
  query,
  where,
  onSnapshot,
  Unsubscribe,
} from 'firebase/firestore';
import { db, auth, reportSnapshotPendingWrites, trackFirestoreWrite, isMasterAdminEmail } from './firebase';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  School,
  UserAccount,
  SchoolClass,
  Student,
  AttendanceRecord,
  ConsolidatedAttendanceDayDoc,
  ConsolidatedAttendanceStudentEntry,
  ParentAlert,
  InterventionCase,
  GateRecord,
  SchoolCalendarConfig,
  TeacherScheduleSlot,
  TimetableWorkspace,
  DEFAULT_ACADEMIC_YEAR,
  normalizeEmail,
} from '../types';
import { DEFAULT_SCHOOL_ID, DEFAULT_SCHOOLS } from '../data/fallbackData';
import {
  getActiveAcademicYear,
  normalizeAcademicYear,
  matchesAcademicYear,
  getYearScopedSystemDocId,
  assertAcademicYearWritable,
  syncSchoolArchivedYears,
} from './academicYearState';
import {
  DEMO_ACADEMIC_YEAR,
  DEMO_SCHOOL_ID,
  getDemoStore,
  isDemoModeActive,
  notifyDemoAttendanceUpdated,
  notifyDemoGateUpdated,
  notifyDemoTimetableUpdated,
  subscribeDemoAttendance,
  subscribeDemoGate,
  subscribeDemoTimetable,
} from './demoSimulationStore';
import {
  sanitizeForFirestore,
  sanitizeDocId,
  isLegacyRemovedSchoolId,
} from './firestoreSanitizers';
import { normalizeDateStr, isSameDay } from '../utils/dateUtils';

export { sanitizeForFirestore, sanitizeDocId, normalizeDateStr, isSameDay };

/**
 * Gera um ID determinístico, limpo e compatível com firestore.rules (isValidId)
 * para documentos de pré-cadastro na coleção "users", garantindo que o ID do
 * documento no Firestore e o campo interno "id" sejam sempre idênticos.
 */
export function buildDeterministicUserId(email?: string | null, academicYear?: number): string {
  const norm = normalizeEmail(email || '').trim().toLowerCase();
  const slug = norm
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 110);
  const normalizedYear =
    academicYear !== undefined ? normalizeAcademicYear(academicYear) : DEFAULT_ACADEMIC_YEAR;
  const yearSuffix = normalizedYear !== DEFAULT_ACADEMIC_YEAR ? `-${normalizedYear}` : '';
  const rawId = slug ? `usr-${slug}${yearSuffix}` : `usr-${Date.now()}`;
  return sanitizeDocId(rawId);
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

/**
 * Deduplica registros de frequência por (studentId, date), preservando SEMPRE
 * o lançamento mais recente (recordedAt / createdAt) e priorizando registros
 * individuais sobre marcadores genéricos de turma.
 */
export function deduplicateAttendanceRecords(records: AttendanceRecord[]): AttendanceRecord[] {
  if (!Array.isArray(records) || records.length === 0) return [];
  const byKey = new Map<string, AttendanceRecord>();

  const getRecTimestamp = (r: AttendanceRecord): number => {
    const raw = r.recordedAt || r.createdAt || '';
    if (raw) {
      const parsed = Date.parse(raw);
      if (!Number.isNaN(parsed)) return parsed;
    }
    const idMatch = typeof r.id === 'string' ? r.id.match(/att-(\d{12,14})-/) : null;
    if (idMatch) {
      const n = Number(idMatch[1]);
      if (!Number.isNaN(n)) return n;
    }
    return 0;
  };

  for (const r of records) {
    if (!r || !r.studentId) continue;
    const normDate = normalizeDateStr(r.date) || r.date || '';
    const normalizedRec: AttendanceRecord = normDate && r.date !== normDate ? { ...r, date: normDate } : r;
    const key = `${normalizedRec.studentId}__${normDate}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, normalizedRec);
      continue;
    }
    const newTs = getRecTimestamp(normalizedRec);
    const oldTs = getRecTimestamp(existing);
    if (newTs >= oldTs) {
      byKey.set(key, normalizedRec);
    }
  }

  return Array.from(byKey.values());
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export const FIRESTORE_DATABASE_ID = firebaseConfig.firestoreDatabaseId || '(default)';
export const FIRESTORE_PROJECT_ID = firebaseConfig.projectId;
export const FIRESTORE_UPGRADE_URL = `https://console.firebase.google.com/project/${FIRESTORE_PROJECT_ID}/firestore/databases/${FIRESTORE_DATABASE_ID}/data?openUpgradeDialog=true`;
export const FIRESTORE_PRICING_URL = 'https://firebase.google.com/pricing#cloud-firestore';

const READ_CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutos de cache em memória para economizar cota de leitura
const QUOTA_COOLDOWN_MS = 60 * 1000; // Pausa leituras redundantes por 60s quando a cota diária é excedida

interface CacheEntry<T> {
  data: T;
  fetchedAt: number;
}

const collectionCache = new Map<string, CacheEntry<any[]>>();
const docCache = new Map<string, CacheEntry<any>>();
const inFlightRequests = new Map<string, Promise<any>>();
const migratedSchoolsOcorrencias = new Set<string>();
const migratedSchoolsTablets = new Set<string>();
let quotaExceededUntil = 0;

export function isQuotaExceededError(error: unknown): boolean {
  if (!error) return false;
  const errObj = error as any;
  const code = String(errObj?.code || '').toLowerCase();
  const msg = String(errObj?.message || error).toLowerCase();
  return (
    code === 'resource-exhausted' ||
    msg.includes('resource-exhausted') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota exceeded') ||
    msg.includes('quota limit exceeded') ||
    msg.includes('free daily read units') ||
    msg.includes('429')
  );
}

function markQuotaExceededIfApplicable(error: unknown): boolean {
  if (isQuotaExceededError(error)) {
    quotaExceededUntil = Date.now() + QUOTA_COOLDOWN_MS;
    return true;
  }
  return false;
}

function isWithinQuotaCooldown(): boolean {
  return Date.now() < quotaExceededUntil;
}

function getCachedCollection<T>(key: string): T[] | null {
  const entry = collectionCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > READ_CACHE_TTL_MS) {
    collectionCache.delete(key);
    return null;
  }
  return entry.data as T[];
}

function setCachedCollection<T>(key: string, data: T[]): void {
  collectionCache.set(key, { data, fetchedAt: Date.now() });
}

function invalidateCollectionCache(prefix: string): void {
  for (const key of Array.from(collectionCache.keys())) {
    if (key === prefix || key.startsWith(`${prefix}:`)) {
      collectionCache.delete(key);
    }
  }
}

function getCachedDoc<T>(key: string): { hit: boolean; data: T | null } {
  const entry = docCache.get(key);
  if (!entry) return { hit: false, data: null };
  if (Date.now() - entry.fetchedAt > READ_CACHE_TTL_MS) {
    docCache.delete(key);
    return { hit: false, data: null };
  }
  return { hit: true, data: entry.data as T | null };
}

function setCachedDoc<T>(key: string, data: T | null): void {
  docCache.set(key, { data, fetchedAt: Date.now() });
}

function invalidateDocCache(prefix: string): void {
  for (const key of Array.from(docCache.keys())) {
    if (key === prefix || key.startsWith(`${prefix}:`)) {
      docCache.delete(key);
    }
  }
}

async function runDeduplicated<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const existing = inFlightRequests.get(key);
  if (existing) return existing as Promise<T>;
  const promise = fetcher().finally(() => {
    inFlightRequests.delete(key);
  });
  inFlightRequests.set(key, promise);
  return promise;
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  markQuotaExceededIfApplicable(error);
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

const LEGACY_SCHOOLID_BACKFILL_VERSION = 'v3';
const backfilledCollectionsInSession = new Set<string>();

function isLegacySchoolIdBackfillDone(colName: string): boolean {
  if (backfilledCollectionsInSession.has(colName)) return true;
  try {
    return localStorage.getItem(`sigaescola_schoolid_backfill_${LEGACY_SCHOOLID_BACKFILL_VERSION}_${colName}`) === 'done';
  } catch {
    return false;
  }
}

function markLegacySchoolIdBackfillDone(colName: string): void {
  backfilledCollectionsInSession.add(colName);
  try {
    localStorage.setItem(`sigaescola_schoolid_backfill_${LEGACY_SCHOOLID_BACKFILL_VERSION}_${colName}`, 'done');
  } catch {}
}

/**
 * Helper genérico de consulta isolada por escola (Multi-Tenant Server-Side Query).
 * Usa `where('schoolId', '==', schoolId)` para nunca trafegar dados de outras escolas.
 * Para a escola legada padrão (DEFAULT_SCHOOL_ID), executa uma única varredura retroativa por coleção
 * para resgatar e carimbar documentos antigos criados sem o campo `schoolId`, mesmo que alguns docs
 * já possuam `schoolId` (evitando ocultar turmas/alunos legados).
 */
async function querySchoolScopedCollection<T extends { id: string; schoolId?: string }>(
  colName: string,
  schoolId?: string,
  mapDoc?: (id: string, raw: any) => T
): Promise<T[]> {
  if (isDemoModeActive()) return [];
  const cacheKey = schoolId ? `${colName}:${schoolId}` : `${colName}:__all__`;
  const cached = getCachedCollection<T>(cacheKey);
  if (cached) return [...cached];
  if (isWithinQuotaCooldown()) return [];

  return runDeduplicated(`col:${cacheKey}`, async () => {
    try {
      const colRef = collection(db, colName);
      const runLegacyScan = async (): Promise<T[]> => {
        const legacySnap = await getDocs(colRef);
        const list: T[] = [];
        const toBackfill: { id: string }[] = [];

        legacySnap.forEach(d => {
          const raw = d.data() as any;
          const rawSchoolId = typeof raw?.schoolId === 'string' ? raw.schoolId.trim() : '';
          const isUniversalMasterUser =
            colName === 'users' &&
            (d.id === 'usr-master' || raw?.role === 'super_admin' || raw?.isUniversal === true);

          if (isUniversalMasterUser) {
            return;
          }

          if (!rawSchoolId || rawSchoolId === DEFAULT_SCHOOL_ID) {
            const mapped = mapDoc
              ? mapDoc(d.id, { ...raw, schoolId: DEFAULT_SCHOOL_ID })
              : ({ id: d.id, ...raw, schoolId: DEFAULT_SCHOOL_ID } as T);
            list.push(mapped);
            if (!rawSchoolId) {
              toBackfill.push({ id: d.id });
            }
          }
        });

        if (list.length > 0 && toBackfill.length === 0) {
          markLegacySchoolIdBackfillDone(colName);
        } else if (toBackfill.length > 0) {
          // Faz backfill permanente do schoolId nos documentos legados em segundo plano
          (async () => {
            if (isDemoModeActive()) return;
            let failedCount = 0;
            const chunkSize = 400;
            for (let i = 0; i < toBackfill.length; i += chunkSize) {
              if (isDemoModeActive()) return;
              const chunk = toBackfill.slice(i, i + chunkSize);
              try {
                const batch = writeBatch(db);
                for (const item of chunk) {
                  batch.set(doc(db, colName, item.id), { schoolId: DEFAULT_SCHOOL_ID }, { merge: true });
                }
                if (isDemoModeActive()) return;
                await batch.commit();
              } catch {
                // Se algum doc isolado no lote falhar, carimba individualmente para não bloquear os demais
                for (const item of chunk) {
                  if (isDemoModeActive()) return;
                  try {
                    await setDoc(doc(db, colName, item.id), { schoolId: DEFAULT_SCHOOL_ID }, { merge: true });
                  } catch {
                    failedCount++;
                  }
                }
              }
            }
            if (failedCount === 0 && !isDemoModeActive()) {
              markLegacySchoolIdBackfillDone(colName);
            }
          })();
        }

        if (list.length > 0) {
          setCachedCollection(cacheKey, list);
        }
        return [...list];
      };

      const isMasterSession = isMasterAdminEmail(auth.currentUser?.email);
      const needsLegacyScan =
        isMasterSession && schoolId === DEFAULT_SCHOOL_ID && !isLegacySchoolIdBackfillDone(colName);
      if (needsLegacyScan) {
        return await runLegacyScan();
      }

      if (!schoolId && !isMasterSession) {
        return [];
      }

      const q = schoolId ? query(colRef, where('schoolId', '==', schoolId)) : colRef;
      const snap = await getDocs(q);
      const list: T[] = [];
      snap.forEach(d => {
        const mapped = mapDoc ? mapDoc(d.id, d.data()) : ({ id: d.id, ...d.data() } as T);
        list.push(mapped);
      });

      // Varredura retroativa sem filtro é restrita ao Master Global (regras Multi-Tenant exigem filtro schoolId para equipe escolar)
      if (list.length === 0 && isMasterSession && schoolId === DEFAULT_SCHOOL_ID) {
        return await runLegacyScan();
      }

      if (list.length > 0) {
        setCachedCollection(cacheKey, list);
      }
      return [...list];
    } catch (e) {
      markQuotaExceededIfApplicable(e);
      console.warn(`Erro ao buscar ${colName} (${schoolId || 'all'}) do Firestore:`, e);
      return [];
    }
  });
}

/**
 * Migra transparentemente um documento monolítico legado de Ocorrências (system_data/ocorrencias)
 * para a arquitetura escalável em subcoleções (schools/{schoolId}/ocorrencias/{id}), eliminando o limite de 1 MB.
 */
async function migrateLegacyOcorrenciasToSubcollections(schoolId: string, legacyData: any): Promise<void> {
  if (isDemoModeActive() || !legacyData || migratedSchoolsOcorrencias.has(schoolId)) return;
  migratedSchoolsOcorrencias.add(schoolId);
  try {
    const cleanSchoolId = sanitizeDocId(schoolId);
    const { registros, tratativasFamilia, ...configFields } = legacyData;
    const configPayload = sanitizeForFirestore({
      ...configFields,
      schoolId: cleanSchoolId,
      migratedFromLegacy: true,
      updatedAt: new Date().toISOString(),
    });
    if (isDemoModeActive()) {
      migratedSchoolsOcorrencias.delete(schoolId);
      return;
    }
    await setDoc(doc(db, 'schools', cleanSchoolId, 'module_config', 'ocorrencias'), configPayload, { merge: true });

    const regList = Array.isArray(registros) ? registros : [];
    const chunkSize = 400;
    for (let i = 0; i < regList.length; i += chunkSize) {
      if (isDemoModeActive()) {
        migratedSchoolsOcorrencias.delete(schoolId);
        return;
      }
      const batch = writeBatch(db);
      for (const reg of regList.slice(i, i + chunkSize)) {
        const regId = reg.id || `#OC-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const docId = sanitizeDocId(regId);
        batch.set(
          doc(db, 'schools', cleanSchoolId, 'ocorrencias', docId),
          sanitizeForFirestore({ ...reg, id: regId, schoolId: cleanSchoolId }),
          { merge: true }
        );
      }
      if (isDemoModeActive()) {
        migratedSchoolsOcorrencias.delete(schoolId);
        return;
      }
      await batch.commit();
    }

    const tratList = Array.isArray(tratativasFamilia) ? tratativasFamilia : [];
    for (let i = 0; i < tratList.length; i += chunkSize) {
      if (isDemoModeActive()) {
        migratedSchoolsOcorrencias.delete(schoolId);
        return;
      }
      const batch = writeBatch(db);
      for (let idx = 0; idx < tratList.slice(i, i + chunkSize).length; idx++) {
        const t = tratList[i + idx];
        const tId = t.id || `trat-${Date.now()}-${i + idx}`;
        const docId = sanitizeDocId(tId);
        batch.set(
          doc(db, 'schools', cleanSchoolId, 'tratativas_familia', docId),
          sanitizeForFirestore({ ...t, id: tId, schoolId: cleanSchoolId }),
          { merge: true }
        );
      }
      if (isDemoModeActive()) {
        migratedSchoolsOcorrencias.delete(schoolId);
        return;
      }
      await batch.commit();
    }
  } catch (err) {
    migratedSchoolsOcorrencias.delete(schoolId);
    console.warn('Migração em segundo plano de ocorrências adiada:', err);
  }
}

/**
 * Migra transparentemente um documento monolítico legado de Tablets (system_data/tablets)
 * para a arquitetura escalável em subcoleções (schools/{schoolId}/tablets_agendamentos/{id}).
 */
async function migrateLegacyTabletsToSubcollections(schoolId: string, legacyData: any): Promise<void> {
  if (isDemoModeActive() || !legacyData || migratedSchoolsTablets.has(schoolId)) return;
  migratedSchoolsTablets.add(schoolId);
  try {
    const cleanSchoolId = sanitizeDocId(schoolId);
    const { agendamentos, ...configFields } = legacyData;
    const configPayload = sanitizeForFirestore({
      ...configFields,
      schoolId: cleanSchoolId,
      migratedFromLegacy: true,
      updatedAt: new Date().toISOString(),
    });
    if (isDemoModeActive()) {
      migratedSchoolsTablets.delete(schoolId);
      return;
    }
    await setDoc(doc(db, 'schools', cleanSchoolId, 'module_config', 'tablets'), configPayload, { merge: true });

    const agList = Array.isArray(agendamentos) ? agendamentos : [];
    const chunkSize = 400;
    for (let i = 0; i < agList.length; i += chunkSize) {
      if (isDemoModeActive()) {
        migratedSchoolsTablets.delete(schoolId);
        return;
      }
      const batch = writeBatch(db);
      for (let idx = 0; idx < agList.slice(i, i + chunkSize).length; idx++) {
        const ag = agList[i + idx];
        const agId = ag.id || `ag-${sanitizeDocId(ag.data || 'dt')}-${sanitizeDocId(ag.aula || 'al')}-${i + idx}`;
        const docId = sanitizeDocId(agId);
        batch.set(
          doc(db, 'schools', cleanSchoolId, 'tablets_agendamentos', docId),
          sanitizeForFirestore({ ...ag, id: agId, schoolId: cleanSchoolId }),
          { merge: true }
        );
      }
      if (isDemoModeActive()) {
        migratedSchoolsTablets.delete(schoolId);
        return;
      }
      await batch.commit();
    }
  } catch (err) {
    migratedSchoolsTablets.delete(schoolId);
    console.warn('Migração em segundo plano de tablets adiada:', err);
  }
}

export const firestoreService = {
  clearReadCache(): void {
    collectionCache.clear();
    docCache.clear();
    inFlightRequests.clear();
    quotaExceededUntil = 0;
  },

  isQuotaCurrentlyExceeded(): boolean {
    return isWithinQuotaCooldown();
  },

  // === SCHOOLS (Unidades Escolares cadastradas no sistema SaaS) ===
  async getSchoolById(schoolId: string): Promise<School | null> {
    if (isDemoModeActive()) {
      const store = getDemoStore();
      return store.schools.find(s => s.id === schoolId) || store.schools[0] || null;
    }
    const cleanId = sanitizeDocId(schoolId);
    if (!cleanId) return null;
    const snap = await getDoc(doc(db, 'schools', cleanId));
    if (!snap.exists()) return null;
    return { id: snap.id, ...snap.data() } as School;
  },

  async getSchools(schoolIdHint?: string): Promise<School[]> {
    if (isDemoModeActive()) {
      return [...getDemoStore().schools];
    }
    const isMasterSession = isMasterAdminEmail(auth.currentUser?.email);
    const resolvedHint =
      schoolIdHint?.trim() ||
      (typeof window !== 'undefined' && window.localStorage.getItem('sigaescola_active_school_id')) ||
      DEFAULT_SCHOOL_ID;
    const cacheKey = isMasterSession ? 'schools:all' : `schools:${resolvedHint}`;
    const cached = getCachedCollection<School>(cacheKey);
    if (cached) return [...cached];
    if (isWithinQuotaCooldown()) return DEFAULT_SCHOOLS;

    return runDeduplicated(`col:${cacheKey}`, async () => {
      // Usuários escolares (não-Master) leem diretamente /schools/{schoolId} (evitando listagem aberta bloqueada em firestore.rules)
      if (!isMasterSession) {
        try {
          const ownSnap = await getDoc(doc(db, 'schools', sanitizeDocId(resolvedHint)));
          if (ownSnap.exists()) {
            const single = [{ id: ownSnap.id, ...ownSnap.data() } as School];
            setCachedCollection(cacheKey, single);
            return single;
          }
        } catch (e) {
          markQuotaExceededIfApplicable(e);
          console.warn(`Erro ao ler documento da escola /schools/${resolvedHint}:`, e);
        }
        return DEFAULT_SCHOOLS;
      }

      try {
        const snap = await getDocs(collection(db, 'schools'));
        const list: School[] = [];
        snap.forEach(d => {
          if (!isLegacyRemovedSchoolId(d.id)) {
            list.push({ id: d.id, ...d.data() } as School);
          }
        });
        if (list.length === 0) {
          return DEFAULT_SCHOOLS;
        }
        const sorted = list.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
        setCachedCollection(cacheKey, sorted);
        return sorted;
      } catch (e) {
        markQuotaExceededIfApplicable(e);
        console.warn('Erro ao buscar escolas do Firestore:', e);
        return DEFAULT_SCHOOLS;
      }
    });
  },

  async saveSchool(school: School): Promise<void> {
    syncSchoolArchivedYears(school);
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const idx = store.schools.findIndex(s => s.id === school.id);
      if (idx >= 0) store.schools[idx] = { ...school };
      else store.schools.push({ ...school });
      return;
    }
    const cleanId = sanitizeDocId(school.id);
    const path = `schools/${cleanId}`;
    try {
      const cleanData = sanitizeForFirestore({
        ...school,
        id: cleanId,
      });
      await setDoc(doc(db, 'schools', cleanId), cleanData, { merge: true });
      invalidateCollectionCache('schools');
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, path);
    }
  },

  async deleteSchool(schoolId: string): Promise<void> {
    if (isDemoModeActive()) {
      const store = getDemoStore();
      if (store.schools.length > 1) {
        store.schools = store.schools.filter(s => s.id !== schoolId);
      }
      return;
    }
    const cleanId = sanitizeDocId(schoolId);
    const path = `schools/${cleanId}`;
    try {
      await deleteDoc(doc(db, 'schools', cleanId));
      invalidateCollectionCache('schools');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, path);
    }
  },

  // === USERS (Isolamento por schoolId + Login Exclusivo Google + Solicitação com Aprovação) ===
  async getUsers(schoolId?: string, forceRefresh = false): Promise<UserAccount[]> {
    if (isDemoModeActive()) {
      return [...getDemoStore().users].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    }
    if (forceRefresh) {
      invalidateCollectionCache('users');
    }
    const list = await querySchoolScopedCollection<UserAccount>(
      'users',
      schoolId,
      (docId, raw) => ({ ...(raw as UserAccount), id: docId })
    );
    const cleaned = list.filter(
      u => !u.id.includes('cecilia') && !u.id.includes('usr-cec') && u.id !== 'usr-admin-arlindo' && u.id !== 'usr-master'
    );
    const filtered = schoolId
      ? cleaned.filter(u =>
          !u.isUniversal &&
          u.role !== 'super_admin' &&
          (u.schoolId || DEFAULT_SCHOOL_ID) === schoolId
        )
      : cleaned;

    // Deduplica pares (pré-cadastro + documento vinculado por UID) pelo mesmo e-mail Google DENTRO do mesmo ano letivo,
    // preservando o histórico da equipe de 2026 sem colidir com a equipe renovada/cadastrada em 2027.
    const linkedFromIds = new Set<string>();
    for (const u of filtered) {
      if (u.linkedFromId) linkedFromIds.add(u.linkedFromId);
    }

    const byEmailAndYear = new Map<string, UserAccount>();
    const withoutEmail: UserAccount[] = [];
    for (const u of filtered) {
      if (linkedFromIds.has(u.id)) continue;
      const normEmail = normalizeEmail(u.email);
      if (!normEmail) {
        withoutEmail.push(u);
        continue;
      }
      const effectiveYear = u.anoLetivo !== undefined ? normalizeAcademicYear(u.anoLetivo) : DEFAULT_ACADEMIC_YEAR;
      const dedupKey = `${normEmail}__${effectiveYear}`;
      const existing = byEmailAndYear.get(dedupKey);
      if (!existing) {
        byEmailAndYear.set(dedupKey, { ...u, email: normEmail });
      } else {
        const newHasUid = !!u.uid || u.id === u.uid;
        const oldHasUid = !!existing.uid || existing.id === existing.uid;
        if (newHasUid && !oldHasUid) {
          byEmailAndYear.set(dedupKey, { ...u, email: normEmail });
        }
      }
    }

    return [...Array.from(byEmailAndYear.values()), ...withoutEmail].sort((a, b) =>
      a.name.localeCompare(b.name, 'pt-BR')
    );
  },

  async resolveGoogleUserLogin(
    uid: string,
    rawEmail: string,
    displayName?: string | null,
    photoURL?: string | null
  ): Promise<{
    status: 'authorized' | 'pending' | 'needs_request' | 'error';
    authorized: boolean;
    user?: UserAccount;
    pendingUser?: UserAccount;
    firestoreDocId?: string;
    reason?: 'pending_approval' | 'needs_request' | 'permission_denied' | 'connection_error' | 'error';
    stage?: 'read_uid' | 'bootstrap_master' | 'auto_link_pre_reg';
    stageLabel?: string;
    errorCode?: string;
    errorDetails?: string;
    diagnosticPayload?: Record<string, any>;
    autoLinkWarning?: string;
  }> {
    const trimmedRawEmail = (rawEmail || '').trim();
    const normalizedEmail = normalizeEmail(trimmedRawEmail).trim().toLowerCase();
    if (!uid || !normalizedEmail) {
      return {
        status: 'error',
        authorized: false,
        reason: 'error',
        stage: 'read_uid',
        stageLabel: 'validação do e-mail Google',
      };
    }

    const STAGE_LABELS: Record<'read_uid' | 'bootstrap_master' | 'auto_link_pre_reg', string> = {
      read_uid: 'leitura do cadastro em users/{uid}',
      bootstrap_master: 'criação do perfil Master em users/{uid}',
      auto_link_pre_reg: 'vinculação automática do pré-cadastro em users/{uid}',
    };

    const nowIso = new Date().toISOString();
    const safePhotoURL =
      photoURL && photoURL.trim().length > 0 && photoURL.trim().length <= 500
        ? photoURL.trim()
        : undefined;

    const roleLabelFor = (role: string): string => {
      switch (role) {
        case 'super_admin': return 'Proprietário / Admin Universal (SaaS)';
        case 'admin_escola':
        case 'admin': return 'Administrador da Unidade Escolar';
        case 'gestao_paac':
        case 'gestao': return 'Coordenação Pedagógica / PAAC';
        case 'aoe': return 'Agente de Organização Escolar (AOE)';
        case 'professor': return 'Professor(a) / Docente';
        case 'pendente': return 'Aguardando Aprovação';
        default: return 'Usuário Escolar';
      }
    };

    let currentStage: 'read_uid' | 'bootstrap_master' | 'auto_link_pre_reg' = 'read_uid';

    try {
      // Consulta direta e exclusiva em /users/{uid}
      const uidRef = doc(db, 'users', uid);
      const uidSnap = await getDoc(uidRef);

      const SCHOOL_ASSIGNABLE_ROLES = new Set([
        'admin_escola',
        'admin',
        'gestao_paac',
        'gestao',
        'aoe',
        'professor',
      ]);

      type AutoLinkOutcome =
        | { kind: 'linked'; user: UserAccount; firestoreDocId: string }
        | { kind: 'not_found'; warning?: string }
        | {
            kind: 'link_error';
            preDocId: string;
            errorCode: string;
            errorMessage: string;
            isPermissionDenied: boolean;
            payload: Record<string, any>;
          };

      const isEligiblePreReg = (firestoreDocId: string, data: UserAccount): boolean => {
        if (!firestoreDocId || firestoreDocId === uid) return false;
        if (data.isUniversal === true || data.role === 'super_admin') return false;
        if (!data.role || !SCHOOL_ASSIGNABLE_ROLES.has(data.role)) return false;
        const emailMatch =
          typeof data.email === 'string' &&
          normalizeEmail(data.email).trim().toLowerCase() === normalizedEmail;
        if (!emailMatch) return false;
        const activeOk =
          (data.active === true || data.ativo === true) &&
          data.active !== false &&
          data.ativo !== false;
        if (!activeOk) return false;
        return Boolean(data.schoolId && String(data.schoolId).trim().length > 0);
      };

      const tryAutoLinkPreRegisteredUser = async (): Promise<AutoLinkOutcome> => {
        const foundMap = new Map<string, UserAccount>();
        let queryErrorNote: string | undefined;

        // Estratégia 1 (Principal): leitura direta por IDs determinísticos via allow get (não depende de allow list nem de índice)
        const deterministicIds = Array.from(
          new Set([
            buildDeterministicUserId(normalizedEmail, 2027),
            buildDeterministicUserId(normalizedEmail, 2026),
            buildDeterministicUserId(normalizedEmail, 2028),
            buildDeterministicUserId(normalizedEmail, 2025),
          ])
        ).filter(id => Boolean(id) && id !== uid);

        await Promise.all(
          deterministicIds.map(async candidateId => {
            try {
              const snap = await getDoc(doc(db, 'users', candidateId));
              if (snap.exists()) {
                foundMap.set(snap.id, snap.data() as UserAccount);
              }
            } catch {
              // Se o documento determinístico não existir, allow get retorna permission-denied — esperado e ignorado por candidato
            }
          })
        );

        // Estratégia 2 (Fallback): consulta por e-mail para pré-cadastros com ID não determinístico (ex.: usr-2027-...)
        const hasEligibleFromGet = Array.from(foundMap.entries()).some(([id, d]) =>
          isEligiblePreReg(id, d)
        );
        if (!hasEligibleFromGet) {
          const emailVariants = Array.from(
            new Set([normalizedEmail, trimmedRawEmail].filter(Boolean))
          );
          for (const emailVal of emailVariants) {
            try {
              const emailQuery = query(
                collection(db, 'users'),
                where('email', '==', emailVal)
              );
              const snap = await getDocs(emailQuery);
              snap.docs.forEach(docSnap => {
                foundMap.set(docSnap.id, docSnap.data() as UserAccount);
              });
              if (!snap.empty) break;
            } catch (qErr: any) {
              const qCode = String(qErr?.code || qErr?.message || 'query-error');
              queryErrorNote = `Consulta por e-mail (${emailVal}) retornou ${qCode}`;
              console.warn('[Auth] Fallback query de pré-cadastro falhou:', qErr);
            }
          }
        }

        const candidates = Array.from(foundMap.entries())
          .map(([firestoreDocId, data]) => ({ firestoreDocId, data }))
          .filter(({ firestoreDocId, data }) => isEligiblePreReg(firestoreDocId, data))
          .sort((a, b) => {
            const yearA = Number(a.data.anoLetivo) || 2026;
            const yearB = Number(b.data.anoLetivo) || 2026;
            if (yearA !== yearB) return yearB - yearA;
            return String(b.data.updatedAt || b.data.createdAt || '').localeCompare(
              String(a.data.updatedAt || a.data.createdAt || '')
            );
          });

        const chosen = candidates[0];
        if (!chosen) {
          return { kind: 'not_found', warning: queryErrorNote };
        }

        const preDocId = chosen.firestoreDocId;
        const preData = chosen.data;
        const resolvedSchoolId = String(preData.schoolId || DEFAULT_SCHOOL_ID).trim();
        const resolvedRole = preData.role;
        const resolvedRoleLabel = preData.roleLabel || roleLabelFor(resolvedRole);
        const resolvedAnoLetivo =
          preData.anoLetivo !== undefined &&
          preData.anoLetivo !== null &&
          String(preData.anoLetivo).trim() !== ''
            ? Number(preData.anoLetivo) || 2027
            : 2027;
        const resolvedDisciplines = Array.isArray(preData.disciplines)
          ? preData.disciplines.map(String)
          : [];
        const safeCreatedAt =
          typeof preData.createdAt === 'string' || typeof preData.createdAt === 'number'
            ? preData.createdAt
            : nowIso;

        const linkedPayload: Record<string, any> = {
          id: uid,
          uid,
          linkedFromId: preDocId,
          name: String(preData.name || displayName?.trim() || normalizedEmail.split('@')[0]).slice(0, 180),
          username: String(preData.username || normalizedEmail),
          email: normalizedEmail,
          role: resolvedRole,
          roleLabel: String(resolvedRoleLabel),
          schoolId: resolvedSchoolId,
          active: true,
          ativo: true,
          statusAprovacao: 'aprovado',
          isUniversal: false,
          isAeeSpecialist: preData.isAeeSpecialist === true,
          anoLetivo: resolvedAnoLetivo,
          disciplines: resolvedDisciplines,
          createdAt: safeCreatedAt,
          updatedAt: nowIso,
          lastLogin: nowIso,
        };
        if (safePhotoURL) linkedPayload.photoURL = safePhotoURL;
        if (preData.area) linkedPayload.area = String(preData.area);
        if (preData.weeklyLimit !== undefined && preData.weeklyLimit !== null) {
          linkedPayload.weeklyLimit = Number(preData.weeklyLimit) || 32;
        }
        if (preData.notes) linkedPayload.notes = String(preData.notes);

        currentStage = 'auto_link_pre_reg';
        try {
          // Executa EXCLUSIVAMENTE setDoc em /users/{uid} (nunca updateDoc no documento provisório preDocId)
          await setDoc(uidRef, linkedPayload);
          invalidateCollectionCache('users');

          return {
            kind: 'linked',
            user: linkedPayload as UserAccount,
            firestoreDocId: uid,
          };
        } catch (linkErr: any) {
          const rawCode = String(linkErr?.code || '').toLowerCase();
          const rawMsg = String(linkErr?.message || linkErr || '');
          const isPerm =
            rawCode.includes('permission-denied') ||
            rawMsg.toLowerCase().includes('missing or insufficient permissions');
          const uidDocData = uidSnap.exists() ? (uidSnap.data() as Record<string, any>) : null;
          const diagnosticInfo = {
            uidDocExists: uidSnap.exists(),
            uidDocRole: uidDocData?.role ?? null,
            uidDocActive: uidDocData?.active ?? null,
            preDocId,
            preDocSummary: {
              email: preData.email ?? null,
              role: preData.role ?? null,
              schoolId: preData.schoolId ?? null,
              active: preData.active ?? null,
              ativo: preData.ativo ?? null,
              isUniversal: preData.isUniversal ?? null,
              isAeeSpecialist: preData.isAeeSpecialist ?? null,
              anoLetivo: preData.anoLetivo ?? null,
            },
            sentPayload: linkedPayload,
          };
          console.error(
            `[Auth] Pré-cadastro ${preDocId} encontrado, mas setDoc em /users/${uid} falhou:`,
            linkErr,
            diagnosticInfo
          );
          return {
            kind: 'link_error',
            preDocId,
            errorCode: rawCode || 'auto-link-error',
            errorMessage: rawMsg,
            isPermissionDenied: isPerm,
            payload: diagnosticInfo,
          };
        }
      };

      if (uidSnap.exists()) {
        const firestoreDocId = uidSnap.id;
        const data = uidSnap.data() as UserAccount;
        const isPendingOrInactive =
          data.role === 'pendente' ||
          data.active === false ||
          data.ativo === false ||
          (data.active !== true && data.ativo !== true);

        // Caso B — Documento existe e está pendente ou inativo:
        // Só tenta auto-vínculo se ainda estiver em 'pendente' (nunca reativa conta já aprovada e desativada pelo Admin)
        if (isPendingOrInactive) {
          if (data.role === 'pendente') {
            const outcome = await tryAutoLinkPreRegisteredUser();
            if (outcome.kind === 'linked') {
              return {
                status: 'authorized',
                authorized: true,
                user: outcome.user,
                firestoreDocId: outcome.firestoreDocId,
              };
            }
            if (outcome.kind === 'link_error') {
              return {
                status: 'error',
                authorized: false,
                reason: outcome.isPermissionDenied ? 'permission_denied' : 'connection_error',
                stage: 'auto_link_pre_reg',
                stageLabel: `vinculação automática do pré-cadastro (${outcome.preDocId}) em users/${uid}`,
                errorCode: outcome.errorCode,
                errorDetails: outcome.errorMessage,
                diagnosticPayload: outcome.payload,
              };
            }
          }

          return {
            status: 'pending',
            authorized: false,
            reason: 'pending_approval',
            stage: 'read_uid',
            stageLabel: STAGE_LABELS.read_uid,
            firestoreDocId,
            pendingUser: {
              ...data,
              id: uid,
              uid,
              name: data.name || displayName?.trim() || normalizedEmail.split('@')[0],
              email: normalizedEmail,
              username: data.username || normalizedEmail,
              role: data.role || 'pendente',
              roleLabel: data.roleLabel || roleLabelFor(data.role || 'pendente'),
              schoolId: data.schoolId || DEFAULT_SCHOOL_ID,
              active: false,
              ativo: false,
            },
          };
        }

        // Caso A — Documento existe e está ativo: atualiza metadados seguros de login em segundo plano e libera acesso
        const safeLoginPatch: Record<string, string> = {
          uid,
          email: normalizedEmail,
          lastLogin: nowIso,
          updatedAt: nowIso,
        };
        if (!data.name && displayName?.trim()) {
          safeLoginPatch.name = displayName.trim().slice(0, 180);
        }
        if (safePhotoURL) {
          safeLoginPatch.photoURL = safePhotoURL;
        }

        const resolved: UserAccount = {
          ...data,
          id: uid,
          uid,
          name: data.name || displayName?.trim() || normalizedEmail.split('@')[0],
          email: normalizedEmail,
          username: data.username || normalizedEmail,
          photoURL: safePhotoURL || data.photoURL,
          roleLabel: data.roleLabel || roleLabelFor(data.role),
          active: true,
          ativo: true,
          updatedAt: nowIso,
          lastLogin: nowIso,
        };

        void setDoc(uidRef, safeLoginPatch, { merge: true }).catch(() => {});
        invalidateCollectionCache('users');
        return {
          status: 'authorized',
          authorized: true,
          user: resolved,
          firestoreDocId,
        };
      }

      // Bootstrap automático exclusivo do Proprietário Master Global caso /users/{uid} ainda não exista
      if (isMasterAdminEmail(normalizedEmail)) {
        currentStage = 'bootstrap_master';
        const masterUser: UserAccount = {
          id: uid,
          uid,
          name: (displayName?.trim() || 'Proprietário (Painel Master Global)').slice(0, 180),
          username: normalizedEmail,
          email: normalizedEmail,
          photoURL: safePhotoURL,
          role: 'super_admin',
          roleLabel: roleLabelFor('super_admin'),
          active: true,
          ativo: true,
          isUniversal: true,
          isAeeSpecialist: false,
          weeklyLimit: 32,
          disciplines: [],
          createdAt: nowIso,
          updatedAt: nowIso,
          lastLogin: nowIso,
        };
        const cleanMasterPayload = sanitizeForFirestore(masterUser) as Record<string, any>;
        await setDoc(uidRef, cleanMasterPayload, { merge: true });
        invalidateCollectionCache('users');
        return {
          status: 'authorized',
          authorized: true,
          user: masterUser,
          firestoreDocId: uid,
        };
      }

      // Verifica se já existe um pré-cadastro ativo criado pelo Admin/Master para este e-mail Google
      const outcome = await tryAutoLinkPreRegisteredUser();
      if (outcome.kind === 'linked') {
        return {
          status: 'authorized',
          authorized: true,
          user: outcome.user,
          firestoreDocId: outcome.firestoreDocId,
        };
      }
      if (outcome.kind === 'link_error') {
        return {
          status: 'error',
          authorized: false,
          reason: outcome.isPermissionDenied ? 'permission_denied' : 'connection_error',
          stage: 'auto_link_pre_reg',
          stageLabel: `vinculação automática do pré-cadastro (${outcome.preDocId}) em users/${uid}`,
          errorCode: outcome.errorCode,
          errorDetails: outcome.errorMessage,
          diagnosticPayload: outcome.payload,
        };
      }

      // Caso C — Documento /users/{uid} ainda não existe e não há pré-cadastro ativo: exibe formulário de solicitação de acesso
      return {
        status: 'needs_request',
        authorized: false,
        reason: 'needs_request',
        stage: 'read_uid',
        stageLabel: STAGE_LABELS.read_uid,
        autoLinkWarning: outcome.warning,
      };
    } catch (e: any) {
      markQuotaExceededIfApplicable(e);
      const rawCode = String(e?.code || '').toLowerCase();
      const rawMsg = String(e?.message || e || '');
      const lowerMsg = rawMsg.toLowerCase();
      console.error(`Erro ao consultar /users/{uid} no Firestore [${currentStage}]:`, e);

      const isPermissionDenied =
        rawCode.includes('permission-denied') ||
        lowerMsg.includes('missing or insufficient permissions') ||
        lowerMsg.includes('permission_denied');

      const isConnectionOrDbError =
        rawCode.includes('unavailable') ||
        rawCode.includes('not-found') ||
        rawCode.includes('failed-precondition') ||
        rawCode.includes('deadline-exceeded') ||
        rawCode.includes('resource-exhausted') ||
        lowerMsg.includes('client is offline') ||
        lowerMsg.includes('could not reach cloud firestore') ||
        lowerMsg.includes('database') ||
        lowerMsg.includes('network');

      return {
        status: 'error',
        authorized: false,
        reason: isPermissionDenied
          ? 'permission_denied'
          : isConnectionOrDbError
          ? 'connection_error'
          : 'error',
        stage: currentStage,
        stageLabel: STAGE_LABELS[currentStage],
        errorCode: rawCode || currentStage,
        errorDetails: `${currentStage}: ${rawMsg}`,
      };
    }
  },

  /**
   * Envia uma solicitação de acesso em /users/{uid} com role: 'pendente' e active: false (ano letivo 2027).
   * Executa EXCLUSIVAMENTE setDoc em /users/{uid}, sem gravação em audit_logs nem leitura de /schools.
   */
  async submitAccessRequest(params: {
    uid: string;
    name: string;
    email: string;
    schoolId: string;
    anoLetivo?: number;
  }): Promise<UserAccount> {
    const uid = params.uid;
    const normalizedEmail = (params.email || '').trim().toLowerCase();
    const cleanName = params.name.trim();
    const selectedSchoolId = (params.schoolId || '').trim() || DEFAULT_SCHOOL_ID;
    const resolvedAnoLetivo = params.anoLetivo ?? 2027;
    const nowIso = new Date().toISOString();

    const payload = {
      id: uid,
      uid: uid,
      name: cleanName,
      email: normalizedEmail,
      role: 'pendente' as const,
      schoolId: selectedSchoolId,
      anoLetivo: resolvedAnoLetivo,
      active: false,
      ativo: false,
      isUniversal: false,
      isAeeSpecialist: false,
      statusAprovacao: 'pendente',
      createdAt: nowIso,
      lastLogin: nowIso,
    };

    try {
      await setDoc(doc(db, 'users', uid), payload);
    } catch (err: any) {
      if (err && typeof err === 'object') {
        err.diagnosticPayload = payload;
      }
      throw err;
    }

    invalidateCollectionCache('users');

    return {
      ...payload,
      username: normalizedEmail,
      roleLabel: 'Aguardando Aprovação',
    };
  },

  /**
   * Aprova uma solicitação pendente via updateDoc em /users/{uid}, ativando o acesso com perfil, escola e ano letivo (padrão 2027).
   */
  async approvePendingUserAccess(params: {
    uid: string;
    role: 'admin_escola' | 'gestao_paac' | 'professor' | 'aoe';
    schoolId: string;
    roleLabel: string;
    anoLetivo?: number;
  }): Promise<string> {
    const updatedAt = new Date().toISOString();
    const resolvedAnoLetivo = params.anoLetivo ?? 2027;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const idx = store.users.findIndex(u => u.id === params.uid || u.uid === params.uid);
      if (idx >= 0) {
        store.users[idx] = {
          ...store.users[idx],
          role: params.role,
          roleLabel: params.roleLabel,
          schoolId: DEMO_SCHOOL_ID,
          anoLetivo: resolvedAnoLetivo,
          active: true,
          ativo: true,
          statusAprovacao: 'aprovado',
          updatedAt,
        };
      }
      return updatedAt;
    }

    const docId = params.uid.trim();
    const cleanSchoolId = (params.schoolId || '').trim() || DEFAULT_SCHOOL_ID;
    const path = `users/${docId}`;
    try {
      await updateDoc(doc(db, 'users', docId), {
        role: params.role,
        roleLabel: params.roleLabel,
        schoolId: cleanSchoolId,
        anoLetivo: resolvedAnoLetivo,
        active: true,
        ativo: true,
        statusAprovacao: 'aprovado',
        updatedAt,
      });
      invalidateCollectionCache('users');
      return updatedAt;
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, path);
    }
  },

  /**
   * Sincroniza simultaneamente { active, ativo, updatedAt } no Firestore ao alternar a chave Ativo/Inativo.
   */
  async setUserActiveStatus(userId: string, nextActive: boolean): Promise<string> {
    const updatedAt = new Date().toISOString();
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const idx = store.users.findIndex(u => u.id === userId || u.uid === userId);
      if (idx >= 0) {
        store.users[idx] = {
          ...store.users[idx],
          active: nextActive,
          ativo: nextActive,
          updatedAt,
        };
      }
      return updatedAt;
    }

    const docId = userId.trim();
    const path = `users/${docId}`;
    try {
      await updateDoc(doc(db, 'users', docId), {
        active: nextActive,
        ativo: nextActive,
        updatedAt,
      });
      invalidateCollectionCache('users');
      return updatedAt;
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, path);
    }
  },

  /**
   * Recusa e remove (deleteDoc) uma solicitação de acesso pendente em /users/{uid}.
   */
  async rejectPendingUserAccess(uid: string): Promise<void> {
    if (isDemoModeActive()) {
      const store = getDemoStore();
      store.users = store.users.filter(u => u.id !== uid && u.uid !== uid);
      return;
    }

    const docId = uid.trim();
    const path = `users/${docId}`;
    try {
      await deleteDoc(doc(db, 'users', docId));
      invalidateCollectionCache('users');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, path);
    }
  },

  async saveMasterDefaultSchool(uid: string, defaultSchoolId: string | null): Promise<void> {
    if (isDemoModeActive()) return;
    if (!uid) return;
    const cleanUid = uid.trim();
    const path = `users/${cleanUid}`;
    try {
      const cleanSchool = defaultSchoolId ? sanitizeDocId(defaultSchoolId) : null;
      await trackFirestoreWrite(
        setDoc(
          doc(db, 'users', cleanUid),
          sanitizeForFirestore({ defaultSchoolId: cleanSchool }),
          { merge: true }
        )
      );
      invalidateCollectionCache('users');
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, path);
    }
  },

  async getMasterUserDoc(): Promise<UserAccount | null> {
    if (isDemoModeActive()) return null;
    if (isWithinQuotaCooldown()) return null;
    try {
      const snap = await getDoc(doc(db, 'users', 'usr-master'));
      if (snap.exists()) {
        return { id: snap.id, ...snap.data() } as UserAccount;
      }
      return null;
    } catch (e) {
      markQuotaExceededIfApplicable(e);
      return null;
    }
  },

  async saveUser(user: UserAccount, schoolId?: string): Promise<void> {
    const normalizedEmail = user.email ? normalizeEmail(user.email).trim().toLowerCase() : undefined;
    const userId =
      user.id && user.id.trim().length > 0
        ? user.id.trim()
        : sanitizeDocId(buildDeterministicUserId(normalizedEmail || user.username, user.anoLetivo));
    const nowIso = new Date().toISOString();
    const isActive = user.active !== false && user.ativo !== false;

    if (isDemoModeActive()) {
      const store = getDemoStore();
      const idx = store.users.findIndex(u => u.id === userId || u.id === user.id);
      const copy: UserAccount = {
        ...user,
        id: userId,
        active: isActive,
        ativo: isActive,
        updatedAt: nowIso,
        schoolId: DEMO_SCHOOL_ID,
      };
      if (idx >= 0) store.users[idx] = copy;
      else store.users.push(copy);
      return;
    }
    const path = `users/${userId}`;
    try {
      const isMaster = userId === 'usr-master' || user.role === 'super_admin' || user.isUniversal === true;
      const cleanDefaultSchool = isMaster
        ? (user.defaultSchoolId ? sanitizeDocId(user.defaultSchoolId) : undefined)
        : undefined;
      const rawRecord: Record<string, any> = {
        ...user,
        id: userId,
        email: normalizedEmail,
        username: normalizedEmail || user.username,
        active: isActive,
        ativo: isActive,
        updatedAt: nowIso,
        schoolId: isMaster ? undefined : (user.schoolId || schoolId || DEFAULT_SCHOOL_ID),
        defaultSchoolId: cleanDefaultSchool,
        isUniversal: isMaster,
        isAeeSpecialist: user.isAeeSpecialist === true,
        disciplines: Array.isArray(user.disciplines)
          ? user.disciplines.map(String)
          : undefined,
      };
      delete rawRecord.pin;

      // Remove qualquer campo undefined ou null antes de gravar com setDoc determinístico
      const preSanitized = sanitizeForFirestore(rawRecord) as Record<string, any>;
      const sanitizedData: Record<string, any> = {};
      for (const [k, v] of Object.entries(preSanitized)) {
        if (v === undefined || v === null) continue;
        sanitizedData[k] = v;
      }
      sanitizedData.id = userId;

      await setDoc(doc(db, 'users', userId), sanitizedData);

      // Se o usuário já vinculou seu UID a partir de um pré-cadastro, mantém o documento original sincronizado
      if (user.linkedFromId && user.linkedFromId !== userId) {
        const cleanPreId = sanitizeDocId(user.linkedFromId);
        const mirroredData = {
          ...sanitizedData,
          id: cleanPreId,
          uid: user.uid || userId,
        };
        setDoc(doc(db, 'users', cleanPreId), mirroredData).catch(() => {});
      }

      invalidateCollectionCache('users');
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, path);
    }
  },

  async deleteUser(userId: string, linkedFromId?: string): Promise<void> {
    if (isDemoModeActive()) {
      const store = getDemoStore();
      store.users = store.users.filter(u => u.id !== userId && u.id !== linkedFromId);
      return;
    }
    const cleanId = sanitizeDocId(userId);
    const path = `users/${cleanId}`;
    try {
      await deleteDoc(doc(db, 'users', cleanId));
      if (linkedFromId && linkedFromId !== cleanId) {
        deleteDoc(doc(db, 'users', sanitizeDocId(linkedFromId))).catch(() => {});
      }
      invalidateCollectionCache('users');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, path);
    }
  },

  clearLocalUserSessionCache(): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      const exactKeys = [
        'school_users',
        'sigaescola_school_users',
        'sigaescola_user_session',
        'user_session',
        'eduscope_user_session',
      ];
      for (const key of exactKeys) {
        window.localStorage.removeItem(key);
      }
      const keysToRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (!k) continue;
        if (
          k.endsWith('_users') ||
          k.includes('school_users') ||
          k.includes('user_session') ||
          k.includes('cached_user')
        ) {
          keysToRemove.push(k);
        }
      }
      for (const k of keysToRemove) {
        window.localStorage.removeItem(k);
      }
    } catch {
      // ignora restrições de storage do navegador
    }
  },

  async resetUserLoginLink(
    targetUser: UserAccount
  ): Promise<{
    baseDocId: string;
    deletedCount: number;
    cleanAccount: UserAccount;
  }> {
    const normalizedEmail = normalizeEmail(targetUser.email || targetUser.username)
      .trim()
      .toLowerCase();
    if (!normalizedEmail) {
      throw new Error('Este usuário não possui e-mail Google cadastrado para reset de vínculo.');
    }
    if (
      targetUser.id === 'usr-master' ||
      targetUser.role === 'super_admin' ||
      targetUser.isUniversal === true ||
      isMasterAdminEmail(normalizedEmail)
    ) {
      throw new Error('A conta do Master Global é protegida e não pode ter o vínculo resetado.');
    }

    const buildCleanPreRegRecord = (baseId: string, source: Record<string, any>) => ({
      id: baseId,
      name: String(source.name || targetUser.name || normalizedEmail).trim().slice(0, 180),
      email: normalizedEmail,
      role: String(source.role || targetUser.role || 'professor').trim(),
      schoolId: String(source.schoolId || targetUser.schoolId || DEFAULT_SCHOOL_ID).trim(),
      area: typeof source.area === 'string' ? source.area.trim().slice(0, 120) : '',
      weeklyLimit:
        source.weeklyLimit !== undefined &&
        source.weeklyLimit !== null &&
        String(source.weeklyLimit).trim() !== '' &&
        Number.isFinite(Number(source.weeklyLimit))
          ? Number(source.weeklyLimit)
          : 32,
      disciplines: Array.isArray(source.disciplines)
        ? source.disciplines
            .map((d: unknown) => String(d).trim())
            .filter(Boolean)
            .slice(0, 40)
        : [],
      notes: typeof source.notes === 'string' ? source.notes.trim().slice(0, 1000) : '',
      active: true,
      ativo: true,
      isAeeSpecialist: source.isAeeSpecialist === true,
      isUniversal: false,
      createdAt: new Date().toISOString(),
    });

    if (isDemoModeActive()) {
      const store = getDemoStore();
      const baseId = buildDeterministicUserId(normalizedEmail, targetUser.anoLetivo);
      const cleanRecord = buildCleanPreRegRecord(baseId, targetUser as Record<string, any>);
      const cleanAccount: UserAccount = {
        ...cleanRecord,
        role: cleanRecord.role as UserAccount['role'],
        username: normalizedEmail,
        roleLabel: targetUser.roleLabel || cleanRecord.role,
      };
      store.users = store.users.filter(u => normalizeEmail(u.email || u.username) !== normalizedEmail);
      store.users.push(cleanAccount);
      this.clearLocalUserSessionCache();
      return { baseDocId: baseId, deletedCount: 1, cleanAccount };
    }

    if (!isMasterAdminEmail(auth.currentUser?.email)) {
      throw new Error('Ação restrita ao perfil Master Global.');
    }

    // Busca todos os documentos da coleção "users" correspondentes ao e-mail (normalizado em minúsculas)
    const matchedDocs = new Map<string, Record<string, any>>();
    try {
      const qExact = query(collection(db, 'users'), where('email', '==', normalizedEmail));
      const exactSnap = await getDocs(qExact);
      exactSnap.forEach(d => matchedDocs.set(d.id, d.data() as Record<string, any>));
    } catch {
      // prossegue para varredura completa autorizada ao Master
    }

    // Varredura completa (permitida ao Master Global) para capturar legados com maiúsculas ou espaços no e-mail
    const allSnap = await getDocs(collection(db, 'users'));
    allSnap.forEach(d => {
      const data = d.data() as Record<string, any>;
      const docEmail = normalizeEmail(data.email || data.username).trim().toLowerCase();
      if (docEmail === normalizedEmail) {
        matchedDocs.set(d.id, data);
      }
    });

    const entries = Array.from(matchedDocs.entries()).filter(
      ([docId, data]) =>
        docId !== 'usr-master' &&
        docId !== auth.currentUser?.uid &&
        data.role !== 'super_admin' &&
        data.isUniversal !== true
    );

    // ID determinístico garantido: doc(db, 'users', baseDocId) e campo interno id sempre idênticos
    const baseDocId = buildDeterministicUserId(normalizedEmail, targetUser.anoLetivo);

    // Escolhe os dados mais completos entre o registro alvo e os documentos encontrados
    const mergedSource: Record<string, any> = {
      ...targetUser,
      ...(entries[0]?.[1] || {}),
      ...(matchedDocs.get(baseDocId) || {}),
      ...(matchedDocs.get(targetUser.id) || {}),
    };

    // Exclui qualquer documento já vinculado (com uid preenchido) ou com ID diferente do ID determinístico base
    let deletedCount = 0;
    for (const [docId, data] of entries) {
      const hasUidFilled = typeof data.uid === 'string' && data.uid.trim().length > 0;
      const isDifferentFromBase = docId !== baseDocId;
      if (isDifferentFromBase || (hasUidFilled && docId === data.uid)) {
        await deleteDoc(doc(db, 'users', docId));
        deletedCount++;
      }
    }

    // Sobrescreve (sem merge) o documento base determinístico com registro 100% limpo
    const cleanPreRegDoc = buildCleanPreRegRecord(baseDocId, mergedSource);
    await setDoc(doc(db, 'users', baseDocId), cleanPreRegDoc);

    this.clearLocalUserSessionCache();
    invalidateCollectionCache('users');

    const cleanAccount: UserAccount = {
      ...cleanPreRegDoc,
      role: cleanPreRegDoc.role as UserAccount['role'],
      username: normalizedEmail,
      roleLabel: targetUser.roleLabel || cleanPreRegDoc.role,
    };

    return { baseDocId, deletedCount, cleanAccount };
  },

  async resetAllUserLoginLinks(
    targetUsers: UserAccount[]
  ): Promise<{
    resetUsersCount: number;
    deletedLinkedDocsCount: number;
    skippedCount: number;
  }> {
    if (!isDemoModeActive() && !isMasterAdminEmail(auth.currentUser?.email)) {
      throw new Error('Ação restrita ao perfil Master Global.');
    }

    const eligibleByEmail = new Map<string, UserAccount>();
    let skippedCount = 0;

    for (const u of targetUsers) {
      const normalizedEmail = normalizeEmail(u.email || u.username).trim().toLowerCase();
      if (
        !normalizedEmail ||
        u.id === 'usr-master' ||
        u.role === 'super_admin' ||
        u.isUniversal === true ||
        isMasterAdminEmail(normalizedEmail)
      ) {
        skippedCount++;
        continue;
      }
      if (!eligibleByEmail.has(normalizedEmail)) {
        eligibleByEmail.set(normalizedEmail, u);
      }
    }

    if (eligibleByEmail.size === 0) {
      this.clearLocalUserSessionCache();
      return { resetUsersCount: 0, deletedLinkedDocsCount: 0, skippedCount };
    }

    if (isDemoModeActive()) {
      let resetUsersCount = 0;
      for (const u of eligibleByEmail.values()) {
        await this.resetUserLoginLink(u);
        resetUsersCount++;
      }
      return { resetUsersCount, deletedLinkedDocsCount: resetUsersCount, skippedCount };
    }

    // Varredura única da coleção "users" (Master Global) para agrupar por e-mail normalizado
    const allSnap = await getDocs(collection(db, 'users'));
    const docsByEmail = new Map<string, Array<{ id: string; data: Record<string, any> }>>();
    allSnap.forEach(d => {
      const data = d.data() as Record<string, any>;
      if (
        d.id === 'usr-master' ||
        d.id === auth.currentUser?.uid ||
        data.role === 'super_admin' ||
        data.isUniversal === true
      ) {
        return;
      }
      const docEmail = normalizeEmail(data.email || data.username).trim().toLowerCase();
      if (!docEmail || isMasterAdminEmail(docEmail)) return;
      const bucket = docsByEmail.get(docEmail) || [];
      bucket.push({ id: d.id, data });
      docsByEmail.set(docEmail, bucket);
    });

    let resetUsersCount = 0;
    let deletedLinkedDocsCount = 0;

    for (const [normalizedEmail, targetUser] of eligibleByEmail.entries()) {
      const matches = docsByEmail.get(normalizedEmail) || [];
      const baseDocId = buildDeterministicUserId(normalizedEmail, targetUser.anoLetivo);

      const baseExisting = matches.find(m => m.id === baseDocId)?.data || {};
      const currentExisting = matches.find(m => m.id === targetUser.id)?.data || {};
      const source: Record<string, any> = {
        ...targetUser,
        ...(matches[0]?.data || {}),
        ...baseExisting,
        ...currentExisting,
      };

      for (const m of matches) {
        const hasUidFilled = typeof m.data.uid === 'string' && m.data.uid.trim().length > 0;
        if (m.id !== baseDocId || (hasUidFilled && m.id === m.data.uid)) {
          await deleteDoc(doc(db, 'users', m.id));
          deletedLinkedDocsCount++;
        }
      }

      const cleanPreRegDoc = {
        id: baseDocId,
        name: String(source.name || targetUser.name || normalizedEmail).trim().slice(0, 180),
        email: normalizedEmail,
        role: String(source.role || targetUser.role || 'professor').trim(),
        schoolId: String(source.schoolId || targetUser.schoolId || DEFAULT_SCHOOL_ID).trim(),
        area: typeof source.area === 'string' ? source.area.trim().slice(0, 120) : '',
        weeklyLimit:
          source.weeklyLimit !== undefined &&
          source.weeklyLimit !== null &&
          String(source.weeklyLimit).trim() !== '' &&
          Number.isFinite(Number(source.weeklyLimit))
            ? Number(source.weeklyLimit)
            : 32,
        disciplines: Array.isArray(source.disciplines)
          ? source.disciplines
              .map((d: unknown) => String(d).trim())
              .filter(Boolean)
              .slice(0, 40)
          : [],
        notes: typeof source.notes === 'string' ? source.notes.trim().slice(0, 1000) : '',
        active: true,
        ativo: true,
        isAeeSpecialist: source.isAeeSpecialist === true,
        isUniversal: false,
        createdAt: new Date().toISOString(),
      };

      await setDoc(doc(db, 'users', baseDocId), cleanPreRegDoc);
      resetUsersCount++;
    }

    this.clearLocalUserSessionCache();
    invalidateCollectionCache('users');

    return { resetUsersCount, deletedLinkedDocsCount, skippedCount };
  },

  // === CLASSES (Isolamento Multi-Tenant + Ano Letivo) ===
  async getClasses(schoolId?: string, academicYear?: number): Promise<SchoolClass[]> {
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const list = store.classesByYear?.[targetYear] ?? (targetYear === 2026 ? store.classes : []);
      return [...list].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    }
    const list = await querySchoolScopedCollection<SchoolClass>('classes', schoolId);
    return list
      .filter(c => matchesAcademicYear(c.anoLetivo, targetYear))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  },

  async saveClass(cls: SchoolClass, schoolId?: string, academicYear?: number): Promise<void> {
    const year = normalizeAcademicYear(cls.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    const targetSchoolId = isDemoModeActive() ? DEMO_SCHOOL_ID : (cls.schoolId || schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(targetSchoolId, year, 'Salvar turma')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      if (!store.classesByYear) store.classesByYear = { 2026: [...store.classes], 2027: [] };
      const yearList = [...(store.classesByYear[year] || [])];
      const copy: SchoolClass = { ...cls, schoolId: DEMO_SCHOOL_ID, anoLetivo: year };
      const idx = yearList.findIndex(c => c.id === copy.id);
      if (idx >= 0) yearList[idx] = copy;
      else yearList.push(copy);
      store.classesByYear[year] = yearList;
      if (year === getActiveAcademicYear()) {
        store.classes = [...yearList];
      }
      return;
    }
    const cleanId = sanitizeDocId(cls.id);
    const path = `classes/${cleanId}`;
    try {
      const withSchool = {
        ...cls,
        id: cleanId,
        schoolId: targetSchoolId,
        anoLetivo: year,
      };
      await setDoc(doc(db, 'classes', cleanId), sanitizeForFirestore(withSchool), { merge: true });
      invalidateCollectionCache('classes');
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, path);
    }
  },

  async deleteClass(clsId: string, academicYear?: number): Promise<void> {
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(undefined, targetYear, 'Excluir turma')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      if (!store.classesByYear) store.classesByYear = { 2026: [...store.classes], 2027: [] };
      store.classesByYear[targetYear] = (store.classesByYear[targetYear] || []).filter(c => c.id !== clsId);
      if (targetYear === getActiveAcademicYear()) {
        store.classes = [...store.classesByYear[targetYear]];
      }
      return;
    }
    const cleanId = sanitizeDocId(clsId);
    const path = `classes/${cleanId}`;
    try {
      await deleteDoc(doc(db, 'classes', cleanId));
      invalidateCollectionCache('classes');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, path);
    }
  },

  // === STUDENTS (Isolamento Multi-Tenant + Ano Letivo) ===
  async getStudents(schoolId?: string, academicYear?: number): Promise<Student[]> {
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const list = store.studentsByYear?.[targetYear] ?? (targetYear === 2026 ? store.students : []);
      return [...list].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    }
    const list = await querySchoolScopedCollection<Student>('students', schoolId);
    return list
      .filter(s => matchesAcademicYear(s.anoLetivo, targetYear))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  },

  async saveStudent(student: Student, schoolId?: string, academicYear?: number): Promise<void> {
    const year = normalizeAcademicYear(student.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    const targetSchoolId = isDemoModeActive() ? DEMO_SCHOOL_ID : (student.schoolId || schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(targetSchoolId, year, 'Salvar estudante')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      if (!store.studentsByYear) store.studentsByYear = { 2026: [...store.students], 2027: [] };
      const yearList = [...(store.studentsByYear[year] || [])];
      const copy: Student = { ...student, schoolId: DEMO_SCHOOL_ID, anoLetivo: year };
      const idx = yearList.findIndex(s => s.id === copy.id);
      if (idx >= 0) yearList[idx] = copy;
      else yearList.push(copy);
      store.studentsByYear[year] = yearList;
      if (year === getActiveAcademicYear()) {
        store.students = [...yearList];
      }
      return;
    }
    const cleanId = sanitizeDocId(student.id);
    const path = `students/${cleanId}`;
    try {
      const cleanData = sanitizeForFirestore({
        ...student,
        id: cleanId,
        schoolId: targetSchoolId,
        anoLetivo: year,
      });
      await setDoc(doc(db, 'students', cleanId), cleanData, { merge: true });
      invalidateCollectionCache('students');
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, path);
    }
  },

  async deleteStudent(studentId: string, academicYear?: number): Promise<void> {
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(undefined, targetYear, 'Excluir estudante')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      if (!store.studentsByYear) store.studentsByYear = { 2026: [...store.students], 2027: [] };
      store.studentsByYear[targetYear] = (store.studentsByYear[targetYear] || []).filter(s => s.id !== studentId);
      if (targetYear === getActiveAcademicYear()) {
        store.students = [...store.studentsByYear[targetYear]];
      }
      return;
    }
    const cleanId = sanitizeDocId(studentId);
    const path = `students/${cleanId}`;
    try {
      await deleteDoc(doc(db, 'students', cleanId));
      invalidateCollectionCache('students');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, path);
    }
  },

  /**
   * Remove definitivamente todos os estudantes de um ano letivo futuro (>= 2027) de uma escola específica.
   * Proteção estrita: nunca exclui documentos de 2026 nem documentos legados sem campo `anoLetivo`.
   */
  async purgeStudentsByAcademicYear(
    schoolId: string,
    targetYear: number
  ): Promise<{ deletedCount: number; deletedIds: string[] }> {
    const normalizedYear = normalizeAcademicYear(targetYear);
    if (normalizedYear <= DEFAULT_ACADEMIC_YEAR) {
      throw new Error('Operação bloqueada: a exclusão em lote de estudantes não é permitida para o ano letivo 2026.');
    }
    const targetSchoolId = isDemoModeActive()
      ? DEMO_SCHOOL_ID
      : (schoolId || DEFAULT_SCHOOL_ID);

    if (!assertAcademicYearWritable(targetSchoolId, normalizedYear, `Excluir todos os estudantes de ${normalizedYear}`)) {
      return { deletedCount: 0, deletedIds: [] };
    }

    if (isDemoModeActive()) {
      const store = getDemoStore();
      if (!store.studentsByYear) store.studentsByYear = { 2026: [...store.students], 2027: [] };
      const existing = store.studentsByYear[normalizedYear] || [];
      const deletedIds = existing.map(s => s.id);
      store.studentsByYear[normalizedYear] = [];
      if (getActiveAcademicYear() === normalizedYear) {
        store.students = [];
      }
      return { deletedCount: deletedIds.length, deletedIds };
    }

    const colRef = collection(db, 'students');
    const q = query(colRef, where('schoolId', '==', targetSchoolId));
    try {
      const snapshot = await getDocs(q);
      const docsToDelete: Array<{ id: string; ref: ReturnType<typeof doc> }> = [];
      snapshot.forEach(d => {
        const raw = d.data() as any;
        const docSchoolId = typeof raw?.schoolId === 'string' ? raw.schoolId.trim() : '';
        // Regra estrita: exige schoolId exato E anoLetivo explicitamente igual ao ano alvo (>= 2027)
        if (
          docSchoolId === targetSchoolId &&
          raw?.anoLetivo !== undefined &&
          raw?.anoLetivo !== null &&
          raw?.anoLetivo !== '' &&
          Number(raw.anoLetivo) === normalizedYear
        ) {
          docsToDelete.push({ id: d.id, ref: d.ref });
        }
      });

      const chunkSize = 450;
      for (let i = 0; i < docsToDelete.length; i += chunkSize) {
        const chunk = docsToDelete.slice(i, i + chunkSize);
        const batch = writeBatch(db);
        for (const item of chunk) {
          batch.delete(item.ref);
        }
        await trackFirestoreWrite(batch.commit());
      }

      invalidateCollectionCache('students');
      return {
        deletedCount: docsToDelete.length,
        deletedIds: docsToDelete.map(d => d.id),
      };
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `students?schoolId=${targetSchoolId}&anoLetivo=${normalizedYear}`);
      return { deletedCount: 0, deletedIds: [] };
    }
  },

  async batchSaveStudents(students: Student[], schoolId?: string, academicYear?: number): Promise<void> {
    if (!students || students.length === 0) return;
    const defaultYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const guardSchoolId = isDemoModeActive() ? DEMO_SCHOOL_ID : (schoolId || students[0]?.schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(guardSchoolId, defaultYear, 'Salvar lote de estudantes')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      if (!store.studentsByYear) store.studentsByYear = { 2026: [...store.students], 2027: [] };
      const byId = new Map((store.studentsByYear[defaultYear] || []).map(s => [s.id, s]));
      for (const s of students) {
        byId.set(s.id, { ...s, schoolId: DEMO_SCHOOL_ID, anoLetivo: defaultYear });
      }
      const nextList = Array.from(byId.values());
      store.studentsByYear[defaultYear] = nextList;
      if (defaultYear === getActiveAcademicYear()) {
        store.students = [...nextList];
      }
      return;
    }
    try {
      const chunkSize = 450;
      for (let i = 0; i < students.length; i += chunkSize) {
        const chunk = students.slice(i, i + chunkSize);
        const prepared = chunk.map(s => {
          const cleanId = sanitizeDocId(s.id);
          const cleanData = sanitizeForFirestore({
            ...s,
            id: cleanId,
            name: String(s.name || 'Estudante').trim().slice(0, 200) || 'Estudante',
            schoolId: String(s.schoolId || schoolId || DEFAULT_SCHOOL_ID).slice(0, 100),
            anoLetivo: normalizeAcademicYear(s.anoLetivo ?? defaultYear),
          });
          return { cleanId, cleanData };
        });
        try {
          const batch = writeBatch(db);
          for (const item of prepared) {
            batch.set(doc(db, 'students', item.cleanId), item.cleanData, { merge: true });
          }
          await batch.commit();
        } catch (batchErr) {
          // Fallback individual para impedir que um registro isolado bloqueie o lote
          for (const item of prepared) {
            try {
              await setDoc(doc(db, 'students', item.cleanId), item.cleanData, { merge: true });
            } catch (singleErr) {
              console.warn(`Erro ao salvar estudante ${item.cleanId} no Firestore:`, singleErr);
            }
          }
          markQuotaExceededIfApplicable(batchErr);
        }
      }
      invalidateCollectionCache('students');
    } catch (e) {
      markQuotaExceededIfApplicable(e);
      console.error('Erro ao salvar lote de estudantes no Firestore:', e);
    }
  },

  // === ATTENDANCE RECORDS (Isolamento Multi-Tenant + Ano Letivo + Formato Consolidado 2027+) ===
  // Para anoLetivo >= 2027: 1 documento por turma/dia (ID `${anoLetivo}_${classId}_${date}`, format: 'class_day_v2').
  // Para anoLetivo <= 2026: mantém 100% retrocompatibilidade com 1 documento por aluno/dia.
  buildConsolidatedAttendanceDocId(
    anoLetivo: number,
    schoolId: string,
    classId: string,
    dateStr: string
  ): string {
    const cleanYear = normalizeAcademicYear(anoLetivo);
    const cleanDate = (normalizeDateStr(dateStr) || dateStr || new Date().toISOString().split('T')[0]).slice(0, 40);
    const cleanClassId = String(classId || 'turma').trim();
    const cleanSchool = String(schoolId || DEFAULT_SCHOOL_ID).trim();
    const rawId =
      cleanSchool === DEFAULT_SCHOOL_ID
        ? `${cleanYear}_${cleanClassId}_${cleanDate}`
        : `${cleanYear}_${cleanSchool}_${cleanClassId}_${cleanDate}`;
    return sanitizeDocId(rawId);
  },

  expandAttendanceDocument(id: string, raw: any): AttendanceRecord[] {
    if (!raw || typeof raw !== 'object') return [];
    const cleanDate = normalizeDateStr(raw.date) || raw.date || '';
    const docSchoolId =
      typeof raw.schoolId === 'string' && raw.schoolId.trim() ? raw.schoolId.trim() : DEFAULT_SCHOOL_ID;
    const docYear = normalizeAcademicYear(raw.anoLetivo);

    // Formato consolidado 2027+: 1 documento por turma/dia contendo mapa `records`
    if (raw.format === 'class_day_v2' && raw.records && typeof raw.records === 'object') {
      const expanded: AttendanceRecord[] = [];
      for (const [entryKey, entryVal] of Object.entries(
        raw.records as Record<string, ConsolidatedAttendanceStudentEntry>
      )) {
        if (!entryVal || typeof entryVal !== 'object') continue;
        const studentId = String(entryVal.studentId || entryKey).trim();
        if (!studentId) continue;
        expanded.push({
          id: sanitizeDocId(`att-${docSchoolId}-${studentId}-${cleanDate}`),
          studentId,
          studentName: String(entryVal.studentName || 'Estudante'),
          classId: String(raw.classId || 'turma'),
          className: raw.className ? String(raw.className) : undefined,
          date: cleanDate,
          status: entryVal.status || 'presente',
          durationDays: entryVal.durationDays,
          justification: entryVal.justification,
          justificationDays: entryVal.justificationDays,
          justificationDayCurrent: entryVal.justificationDayCurrent,
          justificationDaysRemaining: entryVal.justificationDaysRemaining,
          justificationStartDate: entryVal.justificationStartDate,
          justificationEndDate: entryVal.justificationEndDate,
          medicalCertificate: entryVal.medicalCertificate,
          medicalDays: entryVal.medicalDays,
          medicalDayCurrent: entryVal.medicalDayCurrent,
          medicalDaysRemaining: entryVal.medicalDaysRemaining,
          medicalStartDate: entryVal.medicalStartDate,
          medicalEndDate: entryVal.medicalEndDate,
          isCountedAsAbsence: entryVal.isCountedAsAbsence,
          recordedBy: entryVal.recordedBy || raw.updatedBy || 'Equipe Escolar',
          recordedAt: entryVal.recordedAt || raw.updatedAt,
          schoolId: docSchoolId,
          anoLetivo: docYear,
        });
      }
      return expanded;
    }

    // Formato legado (2026): 1 documento por aluno/dia
    return [
      {
        id,
        ...(raw as AttendanceRecord),
        date: cleanDate,
      },
    ];
  },

  async getAttendanceRecords(date?: string, schoolId?: string, forceRefresh = false, academicYear?: number): Promise<AttendanceRecord[]> {
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const rawList = store.attendanceByYear?.[targetYear] ?? (targetYear === 2026 ? store.attendance : []);
      const deduped = deduplicateAttendanceRecords(rawList);
      return date ? deduped.filter(r => isSameDay(r.date, date)) : deduped;
    }
    if (forceRefresh) {
      invalidateCollectionCache('attendance_records');
    }
    const rawDocs = await querySchoolScopedCollection<any>(
      'attendance_records',
      schoolId,
      (id, raw) => ({ __docId: id, __raw: raw })
    );
    const flattened: AttendanceRecord[] = [];
    for (const item of rawDocs) {
      const expanded = firestoreService.expandAttendanceDocument(item.__docId, item.__raw);
      for (const rec of expanded) {
        if (matchesAcademicYear(rec.anoLetivo, targetYear)) {
          flattened.push(rec);
        }
      }
    }
    const deduped = deduplicateAttendanceRecords(flattened);
    if (date) {
      return deduped.filter(r => isSameDay(r.date, date));
    }
    return deduped;
  },

  /**
   * Consulta sob demanda (getDocs) com suporte a cache local IndexedDB + atualização via evento
   * `sigaescola-data-synced` (evita listener onSnapshot permanente em toda a coleção de frequência).
   */
  subscribeAttendanceRecords(
    schoolId: string,
    onUpdate: (records: AttendanceRecord[]) => void,
    academicYear?: number
  ): Unsubscribe {
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (isDemoModeActive()) {
      return subscribeDemoAttendance(onUpdate, undefined, targetYear);
    }
    if (!auth.currentUser || !auth.currentUser.emailVerified) {
      return () => {};
    }
    const targetSchoolId = schoolId || DEFAULT_SCHOOL_ID;
    let active = true;

    const loadOnDemand = (forceRefresh = false) => {
      if (isDemoModeActive()) return;
      firestoreService
        .getAttendanceRecords(undefined, targetSchoolId, forceRefresh, targetYear)
        .then(deduped => {
          if (active && !isDemoModeActive()) onUpdate(deduped);
        })
        .catch(err => {
          markQuotaExceededIfApplicable(err);
          console.warn('Erro ao consultar attendance_records sob demanda:', err);
        });
    };

    loadOnDemand(false);

    const handleSync = (ev: Event) => {
      if (!active || isDemoModeActive()) return;
      const detail = (ev as CustomEvent)?.detail || {};
      if (detail.scope === 'full' && detail.forceServer === true) {
        loadOnDemand(true);
      }
    };
    window.addEventListener('sigaescola-data-synced', handleSync);

    return () => {
      active = false;
      window.removeEventListener('sigaescola-data-synced', handleSync);
    };
  },

  async batchSaveAttendance(records: AttendanceRecord[], schoolId?: string, academicYear?: number): Promise<void> {
    if (!records || records.length === 0) return;
    const defaultYear = normalizeAcademicYear(academicYear ?? records[0]?.anoLetivo ?? getActiveAcademicYear());
    const guardSchoolId = isDemoModeActive() ? DEMO_SCHOOL_ID : (schoolId || records[0]?.schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(guardSchoolId, defaultYear, 'Lançar frequência')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      if (!store.attendanceByYear) store.attendanceByYear = { 2026: [...store.attendance], 2027: [] };
      const byId = new Map((store.attendanceByYear[defaultYear] || []).map(r => [r.id, r]));
      for (const r of records) {
        const cleanDate = normalizeDateStr(r.date) || r.date;
        byId.set(r.id, {
          ...r,
          date: cleanDate,
          schoolId: DEMO_SCHOOL_ID,
          anoLetivo: defaultYear,
          recordedAt: r.recordedAt || new Date().toISOString(),
        });
      }
      const nextList = deduplicateAttendanceRecords(Array.from(byId.values()));
      store.attendanceByYear[defaultYear] = nextList;
      if (defaultYear === getActiveAcademicYear()) {
        store.attendance = [...nextList];
      }
      notifyDemoAttendanceUpdated();
      return;
    }
    const targetSchoolId = String(schoolId || DEFAULT_SCHOOL_ID).trim().slice(0, 100) || DEFAULT_SCHOOL_ID;
    const fallbackDate = new Date().toISOString().split('T')[0];

    try {
      const legacyRecords: AttendanceRecord[] = [];
      const consolidatedRecords: AttendanceRecord[] = [];

      for (const r of records) {
        const recYear = normalizeAcademicYear(r.anoLetivo ?? defaultYear);
        if (recYear >= 2027) {
          consolidatedRecords.push({ ...r, anoLetivo: recYear });
        } else {
          legacyRecords.push({ ...r, anoLetivo: recYear });
        }
      }

      const docsToWrite: Array<{ cleanId: string; payload: Record<string, any> }> = [];

      // 1. Formato consolidado 2027+: 1 documento por turma/dia (`${anoLetivo}_${classId}_${date}`)
      if (consolidatedRecords.length > 0) {
        const grouped = new Map<string, ConsolidatedAttendanceDayDoc>();
        const nowIso = new Date().toISOString();

        for (const r of consolidatedRecords) {
          const recYear = normalizeAcademicYear(r.anoLetivo ?? defaultYear);
          const cleanDate = (normalizeDateStr(r.date) || r.date || fallbackDate).slice(0, 40);
          const cleanClassId = String(r.classId || r.className || 'turma').trim().slice(0, 128) || 'turma';
          const cleanSchoolId = String(r.schoolId || targetSchoolId).trim().slice(0, 100) || targetSchoolId;
          const docId = firestoreService.buildConsolidatedAttendanceDocId(
            recYear,
            cleanSchoolId,
            cleanClassId,
            cleanDate
          );

          const cleanStudentId = String(r.studentId || r.id).trim().slice(0, 128) || sanitizeDocId(r.id);
          const studentMapKey = sanitizeDocId(cleanStudentId);

          const entry: ConsolidatedAttendanceStudentEntry = {
            studentId: cleanStudentId,
            studentName: String(r.studentName || 'Estudante').trim().slice(0, 200) || 'Estudante',
            status: (String(r.status || 'presente').trim().slice(0, 40) || 'presente') as AttendanceRecord['status'],
            durationDays: r.durationDays,
            justification: r.justification,
            justificationDays: r.justificationDays,
            justificationDayCurrent: r.justificationDayCurrent,
            justificationDaysRemaining: r.justificationDaysRemaining,
            justificationStartDate: r.justificationStartDate,
            justificationEndDate: r.justificationEndDate,
            medicalCertificate: r.medicalCertificate,
            medicalDays: r.medicalDays,
            medicalDayCurrent: r.medicalDayCurrent,
            medicalDaysRemaining: r.medicalDaysRemaining,
            medicalStartDate: r.medicalStartDate,
            medicalEndDate: r.medicalEndDate,
            isCountedAsAbsence: r.isCountedAsAbsence,
            recordedBy: r.recordedBy || 'Equipe Escolar',
            recordedAt: r.recordedAt || nowIso,
          };

          const existingDoc = grouped.get(docId);
          if (existingDoc) {
            existingDoc.records[studentMapKey] = entry;
            if (r.className && !existingDoc.className) existingDoc.className = r.className;
            existingDoc.updatedBy = r.recordedBy || existingDoc.updatedBy;
            existingDoc.updatedAt = nowIso;
          } else {
            grouped.set(docId, {
              id: docId,
              format: 'class_day_v2',
              schoolId: cleanSchoolId,
              anoLetivo: recYear,
              classId: cleanClassId,
              className: r.className,
              date: cleanDate,
              records: { [studentMapKey]: entry },
              updatedBy: r.recordedBy || 'Equipe Escolar',
              updatedAt: nowIso,
            });
          }
        }

        for (const [cleanId, consolidatedDoc] of grouped.entries()) {
          docsToWrite.push({
            cleanId,
            payload: sanitizeForFirestore(consolidatedDoc),
          });
        }
      }

      // 2. Formato legado (2026): 1 documento por aluno/dia (preserva 100% do comportamento de 2026)
      for (const r of legacyRecords) {
        const cleanId = sanitizeDocId(r.id);
        const cleanDate = (normalizeDateStr(r.date) || r.date || fallbackDate).slice(0, 40);
        const cleanStudentId = String(r.studentId || cleanId).trim().slice(0, 128) || cleanId;
        const cleanClassId = String(r.classId || r.className || 'turma').trim().slice(0, 128) || 'turma';
        const cleanStatus = String(r.status || 'presente').trim().slice(0, 40) || 'presente';
        const cleanSchoolId = String(r.schoolId || targetSchoolId).trim().slice(0, 100) || targetSchoolId;

        docsToWrite.push({
          cleanId,
          payload: sanitizeForFirestore({
            ...r,
            id: cleanId,
            studentId: cleanStudentId,
            classId: cleanClassId,
            date: cleanDate,
            status: cleanStatus,
            schoolId: cleanSchoolId,
            anoLetivo: normalizeAcademicYear(r.anoLetivo ?? defaultYear),
            recordedAt: r.recordedAt || new Date().toISOString(),
          }),
        });
      }

      const chunkSize = 450;
      let failedCount = 0;
      let lastErr: unknown = null;

      for (let i = 0; i < docsToWrite.length; i += chunkSize) {
        const chunk = docsToWrite.slice(i, i + chunkSize);
        try {
          const batch = writeBatch(db);
          for (const item of chunk) {
            batch.set(doc(db, 'attendance_records', item.cleanId), item.payload, { merge: true });
          }
          await trackFirestoreWrite(batch.commit());
        } catch (batchErr) {
          lastErr = batchErr;
          markQuotaExceededIfApplicable(batchErr);
          for (const item of chunk) {
            try {
              await trackFirestoreWrite(
                setDoc(doc(db, 'attendance_records', item.cleanId), item.payload, { merge: true })
              );
            } catch (singleErr) {
              failedCount++;
              lastErr = singleErr;
              console.error(`Erro ao gravar frequência ${item.cleanId} no Firestore:`, singleErr);
            }
          }
        }
      }

      invalidateCollectionCache('attendance_records');
      if (failedCount > 0 && failedCount === docsToWrite.length) {
        throw lastErr || new Error('Não foi possível gravar os registros de frequência no Firestore.');
      }
    } catch (e) {
      markQuotaExceededIfApplicable(e);
      console.error('Erro ao salvar registros de chamada no Firestore:', e);
      throw e;
    }
  },

  async deleteAttendanceByDate(dateStr: string, classId?: string, schoolId?: string, academicYear?: number): Promise<number> {
    if (!dateStr) return 0;
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(schoolId, targetYear, 'Excluir chamada')) return 0;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      if (!store.attendanceByYear) store.attendanceByYear = { 2026: [...store.attendance], 2027: [] };
      const currentList = store.attendanceByYear[targetYear] || [];
      const before = currentList.length;
      const cleanClass = classId ? classId.trim().toLowerCase() : null;
      const nextList = currentList.filter(r => {
        if (!isSameDay(r.date, dateStr)) return true;
        if (!cleanClass) return false;
        const rcId = (r.classId || '').trim().toLowerCase();
        const rcName = (r.className || '').trim().toLowerCase();
        return rcId !== cleanClass && rcName !== cleanClass;
      });
      store.attendanceByYear[targetYear] = nextList;
      if (targetYear === getActiveAcademicYear()) {
        store.attendance = [...nextList];
      }
      notifyDemoAttendanceUpdated();
      return Math.max(0, before - nextList.length);
    }
    try {
      const colRef = collection(db, 'attendance_records');
      const targetSchoolId = schoolId || DEFAULT_SCHOOL_ID;
      const cleanDate = normalizeDateStr(dateStr) || dateStr.trim();
      let snap;
      try {
        snap = await getDocs(
          query(colRef, where('schoolId', '==', targetSchoolId), where('date', '==', cleanDate))
        );
      } catch (idxErr: any) {
        if (idxErr?.code === 'failed-precondition') {
          // Fallback Multi-Tenant seguro por índice simples (schoolId), filtrando a data em memória
          snap = await getDocs(query(colRef, where('schoolId', '==', targetSchoolId)));
        } else {
          throw idxErr;
        }
      }
      const toDelete: string[] = [];
      let deletedLogicalEntries = 0;
      const cleanClass = classId ? classId.trim().toLowerCase() : null;
      const expectedConsolidatedId =
        classId && targetYear >= 2027
          ? firestoreService
              .buildConsolidatedAttendanceDocId(targetYear, targetSchoolId, classId, cleanDate)
              .toLowerCase()
          : null;

      snap.forEach(d => {
        const data = d.data() as any;
        const docSchoolId = typeof data.schoolId === 'string' && data.schoolId.trim() ? data.schoolId.trim() : DEFAULT_SCHOOL_ID;
        if (docSchoolId !== targetSchoolId) return;
        if (!matchesAcademicYear(data.anoLetivo, targetYear)) return;
        const recordDate = normalizeDateStr(data.date) || data.date;
        const idMatchesDate = d.id.includes(cleanDate) || d.id.includes(dateStr);
        const dateMatches = isSameDay(recordDate, dateStr) || idMatchesDate;

        if (dateMatches) {
          const entryWeight =
            data.format === 'class_day_v2' && data.records && typeof data.records === 'object'
              ? Math.max(1, Object.keys(data.records).length)
              : 1;

          if (!cleanClass) {
            toDelete.push(d.id);
            deletedLogicalEntries += entryWeight;
          } else {
            const rClassId = String(data.classId || '').trim().toLowerCase();
            const rClassName = String(data.className || '').trim().toLowerCase();
            const normRId = rClassId.replace(/[^a-z0-9]/gi, '');
            const normRName = rClassName.replace(/[^a-z0-9]/gi, '');
            const normC = cleanClass.replace(/[^a-z0-9]/gi, '');
            const studentIdLower = String(data.studentId || '').toLowerCase();
            const isMarkerForClass =
              data.studentId === `cls-marker-${classId}` || (normC && studentIdLower === `cls-marker-${normC}`);
            const isPrefixForClass =
              d.id.startsWith(`att-cls-${classId}-`) || (normC && d.id.toLowerCase().startsWith(`att-cls-${normC}-`));
            const isConsolidatedMatch = expectedConsolidatedId && d.id.toLowerCase() === expectedConsolidatedId;

            if (
              rClassId === cleanClass ||
              rClassName === cleanClass ||
              (normC && (normRId === normC || normRName === normC)) ||
              isMarkerForClass ||
              isPrefixForClass ||
              isConsolidatedMatch
            ) {
              toDelete.push(d.id);
              deletedLogicalEntries += entryWeight;
            }
          }
        }
      });

      const chunkSize = 450;
      for (let i = 0; i < toDelete.length; i += chunkSize) {
        const chunk = toDelete.slice(i, i + chunkSize);
        const batch = writeBatch(db);
        for (const id of chunk) {
          batch.delete(doc(db, 'attendance_records', id));
        }
        await batch.commit();
      }
      invalidateCollectionCache('attendance_records');
      return deletedLogicalEntries;
    } catch (e) {
      markQuotaExceededIfApplicable(e);
      console.error('Erro ao excluir registros de chamada do Firestore por data:', e);
      return 0;
    }
  },

  // === ALERTS (Isolamento Multi-Tenant + Ano Letivo) ===
  async getAlerts(schoolId?: string, academicYear?: number): Promise<ParentAlert[]> {
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (isDemoModeActive()) {
      return getDemoStore().alerts
        .filter(a => matchesAcademicYear(a.anoLetivo, targetYear))
        .sort((a, b) => (b.sentAt || '').localeCompare(a.sentAt || ''));
    }
    const list = await querySchoolScopedCollection<ParentAlert>('alerts', schoolId);
    return list
      .filter(a => matchesAcademicYear(a.anoLetivo, targetYear))
      .sort((a, b) => (b.sentAt || '').localeCompare(a.sentAt || ''));
  },

  async saveAlert(alert: ParentAlert, schoolId?: string, academicYear?: number): Promise<void> {
    const year = normalizeAcademicYear(alert.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    const targetSchoolId = isDemoModeActive() ? DEMO_SCHOOL_ID : (alert.schoolId || schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(targetSchoolId, year, 'Salvar alerta')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const copy: ParentAlert = { ...alert, schoolId: DEMO_SCHOOL_ID, anoLetivo: year };
      const idx = store.alerts.findIndex(a => a.id === copy.id);
      if (idx >= 0) store.alerts[idx] = copy;
      else store.alerts.unshift(copy);
      return;
    }
    const cleanId = sanitizeDocId(alert.id);
    const path = `alerts/${cleanId}`;
    try {
      const withSchool = {
        ...alert,
        id: cleanId,
        schoolId: targetSchoolId,
        anoLetivo: year,
      };
      await setDoc(doc(db, 'alerts', cleanId), sanitizeForFirestore(withSchool), { merge: true });
      invalidateCollectionCache('alerts');
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, path);
    }
  },

  async deleteAlert(alertId: string): Promise<void> {
    if (!assertAcademicYearWritable(undefined, getActiveAcademicYear(), 'Excluir alerta')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      store.alerts = store.alerts.filter(a => a.id !== alertId);
      return;
    }
    const cleanId = sanitizeDocId(alertId);
    const path = `alerts/${cleanId}`;
    try {
      await deleteDoc(doc(db, 'alerts', cleanId));
      invalidateCollectionCache('alerts');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, path);
    }
  },

  // === INTERVENTIONS (Isolamento Multi-Tenant + Ano Letivo) ===
  async getInterventions(schoolId?: string, academicYear?: number): Promise<InterventionCase[]> {
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (isDemoModeActive()) {
      return getDemoStore().interventions.filter(i => matchesAcademicYear(i.anoLetivo, targetYear));
    }
    const list = await querySchoolScopedCollection<InterventionCase>('interventions', schoolId);
    return list.filter(i => matchesAcademicYear(i.anoLetivo, targetYear));
  },

  async saveIntervention(intervention: InterventionCase, schoolId?: string, academicYear?: number): Promise<void> {
    const year = normalizeAcademicYear(intervention.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    const targetSchoolId = isDemoModeActive() ? DEMO_SCHOOL_ID : (intervention.schoolId || schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(targetSchoolId, year, 'Salvar busca ativa')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const copy: InterventionCase = { ...intervention, schoolId: DEMO_SCHOOL_ID, anoLetivo: year };
      const idx = store.interventions.findIndex(i => i.id === copy.id);
      if (idx >= 0) store.interventions[idx] = copy;
      else store.interventions.unshift(copy);
      return;
    }
    const cleanId = sanitizeDocId(intervention.id);
    const path = `interventions/${cleanId}`;
    try {
      const withSchool = {
        ...intervention,
        id: cleanId,
        schoolId: targetSchoolId,
        anoLetivo: year,
      };
      await setDoc(doc(db, 'interventions', cleanId), sanitizeForFirestore(withSchool), { merge: true });
      invalidateCollectionCache('interventions');
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, path);
    }
  },

  async deleteIntervention(id: string): Promise<void> {
    if (!assertAcademicYearWritable(undefined, getActiveAcademicYear(), 'Excluir busca ativa')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      store.interventions = store.interventions.filter(i => i.id !== id);
      return;
    }
    const cleanId = sanitizeDocId(id);
    const path = `interventions/${cleanId}`;
    try {
      await deleteDoc(doc(db, 'interventions', cleanId));
      invalidateCollectionCache('interventions');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, path);
    }
  },

  // === GATE RECORDS (Tempo Real para a Portaria do Dia + Isolamento por Ano Letivo) ===
  async getGateRecords(date?: string, schoolId?: string, academicYear?: number): Promise<GateRecord[]> {
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (isDemoModeActive()) {
      const list = getDemoStore().gate.filter(g => matchesAcademicYear(g.anoLetivo, targetYear));
      const filtered = date ? list.filter(g => isSameDay(g.date, date)) : list;
      return filtered.sort((a, b) => {
        const dateA = normalizeDateStr(a.date) || a.date || '';
        const dateB = normalizeDateStr(b.date) || b.date || '';
        if (dateB !== dateA) return dateB.localeCompare(dateA);
        return (b.time || '').localeCompare(a.time || '');
      });
    }
    const list = await querySchoolScopedCollection<GateRecord>('gate_records', schoolId);
    const byYear = list.filter(g => matchesAcademicYear(g.anoLetivo, targetYear));
    const filtered = date ? byYear.filter(g => isSameDay(g.date, date)) : byYear;
    return filtered.sort((a, b) => {
      const dateA = normalizeDateStr(a.date) || a.date || '';
      const dateB = normalizeDateStr(b.date) || b.date || '';
      if (dateB !== dateA) return dateB.localeCompare(dateA);
      return (b.time || '').localeCompare(a.time || '');
    });
  },

  subscribeTodayGateRecords(
    schoolId: string | undefined,
    todayDateStr: string,
    onUpdate: (todayRecords: GateRecord[]) => void,
    academicYear?: number
  ): Unsubscribe {
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (isDemoModeActive()) {
      const normalizedToday = normalizeDateStr(todayDateStr) || todayDateStr;
      return subscribeDemoGate(onUpdate, normalizedToday, targetYear);
    }
    if (!auth.currentUser || !auth.currentUser.emailVerified) {
      return () => {};
    }
    const targetSchoolId = schoolId || DEFAULT_SCHOOL_ID;
    const normalizedToday = normalizeDateStr(todayDateStr) || todayDateStr;
    const colRef = collection(db, 'gate_records');
    const snapshotSourceKey = `gate_today:${targetSchoolId}:${targetYear}:${normalizedToday}`;

    let active = true;
    let currentUnsub: Unsubscribe = () => {};

    const handleSnapshot = (snapshot: any) => {
      if (!active || isDemoModeActive()) return;
      reportSnapshotPendingWrites(snapshotSourceKey, snapshot.metadata.hasPendingWrites);
      const list: GateRecord[] = [];
      snapshot.forEach((d: any) => {
        const raw = d.data() as any;
        const docDate = normalizeDateStr(raw?.date) || '';
        if (docDate !== normalizedToday) return;
        const docSchoolId =
          typeof raw?.schoolId === 'string' && raw.schoolId.trim()
            ? raw.schoolId.trim()
            : DEFAULT_SCHOOL_ID;
        if (docSchoolId !== targetSchoolId) return;
        if (!matchesAcademicYear(raw?.anoLetivo, targetYear)) return;
        list.push({
          id: d.id,
          ...(raw as GateRecord),
          date: docDate || normalizedToday,
          schoolId: docSchoolId,
        });
      });
      list.sort((a, b) => (b.time || '').localeCompare(a.time || ''));
      invalidateCollectionCache('gate_records');
      if (active && !isDemoModeActive()) {
        onUpdate(list);
      }
    };

    const attachListener = (useCompositeDateFilter: boolean) => {
      const q = useCompositeDateFilter
        ? query(colRef, where('schoolId', '==', targetSchoolId), where('date', '==', normalizedToday))
        : query(colRef, where('schoolId', '==', targetSchoolId));

      currentUnsub = onSnapshot(
        q,
        { includeMetadataChanges: true },
        handleSnapshot,
        err => {
          if (useCompositeDateFilter && (err as any)?.code === 'failed-precondition' && active) {
            currentUnsub();
            attachListener(false);
            return;
          }
          reportSnapshotPendingWrites(snapshotSourceKey, false);
          markQuotaExceededIfApplicable(err);
          console.warn('Erro no listener em tempo real da Portaria do dia:', err);
        }
      );
    };

    try {
      // Sempre exige filtro Multi-Tenant por schoolId; usa índice composto (schoolId + date) com fallback seguro por schoolId
      attachListener(true);

      return () => {
        active = false;
        reportSnapshotPendingWrites(snapshotSourceKey, false);
        currentUnsub();
      };
    } catch (e) {
      console.warn('Falha ao iniciar listener em tempo real da Portaria do dia:', e);
      return () => {};
    }
  },

  async saveGateRecord(record: GateRecord, schoolId?: string, academicYear?: number): Promise<void> {
    const year = normalizeAcademicYear(record.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    const targetSchoolId = isDemoModeActive() ? DEMO_SCHOOL_ID : (record.schoolId || schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(targetSchoolId, year, 'Salvar registro de entradas e saídas')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const copy: GateRecord = {
        ...record,
        date: normalizeDateStr(record.date) || record.date,
        schoolId: DEMO_SCHOOL_ID,
        anoLetivo: year,
      };
      const idx = store.gate.findIndex(g => g.id === copy.id);
      if (idx >= 0) store.gate[idx] = copy;
      else store.gate.unshift(copy);
      notifyDemoGateUpdated();
      return;
    }
    const cleanId = sanitizeDocId(record.id);
    const path = `gate_records/${cleanId}`;
    try {
      const withSchool = {
        ...record,
        id: cleanId,
        date: normalizeDateStr(record.date) || record.date,
        schoolId: targetSchoolId,
        anoLetivo: year,
      };
      await trackFirestoreWrite(
        setDoc(doc(db, 'gate_records', cleanId), sanitizeForFirestore(withSchool), { merge: true })
      );
      invalidateCollectionCache('gate_records');
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, path);
    }
  },

  async deleteGateRecord(id: string): Promise<void> {
    if (!assertAcademicYearWritable(undefined, getActiveAcademicYear(), 'Excluir registro de portaria')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      store.gate = store.gate.filter(g => g.id !== id);
      notifyDemoGateUpdated();
      return;
    }
    const cleanId = sanitizeDocId(id);
    const path = `gate_records/${cleanId}`;
    try {
      await trackFirestoreWrite(deleteDoc(doc(db, 'gate_records', cleanId)));
      invalidateCollectionCache('gate_records');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, path);
    }
  },

  // === OCORRÊNCIAS & MEDIAÇÃO (Arquitetura em Subcoleções + Isolamento por Ano Letivo) ===
  async getOcorrencias(schoolId?: string, forceRefresh = false, academicYear?: number): Promise<any | null> {
    if (isDemoModeActive()) {
      return { ...getDemoStore().ocorrencias, schoolId: DEMO_SCHOOL_ID, anoLetivo: DEMO_ACADEMIC_YEAR };
    }
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const cacheKey = `ocorrencias:${sId}:${targetYear}`;
    if (!forceRefresh) {
      const cached = getCachedDoc<any>(cacheKey);
      if (cached.hit) return cached.data;
    }
    if (isWithinQuotaCooldown()) return null;

    return runDeduplicated(`doc:${cacheKey}`, async () => {
      try {
        const [configSnap, registrosSnap, tratativasSnap] = await Promise.all([
          getDoc(doc(db, 'schools', sId, 'module_config', 'ocorrencias')),
          getDocs(collection(db, 'schools', sId, 'ocorrencias')),
          getDocs(collection(db, 'schools', sId, 'tratativas_familia')),
        ]);

        if (configSnap.exists() || !registrosSnap.empty || !tratativasSnap.empty) {
          const configData = configSnap.exists() ? configSnap.data() : {};
          const registros = registrosSnap.docs
            .map(d => ({ id: d.id, ...d.data() } as any))
            .filter(r => matchesAcademicYear(r.anoLetivo, targetYear));
          const tratativasFamilia = tratativasSnap.docs
            .map(d => ({ id: d.id, ...d.data() } as any))
            .filter(t => matchesAcademicYear(t.anoLetivo, targetYear));
          const assembled = {
            ...configData,
            registros,
            tratativasFamilia,
            schoolId: sId,
            anoLetivo: targetYear,
          };
          setCachedDoc(cacheKey, assembled);
          return assembled;
        }

        // Fallback retroativo apenas para o ciclo vigente 2026
        if (targetYear === DEFAULT_ACADEMIC_YEAR) {
          const legacyDocId = sId !== DEFAULT_SCHOOL_ID ? `ocorrencias_${sId}` : 'ocorrencias';
          const legacySnap = await getDoc(doc(db, 'system_data', legacyDocId));
          if (legacySnap.exists()) {
            const legacyData = legacySnap.data();
            setCachedDoc(cacheKey, legacyData);
            migrateLegacyOcorrenciasToSubcollections(sId, legacyData);
            return legacyData;
          }
        }

        setCachedDoc(cacheKey, null);
        return null;
      } catch (e) {
        markQuotaExceededIfApplicable(e);
        console.warn(`Erro ao carregar ocorrências (${sId}/${targetYear}) do Firestore:`, e);
        return null;
      }
    });
  },

  async saveOcorrenciaRecord(schoolId: string, record: any, academicYear?: number): Promise<void> {
    const year = normalizeAcademicYear(record?.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(schoolId, year, 'Salvar ocorrência')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const recId = record.id || `#OC-${Date.now()}`;
      const copy = { ...record, id: recId, anoLetivo: year };
      const idx = store.ocorrencias.registros.findIndex(r => r.id === recId);
      if (idx >= 0) store.ocorrencias.registros[idx] = copy;
      else store.ocorrencias.registros.unshift(copy);
      return;
    }
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const recId = record.id || `#OC-${Date.now()}`;
    const docId = sanitizeDocId(recId);
    const path = `schools/${sId}/ocorrencias/${docId}`;
    try {
      await setDoc(
        doc(db, 'schools', sId, 'ocorrencias', docId),
        sanitizeForFirestore({ ...record, id: recId, schoolId: sId, anoLetivo: year, updatedAt: new Date().toISOString() }),
        { merge: true }
      );
      invalidateDocCache(`ocorrencias:${sId}`);
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, path);
    }
  },

  async deleteOcorrenciaRecord(schoolId: string, recordId: string): Promise<void> {
    if (!assertAcademicYearWritable(schoolId, getActiveAcademicYear(), 'Excluir ocorrência')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      store.ocorrencias.registros = store.ocorrencias.registros.filter(r => r.id !== recordId);
      return;
    }
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const docId = sanitizeDocId(recordId);
    const path = `schools/${sId}/ocorrencias/${docId}`;
    try {
      await deleteDoc(doc(db, 'schools', sId, 'ocorrencias', docId));
      invalidateDocCache(`ocorrencias:${sId}`);
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, path);
    }
  },

  async saveTratativaFamilia(schoolId: string, tratativa: any, academicYear?: number): Promise<void> {
    const year = normalizeAcademicYear(tratativa?.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(schoolId, year, 'Salvar tratativa com a família')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const tId = tratativa.id || `trat-${Date.now()}`;
      const copy = { ...tratativa, id: tId, anoLetivo: year };
      const idx = store.ocorrencias.tratativasFamilia.findIndex(t => t.id === tId);
      if (idx >= 0) store.ocorrencias.tratativasFamilia[idx] = copy;
      else store.ocorrencias.tratativasFamilia.unshift(copy);
      return;
    }
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const tId = tratativa.id || `trat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const docId = sanitizeDocId(tId);
    const path = `schools/${sId}/tratativas_familia/${docId}`;
    try {
      await setDoc(
        doc(db, 'schools', sId, 'tratativas_familia', docId),
        sanitizeForFirestore({ ...tratativa, id: tId, schoolId: sId, anoLetivo: year, updatedAt: new Date().toISOString() }),
        { merge: true }
      );
      invalidateDocCache(`ocorrencias:${sId}`);
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, path);
    }
  },

  async saveOcorrenciasConfig(schoolId: string, config: any): Promise<void> {
    if (!assertAcademicYearWritable(schoolId, getActiveAcademicYear(), 'Alterar configurações de ocorrências')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const { registros: _r, tratativasFamilia: _t, ...cleanConfig } = config || {};
      store.ocorrencias = { ...store.ocorrencias, ...cleanConfig };
      return;
    }
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const path = `schools/${sId}/module_config/ocorrencias`;
    try {
      const { registros: _r, tratativasFamilia: _t, ...cleanConfig } = config || {};
      await setDoc(
        doc(db, 'schools', sId, 'module_config', 'ocorrencias'),
        sanitizeForFirestore({ ...cleanConfig, schoolId: sId, updatedAt: new Date().toISOString() }),
        { merge: true }
      );
      invalidateDocCache(`ocorrencias:${sId}`);
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, path);
    }
  },

  async saveOcorrencias(data: any, schoolId?: string, academicYear?: number): Promise<void> {
    const year = normalizeAcademicYear(data?.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(schoolId, year, 'Salvar ocorrências')) return;
    if (isDemoModeActive()) {
      getDemoStore().ocorrencias = { ...getDemoStore().ocorrencias, ...data };
      return;
    }
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const cacheKey = `ocorrencias:${sId}:${year}`;
    try {
      const { registros, tratativasFamilia, ...configFields } = data || {};
      await setDoc(
        doc(db, 'schools', sId, 'module_config', 'ocorrencias'),
        sanitizeForFirestore({ ...configFields, schoolId: sId, updatedAt: new Date().toISOString() }),
        { merge: true }
      );

      const regList = Array.isArray(registros) ? registros : [];
      const chunkSize = 400;
      for (let i = 0; i < regList.length; i += chunkSize) {
        const batch = writeBatch(db);
        for (const reg of regList.slice(i, i + chunkSize)) {
          const recId = reg.id || `#OC-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const docId = sanitizeDocId(recId);
          batch.set(
            doc(db, 'schools', sId, 'ocorrencias', docId),
            sanitizeForFirestore({ ...reg, id: recId, schoolId: sId, anoLetivo: normalizeAcademicYear(reg.anoLetivo ?? year) }),
            { merge: true }
          );
        }
        await batch.commit();
      }

      const tratList = Array.isArray(tratativasFamilia) ? tratativasFamilia : [];
      for (let i = 0; i < tratList.length; i += chunkSize) {
        const batch = writeBatch(db);
        for (let idx = 0; idx < tratList.slice(i, i + chunkSize).length; idx++) {
          const t = tratList[i + idx];
          const tId = t.id || `trat-${Date.now()}-${i + idx}`;
          const docId = sanitizeDocId(tId);
          batch.set(
            doc(db, 'schools', sId, 'tratativas_familia', docId),
            sanitizeForFirestore({ ...t, id: tId, schoolId: sId, anoLetivo: normalizeAcademicYear(t.anoLetivo ?? year) }),
            { merge: true }
          );
        }
        await batch.commit();
      }

      setCachedDoc(cacheKey, { ...data, schoolId: sId, anoLetivo: year });
    } catch (e) {
      markQuotaExceededIfApplicable(e);
      console.warn(`Erro ao salvar ocorrências (${sId}) no Firestore:`, e);
    }
  },

  // === TABLETS & AGENDAMENTOS (Arquitetura em Subcoleções + Isolamento por Ano Letivo) ===
  async getTablets(schoolId?: string, forceRefresh = false, academicYear?: number): Promise<any | null> {
    if (isDemoModeActive()) {
      return { ...getDemoStore().tablets, schoolId: DEMO_SCHOOL_ID, anoLetivo: DEMO_ACADEMIC_YEAR };
    }
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const cacheKey = `tablets:${sId}:${targetYear}`;
    if (!forceRefresh) {
      const cached = getCachedDoc<any>(cacheKey);
      if (cached.hit) return cached.data;
    }
    if (isWithinQuotaCooldown()) return null;

    return runDeduplicated(`doc:${cacheKey}`, async () => {
      try {
        const [configSnap, agSnap] = await Promise.all([
          getDoc(doc(db, 'schools', sId, 'module_config', 'tablets')),
          getDocs(collection(db, 'schools', sId, 'tablets_agendamentos')),
        ]);

        if (configSnap.exists() || !agSnap.empty) {
          const configData = configSnap.exists() ? configSnap.data() : {};
          const agendamentos = agSnap.docs
            .map(d => ({ id: d.id, ...d.data() } as any))
            .filter(ag => matchesAcademicYear(ag.anoLetivo, targetYear));
          const assembled = {
            ...configData,
            agendamentos,
            schoolId: sId,
            anoLetivo: targetYear,
          };
          setCachedDoc(cacheKey, assembled);
          return assembled;
        }

        // Fallback retroativo apenas para o ciclo vigente 2026 (preserva dados legados sem anoLetivo)
        if (targetYear === DEFAULT_ACADEMIC_YEAR) {
          const legacyDocId = sId !== DEFAULT_SCHOOL_ID ? `tablets_${sId}` : 'tablets';
          const legacySnap = await getDoc(doc(db, 'system_data', legacyDocId));
          if (legacySnap.exists()) {
            const legacyData = legacySnap.data();
            setCachedDoc(cacheKey, legacyData);
            migrateLegacyTabletsToSubcollections(sId, legacyData);
            return legacyData;
          }
        }

        setCachedDoc(cacheKey, null);
        return null;
      } catch (e) {
        markQuotaExceededIfApplicable(e);
        console.warn(`Erro ao carregar tablets (${sId}/${targetYear}) do Firestore:`, e);
        return null;
      }
    });
  },

  async saveTabletAgendamento(schoolId: string, agendamento: any, academicYear?: number): Promise<void> {
    const year = normalizeAcademicYear(agendamento?.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(schoolId, year, 'Salvar agendamento de equipamento')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const agId = agendamento.id || `ag-${Date.now()}`;
      const copy = { ...agendamento, id: agId, anoLetivo: year };
      const list = Array.isArray(store.tablets.agendamentos) ? store.tablets.agendamentos : [];
      const idx = list.findIndex((a: any) => a.id === agId);
      if (idx >= 0) list[idx] = copy;
      else list.unshift(copy);
      store.tablets = { ...store.tablets, agendamentos: list };
      return;
    }
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const agId = agendamento.id || `ag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const docId = sanitizeDocId(agId);
    const path = `schools/${sId}/tablets_agendamentos/${docId}`;
    try {
      await setDoc(
        doc(db, 'schools', sId, 'tablets_agendamentos', docId),
        sanitizeForFirestore({ ...agendamento, id: agId, schoolId: sId, anoLetivo: year, updatedAt: new Date().toISOString() }),
        { merge: true }
      );
      invalidateDocCache(`tablets:${sId}`);
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, path);
    }
  },

  async deleteTabletAgendamento(schoolId: string, agendamentoId: string): Promise<void> {
    if (!assertAcademicYearWritable(schoolId, getActiveAcademicYear(), 'Excluir agendamento de equipamento')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const list = Array.isArray(store.tablets.agendamentos) ? store.tablets.agendamentos : [];
      store.tablets = {
        ...store.tablets,
        agendamentos: list.filter((a: any) => a.id !== agendamentoId),
      };
      return;
    }
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const docId = sanitizeDocId(agendamentoId);
    const path = `schools/${sId}/tablets_agendamentos/${docId}`;
    try {
      await deleteDoc(doc(db, 'schools', sId, 'tablets_agendamentos', docId));
      invalidateDocCache(`tablets:${sId}`);
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, path);
    }
  },

  async saveTabletsConfig(schoolId: string, config: any): Promise<void> {
    if (!assertAcademicYearWritable(schoolId, getActiveAcademicYear(), 'Alterar configurações de equipamentos')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const { agendamentos: _a, ...cleanConfig } = config || {};
      store.tablets = { ...store.tablets, ...cleanConfig };
      return;
    }
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const path = `schools/${sId}/module_config/tablets`;
    try {
      const { agendamentos: _a, ...cleanConfig } = config || {};
      await setDoc(
        doc(db, 'schools', sId, 'module_config', 'tablets'),
        sanitizeForFirestore({ ...cleanConfig, schoolId: sId, updatedAt: new Date().toISOString() }),
        { merge: true }
      );
      invalidateDocCache(`tablets:${sId}`);
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, path);
    }
  },

  async saveTablets(data: any, schoolId?: string, academicYear?: number): Promise<void> {
    const year = normalizeAcademicYear(data?.anoLetivo ?? academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(schoolId, year, 'Salvar dados de equipamentos')) return;
    if (isDemoModeActive()) {
      getDemoStore().tablets = { ...getDemoStore().tablets, ...data };
      return;
    }
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const cacheKey = `tablets:${sId}:${year}`;
    try {
      const { agendamentos, ...configFields } = data || {};
      await setDoc(
        doc(db, 'schools', sId, 'module_config', 'tablets'),
        sanitizeForFirestore({ ...configFields, schoolId: sId, updatedAt: new Date().toISOString() }),
        { merge: true }
      );

      const agList = Array.isArray(agendamentos) ? agendamentos : [];
      const chunkSize = 400;
      for (let i = 0; i < agList.length; i += chunkSize) {
        const batch = writeBatch(db);
        for (let idx = 0; idx < agList.slice(i, i + chunkSize).length; idx++) {
          const ag = agList[i + idx];
          const agId = ag.id || `ag-${sanitizeDocId(ag.data || 'dt')}-${sanitizeDocId(ag.aula || 'al')}-${i + idx}`;
          const docId = sanitizeDocId(agId);
          batch.set(
            doc(db, 'schools', sId, 'tablets_agendamentos', docId),
            sanitizeForFirestore({ ...ag, id: agId, schoolId: sId, anoLetivo: normalizeAcademicYear(ag.anoLetivo ?? year) }),
            { merge: true }
          );
        }
        await batch.commit();
      }
      setCachedDoc(cacheKey, { ...data, schoolId: sId, anoLetivo: year });
    } catch (e) {
      markQuotaExceededIfApplicable(e);
      console.warn(`Erro ao salvar tablets (${sId}) no Firestore:`, e);
    }
  },

  // === CALENDÁRIO ESCOLAR LETIVO (Nuvem isolada por escola + anoLetivo) ===
  async getSchoolCalendar(schoolId?: string, academicYear?: number): Promise<SchoolCalendarConfig | null> {
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (isDemoModeActive()) {
      const store = getDemoStore();
      return store.calendarByYear?.[year] || (year === 2026 ? store.calendar : null);
    }
    const sId = schoolId || DEFAULT_SCHOOL_ID;
    const docId = getYearScopedSystemDocId('calendario', sId, DEFAULT_SCHOOL_ID, year, sanitizeDocId);
    const cacheKey = `system_data/${docId}`;
    const cached = getCachedDoc<SchoolCalendarConfig>(cacheKey);
    if (cached.hit) return cached.data;
    if (isWithinQuotaCooldown()) return null;

    return runDeduplicated(`doc:${cacheKey}`, async () => {
      try {
        const snap = await getDoc(doc(db, 'system_data', docId));
        if (snap.exists()) {
          const data = snap.data() as SchoolCalendarConfig;
          setCachedDoc(cacheKey, data);
          return data;
        }
        setCachedDoc(cacheKey, null);
        return null;
      } catch (e) {
        markQuotaExceededIfApplicable(e);
        console.warn(`Erro ao carregar calendário escolar (${docId}) do Firestore:`, e);
        return null;
      }
    });
  },

  async saveSchoolCalendar(calendar: SchoolCalendarConfig, schoolId?: string, academicYear?: number): Promise<void> {
    const year = normalizeAcademicYear(calendar.year ?? academicYear ?? getActiveAcademicYear());
    const sId = schoolId || calendar.schoolId || DEFAULT_SCHOOL_ID;
    if (!assertAcademicYearWritable(sId, year, 'Salvar calendário letivo')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const nextCal = { ...calendar, schoolId: DEMO_SCHOOL_ID, year, updatedAt: new Date().toISOString() };
      if (!store.calendarByYear) store.calendarByYear = {};
      store.calendarByYear[year] = nextCal;
      if (year === getActiveAcademicYear()) store.calendar = nextCal;
      return;
    }
    const docId = getYearScopedSystemDocId('calendario', sId, DEFAULT_SCHOOL_ID, year, sanitizeDocId);
    const cacheKey = `system_data/${docId}`;
    try {
      const payload = sanitizeForFirestore({
        ...calendar,
        year,
        anoLetivo: year,
        schoolId: sId,
        updatedAt: new Date().toISOString()
      });
      await setDoc(doc(db, 'system_data', docId), payload, { merge: true });
      setCachedDoc(cacheKey, payload);
    } catch (e) {
      markQuotaExceededIfApplicable(e);
      console.warn(`Erro ao salvar calendário escolar (${docId}) no Firestore:`, e);
    }
  },

  // === GRADE HORÁRIA DOCENTE (Isolada por escola + anoLetivo) ===
  async getTeacherSchedules(schoolId?: string, academicYear?: number): Promise<TeacherScheduleSlot[]> {
    if (isDemoModeActive()) {
      return [...getDemoStore().teacherSchedules];
    }
    const sId = schoolId || DEFAULT_SCHOOL_ID;
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    const docId = getYearScopedSystemDocId('grade_docente', sId, DEFAULT_SCHOOL_ID, year, sanitizeDocId);
    const cacheKey = `system_data/${docId}`;
    const cached = getCachedDoc<TeacherScheduleSlot[]>(cacheKey);
    if (cached.hit) return cached.data || [];
    if (isWithinQuotaCooldown()) return [];

    return runDeduplicated(`doc:${cacheKey}`, async () => {
      try {
        const snap = await getDoc(doc(db, 'system_data', docId));
        if (snap.exists()) {
          const data = snap.data();
          const slots = Array.isArray(data?.slots) ? data.slots : [];
          setCachedDoc(cacheKey, slots);
          return slots;
        }
        setCachedDoc(cacheKey, []);
        return [];
      } catch (e) {
        markQuotaExceededIfApplicable(e);
        console.warn(`Erro ao carregar grade docente (${docId}) do Firestore:`, e);
        return [];
      }
    });
  },

  async saveTeacherSchedules(slots: TeacherScheduleSlot[], schoolId?: string, academicYear?: number): Promise<void> {
    const sId = schoolId || DEFAULT_SCHOOL_ID;
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, year, 'Salvar grade docente')) return;
    if (isDemoModeActive()) {
      getDemoStore().teacherSchedules = [...slots];
      return;
    }
    const docId = getYearScopedSystemDocId('grade_docente', sId, DEFAULT_SCHOOL_ID, year, sanitizeDocId);
    const cacheKey = `system_data/${docId}`;
    try {
      await setDoc(doc(db, 'system_data', docId), sanitizeForFirestore({
        slots,
        schoolId: sId,
        anoLetivo: year,
        updatedAt: new Date().toISOString()
      }), { merge: true });
      setCachedDoc(cacheKey, slots);
    } catch (e) {
      markQuotaExceededIfApplicable(e);
      console.warn(`Erro ao salvar grade docente (${docId}) no Firestore:`, e);
    }
  },

  // === WORKSPACE DE GRADE CURRICULAR & GERADOR DE HORÁRIOS (Isolado por escola + anoLetivo) ===
  async getTimetableWorkspace(schoolId?: string, academicYear?: number): Promise<TimetableWorkspace | null> {
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (isDemoModeActive()) {
      const store = getDemoStore();
      return store.timetableWorkspaceByYear?.[year] || { ...store.timetableWorkspace, activeYear: year };
    }
    const sId = schoolId || DEFAULT_SCHOOL_ID;
    const docId = getYearScopedSystemDocId('timetable_workspace', sId, DEFAULT_SCHOOL_ID, year, sanitizeDocId);
    const cacheKey = `system_data/${docId}`;
    const cached = getCachedDoc<TimetableWorkspace>(cacheKey);
    if (cached.hit) return cached.data;
    if (isWithinQuotaCooldown()) return null;

    return runDeduplicated(`doc:${cacheKey}`, async () => {
      try {
        const snap = await getDoc(doc(db, 'system_data', docId));
        if (snap.exists()) {
          const data = snap.data() as TimetableWorkspace;
          setCachedDoc(cacheKey, data);
          return data;
        }
        setCachedDoc(cacheKey, null);
        return null;
      } catch (e) {
        markQuotaExceededIfApplicable(e);
        console.warn(`Erro ao carregar workspace de horários (${docId}) do Firestore:`, e);
        return null;
      }
    });
  },

  async saveTimetableWorkspace(workspace: TimetableWorkspace, schoolId?: string, academicYear?: number): Promise<void> {
    const year = normalizeAcademicYear(academicYear ?? workspace.activeYear ?? getActiveAcademicYear());
    const sId = schoolId || workspace.schoolId || DEFAULT_SCHOOL_ID;
    if (!assertAcademicYearWritable(sId, year, 'Salvar grade e horários')) return;
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const nextWs: TimetableWorkspace = {
        ...workspace,
        schoolId: DEMO_SCHOOL_ID,
        activeYear: year,
        updatedAt: new Date().toISOString(),
      };
      if (!store.timetableWorkspaceByYear) store.timetableWorkspaceByYear = {};
      store.timetableWorkspaceByYear[year] = nextWs;
      if (year === getActiveAcademicYear()) {
        store.timetableWorkspace = nextWs;
      }
      notifyDemoTimetableUpdated();
      return;
    }
    const docId = getYearScopedSystemDocId('timetable_workspace', sId, DEFAULT_SCHOOL_ID, year, sanitizeDocId);
    const cacheKey = `system_data/${docId}`;
    try {
      const payload = sanitizeForFirestore({
        ...workspace,
        activeYear: year,
        anoLetivo: year,
        schoolId: sId,
        updatedAt: new Date().toISOString(),
      });
      await trackFirestoreWrite(setDoc(doc(db, 'system_data', docId), payload, { merge: true }));
      setCachedDoc(cacheKey, payload);
    } catch (e) {
      markQuotaExceededIfApplicable(e);
      console.warn(`Erro ao salvar workspace de horários (${docId}) no Firestore:`, e);
    }
  },

  subscribeTimetableWorkspace(
    schoolId: string | undefined,
    onUpdate: (workspace: TimetableWorkspace) => void,
    academicYear?: number
  ): Unsubscribe {
    const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (isDemoModeActive()) {
      return subscribeDemoTimetable(ws => {
        if (ws) onUpdate(ws);
      }, year);
    }
    const sId = schoolId || DEFAULT_SCHOOL_ID;
    const docId = getYearScopedSystemDocId('timetable_workspace', sId, DEFAULT_SCHOOL_ID, year, sanitizeDocId);
    const cacheKey = `system_data/${docId}`;
    const snapshotSourceKey = `substitutions:${docId}`;

    try {
      const unsub = onSnapshot(
        doc(db, 'system_data', docId),
        { includeMetadataChanges: true },
        (snap) => {
          if (isDemoModeActive()) return;
          reportSnapshotPendingWrites(snapshotSourceKey, snap.metadata.hasPendingWrites);
          if (snap.exists()) {
            const data = snap.data() as TimetableWorkspace;
            if (data && data.criteriaByYear && Array.isArray(data.periods)) {
              setCachedDoc(cacheKey, data);
              if (!isDemoModeActive()) {
                onUpdate(data);
              }
            }
          }
        },
        (error) => {
          reportSnapshotPendingWrites(snapshotSourceKey, false);
          markQuotaExceededIfApplicable(error);
          console.warn(`Erro no listener em tempo real de Substituições (${docId}):`, error);
        }
      );
      return () => {
        reportSnapshotPendingWrites(snapshotSourceKey, false);
        unsub();
      };
    } catch (e) {
      console.warn('Falha ao iniciar listener de Substituições:', e);
      return () => {};
    }
  },

  // === TESTE DE CONEXÃO DIRETA COM O SERVIDOR ===
  async testConnection(): Promise<{ success: boolean; latencyMs: number; error?: string; quotaExceeded?: boolean; databaseId: string }> {
    if (isDemoModeActive()) {
      return {
        success: true,
        latencyMs: 1,
        quotaExceeded: false,
        databaseId: 'simulacao-local-2027 (Firebase bloqueado)',
      };
    }
    const start = performance.now();
    try {
      await getDocFromServer(doc(db, 'test', 'connection'));
      quotaExceededUntil = 0;
      const latencyMs = Math.round(performance.now() - start);
      return {
        success: true,
        latencyMs,
        quotaExceeded: false,
        databaseId: FIRESTORE_DATABASE_ID
      };
    } catch (error: any) {
      const latencyMs = Math.round(performance.now() - start);
      const quotaExceeded = markQuotaExceededIfApplicable(error);
      console.warn('Teste de conexão com Firestore falhou ou offline:', error);
      return {
        success: false,
        latencyMs,
        quotaExceeded,
        error: quotaExceeded
          ? 'Cota diária gratuita de leituras do Firebase Firestore excedida (HTTP 429 RESOURCE_EXHAUSTED). A cota gratuita é renovada automaticamente amanhã, ou você pode fazer upgrade imediato do banco de dados no Console do Firebase.'
          : (error?.message || String(error)),
        databaseId: FIRESTORE_DATABASE_ID
      };
    }
  },

  // === CARREGAMENTO TOTAL DIRETO DO FIREBASE (Isolado por Escola + Ano Letivo) ===
  async getAllDataDirectly(
    schoolId?: string,
    forceRefresh = false,
    onPriorityDataReady?: (priority: {
      schools: School[];
      classes: SchoolClass[];
      users: UserAccount[];
      alerts: ParentAlert[];
      interventions: InterventionCase[];
      ocorrencias: any | null;
      tablets: any | null;
    }) => void,
    academicYear?: number
  ): Promise<{
    success: boolean;
    quotaExceeded?: boolean;
    error?: string;
    schools: School[];
    classes: SchoolClass[];
    students: Student[];
    users: UserAccount[];
    alerts: ParentAlert[];
    attendance: AttendanceRecord[];
    interventions: InterventionCase[];
    gate: GateRecord[];
    ocorrencias: any | null;
    tablets: any | null;
    calendar: SchoolCalendarConfig | null;
    teacherSchedules: TeacherScheduleSlot[];
    timetableWorkspace: TimetableWorkspace | null;
    latencyMs: number;
    source: 'firebase_direct';
  }> {
    const start = performance.now();
    if (isDemoModeActive()) {
      const store = getDemoStore();
      const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
      const demoClasses = [...(store.classesByYear?.[targetYear] ?? (targetYear === 2026 ? store.classes : []))];
      const demoStudents = [...(store.studentsByYear?.[targetYear] ?? (targetYear === 2026 ? store.students : []))];
      const demoAttendance = [...(store.attendanceByYear?.[targetYear] ?? (targetYear === 2026 ? store.attendance : []))];
      const demoAlerts = store.alerts.filter(a => matchesAcademicYear(a.anoLetivo, targetYear));
      const demoInterventions = store.interventions.filter(i => matchesAcademicYear(i.anoLetivo, targetYear));
      const demoGate = store.gate.filter(g => matchesAcademicYear(g.anoLetivo, targetYear));
      const demoCalendar = store.calendarByYear?.[targetYear] ?? store.calendar;
      const demoWs = store.timetableWorkspaceByYear?.[targetYear] || {
        ...store.timetableWorkspace,
        activeYear: targetYear,
      };
      if (onPriorityDataReady) {
        try {
          onPriorityDataReady({
            schools: [...store.schools],
            classes: demoClasses,
            users: [...store.users],
            alerts: demoAlerts,
            interventions: demoInterventions,
            ocorrencias: { ...store.ocorrencias },
            tablets: { ...store.tablets },
          });
        } catch {
          // noop
        }
      }
      return {
        success: true,
        quotaExceeded: false,
        schools: [...store.schools],
        classes: demoClasses,
        students: demoStudents,
        users: [...store.users],
        alerts: demoAlerts,
        attendance: demoAttendance,
        interventions: demoInterventions,
        gate: demoGate,
        ocorrencias: { ...store.ocorrencias },
        tablets: { ...store.tablets },
        calendar: demoCalendar,
        teacherSchedules: [...store.teacherSchedules],
        timetableWorkspace: demoWs,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
        source: 'firebase_direct',
      };
    }
    const targetSchoolId = schoolId || DEFAULT_SCHOOL_ID;
    const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
    if (forceRefresh) {
      firestoreService.clearReadCache();
    } else if (isWithinQuotaCooldown()) {
      return {
        success: false,
        quotaExceeded: true,
        error: 'Cota diária gratuita de leituras do Firestore excedida.',
        schools: DEFAULT_SCHOOLS,
        classes: [],
        students: [],
        users: [],
        alerts: [],
        attendance: [],
        interventions: [],
        gate: [],
        ocorrencias: null,
        tablets: null,
        calendar: null,
        teacherSchedules: [],
        timetableWorkspace: null,
        latencyMs: 0,
        source: 'firebase_direct'
      };
    }

    const dedupeKey = `getAllDataDirectly:${targetSchoolId}:${targetYear}`;
    return runDeduplicated(dedupeKey, async () => {
      try {
        const priorityPromise = Promise.all([
          firestoreService.getSchools(targetSchoolId),
          firestoreService.getClasses(targetSchoolId, targetYear),
          firestoreService.getUsers(targetSchoolId),
          firestoreService.getAlerts(targetSchoolId, targetYear),
          firestoreService.getInterventions(targetSchoolId, targetYear),
          firestoreService.getOcorrencias(targetSchoolId, forceRefresh, targetYear),
          firestoreService.getTablets(targetSchoolId, forceRefresh, targetYear),
        ]).then(([schools, classes, users, alerts, interventions, ocorrencias, tablets]) => {
          if (!isDemoModeActive() && !isWithinQuotaCooldown() && onPriorityDataReady) {
            try {
              onPriorityDataReady({
                schools,
                classes,
                users,
                alerts,
                interventions,
                ocorrencias,
                tablets,
              });
            } catch (cbErr) {
              console.warn('Erro ao aplicar dados prioritários:', cbErr);
            }
          }
          return { schools, classes, users, alerts, interventions, ocorrencias, tablets };
        });

        const secondaryPromise = Promise.all([
          firestoreService.getStudents(targetSchoolId, targetYear),
          firestoreService.getAttendanceRecords(undefined, targetSchoolId, forceRefresh, targetYear),
          firestoreService.getGateRecords(undefined, targetSchoolId, targetYear),
          firestoreService.getSchoolCalendar(targetSchoolId, targetYear),
          firestoreService.getTeacherSchedules(targetSchoolId, targetYear),
          firestoreService.getTimetableWorkspace(targetSchoolId, targetYear),
        ]).then(([students, attendance, gate, calendar, teacherSchedules, timetableWorkspace]) => ({
          students,
          attendance,
          gate,
          calendar,
          teacherSchedules,
          timetableWorkspace,
        }));

        const [priority, secondary] = await Promise.all([priorityPromise, secondaryPromise]);

        if (isDemoModeActive()) {
          const store = getDemoStore();
          const demoClasses = [...(store.classesByYear?.[targetYear] ?? (targetYear === 2026 ? store.classes : []))];
          const demoStudents = [...(store.studentsByYear?.[targetYear] ?? (targetYear === 2026 ? store.students : []))];
          const demoAttendance = [...(store.attendanceByYear?.[targetYear] ?? (targetYear === 2026 ? store.attendance : []))];
          const demoAlerts = store.alerts.filter(a => matchesAcademicYear(a.anoLetivo, targetYear));
          const demoInterventions = store.interventions.filter(i => matchesAcademicYear(i.anoLetivo, targetYear));
          const demoGate = store.gate.filter(g => matchesAcademicYear(g.anoLetivo, targetYear));
          const demoCalendar = store.calendarByYear?.[targetYear] ?? store.calendar;
          const demoWs = store.timetableWorkspaceByYear?.[targetYear] || {
            ...store.timetableWorkspace,
            activeYear: targetYear,
          };
          return {
            success: true,
            quotaExceeded: false,
            schools: [...store.schools],
            classes: demoClasses,
            students: demoStudents,
            users: [...store.users],
            alerts: demoAlerts,
            attendance: demoAttendance,
            interventions: demoInterventions,
            gate: demoGate,
            ocorrencias: { ...store.ocorrencias },
            tablets: { ...store.tablets },
            calendar: demoCalendar,
            teacherSchedules: [...store.teacherSchedules],
            timetableWorkspace: demoWs,
            latencyMs: Math.max(1, Math.round(performance.now() - start)),
            source: 'firebase_direct',
          };
        }

        const latencyMs = Math.round(performance.now() - start);
        if (isWithinQuotaCooldown()) {
          return {
            success: false,
            quotaExceeded: true,
            error: 'Cota diária gratuita de leituras do Firestore excedida.',
            schools: DEFAULT_SCHOOLS,
            classes: [],
            students: [],
            users: [],
            alerts: [],
            attendance: [],
            interventions: [],
            gate: [],
            ocorrencias: null,
            tablets: null,
            calendar: null,
            teacherSchedules: [],
            timetableWorkspace: null,
            latencyMs,
            source: 'firebase_direct'
          };
        }

        return {
          success: true,
          quotaExceeded: false,
          schools: priority.schools,
          classes: priority.classes,
          students: secondary.students,
          users: priority.users,
          alerts: priority.alerts,
          attendance: secondary.attendance,
          interventions: priority.interventions,
          gate: secondary.gate,
          ocorrencias: priority.ocorrencias,
          tablets: priority.tablets,
          calendar: secondary.calendar,
          teacherSchedules: secondary.teacherSchedules,
          timetableWorkspace: secondary.timetableWorkspace,
          latencyMs,
          source: 'firebase_direct'
        };
      } catch (err: any) {
        const quotaExceeded = markQuotaExceededIfApplicable(err);
        if (quotaExceeded) {
          console.warn('Cota diária gratuita do Firebase Firestore excedida; operando temporariamente com cache local.');
        } else {
          console.error('Falha no carregamento direto do Firebase:', err);
        }
        const latencyMs = Math.round(performance.now() - start);
        return {
          success: false,
          quotaExceeded,
          error: err?.message || String(err),
          schools: DEFAULT_SCHOOLS,
          classes: [],
          students: [],
          users: [],
          alerts: [],
          attendance: [],
          interventions: [],
          gate: [],
          ocorrencias: null,
          tablets: null,
          calendar: null,
          teacherSchedules: [],
          timetableWorkspace: null,
          latencyMs,
          source: 'firebase_direct'
        };
      }
    });
  }
};
