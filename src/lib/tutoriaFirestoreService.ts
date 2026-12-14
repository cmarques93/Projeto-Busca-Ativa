import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  onSnapshot,
  runTransaction,
  setDoc,
  Unsubscribe,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, trackFirestoreWrite } from './firebase';
import {
  Student,
  TutoriaCicloConfig,
  TutoriaCicloStatus,
  TutoriaEscolha,
  TutoriaRegistro,
  TutoriaVaga,
  UserSession,
} from '../types';
import {
  DEMO_SCHOOL_ID,
  getDemoStore,
  isDemoModeActive,
  notifyDemoTutoriaCicloUpdated,
  notifyDemoTutoriaEscolhasUpdated,
  notifyDemoTutoriaUpdated,
  notifyDemoTutoriaVagasUpdated,
  subscribeDemoTutoria,
  subscribeDemoTutoriaCiclo,
  subscribeDemoTutoriaEscolhas,
  subscribeDemoTutoriaVagas,
} from './demoSimulationStore';
import { sanitizeDocId as sharedSanitizeDocId, sanitizeForFirestore } from './firestoreSanitizers';
import { assertAcademicYearWritable, getActiveAcademicYear, matchesAcademicYear } from './academicYearState';
import { registrarAuditoria } from './auditService';
import { firestoreService } from './firestoreService';
import { storageService } from '../data/storageService';

const DEFAULT_SCHOOL_ID = 'ee-arlindo-silvestre';

function sanitizeDocId(raw: string): string {
  return sharedSanitizeDocId(raw, { stripDots: true, fallbackPrefix: 'tut' });
}

function cacheKey(schoolId: string): string {
  return `eduscope_v1_tutoria_registros_${sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID)}`;
}

function vagasCacheKey(schoolId: string): string {
  return `eduscope_v1_tutoria_vagas_${sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID)}`;
}

function escolhasCacheKey(schoolId: string): string {
  return `eduscope_v1_tutoria_escolhas_${sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID)}`;
}

function cicloCacheKey(schoolId: string, anoLetivo: number): string {
  return `eduscope_v1_tutoria_ciclo_${sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID)}_${anoLetivo}`;
}

function buildDefaultCiclo(schoolId: string, anoLetivo: number): TutoriaCicloConfig {
  return {
    id: `ciclo_${anoLetivo}`,
    schoolId: sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID),
    anoLetivo,
    status: 'configurando',
    updatedAt: '',
  };
}

