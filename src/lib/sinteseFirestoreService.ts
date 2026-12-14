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
import {
  BimesterSynthesisSheet,
  BimesterGradeCell,
  BimesterStudentCouncilNote,
  BimesterDisciplineMeta,
  BimesterId,
} from '../types';
import { DEMO_SCHOOL_ID, getDemoStore, isDemoModeActive } from './demoSimulationStore';
import { sanitizeDocId as sharedSanitizeDocId, sanitizeForFirestore } from './firestoreSanitizers';
import { assertAcademicYearWritable, getActiveAcademicYear } from './academicYearState';

const DEFAULT_SCHOOL_ID = 'ee-arlindo-silvestre';

function sanitizeDocId(raw: string): string {
  return sharedSanitizeDocId(raw, { stripDots: true, fallbackPrefix: 'sb' });
}

function sanitizePayload<T>(obj: T): T {
  return sanitizeForFirestore(obj);
}

function cacheKey(schoolId: string): string {
  return `eduscope_v1_sintese_bimestral_${sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID)}`;
}

function readLocalCache(schoolId: string): BimesterSynthesisSheet[] {
  if (isDemoModeActive()) {
    return [...getDemoStore().synthesisSheets];
  }
  try {
    const raw = localStorage.getItem(cacheKey(schoolId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalCache(schoolId: string, items: BimesterSynthesisSheet[]): void {
  if (isDemoModeActive()) {
    if (schoolId !== DEMO_SCHOOL_ID) return;
    getDemoStore().synthesisSheets = [...items];
    return;
  }
  try {
    localStorage.setItem(cacheKey(schoolId), JSON.stringify(items));
  } catch {
    // Ignora caso localStorage esteja sem espaço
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
  console.warn('[SinteseFirestore]', JSON.stringify(info));
}

function dispatchSyncEvent(): void {
  try {
    window.dispatchEvent(new CustomEvent('sigaescola-data-synced', { detail: { scope: 'sintese_bimestral' } }));
  } catch {
    // noop
  }
}

export function buildSynthesisSheetId(anoLetivo: number, bimestre: BimesterId, classId: string): string {
  return sanitizeDocId(`sb_${anoLetivo}_${bimestre}_${classId}`);
}

export const sinteseFirestoreService = {
  getCachedSheets(schoolId?: string): BimesterSynthesisSheet[] {
    return readLocalCache(schoolId || DEFAULT_SCHOOL_ID);
  },

  async fetchSheets(schoolId?: string, forceServer = false): Promise<BimesterSynthesisSheet[]> {
    if (isDemoModeActive()) {
      return [...getDemoStore().synthesisSheets];
    }
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    const path = `schools/${sId}/sintese_bimestral`;
    try {
      const colRef = collection(db, 'schools', sId, 'sintese_bimestral');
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
        return [...getDemoStore().synthesisSheets];
      }
      const items = snap.docs.map(d => ({ ...(d.data() as BimesterSynthesisSheet), id: d.id }));
      writeLocalCache(sId, items);
      return items;
    } catch (e) {
      reportFirestoreError(e, 'list', path);
      return readLocalCache(sId);
    }
  },

  subscribeSheets(
    schoolId: string | undefined,
    onUpdate: (items: BimesterSynthesisSheet[]) => void
  ): Unsubscribe {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    let active = true;

    const cached = readLocalCache(sId);
    if (cached.length > 0) onUpdate(cached);

    // Consulta sob demanda (getDocs) aproveitando cache local IndexedDB
    sinteseFirestoreService.fetchSheets(sId, false).then(items => {
      if (active) onUpdate(items);
    });

    const handleSyncEvent = (ev: Event) => {
      if (!active) return;
      const detail = (ev as CustomEvent)?.detail || {};
      const scope = String(detail.scope || '');
      const forceServer = detail.forceServer === true;

      if (scope === 'full') {
        sinteseFirestoreService.fetchSheets(sId, forceServer).then(items => {
          if (active) onUpdate(items);
        });
      } else if (scope === 'sintese_bimestral') {
        if (forceServer) {
          sinteseFirestoreService.fetchSheets(sId, true).then(items => {
            if (active) onUpdate(items);
          });
        } else {
          onUpdate(readLocalCache(sId));
        }
      }
    };

    window.addEventListener('sigaescola-data-synced', handleSyncEvent);
    return () => {
      active = false;
      window.removeEventListener('sigaescola-data-synced', handleSyncEvent);
    };
  },

  /**
   * Salva uma planilha completa ou cria a estrutura inicial.
   */
  async saveSheet(schoolId: string, sheet: BimesterSynthesisSheet): Promise<BimesterSynthesisSheet> {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(sId, sheet.anoLetivo || getActiveAcademicYear(), 'Salvar síntese bimestral')) {
      throw new Error('Ano letivo arquivado (somente consulta).');
    }
    const docId = sanitizeDocId(sheet.id || buildSynthesisSheetId(sheet.anoLetivo, sheet.bimestre, sheet.classId));
    const now = new Date().toISOString();
    const payload: BimesterSynthesisSheet = {
      ...sheet,
      id: docId,
      schoolId: sId,
      mediaCorte: typeof sheet.mediaCorte === 'number' ? sheet.mediaCorte : 5,
      disciplinas: Array.isArray(sheet.disciplinas) ? sheet.disciplinas.slice(0, 40) : [],
      notas: sheet.notas || {},
      conselhoNotas: sheet.conselhoNotas || {},
      criadoEm: sheet.criadoEm || now,
      atualizadoEm: now,
    };

    const existing = readLocalCache(sId);
    writeLocalCache(sId, [payload, ...existing.filter(item => item.id !== docId)]);
    dispatchSyncEvent();

    if (isDemoModeActive()) return payload;

    const path = `schools/${sId}/sintese_bimestral/${docId}`;
    try {
      await trackFirestoreWrite(
        setDoc(doc(db, 'schools', sId, 'sintese_bimestral', docId), sanitizePayload(payload), { merge: true })
      );
    } catch (e) {
      reportFirestoreError(e, 'write', path);
      throw e;
    }
    return payload;
  },

  /**
   * Atualização atômica e colaborativa de uma ou mais células de nota (ex: um professor lançando sua disciplina
   * ou colando do Excel/Sala do Futuro) sem sobrescrever as notas de outras disciplinas gravadas por colegas.
   */
  async patchGradeCells(
    schoolId: string,
    baseSheet: BimesterSynthesisSheet,
    gradeUpdates: Record<string, Record<string, BimesterGradeCell>>,
    updatedBy: string,
    disciplinasOverride?: BimesterDisciplineMeta[]
  ): Promise<void> {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(sId, baseSheet.anoLetivo || getActiveAcademicYear(), 'Lançar notas bimestrais')) {
      throw new Error('Ano letivo arquivado (somente consulta).');
    }
    const docId = sanitizeDocId(baseSheet.id || buildSynthesisSheetId(baseSheet.anoLetivo, baseSheet.bimestre, baseSheet.classId));
    const now = new Date().toISOString();

    const partialPayload: Record<string, unknown> = {
      id: docId,
      schoolId: sId,
      anoLetivo: baseSheet.anoLetivo,
      bimestre: baseSheet.bimestre,
      classId: baseSheet.classId,
      className: baseSheet.className,
      gradeSeries: baseSheet.gradeSeries || '',
      mediaCorte: typeof baseSheet.mediaCorte === 'number' ? baseSheet.mediaCorte : 5,
      notas: gradeUpdates,
      atualizadoPor: updatedBy,
      criadoEm: baseSheet.criadoEm || now,
      atualizadoEm: now,
    };
    if (disciplinasOverride) {
      partialPayload.disciplinas = disciplinasOverride.slice(0, 40);
    } else if (!baseSheet.criadoEm || baseSheet.disciplinas.length > 0) {
      partialPayload.disciplinas = baseSheet.disciplinas.slice(0, 40);
    }

    // Atualiza cache otimista local fazendo deep-merge em notas
    const existing = readLocalCache(sId);
    const prev = existing.find(item => item.id === docId) || baseSheet;
    const mergedNotas: Record<string, Record<string, BimesterGradeCell>> = { ...(prev.notas || {}) };
    for (const [stuId, discMap] of Object.entries(gradeUpdates)) {
      mergedNotas[stuId] = {
        ...(mergedNotas[stuId] || {}),
        ...discMap,
      };
    }
    const updatedLocal: BimesterSynthesisSheet = {
      ...prev,
      id: docId,
      schoolId: sId,
      disciplinas: (disciplinasOverride || prev.disciplinas || []).slice(0, 40),
      notas: mergedNotas,
      atualizadoPor: updatedBy,
      criadoEm: prev.criadoEm || now,
      atualizadoEm: now,
    };
    writeLocalCache(sId, [updatedLocal, ...existing.filter(item => item.id !== docId)]);
    dispatchSyncEvent();

    if (isDemoModeActive()) return;

    const path = `schools/${sId}/sintese_bimestral/${docId}`;
    try {
      await trackFirestoreWrite(
        setDoc(doc(db, 'schools', sId, 'sintese_bimestral', docId), sanitizePayload(partialPayload), { merge: true })
      );
    } catch (e) {
      reportFirestoreError(e, 'write', path);
      throw e;
    }
  },

  /**
   * Atualiza a observação/encaminhamento do Conselho de Classe de um estudante específico sem sobrescrever outros alunos.
   */
  async patchStudentCouncilNote(
    schoolId: string,
    baseSheet: BimesterSynthesisSheet,
    studentId: string,
    note: BimesterStudentCouncilNote,
    updatedBy: string
  ): Promise<void> {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(sId, baseSheet.anoLetivo || getActiveAcademicYear(), 'Salvar observação do conselho')) {
      throw new Error('Ano letivo arquivado (somente consulta).');
    }
    const docId = sanitizeDocId(baseSheet.id || buildSynthesisSheetId(baseSheet.anoLetivo, baseSheet.bimestre, baseSheet.classId));
    const now = new Date().toISOString();

    const stampedNote: BimesterStudentCouncilNote = {
      ...note,
      atualizadoPor: updatedBy,
      atualizadoEm: now,
    };

    const partialPayload: Record<string, unknown> = {
      id: docId,
      schoolId: sId,
      anoLetivo: baseSheet.anoLetivo,
      bimestre: baseSheet.bimestre,
      classId: baseSheet.classId,
      className: baseSheet.className,
      gradeSeries: baseSheet.gradeSeries || '',
      mediaCorte: typeof baseSheet.mediaCorte === 'number' ? baseSheet.mediaCorte : 5,
      disciplinas: (baseSheet.disciplinas || []).slice(0, 40),
      conselhoNotas: {
        [studentId]: stampedNote,
      },
      atualizadoPor: updatedBy,
      criadoEm: baseSheet.criadoEm || now,
      atualizadoEm: now,
    };

    const existing = readLocalCache(sId);
    const prev = existing.find(item => item.id === docId) || baseSheet;
    const updatedLocal: BimesterSynthesisSheet = {
      ...prev,
      id: docId,
      schoolId: sId,
      conselhoNotas: {
        ...(prev.conselhoNotas || {}),
        [studentId]: stampedNote,
      },
      atualizadoPor: updatedBy,
      criadoEm: prev.criadoEm || now,
      atualizadoEm: now,
    };
    writeLocalCache(sId, [updatedLocal, ...existing.filter(item => item.id !== docId)]);
    dispatchSyncEvent();

    if (isDemoModeActive()) return;

    const path = `schools/${sId}/sintese_bimestral/${docId}`;
    try {
      await trackFirestoreWrite(
        setDoc(doc(db, 'schools', sId, 'sintese_bimestral', docId), sanitizePayload(partialPayload), { merge: true })
      );
    } catch (e) {
      reportFirestoreError(e, 'write', path);
      throw e;
    }
  },

  async deleteSheet(schoolId: string, sheetId: string): Promise<void> {
    const sId = sanitizeDocId(schoolId || DEFAULT_SCHOOL_ID);
    if (!assertAcademicYearWritable(sId, getActiveAcademicYear(), 'Excluir planilha bimestral')) {
      throw new Error('Ano letivo arquivado (somente consulta).');
    }
    const docId = sanitizeDocId(sheetId);
    const existing = readLocalCache(sId);
    writeLocalCache(sId, existing.filter(item => item.id !== docId));
    dispatchSyncEvent();

    if (isDemoModeActive()) return;

    const path = `schools/${sId}/sintese_bimestral/${docId}`;
    try {
      await trackFirestoreWrite(deleteDoc(doc(db, 'schools', sId, 'sintese_bimestral', docId)));
    } catch (e) {
      reportFirestoreError(e, 'delete', path);
      throw e;
    }
  },
};
