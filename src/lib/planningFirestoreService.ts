import {
  collection,
  doc,
  getDocs,
  getDocsFromServer,
  setDoc,
  deleteDoc,
  Unsubscribe,
} from 'firebase/firestore';
import { db, auth, trackFirestoreWrite } from './firebase';
import { assertAcademicYearWritable, getActiveAcademicYear, normalizeAcademicYear } from './academicYearState';
import {
  PrioritizedCurriculumEntry,
  PlanningDeadline,
  PlanningDocument,
  TeacherAgendaEntry,
} from '../types';
import { DEMO_SCHOOL_ID, getDemoStore, isDemoModeActive } from './demoSimulationStore';
import { sanitizeDocId as sharedSanitizeDocId, sanitizeForFirestore } from './firestoreSanitizers';

const DEFAULT_SCHOOL_ID = 'ee-arlindo-silvestre';
const COLLECTION_MEMORY_TTL_MS = 3 * 60 * 1000;

interface MemoryCollectionCache {
  fetchedAt: number;
  items: any[];
}

const memoryCache = new Map<string, MemoryCollectionCache>();
const inflightFetches = new Map<string, Promise<any[]>>();

function sanitizeDocId(raw: string): string {
  return sharedSanitizeDocId(raw, { stripDots: true, fallbackPrefix: 'doc' });
}

function sanitizePayload<T>(obj: T): T {
  return sanitizeForFirestore(obj);
}

function cacheKey(scope: string, schoolId: string): string {
  return `eduscope_v1_${scope}_${sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID)}`;
}

function readDemoCollection<T>(scope: string): T[] {
  const store = getDemoStore();
  if (scope === 'curriculo_priorizado') return [...store.curricula] as unknown as T[];
  if (scope === 'planejamento_prazos') return [...store.deadlines] as unknown as T[];
  if (scope === 'planejamento_docs') return [...store.planningDocs] as unknown as T[];
  if (scope === 'agenda_docente') return [...store.agendaEntries] as unknown as T[];
  return [];
}

function writeDemoCollection<T>(scope: string, items: T[]): void {
  const store = getDemoStore();
  if (scope === 'curriculo_priorizado') store.curricula = [...items] as unknown as PrioritizedCurriculumEntry[];
  else if (scope === 'planejamento_prazos') store.deadlines = [...items] as unknown as PlanningDeadline[];
  else if (scope === 'planejamento_docs') store.planningDocs = [...items] as unknown as PlanningDocument[];
  else if (scope === 'agenda_docente') store.agendaEntries = [...items] as unknown as TeacherAgendaEntry[];
}