function sortRecordsDesc(items: TutoriaRegistro[]): TutoriaRegistro[] {
  return [...items].sort((a, b) => {
    const dateCmp = String(b.data || '').localeCompare(String(a.data || ''));
    if (dateCmp !== 0) return dateCmp;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
}

function sortVagasAsc(items: TutoriaVaga[]): TutoriaVaga[] {
  return [...items].sort((a, b) =>
    String(a.tutorName || '').localeCompare(String(b.tutorName || ''), 'pt-BR')
  );
}

function sortEscolhasDesc(items: TutoriaEscolha[]): TutoriaEscolha[] {
  return [...items].sort((a, b) =>
    String(b.escolhidoEm || '').localeCompare(String(a.escolhidoEm || ''))
  );
}

function readLocalCache(schoolId: string): TutoriaRegistro[] {
  if (isDemoModeActive()) {
    return sortRecordsDesc(getDemoStore().tutoriaRegistros || []);
  }
  try {
    const raw = localStorage.getItem(cacheKey(schoolId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? sortRecordsDesc(parsed) : [];
  } catch {
    return [];
  }
}

function writeLocalCache(schoolId: string, items: TutoriaRegistro[]): void {
  const sorted = sortRecordsDesc(items);
  if (isDemoModeActive()) {
    if (schoolId && schoolId !== DEMO_SCHOOL_ID) return;
    getDemoStore().tutoriaRegistros = sorted;
    notifyDemoTutoriaUpdated();
    return;
  }
  try {
    localStorage.setItem(cacheKey(schoolId), JSON.stringify(sorted));
  } catch {
    // noop
  }
}

function readVagasCache(schoolId: string): TutoriaVaga[] {
  if (isDemoModeActive()) {
    return sortVagasAsc(getDemoStore().tutoriaVagas || []);
  }
  try {
    const raw = localStorage.getItem(vagasCacheKey(schoolId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? sortVagasAsc(parsed) : [];
  } catch {
    return [];
  }
}

function writeVagasCache(schoolId: string, items: TutoriaVaga[]): void {
  const sorted = sortVagasAsc(items);
  if (isDemoModeActive()) {
    if (schoolId && schoolId !== DEMO_SCHOOL_ID) return;
    getDemoStore().tutoriaVagas = sorted;
    notifyDemoTutoriaVagasUpdated();
    return;
  }
  try {
    localStorage.setItem(vagasCacheKey(schoolId), JSON.stringify(sorted));
  } catch {
    // noop
  }
}

function readEscolhasCache(schoolId: string): TutoriaEscolha[] {
  if (isDemoModeActive()) {
    return sortEscolhasDesc(getDemoStore().tutoriaEscolhas || []);
  }
  try {
    const raw = localStorage.getItem(escolhasCacheKey(schoolId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? sortEscolhasDesc(parsed) : [];
  } catch {
    return [];
  }
}

function writeEscolhasCache(schoolId: string, items: TutoriaEscolha[]): void {
  const sorted = sortEscolhasDesc(items);
  if (isDemoModeActive()) {
    if (schoolId && schoolId !== DEMO_SCHOOL_ID) return;
    getDemoStore().tutoriaEscolhas = sorted;
    notifyDemoTutoriaEscolhasUpdated();
    return;
  }
  try {
    localStorage.setItem(escolhasCacheKey(schoolId), JSON.stringify(sorted));
  } catch {
    // noop
  }
}

function readCicloCache(schoolId: string, anoLetivo: number): TutoriaCicloConfig {
  if (isDemoModeActive()) {
    const store = getDemoStore();
    const byYear = store.tutoriaCicloByYear?.[anoLetivo];
    if (byYear) return { ...byYear };
    const c = store.tutoriaCiclo;
    return c && matchesAcademicYear(c.anoLetivo, anoLetivo)
      ? { ...c }
      : buildDefaultCiclo(DEMO_SCHOOL_ID, anoLetivo);
  }
  try {
    const raw = localStorage.getItem(cicloCacheKey(schoolId, anoLetivo));
    if (!raw) return buildDefaultCiclo(schoolId, anoLetivo);
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.status) {
      return parsed as TutoriaCicloConfig;
    }
  } catch {
    // noop
  }
  return buildDefaultCiclo(schoolId, anoLetivo);
}

function writeCicloCache(schoolId: string, ciclo: TutoriaCicloConfig): void {
  if (isDemoModeActive()) {
    if (schoolId && schoolId !== DEMO_SCHOOL_ID) return;
    const store = getDemoStore();
    if (!store.tutoriaCicloByYear) store.tutoriaCicloByYear = {};
    store.tutoriaCicloByYear[ciclo.anoLetivo] = { ...ciclo };
    store.tutoriaCiclo = { ...ciclo };
    notifyDemoTutoriaCicloUpdated();
    return;
  }
  try {
    localStorage.setItem(cicloCacheKey(schoolId, ciclo.anoLetivo), JSON.stringify(ciclo));
  } catch {
    // noop
  }
}

function dispatchSyncEvent(scope = 'tutoria_registros'): void {
  try {
    window.dispatchEvent(new CustomEvent('sigaescola-data-synced', { detail: { scope } }));
  } catch {
    // noop
  }
}

function reportFirestoreError(error: unknown, operation: string, path: string): void {
  const errMsg = error instanceof Error ? error.message : String(error);
  console.warn(
    '[TutoriaFirestore]',
    JSON.stringify({
      error: errMsg,
      operation,
      path,
      uid: auth.currentUser?.uid || null,
    })
  );
}

export const tutoriaFirestoreService = {
  // =========================================================================
  // 1. ATENDIMENTOS DE TUTORIA (/schools/{schoolId}/tutoria_registros)
  // =========================================================================

  getCachedRegistros(schoolId?: string, anoLetivo?: number): TutoriaRegistro[] {
    const all = readLocalCache(schoolId || DEFAULT_SCHOOL_ID);
    if (typeof anoLetivo === 'number') {
      return all.filter(r => matchesAcademicYear(r.anoLetivo, anoLetivo));
    }
    return all;
  },

  async fetchRegistros(schoolId?: string, forceServer = false): Promise<TutoriaRegistro[]> {
    if (isDemoModeActive()) {
      return sortRecordsDesc(getDemoStore().tutoriaRegistros || []);
    }
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const path = `schools/${sId}/tutoria_registros`;
    try {
      const colRef = collection(db, 'schools', sId, 'tutoria_registros');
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
        return sortRecordsDesc(getDemoStore().tutoriaRegistros || []);
      }
      const items = sortRecordsDesc(
        snap.docs.map(d => ({ ...(d.data() as TutoriaRegistro), id: d.id }))
      );
      writeLocalCache(sId, items);
      return items;
    } catch (e) {
      reportFirestoreError(e, 'list', path);
      return readLocalCache(sId);
    }
  },

  subscribeRegistros(
    schoolId: string | undefined,
    onUpdate: (items: TutoriaRegistro[]) => void,
    anoLetivo?: number
  ): Unsubscribe {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const filterYear = (items: TutoriaRegistro[]) =>
      typeof anoLetivo === 'number'
        ? items.filter(r => matchesAcademicYear(r.anoLetivo, anoLetivo))
        : items;

    if (isDemoModeActive()) {
      return subscribeDemoTutoria(items => {
        onUpdate(filterYear(sortRecordsDesc(items)));
      });
    }

    let active = true;
    const cached = readLocalCache(sId);
    if (cached.length > 0) {
      onUpdate(filterYear(cached));
    }

    tutoriaFirestoreService.fetchRegistros(sId, false).then(items => {
      if (active) onUpdate(filterYear(items));
    });

    const handleSyncEvent = (ev: Event) => {
      if (!active) return;
      const detail = (ev as CustomEvent)?.detail || {};
      const scope = String(detail.scope || '');
      const forceServer = detail.forceServer === true;

      if (scope === 'full') {
        tutoriaFirestoreService.fetchRegistros(sId, forceServer).then(items => {
          if (active) onUpdate(filterYear(items));
        });
      } else if (scope === 'tutoria_registros') {
        if (forceServer) {
          tutoriaFirestoreService.fetchRegistros(sId, true).then(items => {
            if (active) onUpdate(filterYear(items));
          });
        } else {
          onUpdate(filterYear(readLocalCache(sId)));
        }
      }
    };

    window.addEventListener('sigaescola-data-synced', handleSyncEvent);
    return () => {
      active = false;
      window.removeEventListener('sigaescola-data-synced', handleSyncEvent);
    };
  },

  async saveRegistro(
    schoolId: string,
    registro: Omit<TutoriaRegistro, 'id' | 'schoolId' | 'createdAt' | 'updatedAt' | 'anoLetivo'> & {
      id?: string;
      anoLetivo?: number;
      createdAt?: string;
    },
    currentUser?: UserSession | null
  ): Promise<TutoriaRegistro> {
    const sId = isDemoModeActive() ? DEMO_SCHOOL_ID : sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const now = new Date().toISOString();
    const isEdit = Boolean(registro.id);
    const docId = sanitizeDocId(
      registro.id || `tut_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    );
    const anoLetivo =
      typeof registro.anoLetivo === 'number' && registro.anoLetivo >= 2020
        ? registro.anoLetivo
        : getActiveAcademicYear();
    if (!assertAcademicYearWritable(sId, anoLetivo, 'Salvar registro de tutoria')) {
      throw new Error(`Ano letivo ${anoLetivo} está arquivado (somente consulta).`);
    }

    const payload: TutoriaRegistro = {
      id: docId,
      anoLetivo,
      schoolId: sId,
      studentId: registro.studentId,
      studentName: registro.studentName,
      classId: registro.classId,
      className: registro.className,
      tutorId: registro.tutorId || currentUser?.id || undefined,
      tutorName: registro.tutorName || currentUser?.name || 'Professor Tutor',
      data: registro.data,
      dimensao: registro.dimensao,
      resumo: registro.resumo.trim(),
      combinados: (registro.combinados || '').trim(),
      metaProjetoVida: (registro.metaProjetoVida || '').trim() || undefined,
      proximoRetorno: (registro.proximoRetorno || '').trim() || undefined,
      sigiloso: Boolean(registro.sigiloso),
      ocorrenciaId: (registro.ocorrenciaId || '').trim() || undefined,
      createdBy: registro.createdBy || currentUser?.name || registro.tutorName,
      createdAt: registro.createdAt || now,
      updatedAt: now,
    };

    const currentList = readLocalCache(sId);
    const updatedList = sortRecordsDesc([
      payload,
      ...currentList.filter(item => item.id !== payload.id),
    ]);

    if (isDemoModeActive()) {
      writeLocalCache(DEMO_SCHOOL_ID, updatedList);
      void registrarAuditoria(
        isEdit ? 'EDITOU_TUTORIA' : 'CRIOU_TUTORIA',
        'tutoria',
        payload.id,
        `${isEdit ? 'Atualizou' : 'Registrou'} atendimento de tutoria (${payload.dimensao}${payload.sigiloso ? ' • sigiloso' : ''}${payload.ocorrenciaId ? ` • vinculado à ocorrência ${payload.ocorrenciaId}` : ''}) para ${payload.studentName} (${payload.className}).`
      );
      dispatchSyncEvent('tutoria_registros');
      return payload;
    }

    writeLocalCache(sId, updatedList);
    dispatchSyncEvent('tutoria_registros');

    const path = `schools/${sId}/tutoria_registros/${docId}`;
    try {
      const ref = doc(db, 'schools', sId, 'tutoria_registros', docId);
      await trackFirestoreWrite(setDoc(ref, sanitizeForFirestore(payload), { merge: true }));
      void registrarAuditoria(
        isEdit ? 'EDITOU_TUTORIA' : 'CRIOU_TUTORIA',
        'tutoria',
        payload.id,
        `${isEdit ? 'Atualizou' : 'Registrou'} atendimento de tutoria (${payload.dimensao}${payload.sigiloso ? ' • sigiloso' : ''}${payload.ocorrenciaId ? ` • vinculado à ocorrência ${payload.ocorrenciaId}` : ''}) para ${payload.studentName} (${payload.className}).`
      );
    } catch (e) {
      reportFirestoreError(e, 'write', path);
      throw e;
    }

    return payload;
  },

  async deleteRegistro(
    schoolId: string,
    recordId: string,
    studentName?: string
  ): Promise<void> {
    const sId = isDemoModeActive() ? DEMO_SCHOOL_ID : sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(sId, getActiveAcademicYear(), 'Excluir registro de tutoria')) {
      throw new Error('Ano letivo arquivado (somente consulta).');
    }
    const docId = sanitizeDocId(recordId);
    const next = readLocalCache(sId).filter(item => item.id !== docId);

    if (isDemoModeActive()) {
      writeLocalCache(DEMO_SCHOOL_ID, next);
      void registrarAuditoria(
        'EXCLUIU_TUTORIA',
        'tutoria',
        docId,
        `Removeu registro de atendimento de tutoria${studentName ? ` de ${studentName}` : ''}.`
      );
      dispatchSyncEvent('tutoria_registros');
      return;
    }

    writeLocalCache(sId, next);
    dispatchSyncEvent('tutoria_registros');

    const path = `schools/${sId}/tutoria_registros/${docId}`;
    try {
      await trackFirestoreWrite(deleteDoc(doc(db, 'schools', sId, 'tutoria_registros', docId)));
      void registrarAuditoria(
        'EXCLUIU_TUTORIA',
        'tutoria',
        docId,
        `Removeu registro de atendimento de tutoria${studentName ? ` de ${studentName}` : ''}.`
      );
    } catch (e) {
      reportFirestoreError(e, 'delete', path);
      throw e;
    }
  },

  // =========================================================================
  // 2. DIA DA ESCOLHA — VAGAS (/schools/{schoolId}/tutoria_vagas)
  // =========================================================================

  getCachedVagas(schoolId?: string, anoLetivo?: number): TutoriaVaga[] {
    const all = readVagasCache(schoolId || DEFAULT_SCHOOL_ID);
    if (typeof anoLetivo === 'number') {
      return all.filter(v => matchesAcademicYear(v.anoLetivo, anoLetivo));
    }
    return all;
  },

  subscribeVagas(
    schoolId: string | undefined,
    onUpdate: (items: TutoriaVaga[]) => void,
    anoLetivo?: number
  ): Unsubscribe {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const filterYear = (items: TutoriaVaga[]) =>
      typeof anoLetivo === 'number'
        ? items.filter(v => matchesAcademicYear(v.anoLetivo, anoLetivo))
        : items;

    if (isDemoModeActive()) {
      return subscribeDemoTutoriaVagas(items => {
        onUpdate(filterYear(sortVagasAsc(items)));
      });
    }

    const cached = readVagasCache(sId);
    onUpdate(filterYear(cached));

    const path = `schools/${sId}/tutoria_vagas`;
    const colRef = collection(db, 'schools', sId, 'tutoria_vagas');
    const unsubSnap = auth.currentUser
      ? onSnapshot(
          colRef,
          snap => {
            if (isDemoModeActive()) return;
            const items = sortVagasAsc(
              snap.docs.map(d => ({ ...(d.data() as TutoriaVaga), id: d.id }))
            );
            writeVagasCache(sId, items);
            onUpdate(filterYear(items));
          },
          err => {
            reportFirestoreError(err, 'onSnapshot', path);
          }
        )
      : () => {};

    const handleSync = (ev: Event) => {
      const scope = String((ev as CustomEvent)?.detail?.scope || '');
      if (scope === 'tutoria_vagas' || scope === 'full') {
        onUpdate(filterYear(readVagasCache(sId)));
      }
    };
    window.addEventListener('sigaescola-data-synced', handleSync);

    return () => {
      unsubSnap();
      window.removeEventListener('sigaescola-data-synced', handleSync);
    };
  },

  async saveVagasBatch(
    schoolId: string,
    anoLetivo: number,
    vagasInput: Array<{
      tutorId: string;
      tutorName: string;
      area?: string;
      limiteVagas: number;
      ativo: boolean;
    }>,
    currentUser?: UserSession | null
  ): Promise<TutoriaVaga[]> {
    const sId = isDemoModeActive() ? DEMO_SCHOOL_ID : sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(sId, anoLetivo, 'Salvar vagas de tutoria')) {
      throw new Error(`Ano letivo ${anoLetivo} está arquivado (somente consulta).`);
    }
    const now = new Date().toISOString();
    const existingList = readVagasCache(sId);
    const existingById = new Map(existingList.map(v => [v.id, v]));

    const prepared: TutoriaVaga[] = vagasInput.map(item => {
      const cleanTutorId = sanitizeDocId(item.tutorId || item.tutorName);
      const id = sanitizeDocId(`vag_${anoLetivo}_${cleanTutorId}`);
      const prev = existingById.get(id);
      return {
        id,
        schoolId: sId,
        anoLetivo,
        tutorId: item.tutorId || cleanTutorId,
        tutorName: item.tutorName.trim(),
        area: (item.area || '').trim() || undefined,
        limiteVagas: Math.max(0, Math.floor(Number(item.limiteVagas) || 0)),
        ativo: Boolean(item.ativo),
        vagasOcupadas: prev?.vagasOcupadas ?? 0,
        updatedAt: now,
        updatedBy: currentUser?.name || 'Gestão',
      };
    });

    const otherYears = existingList.filter(v => !matchesAcademicYear(v.anoLetivo, anoLetivo));
    const merged = sortVagasAsc([...otherYears, ...prepared]);

    if (isDemoModeActive()) {
      writeVagasCache(DEMO_SCHOOL_ID, merged);
      void registrarAuditoria(
        'CONFIGUROU_VAGAS_TUTORIA',
        'tutoria',
        `vagas_${anoLetivo}`,
        `Configurou vagas de tutoria (${anoLetivo}): ${prepared.filter(v => v.ativo).length} tutores ativos, total de ${prepared.filter(v => v.ativo).reduce((acc, v) => acc + v.limiteVagas, 0)} vagas.`
      );
      dispatchSyncEvent('tutoria_vagas');
      return prepared;
    }

    writeVagasCache(sId, merged);
    dispatchSyncEvent('tutoria_vagas');

    const path = `schools/${sId}/tutoria_vagas`;
    try {
      const batch = writeBatch(db);
      prepared.forEach(v => {
        const ref = doc(db, 'schools', sId, 'tutoria_vagas', v.id);
        batch.set(ref, sanitizeForFirestore(v), { merge: true });
      });
      await trackFirestoreWrite(batch.commit());
      void registrarAuditoria(
        'CONFIGUROU_VAGAS_TUTORIA',
        'tutoria',
        `vagas_${anoLetivo}`,
        `Configurou vagas de tutoria (${anoLetivo}): ${prepared.filter(v => v.ativo).length} tutores ativos, total de ${prepared.filter(v => v.ativo).reduce((acc, v) => acc + v.limiteVagas, 0)} vagas.`
      );
    } catch (e) {
      reportFirestoreError(e, 'batch_write', path);
      throw e;
    }

    return prepared;
  },

  // =========================================================================
  // 3. DIA DA ESCOLHA — ESCOLHAS (/schools/{schoolId}/tutoria_escolhas)
  // =========================================================================

  getCachedEscolhas(schoolId?: string, anoLetivo?: number): TutoriaEscolha[] {
    const all = readEscolhasCache(schoolId || DEFAULT_SCHOOL_ID);
    if (typeof anoLetivo === 'number') {
      return all.filter(e => matchesAcademicYear(e.anoLetivo, anoLetivo));
    }
    return all;
  },

  subscribeEscolhas(
    schoolId: string | undefined,
    onUpdate: (items: TutoriaEscolha[]) => void,
    anoLetivo?: number
  ): Unsubscribe {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const filterYear = (items: TutoriaEscolha[]) =>
      typeof anoLetivo === 'number'
        ? items.filter(e => matchesAcademicYear(e.anoLetivo, anoLetivo))
        : items;

    if (isDemoModeActive()) {
      return subscribeDemoTutoriaEscolhas(items => {
        onUpdate(filterYear(sortEscolhasDesc(items)));
      });
    }

    const cached = readEscolhasCache(sId);
    onUpdate(filterYear(cached));

    const path = `schools/${sId}/tutoria_escolhas`;
    const colRef = collection(db, 'schools', sId, 'tutoria_escolhas');
    const unsubSnap = auth.currentUser
      ? onSnapshot(
          colRef,
          snap => {
            if (isDemoModeActive()) return;
            const items = sortEscolhasDesc(
              snap.docs.map(d => ({ ...(d.data() as TutoriaEscolha), id: d.id }))
            );
            writeEscolhasCache(sId, items);
            onUpdate(filterYear(items));
          },
          err => {
            reportFirestoreError(err, 'onSnapshot', path);
          }
        )
      : () => {};

    const handleSync = (ev: Event) => {
      const scope = String((ev as CustomEvent)?.detail?.scope || '');
      if (scope === 'tutoria_escolhas' || scope === 'full') {
        onUpdate(filterYear(readEscolhasCache(sId)));
      }
    };
    window.addEventListener('sigaescola-data-synced', handleSync);

    return () => {
      unsubSnap();
      window.removeEventListener('sigaescola-data-synced', handleSync);
    };
  },

  /**
   * Grava escolha no Dia da Escolha validando limiteVagas de forma atômica
   * para impedir que escolhas simultâneas ultrapassem o limite do tutor.
   */
  async registerEscolhaComValidacao(
    schoolId: string,
    anoLetivo: number,
    params: {
      student: Student;
      vaga: TutoriaVaga;
      registradoPor: string;
      observacaoAuditoria?: string;
      statusOverride?: 'pendente_auditoria' | 'ajustado';
      allowWhenNotOpen?: boolean;
    }
  ): Promise<TutoriaEscolha> {
    const {
      student,
      vaga,
      registradoPor,
      observacaoAuditoria,
      statusOverride,
      allowWhenNotOpen = false,
    } = params;
    const sId = isDemoModeActive() ? DEMO_SCHOOL_ID : sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const now = new Date().toISOString();
    const escId = sanitizeDocId(`esc_${anoLetivo}_${student.id}`);

    const payload: TutoriaEscolha = {
      id: escId,
      schoolId: sId,
      anoLetivo,
      studentId: student.id,
      studentName: student.name,
      classId: student.classId,
      className: student.className,
      tutorId: vaga.tutorId,
      tutorName: vaga.tutorName,
      status: statusOverride || 'pendente_auditoria',
      escolhidoEm: now,
      registradoPor: registradoPor || 'Estação Assistida',
      observacaoAuditoria: observacaoAuditoria?.trim() || undefined,
      updatedAt: now,
    };

    if (isDemoModeActive()) {
      const store = getDemoStore();
      if (!allowWhenNotOpen && store.tutoriaCiclo.status !== 'aberto_para_escolha') {
        throw new Error('O Dia da Escolha não está aberto no momento.');
      }
      const existingEscolhas = (store.tutoriaEscolhas || []).filter(e =>
        matchesAcademicYear(e.anoLetivo, anoLetivo)
      );
      if (existingEscolhas.some(e => e.studentId === student.id)) {
        throw new Error(`${student.name} já possui escolha registrada neste ano letivo.`);
      }
      const liveVaga = (store.tutoriaVagas || []).find(
        v => v.id === vaga.id || (v.tutorId === vaga.tutorId && matchesAcademicYear(v.anoLetivo, anoLetivo))
      );
      if (!liveVaga || !liveVaga.ativo || liveVaga.limiteVagas <= 0) {
        throw new Error('Este professor tutor não está ativo para escolha.');
      }
      const ocupadas = existingEscolhas.filter(e => e.tutorId === liveVaga.tutorId).length;
      if (ocupadas >= liveVaga.limiteVagas) {
        throw new Error(`Vagas esgotadas para ${liveVaga.tutorName}. Escolha outro professor.`);
      }

      const nextEscolhas = sortEscolhasDesc([payload, ...(store.tutoriaEscolhas || [])]);
      const nextVagas = (store.tutoriaVagas || []).map(v =>
        v.id === liveVaga.id ? { ...v, vagasOcupadas: ocupadas + 1, updatedAt: now } : v
      );
      writeEscolhasCache(DEMO_SCHOOL_ID, nextEscolhas);
      writeVagasCache(DEMO_SCHOOL_ID, nextVagas);
      dispatchSyncEvent('tutoria_escolhas');
      return payload;
    }

    // Modo Real Firestore: leitura fresca + transação atômica no doc da vaga e no doc da escolha
    const escRef = doc(db, 'schools', sId, 'tutoria_escolhas', escId);
    const vagaRef = doc(db, 'schools', sId, 'tutoria_vagas', sanitizeDocId(vaga.id));

    let freshCountForTutor = 0;
    try {
      const escolhasCol = collection(db, 'schools', sId, 'tutoria_escolhas');
      const snap =
        typeof navigator === 'undefined' || navigator.onLine
          ? await getDocsFromServer(escolhasCol).catch(() => getDocs(escolhasCol))
          : await getDocs(escolhasCol);
      const yearEscolhas = snap.docs
        .map(d => d.data() as TutoriaEscolha)
        .filter(e => matchesAcademicYear(e.anoLetivo, anoLetivo));
      if (yearEscolhas.some(e => e.studentId === student.id)) {
        throw new Error(`${student.name} já possui escolha registrada neste ano letivo.`);
      }
      freshCountForTutor = yearEscolhas.filter(e => e.tutorId === vaga.tutorId).length;
    } catch (err) {
      if (err instanceof Error && err.message.includes('já possui escolha')) {
        throw err;
      }
      const cached = readEscolhasCache(sId).filter(e => matchesAcademicYear(e.anoLetivo, anoLetivo));
      freshCountForTutor = cached.filter(e => e.tutorId === vaga.tutorId).length;
    }

    const path = `schools/${sId}/tutoria_escolhas/${escId}`;
    try {
      await trackFirestoreWrite(
        runTransaction(db, async tx => {
          const [vagaSnap, escSnap] = await Promise.all([tx.get(vagaRef), tx.get(escRef)]);
          if (escSnap.exists()) {
            throw new Error(`${student.name} já possui escolha registrada neste ano letivo.`);
          }
          const vagaData = vagaSnap.exists() ? (vagaSnap.data() as TutoriaVaga) : vaga;
          if (!vagaData.ativo || Number(vagaData.limiteVagas || 0) <= 0) {
            throw new Error('Este professor tutor não está ativo para escolha.');
          }
          const txOcupadas = Math.max(
            freshCountForTutor,
            typeof vagaData.vagasOcupadas === 'number' ? vagaData.vagasOcupadas : 0
          );
          if (txOcupadas >= Number(vagaData.limiteVagas)) {
            throw new Error(`Vagas esgotadas para ${vagaData.tutorName}. Escolha outro professor.`);
          }

          tx.set(escRef, sanitizeForFirestore(payload));
          tx.set(
            vagaRef,
            sanitizeForFirestore({
              ...vagaData,
              vagasOcupadas: txOcupadas + 1,
              updatedAt: now,
            }),
            { merge: true }
          );
        })
      );
    } catch (e) {
      if (
        e instanceof Error &&
        (e.message.includes('Vagas esgotadas') ||
          e.message.includes('já possui escolha') ||
          e.message.includes('não está ativo'))
      ) {
        throw e;
      }
      reportFirestoreError(e, 'transaction_write', path);
      throw e;
    }

    const nextCache = sortEscolhasDesc([
      payload,
      ...readEscolhasCache(sId).filter(e => e.id !== payload.id),
    ]);
    writeEscolhasCache(sId, nextCache);
    dispatchSyncEvent('tutoria_escolhas');
    return payload;
  },

  /**
   * Permite à Vice-Direção / Gestão / Admin ajustar pontualmente uma escolha durante a auditoria.
   */
  async ajustarEscolhaAuditoria(
    schoolId: string,
    anoLetivo: number,
    params: {
      escolha: TutoriaEscolha;
      novoTutor: TutoriaVaga;
      justificativa: string;
      currentUser: UserSession;
    }
  ): Promise<TutoriaEscolha> {
    const { escolha, novoTutor, justificativa, currentUser } = params;
    const sId = isDemoModeActive() ? DEMO_SCHOOL_ID : sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const now = new Date().toISOString();
    const cleanObs = justificativa.trim();
    if (!cleanObs) {
      throw new Error('Informe a justificativa do ajuste de auditoria.');
    }

    const updated: TutoriaEscolha = {
      ...escolha,
      tutorId: novoTutor.tutorId,
      tutorName: novoTutor.tutorName,
      status: 'ajustado',
      observacaoAuditoria: cleanObs,
      validadoPor: currentUser.name,
      validadoEm: now,
      updatedAt: now,
    };

    const allEscolhas = readEscolhasCache(sId);
    const nextEscolhas = sortEscolhasDesc([
      updated,
      ...allEscolhas.filter(e => e.id !== updated.id),
    ]);
    const yearEscolhas = nextEscolhas.filter(e => matchesAcademicYear(e.anoLetivo, anoLetivo));

    const recalcVagas = readVagasCache(sId).map(v => {
      if (!matchesAcademicYear(v.anoLetivo, anoLetivo)) return v;
      const count = yearEscolhas.filter(e => e.tutorId === v.tutorId).length;
      return { ...v, vagasOcupadas: count, updatedAt: now };
    });

    if (isDemoModeActive()) {
      writeEscolhasCache(DEMO_SCHOOL_ID, nextEscolhas);
      writeVagasCache(DEMO_SCHOOL_ID, recalcVagas);
      void registrarAuditoria(
        'AJUSTOU_ESCOLHA_TUTORIA',
        'tutoria',
        updated.id,
        `Ajustou tutoria de ${updated.studentName} (${updated.className}) de "${escolha.tutorName}" para "${novoTutor.tutorName}". Justificativa: ${cleanObs}`
      );
      dispatchSyncEvent('tutoria_escolhas');
      return updated;
    }

    writeEscolhasCache(sId, nextEscolhas);
    writeVagasCache(sId, recalcVagas);
    dispatchSyncEvent('tutoria_escolhas');

    const path = `schools/${sId}/tutoria_escolhas/${updated.id}`;
    try {
      const batch = writeBatch(db);
      batch.set(
        doc(db, 'schools', sId, 'tutoria_escolhas', sanitizeDocId(updated.id)),
        sanitizeForFirestore(updated),
        { merge: true }
      );
      recalcVagas
        .filter(
          v =>
            matchesAcademicYear(v.anoLetivo, anoLetivo) &&
            (v.tutorId === escolha.tutorId || v.tutorId === novoTutor.tutorId)
        )
        .forEach(v => {
          batch.set(
            doc(db, 'schools', sId, 'tutoria_vagas', sanitizeDocId(v.id)),
            sanitizeForFirestore({ vagasOcupadas: v.vagasOcupadas, updatedAt: now }),
            { merge: true }
          );
        });
      await trackFirestoreWrite(batch.commit());
      void registrarAuditoria(
        'AJUSTOU_ESCOLHA_TUTORIA',
        'tutoria',
        updated.id,
        `Ajustou tutoria de ${updated.studentName} (${updated.className}) de "${escolha.tutorName}" para "${novoTutor.tutorName}". Justificativa: ${cleanObs}`
      );
    } catch (e) {
      reportFirestoreError(e, 'write', path);
      throw e;
    }

    return updated;
  },

  // =========================================================================
  // 4. CONTROLE DO CICLO (/schools/{schoolId}/module_config/tutoria_ciclo_{ano})
  // =========================================================================

  getCachedCiclo(schoolId: string | undefined, anoLetivo: number): TutoriaCicloConfig {
    return readCicloCache(schoolId || DEFAULT_SCHOOL_ID, anoLetivo);
  },

  subscribeCiclo(
    schoolId: string | undefined,
    anoLetivo: number,
    onUpdate: (ciclo: TutoriaCicloConfig) => void
  ): Unsubscribe {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);

    if (isDemoModeActive()) {
      return subscribeDemoTutoriaCiclo(c => {
        const store = getDemoStore();
        const byYear = store.tutoriaCicloByYear?.[anoLetivo];
        if (byYear) {
          onUpdate({ ...byYear });
        } else if (matchesAcademicYear(c.anoLetivo, anoLetivo)) {
          onUpdate({ ...c });
        } else {
          onUpdate(buildDefaultCiclo(DEMO_SCHOOL_ID, anoLetivo));
        }
      });
    }

    onUpdate(readCicloCache(sId, anoLetivo));

    const docId = `tutoria_ciclo_${anoLetivo}`;
    const path = `schools/${sId}/module_config/${docId}`;
    const docRef = doc(db, 'schools', sId, 'module_config', docId);
    const unsubSnap = auth.currentUser
      ? onSnapshot(
          docRef,
          snap => {
            if (isDemoModeActive()) return;
            if (snap.exists()) {
              const data = snap.data() as TutoriaCicloConfig;
              const normalized: TutoriaCicloConfig = {
                ...buildDefaultCiclo(sId, anoLetivo),
                ...data,
                id: `ciclo_${anoLetivo}`,
                schoolId: sId,
                anoLetivo,
              };
              writeCicloCache(sId, normalized);
              onUpdate(normalized);
            } else {
              onUpdate(buildDefaultCiclo(sId, anoLetivo));
            }
          },
          err => {
            reportFirestoreError(err, 'onSnapshot', path);
          }
        )
      : () => {};

    const handleSync = (ev: Event) => {
      const scope = String((ev as CustomEvent)?.detail?.scope || '');
      if (scope === 'tutoria_ciclo' || scope === 'full') {
        onUpdate(readCicloCache(sId, anoLetivo));
      }
    };
    window.addEventListener('sigaescola-data-synced', handleSync);

    return () => {
      unsubSnap();
      window.removeEventListener('sigaescola-data-synced', handleSync);
    };
  },

  async updateCicloStatus(
    schoolId: string,
    anoLetivo: number,
    status: TutoriaCicloStatus,
    currentUser?: UserSession | null,
    extra?: Partial<TutoriaCicloConfig>
  ): Promise<TutoriaCicloConfig> {
    const sId = isDemoModeActive() ? DEMO_SCHOOL_ID : sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const now = new Date().toISOString();
    const prev = readCicloCache(sId, anoLetivo);

    const next: TutoriaCicloConfig = {
      ...prev,
      ...extra,
      id: `ciclo_${anoLetivo}`,
      schoolId: sId,
      anoLetivo,
      status,
      abertoEm: status === 'aberto_para_escolha' ? prev.abertoEm || now : prev.abertoEm,
      encerradoEm: status === 'em_auditoria' ? now : prev.encerradoEm,
      finalizadoEm: status === 'finalizado' ? now : prev.finalizadoEm,
      finalizadoPor:
        status === 'finalizado' ? extra?.finalizadoPor || currentUser?.name || prev.finalizadoPor : prev.finalizadoPor,
      updatedAt: now,
      updatedBy: currentUser?.name || 'Gestão',
    };

    if (isDemoModeActive()) {
      writeCicloCache(DEMO_SCHOOL_ID, next);
      void registrarAuditoria(
        'ALTEROU_CICLO_TUTORIA',
        'tutoria',
        next.id,
        `Alterou status do Dia da Escolha de Tutores (${anoLetivo}) para "${status}".`
      );
      dispatchSyncEvent('tutoria_ciclo');
      return next;
    }

    writeCicloCache(sId, next);
    dispatchSyncEvent('tutoria_ciclo');

    const docId = `tutoria_ciclo_${anoLetivo}`;
    const path = `schools/${sId}/module_config/${docId}`;
    try {
      const ref = doc(db, 'schools', sId, 'module_config', docId);
      await trackFirestoreWrite(setDoc(ref, sanitizeForFirestore(next), { merge: true }));
      void registrarAuditoria(
        'ALTEROU_CICLO_TUTORIA',
        'tutoria',
        next.id,
        `Alterou status do Dia da Escolha de Tutores (${anoLetivo}) para "${status}".`
      );
    } catch (e) {
      reportFirestoreError(e, 'write', path);
      throw e;
    }

    return next;
  },

  // =========================================================================
  // 5. AUDITORIA E EFETIVAÇÃO EM LOTE DOS VÍNCULOS OFICIAIS
  // =========================================================================

  async auditarEEfetivarVinculos(params: {
    schoolId: string;
    anoLetivo: number;
    escolhas: TutoriaEscolha[];
    students: Student[];
    allStudents?: Student[];
    currentUser: UserSession;
  }): Promise<{
    efetivados: number;
    updatedStudents: Student[];
    escolhasFinalizadas: TutoriaEscolha[];
    ciclo: TutoriaCicloConfig;
  }> {
    const { schoolId, anoLetivo, escolhas, students, allStudents, currentUser } = params;
    const sId = isDemoModeActive() ? DEMO_SCHOOL_ID : sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const now = new Date().toISOString();

    const yearEscolhas = escolhas.filter(e => matchesAcademicYear(e.anoLetivo, anoLetivo));
    const escolhasFinalizadas: TutoriaEscolha[] = yearEscolhas.map(e => ({
      ...e,
      status: e.status === 'ajustado' ? 'ajustado' : 'validado',
      validadoPor: currentUser.name,
      validadoEm: now,
      updatedAt: now,
    }));

    const escolhaByStudentId = new Map(escolhasFinalizadas.map(e => [e.studentId, e]));

    // Preserva integralmente a base completa de estudantes (incluindo transferidos),
    // fazendo merge seguro por student.id para nunca descartar registros fora do recorte ativo.
    const baseSource =
      allStudents && allStudents.length > 0
        ? allStudents
        : storageService.getStudents(undefined, sId, anoLetivo);
    const mergedById = new Map<string, Student>();
    (baseSource || []).forEach(stu => {
      if (stu?.id) mergedById.set(stu.id, stu);
    });
    (students || []).forEach(stu => {
      if (stu?.id && !mergedById.has(stu.id)) {
        mergedById.set(stu.id, stu);
      }
    });

    const changedStudents: Student[] = [];
    const updatedStudents: Student[] = Array.from(mergedById.values()).map(stu => {
      const match = escolhaByStudentId.get(stu.id);
      if (!match) return stu;
      const updatedStu: Student = {
        ...stu,
        tutor: match.tutorName,
      };
      changedStudents.push(updatedStu);
      return updatedStu;
    });

    // 1. Persiste escolhas finalizadas (demo ou Firestore)
    const otherYearEscolhas = readEscolhasCache(sId).filter(
      e => !matchesAcademicYear(e.anoLetivo, anoLetivo)
    );
    const mergedEscolhas = sortEscolhasDesc([...otherYearEscolhas, ...escolhasFinalizadas]);

    if (isDemoModeActive()) {
      writeEscolhasCache(DEMO_SCHOOL_ID, mergedEscolhas);
    } else {
      writeEscolhasCache(sId, mergedEscolhas);
      const chunkSize = 400;
      for (let i = 0; i < escolhasFinalizadas.length; i += chunkSize) {
        const chunk = escolhasFinalizadas.slice(i, i + chunkSize);
        const batch = writeBatch(db);
        chunk.forEach(item => {
          batch.set(
            doc(db, 'schools', sId, 'tutoria_escolhas', sanitizeDocId(item.id)),
            sanitizeForFirestore(item),
            { merge: true }
          );
        });
        await trackFirestoreWrite(batch.commit());
      }
    }

    // 2. Atualiza o campo oficial student.tutor em lote no cadastro oficial (preservando transferidos)
    if (changedStudents.length > 0) {
      await firestoreService.batchSaveStudents(changedStudents, sId, anoLetivo);
      storageService.setStudents(updatedStudents, sId, anoLetivo);
    }

    // 3. Marca o ciclo como finalizado
    const ciclo = await tutoriaFirestoreService.updateCicloStatus(
      sId,
      anoLetivo,
      'finalizado',
      currentUser,
      {
        finalizadoEm: now,
        finalizadoPor: currentUser.name,
        totalEfetivados: changedStudents.length,
      }
    );

    // 4. Registra protocolo completo na trilha audit_logs
    const roleLabel = currentUser.roleLabel || currentUser.role;
    void registrarAuditoria(
      'EFETIVOU_ESCOLHA_TUTORIA',
      'tutoria',
      `ciclo_${anoLetivo}`,
      `Auditoria concluída e vínculos de Tutoria PEI efetivados em lote (${anoLetivo}). Validador(a): ${currentUser.name} (${roleLabel}). Total de vínculos oficiais efetivados: ${changedStudents.length} estudante(s) em ${new Set(escolhasFinalizadas.map(e => e.tutorId)).size} tutor(es).`
    );

    dispatchSyncEvent('tutoria_escolhas');
    dispatchSyncEvent('tutoria_ciclo');

    return {
      efetivados: changedStudents.length,
      updatedStudents,
      escolhasFinalizadas,
      ciclo,
    };
  },

  async fetchCicloOnce(schoolId: string | undefined, anoLetivo: number): Promise<TutoriaCicloConfig> {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    if (isDemoModeActive()) {
      return readCicloCache(DEMO_SCHOOL_ID, anoLetivo);
    }
    try {
      const ref = doc(db, 'schools', sId, 'module_config', `tutoria_ciclo_${anoLetivo}`);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        const normalized: TutoriaCicloConfig = {
          ...buildDefaultCiclo(sId, anoLetivo),
          ...(snap.data() as TutoriaCicloConfig),
          id: `ciclo_${anoLetivo}`,
          schoolId: sId,
          anoLetivo,
        };
        writeCicloCache(sId, normalized);
        return normalized;
      }
    } catch (e) {
      reportFirestoreError(e, 'get', `schools/${sId}/module_config/tutoria_ciclo_${anoLetivo}`);
    }
    return readCicloCache(sId, anoLetivo);
  },
};