function readLocalCache<T>(scope: string, schoolId: string): T[] {
  if (isDemoModeActive()) {
    return readDemoCollection<T>(scope);
  }
  try {
    const raw = localStorage.getItem(cacheKey(scope, schoolId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalCache<T>(scope: string, schoolId: string, items: T[]): void {
  if (isDemoModeActive()) {
    if (schoolId !== DEMO_SCHOOL_ID) return;
    writeDemoCollection<T>(scope, items);
    return;
  }
  const key = cacheKey(scope, schoolId);
  memoryCache.set(key, { fetchedAt: Date.now(), items });
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Ignora quota localStorage cheia
  }
}

function reportFirestoreError(error: unknown, operation: string, path: string): void {
  const errMsg = error instanceof Error ? error.message : String(error);
  const info = {
    error: errMsg,
    operation,
    path,
    uid: auth.currentUser?.uid || null,
    emailVerified: auth.currentUser?.emailVerified || false,
  };
  console.warn('[PlanningFirestore]', JSON.stringify(info));
}

function dispatchSyncEvent(scope: string, detailExtra?: Record<string, unknown>): void {
  try {
    window.dispatchEvent(
      new CustomEvent('sigaescola-data-synced', {
        detail: { scope, ...(detailExtra || {}) },
      })
    );
  } catch {
    // noop
  }
}

/**
 * Consulta sob demanda (getDocs) com suporte a cache local (IndexedDB + memória + localStorage)
 * e deduplicação de requisições paralelas. Evita listeners onSnapshot desnecessários em dados
 * que mudam pouco durante o dia (Base Curricular, Prazos, Documentos e Agenda).
 */
async function fetchCollectionOnDemand<T extends { id?: string }>(
  collectionName: string,
  schoolId: string | undefined,
  forceServer = false
): Promise<T[]> {
  if (isDemoModeActive()) {
    return readDemoCollection<T>(collectionName);
  }
  const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
  const key = cacheKey(collectionName, sId);
  const path = `schools/${sId}/${collectionName}`;

  if (!forceServer) {
    const mem = memoryCache.get(key);
    if (mem && Date.now() - mem.fetchedAt < COLLECTION_MEMORY_TTL_MS) {
      return mem.items as T[];
    }
  }

  const inflightKey = `${key}:${forceServer ? 'server' : 'cache'}`;
  const existingPromise = inflightFetches.get(inflightKey);
  if (existingPromise) {
    return existingPromise as Promise<T[]>;
  }

  const promise = (async () => {
    try {
      const colRef = collection(db, 'schools', sId, collectionName);
      let snap;
      if (forceServer && (typeof navigator === 'undefined' || navigator.onLine)) {
        try {
          snap = await getDocsFromServer(colRef);
        } catch {
          snap = await getDocs(colRef);
        }
      } else {
        snap = await getDocs(colRef);
      }
      if (isDemoModeActive()) {
        return readDemoCollection<T>(collectionName);
      }
      const items = snap.docs.map(d => ({ ...(d.data() as T), id: d.id }));
      writeLocalCache(collectionName, sId, items);
      return items;
    } catch (e) {
      reportFirestoreError(e, 'list', path);
      return readLocalCache<T>(collectionName, sId);
    } finally {
      inflightFetches.delete(inflightKey);
    }
  })();

  inflightFetches.set(inflightKey, promise);
  return promise;
}

/**
 * Mantém a assinatura compatível `subscribe*(schoolId, onUpdate): Unsubscribe`, porém
 * operando sob demanda com `getDocs` + cache local e atualizando instantaneamente em
 * mutações locais ou quando o usuário aciona "Sincronizar Dados" (`scope: 'full'`).
 */
function createOnDemandCollectionSubscriber<T extends { id?: string }>(
  collectionName: string,
  eventScopes: string[],
  schoolId: string | undefined,
  onUpdate: (items: T[]) => void
): Unsubscribe {
  const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
  let active = true;

  // 1. Entrega instantânea do cache local para abertura sem latência
  const cached = readLocalCache<T>(collectionName, sId);
  if (cached.length > 0) {
    onUpdate(cached);
  }

  // 2. Consulta única sob demanda (aproveitando persistência IndexedDB quando offline)
  fetchCollectionOnDemand<T>(collectionName, sId, false).then(items => {
    if (active) {
      onUpdate(items);
    }
  });

  // 3. Reage a gravações locais ou ao botão manual "Sincronizar Dados"
  const handleSyncEvent = (ev: Event) => {
    if (!active) return;
    const detail = (ev as CustomEvent)?.detail || {};
    const scope = String(detail.scope || '');
    const forceServer = detail.forceServer === true;

    if (scope === 'full') {
      fetchCollectionOnDemand<T>(collectionName, sId, forceServer).then(items => {
        if (active) onUpdate(items);
      });
      return;
    }

    if (eventScopes.includes(scope)) {
      if (forceServer) {
        fetchCollectionOnDemand<T>(collectionName, sId, true).then(items => {
          if (active) onUpdate(items);
        });
      } else {
        onUpdate(readLocalCache<T>(collectionName, sId));
      }
    }
  };

  window.addEventListener('sigaescola-data-synced', handleSyncEvent);

  return () => {
    active = false;
    window.removeEventListener('sigaescola-data-synced', handleSyncEvent);
  };
}

export const planningFirestoreService = {
  // =========================================================================
  // 1. BASE DO GUIA DO CURRÍCULO PRIORIZADO (MASTER) — Sob demanda (getDocs)
  // =========================================================================
  getCachedCurricula(schoolId?: string): PrioritizedCurriculumEntry[] {
    return readLocalCache<PrioritizedCurriculumEntry>('curriculo_priorizado', schoolId || DEFAULT_SCHOOL_ID);
  },

  async fetchCurricula(schoolId?: string, forceServer = false): Promise<PrioritizedCurriculumEntry[]> {
    return fetchCollectionOnDemand<PrioritizedCurriculumEntry>('curriculo_priorizado', schoolId, forceServer);
  },

  subscribeCurricula(
    schoolId: string | undefined,
    onUpdate: (items: PrioritizedCurriculumEntry[]) => void
  ): Unsubscribe {
    return createOnDemandCollectionSubscriber<PrioritizedCurriculumEntry>(
      'curriculo_priorizado',
      ['planning', 'curriculo_priorizado'],
      schoolId,
      onUpdate
    );
  },

  async saveCurriculum(schoolId: string, entry: PrioritizedCurriculumEntry): Promise<PrioritizedCurriculumEntry> {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const targetYear = normalizeAcademicYear(entry.anoLetivo ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, targetYear, 'Salvar currículo priorizado')) {
      throw new Error(`Ano letivo ${targetYear} está arquivado (somente consulta).`);
    }
    const docId = sanitizeDocId(entry.id || `curr_${Date.now()}`);
    const now = new Date().toISOString();
    const payload: PrioritizedCurriculumEntry = {
      ...entry,
      id: docId,
      schoolId: sId,
      anoLetivo: normalizeAcademicYear(entry.anoLetivo ?? getActiveAcademicYear()),
      criadoEm: entry.criadoEm || now,
      atualizadoEm: now,
    };

    const existing = readLocalCache<PrioritizedCurriculumEntry>('curriculo_priorizado', sId);
    const merged = [payload, ...existing.filter(item => item.id !== docId)];
    writeLocalCache('curriculo_priorizado', sId, merged);
    dispatchSyncEvent('curriculo_priorizado');

    if (isDemoModeActive()) return payload;

    const path = `schools/${sId}/curriculo_priorizado/${docId}`;
    try {
      await trackFirestoreWrite(
        setDoc(doc(db, 'schools', sId, 'curriculo_priorizado', docId), sanitizePayload(payload), { merge: true })
      );
    } catch (e) {
      reportFirestoreError(e, 'write', path);
      throw e;
    }
    return payload;
  },

  async deleteCurriculum(schoolId: string, entryId: string): Promise<void> {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(sId, getActiveAcademicYear(), 'Excluir currículo priorizado')) {
      throw new Error('Ano letivo arquivado (somente consulta).');
    }
    const docId = sanitizeDocId(entryId);
    const existing = readLocalCache<PrioritizedCurriculumEntry>('curriculo_priorizado', sId);
    writeLocalCache('curriculo_priorizado', sId, existing.filter(item => item.id !== docId));
    dispatchSyncEvent('curriculo_priorizado');

    if (isDemoModeActive()) return;

    const path = `schools/${sId}/curriculo_priorizado/${docId}`;
    try {
      await trackFirestoreWrite(deleteDoc(doc(db, 'schools', sId, 'curriculo_priorizado', docId)));
    } catch (e) {
      reportFirestoreError(e, 'delete', path);
      throw e;
    }
  },

  // =========================================================================
  // 2. PRAZOS DA COORDENAÇÃO — Sob demanda (getDocs)
  // =========================================================================
  getCachedDeadlines(schoolId?: string): PlanningDeadline[] {
    return readLocalCache<PlanningDeadline>('planejamento_prazos', schoolId || DEFAULT_SCHOOL_ID);
  },

  async fetchDeadlines(schoolId?: string, forceServer = false): Promise<PlanningDeadline[]> {
    return fetchCollectionOnDemand<PlanningDeadline>('planejamento_prazos', schoolId, forceServer);
  },

  subscribeDeadlines(
    schoolId: string | undefined,
    onUpdate: (items: PlanningDeadline[]) => void
  ): Unsubscribe {
    return createOnDemandCollectionSubscriber<PlanningDeadline>(
      'planejamento_prazos',
      ['planning', 'planejamento_prazos'],
      schoolId,
      onUpdate
    );
  },

  async saveDeadline(schoolId: string, deadline: PlanningDeadline): Promise<PlanningDeadline> {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const targetYear = normalizeAcademicYear(deadline.anoLetivo ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, targetYear, 'Salvar prazo de planejamento')) {
      throw new Error(`Ano letivo ${targetYear} está arquivado (somente consulta).`);
    }
    const docId = sanitizeDocId(deadline.id || `prazo_${Date.now()}`);
    const payload: PlanningDeadline = {
      ...deadline,
      id: docId,
      schoolId: sId,
      anoLetivo: normalizeAcademicYear(deadline.anoLetivo ?? getActiveAcademicYear()),
      atualizadoEm: new Date().toISOString(),
    };

    const existing = readLocalCache<PlanningDeadline>('planejamento_prazos', sId);
    writeLocalCache('planejamento_prazos', sId, [payload, ...existing.filter(item => item.id !== docId)]);
    dispatchSyncEvent('planejamento_prazos');

    if (isDemoModeActive()) return payload;

    const path = `schools/${sId}/planejamento_prazos/${docId}`;
    try {
      await trackFirestoreWrite(
        setDoc(doc(db, 'schools', sId, 'planejamento_prazos', docId), sanitizePayload(payload), { merge: true })
      );
    } catch (e) {
      reportFirestoreError(e, 'write', path);
      throw e;
    }
    return payload;
  },

  async deleteDeadline(schoolId: string, deadlineId: string): Promise<void> {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(sId, getActiveAcademicYear(), 'Excluir prazo de planejamento')) {
      throw new Error('Ano letivo arquivado (somente consulta).');
    }
    const docId = sanitizeDocId(deadlineId);
    const existing = readLocalCache<PlanningDeadline>('planejamento_prazos', sId);
    writeLocalCache('planejamento_prazos', sId, existing.filter(item => item.id !== docId));
    dispatchSyncEvent('planejamento_prazos');

    if (isDemoModeActive()) return;

    const path = `schools/${sId}/planejamento_prazos/${docId}`;
    try {
      await trackFirestoreWrite(deleteDoc(doc(db, 'schools', sId, 'planejamento_prazos', docId)));
    } catch (e) {
      reportFirestoreError(e, 'delete', path);
      throw e;
    }
  },

  // =========================================================================
  // 3. DOCUMENTOS DE PLANEJAMENTO — Sob demanda (getDocs)
  // =========================================================================
  getCachedDocuments(schoolId?: string): PlanningDocument[] {
    return readLocalCache<PlanningDocument>('planejamento_docs', schoolId || DEFAULT_SCHOOL_ID);
  },

  async fetchDocuments(schoolId?: string, forceServer = false): Promise<PlanningDocument[]> {
    return fetchCollectionOnDemand<PlanningDocument>('planejamento_docs', schoolId, forceServer);
  },

  subscribeDocuments(
    schoolId: string | undefined,
    onUpdate: (items: PlanningDocument[]) => void
  ): Unsubscribe {
    return createOnDemandCollectionSubscriber<PlanningDocument>(
      'planejamento_docs',
      ['planning', 'planejamento_docs'],
      schoolId,
      onUpdate
    );
  },

  async saveDocument(schoolId: string, documentData: PlanningDocument): Promise<PlanningDocument> {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const targetYear = normalizeAcademicYear(documentData.anoLetivo ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, targetYear, 'Salvar documento de planejamento')) {
      throw new Error(`Ano letivo ${targetYear} está arquivado (somente consulta).`);
    }
    const docId = sanitizeDocId(documentData.id || `plan_${Date.now()}`);
    const now = new Date().toISOString();
    const payload: PlanningDocument = {
      ...documentData,
      id: docId,
      schoolId: sId,
      anoLetivo: normalizeAcademicYear(documentData.anoLetivo ?? getActiveAcademicYear()),
      criadoEm: documentData.criadoEm || now,
      atualizadoEm: now,
    };

    const existing = readLocalCache<PlanningDocument>('planejamento_docs', sId);
    writeLocalCache('planejamento_docs', sId, [payload, ...existing.filter(item => item.id !== docId)]);
    dispatchSyncEvent('planejamento_docs');

    if (isDemoModeActive()) return payload;

    const path = `schools/${sId}/planejamento_docs/${docId}`;
    try {
      await trackFirestoreWrite(
        setDoc(doc(db, 'schools', sId, 'planejamento_docs', docId), sanitizePayload(payload), { merge: true })
      );
    } catch (e) {
      reportFirestoreError(e, 'write', path);
      throw e;
    }
    return payload;
  },

  async deleteDocument(schoolId: string, documentId: string): Promise<void> {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(sId, getActiveAcademicYear(), 'Excluir documento de planejamento')) {
      throw new Error('Ano letivo arquivado (somente consulta).');
    }
    const docId = sanitizeDocId(documentId);
    const existing = readLocalCache<PlanningDocument>('planejamento_docs', sId);
    writeLocalCache('planejamento_docs', sId, existing.filter(item => item.id !== docId));
    dispatchSyncEvent('planejamento_docs');

    if (isDemoModeActive()) return;

    const path = `schools/${sId}/planejamento_docs/${docId}`;
    try {
      await trackFirestoreWrite(deleteDoc(doc(db, 'schools', sId, 'planejamento_docs', docId)));
    } catch (e) {
      reportFirestoreError(e, 'delete', path);
      throw e;
    }
  },

  // =========================================================================
  // 4. AGENDA DOCENTE LIVRE — Sob demanda (getDocs)
  // =========================================================================
  getCachedAgenda(schoolId?: string): TeacherAgendaEntry[] {
    return readLocalCache<TeacherAgendaEntry>('agenda_docente', schoolId || DEFAULT_SCHOOL_ID);
  },

  async fetchAgenda(schoolId?: string, forceServer = false): Promise<TeacherAgendaEntry[]> {
    return fetchCollectionOnDemand<TeacherAgendaEntry>('agenda_docente', schoolId, forceServer);
  },

  subscribeAgenda(
    schoolId: string | undefined,
    onUpdate: (items: TeacherAgendaEntry[]) => void
  ): Unsubscribe {
    return createOnDemandCollectionSubscriber<TeacherAgendaEntry>(
      'agenda_docente',
      ['agenda_docente'],
      schoolId,
      onUpdate
    );
  },

  async saveAgendaEntry(schoolId: string, entry: TeacherAgendaEntry): Promise<TeacherAgendaEntry> {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const targetYear = normalizeAcademicYear(entry.anoLetivo ?? getActiveAcademicYear());
    if (!assertAcademicYearWritable(sId, targetYear, 'Salvar agenda docente')) {
      throw new Error(`Ano letivo ${targetYear} está arquivado (somente consulta).`);
    }
    const docId = sanitizeDocId(entry.id || `agdoc_${Date.now()}`);
    const now = new Date().toISOString();
    const payload: TeacherAgendaEntry = {
      ...entry,
      id: docId,
      schoolId: sId,
      anoLetivo: normalizeAcademicYear(entry.anoLetivo ?? getActiveAcademicYear()),
      criadoEm: entry.criadoEm || now,
      atualizadoEm: now,
    };

    const existing = readLocalCache<TeacherAgendaEntry>('agenda_docente', sId);
    writeLocalCache('agenda_docente', sId, [payload, ...existing.filter(item => item.id !== docId)]);
    dispatchSyncEvent('agenda_docente');

    if (isDemoModeActive()) return payload;

    const path = `schools/${sId}/agenda_docente/${docId}`;
    try {
      await trackFirestoreWrite(
        setDoc(doc(db, 'schools', sId, 'agenda_docente', docId), sanitizePayload(payload), { merge: true })
      );
    } catch (e) {
      reportFirestoreError(e, 'write', path);
      throw e;
    }
    return payload;
  },

  async deleteAgendaEntry(schoolId: string, entryId: string): Promise<void> {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(sId, getActiveAcademicYear(), 'Excluir registro de agenda docente')) {
      throw new Error('Ano letivo arquivado (somente consulta).');
    }
    const docId = sanitizeDocId(entryId);
    const existing = readLocalCache<TeacherAgendaEntry>('agenda_docente', sId);
    writeLocalCache('agenda_docente', sId, existing.filter(item => item.id !== docId));
    dispatchSyncEvent('agenda_docente');

    if (isDemoModeActive()) return;

    const path = `schools/${sId}/agenda_docente/${docId}`;
    try {
      await trackFirestoreWrite(deleteDoc(doc(db, 'schools', sId, 'agenda_docente', docId)));
    } catch (e) {
      reportFirestoreError(e, 'delete', path);
      throw e;
    }
  },
};

