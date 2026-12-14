import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  setDoc,
} from 'firebase/firestore';
import { auth, db, trackFirestoreWrite } from './firebase';
import {
  EducacaoEspecialAtendimento,
  EducacaoEspecialPlano,
  Student,
  UserSession,
  canManageEducacaoEspecial,
} from '../types';
import { storageService } from '../data/storageService';
import { firestoreService } from './firestoreService';
import { assertAcademicYearWritable, matchesAcademicYear, getActiveAcademicYear } from './academicYearState';
import {
  DEMO_SCHOOL_ID,
  getDemoStore,
  isDemoModeActive,
  notifyDemoEducacaoEspecialAtendimentosUpdated,
  notifyDemoEducacaoEspecialPlanosUpdated,
  subscribeDemoEducacaoEspecialAtendimentos,
  subscribeDemoEducacaoEspecialPlanos,
} from './demoSimulationStore';
import { registrarAuditoria } from './auditService';
import { sanitizeDocId, sanitizeForFirestore } from './firestoreSanitizers';

const PLANOS_CACHE_PREFIX = 'eduscope_ee_planos_';
const ATENDIMENTOS_CACHE_PREFIX = 'eduscope_ee_atendimentos_';
const FALLBACK_SCHOOL_ID = 'school_default';

export const APOIOS_EDUCACAO_ESPECIAL_OPTIONS = [
  'Sala de Recursos / AEE',
  'Professor Auxiliar / PAEE',
  'Cuidador',
  'Intérprete de Libras',
  'Tecnologia Assistiva',
  'Adaptação Curricular',
] as const;

export const ESTRATEGIAS_DUA_OPTIONS = [
  'Tempo estendido',
  'Fonte ampliada',
  'Enunciados curtos',
  'Apoio visual',
  'Avaliação oral / pareada',
  'Mediação de leitura',
] as const;

function resolveSchoolId(schoolId?: string): string {
  if (isDemoModeActive()) return DEMO_SCHOOL_ID;
  const clean = (schoolId || '').trim();
  return clean || storageService.getActiveSchoolId() || FALLBACK_SCHOOL_ID;
}

function getPlanosCacheKey(schoolId: string): string {
  return `${PLANOS_CACHE_PREFIX}${schoolId}`;
}

function getAtendimentosCacheKey(schoolId: string): string {
  return `${ATENDIMENTOS_CACHE_PREFIX}${schoolId}`;
}

function readPlanosCache(schoolId: string): EducacaoEspecialPlano[] {
  if (isDemoModeActive()) {
    return [...(getDemoStore().educacaoEspecialPlanos || [])];
  }
  try {
    const raw = localStorage.getItem(getPlanosCacheKey(schoolId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function sanitizePlanosForAccess(
  list: EducacaoEspecialPlano[],
  allowConfidential: boolean
): EducacaoEspecialPlano[] {
  if (allowConfidential) return list;
  return list.map(p => stripConfidentialFromPlano(p) as EducacaoEspecialPlano);
}

function writePlanosCache(
  schoolId: string,
  list: EducacaoEspecialPlano[],
  allowConfidential: boolean = false
): void {
  if (isDemoModeActive()) {
    getDemoStore().educacaoEspecialPlanos = [...list];
    notifyDemoEducacaoEspecialPlanosUpdated();
    return;
  }
  try {
    const safeList = sanitizePlanosForAccess(list, allowConfidential);
    localStorage.setItem(getPlanosCacheKey(schoolId), JSON.stringify(safeList));
  } catch {
    // noop
  }
}

function readAtendimentosCache(schoolId: string): EducacaoEspecialAtendimento[] {
  if (isDemoModeActive()) {
    return [...(getDemoStore().educacaoEspecialAtendimentos || [])];
  }
  try {
    const raw = localStorage.getItem(getAtendimentosCacheKey(schoolId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAtendimentosCache(schoolId: string, list: EducacaoEspecialAtendimento[]): void {
  if (isDemoModeActive()) {
    getDemoStore().educacaoEspecialAtendimentos = [...list];
    notifyDemoEducacaoEspecialAtendimentosUpdated();
    return;
  }
  try {
    localStorage.setItem(getAtendimentosCacheKey(schoolId), JSON.stringify(list));
  } catch {
    // noop
  }
}

function sortPlanos(list: EducacaoEspecialPlano[]): EducacaoEspecialPlano[] {
  return [...list].sort((a, b) =>
    String(a.studentName || '').localeCompare(String(b.studentName || ''), 'pt-BR')
  );
}

function sortAtendimentosDesc(list: EducacaoEspecialAtendimento[]): EducacaoEspecialAtendimento[] {
  return [...list].sort((a, b) => {
    const cmp = String(b.data || '').localeCompare(String(a.data || ''));
    if (cmp !== 0) return cmp;
    return String(b.updatedAt || b.createdAt || '').localeCompare(
      String(a.updatedAt || a.createdAt || '')
    );
  });
}

function dispatchSyncEvent(kind: 'planos' | 'atendimentos'): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(`eduscope:educacao_especial_${kind}_updated`));
  } catch {
    // noop
  }
}

/**
 * Remove campos sigilosos (observacoesSigilosas) de um plano antes de expor ao Guia DUA
 * para professores regulares (conformidade estrita LGPD/ECA).
 */
export function stripConfidentialFromPlano(
  plano: EducacaoEspecialPlano
): Omit<EducacaoEspecialPlano, 'observacoesSigilosas'> {
  const { observacoesSigilosas: _removed, ...safe } = plano;
  return safe;
}

export const educacaoEspecialFirestoreService = {
  // =========================================================================
  // 1. PLANOS PAEE (/schools/{schoolId}/educacao_especial_planos)
  // =========================================================================

  getCachedPlanos(
    schoolId?: string,
    academicYear?: number,
    allowConfidential: boolean = false
  ): EducacaoEspecialPlano[] {
    const sId = resolveSchoolId(schoolId);
    const year = academicYear || getActiveAcademicYear();
    const cached = readPlanosCache(sId);

    // Conformidade LGPD em dispositivos compartilhados:
    // se um perfil não autorizado ler cache com resíduo de observacoesSigilosas, expurga imediatamente do localStorage.
    if (!allowConfidential && !isDemoModeActive()) {
      const hasConfidentialResidue = cached.some(
        p => typeof p.observacoesSigilosas === 'string' && p.observacoesSigilosas.trim().length > 0
      );
      if (hasConfidentialResidue) {
        writePlanosCache(sId, cached, false);
      }
    }

    const filtered = sortPlanos(cached.filter(p => matchesAcademicYear(p.anoLetivo, year)));
    return sanitizePlanosForAccess(filtered, allowConfidential);
  },

  subscribePlanos(
    schoolId: string | undefined,
    academicYear: number | undefined,
    onUpdate: (planos: EducacaoEspecialPlano[]) => void,
    allowConfidential: boolean = false
  ): () => void {
    const sId = resolveSchoolId(schoolId);
    const year = academicYear || getActiveAcademicYear();

    if (isDemoModeActive()) {
      return subscribeDemoEducacaoEspecialPlanos(items => {
        const filtered = sortPlanos(items.filter(p => matchesAcademicYear(p.anoLetivo, year)));
        onUpdate(sanitizePlanosForAccess(filtered, allowConfidential));
      });
    }

    onUpdate(educacaoEspecialFirestoreService.getCachedPlanos(sId, year, allowConfidential));

    let unsubFirestore = () => {};
    if (auth.currentUser) {
      try {
        const subcolName = allowConfidential
          ? 'educacao_especial_planos'
          : 'educacao_especial_guia_dua';
        const colRef = collection(db, 'schools', sId, subcolName);
        unsubFirestore = onSnapshot(
          colRef,
          snap => {
            const all: EducacaoEspecialPlano[] = [];
            snap.forEach(docSnap => {
              const data = docSnap.data() as EducacaoEspecialPlano;
              if (data) {
                all.push({
                  ...data,
                  id: data.id || docSnap.id,
                  schoolId: data.schoolId || sId,
                });
              }
            });
            const sanitizedAll = sanitizePlanosForAccess(sortPlanos(all), allowConfidential);
            writePlanosCache(sId, sanitizedAll, allowConfidential);
            onUpdate(sanitizedAll.filter(p => matchesAcademicYear(p.anoLetivo, year)));
          },
          err => {
            console.warn('[EducacaoEspecial] Erro ao assinar planos PAEE/DUA:', err?.message || err);
          }
        );
      } catch (err) {
        console.warn('[EducacaoEspecial] Falha ao iniciar listener de planos PAEE/DUA:', err);
      }
    }

    const handleLocalUpdate = () => {
      onUpdate(educacaoEspecialFirestoreService.getCachedPlanos(sId, year, allowConfidential));
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('eduscope:educacao_especial_planos_updated', handleLocalUpdate);
    }

    return () => {
      unsubFirestore();
      if (typeof window !== 'undefined') {
        window.removeEventListener('eduscope:educacao_especial_planos_updated', handleLocalUpdate);
      }
    };
  },

  async savePlano(
    planoInput: Omit<EducacaoEspecialPlano, 'id' | 'schoolId' | 'createdAt' | 'updatedAt'> & {
      id?: string;
      createdAt?: string;
    },
    currentUser: UserSession,
    schoolId?: string,
    syncStudentDua?: {
      allStudents: Student[];
      onStudentsUpdated?: (updated: Student[]) => void;
    }
  ): Promise<EducacaoEspecialPlano> {
    const sId = resolveSchoolId(schoolId);
    const now = new Date().toISOString();
    const anoLetivo = planoInput.anoLetivo || getActiveAcademicYear();
    if (!assertAcademicYearWritable(sId, anoLetivo, 'Salvar Plano PAEE')) {
      throw new Error(`Ano letivo ${anoLetivo} está arquivado (somente consulta).`);
    }
    const docId = sanitizeDocId(
      planoInput.id || `paee_${anoLetivo}_${planoInput.studentId}`
    );

    const payload: EducacaoEspecialPlano = {
      ...planoInput,
      id: docId,
      schoolId: sId,
      anoLetivo,
      apoiosAtivos: Array.from(
        new Set((planoInput.apoiosAtivos || []).map(s => s.trim()).filter(Boolean))
      ),
      estrategiasDua: Array.from(
        new Set((planoInput.estrategiasDua || []).map(s => s.trim()).filter(Boolean))
      ),
      potencialidades: String(planoInput.potencialidades || '').trim(),
      barreiras: String(planoInput.barreiras || '').trim(),
      estrategiasAvaliacao: String(planoInput.estrategiasAvaliacao || '').trim(),
      observacoesSigilosas: String(planoInput.observacoesSigilosas || '').trim(),
      profissionalResponsavel:
        String(planoInput.profissionalResponsavel || '').trim() || currentUser.name,
      metasBimestrais: Array.isArray(planoInput.metasBimestrais)
        ? planoInput.metasBimestrais
        : [],
      cronogramaAee: Array.isArray(planoInput.cronogramaAee)
        ? planoInput.cronogramaAee
        : [],
      createdAt: planoInput.createdAt || now,
      updatedAt: now,
      updatedBy: currentUser.name,
    };

    const existing = readPlanosCache(sId);
    const isEdit = existing.some(p => p.id === docId);
    const merged = sortPlanos([...existing.filter(p => p.id !== docId), payload]);

    const allowConf = canManageEducacaoEspecial(currentUser);
    if (isDemoModeActive()) {
      writePlanosCache(DEMO_SCHOOL_ID, merged, allowConf);
    } else {
      writePlanosCache(sId, merged, allowConf);
      const guiaDuaPayload = stripConfidentialFromPlano(payload);
      await trackFirestoreWrite(
        Promise.all([
          setDoc(
            doc(db, 'schools', sId, 'educacao_especial_planos', docId),
            sanitizeForFirestore(payload),
            { merge: true }
          ),
          setDoc(
            doc(db, 'schools', sId, 'educacao_especial_guia_dua', docId),
            sanitizeForFirestore(guiaDuaPayload),
            { merge: true }
          ),
        ])
      );
    }

    // Sincroniza o selo DUA / Inclusão no cadastro oficial do estudante (sem dados médicos ou sigilosos)
    if (syncStudentDua?.allStudents?.length) {
      const targetStu = syncStudentDua.allStudents.find(s => s.id === payload.studentId);
      if (targetStu) {
        const mergedDuaTags = Array.from(
          new Set([
            ...(Array.isArray(targetStu.duaTags) ? targetStu.duaTags : []),
            ...payload.estrategiasDua,
          ])
        ).slice(0, 12);

        const pedagogicalSummary =
          payload.estrategiasAvaliacao ||
          targetStu.duaNeeds ||
          payload.estrategiasDua.join(', ');

        const updatedStu: Student = {
          ...targetStu,
          duaEnabled: true,
          duaTags: mergedDuaTags,
          duaNeeds: pedagogicalSummary.slice(0, 400),
        };

        const updatedList = syncStudentDua.allStudents.map(s =>
          s.id === updatedStu.id ? updatedStu : s
        );

        try {
          await firestoreService.batchSaveStudents([updatedStu], sId, anoLetivo);
          storageService.setStudents(updatedList, sId, anoLetivo);
          syncStudentDua.onStudentsUpdated?.(updatedList);
        } catch (err) {
          console.warn('[EducacaoEspecial] Falha ao sincronizar selo DUA no estudante:', err);
        }
      }
    }

    void registrarAuditoria(
      isEdit ? 'ATUALIZOU_PLANO_PAEE' : 'CRIOU_PLANO_PAEE',
      'educacao_especial',
      docId,
      `${isEdit ? 'Atualizou' : 'Criou'} Plano PAEE (${anoLetivo}) para ${payload.studentName} (${payload.className}) — ${payload.apoiosAtivos.length} apoio(s) ativo(s), ${payload.estrategiasDua.length} estratégia(s) DUA.`
    );

    dispatchSyncEvent('planos');
    return payload;
  },

  async deletePlano(
    plano: EducacaoEspecialPlano,
    schoolId?: string
  ): Promise<void> {
    const sId = resolveSchoolId(schoolId || plano.schoolId);
    if (!assertAcademicYearWritable(sId, plano.anoLetivo || getActiveAcademicYear(), 'Excluir Plano PAEE')) {
      throw new Error('Ano letivo arquivado (somente consulta).');
    }
    const docId = sanitizeDocId(plano.id);
    const remaining = readPlanosCache(sId).filter(p => p.id !== docId);

    if (isDemoModeActive()) {
      writePlanosCache(DEMO_SCHOOL_ID, remaining, true);
    } else {
      writePlanosCache(sId, remaining, true);
      await trackFirestoreWrite(
        Promise.all([
          deleteDoc(doc(db, 'schools', sId, 'educacao_especial_planos', docId)),
          deleteDoc(doc(db, 'schools', sId, 'educacao_especial_guia_dua', docId)).catch(() => {}),
        ])
      );
    }

    void registrarAuditoria(
      'EXCLUIU_PLANO_PAEE',
      'educacao_especial',
      docId,
      `Removeu Plano PAEE (${plano.anoLetivo}) de ${plano.studentName} (${plano.className}).`
    );

    dispatchSyncEvent('planos');
  },

  // =========================================================================
  // 2. ATENDIMENTOS AEE & DEVOLUTIVAS (/schools/{schoolId}/educacao_especial_atendimentos)
  // =========================================================================

  getCachedAtendimentos(
    schoolId?: string,
    academicYear?: number
  ): EducacaoEspecialAtendimento[] {
    const sId = resolveSchoolId(schoolId);
    const year = academicYear || getActiveAcademicYear();
    return sortAtendimentosDesc(
      readAtendimentosCache(sId).filter(a => matchesAcademicYear(a.anoLetivo, year))
    );
  },

  subscribeAtendimentos(
    schoolId: string | undefined,
    academicYear: number | undefined,
    onUpdate: (items: EducacaoEspecialAtendimento[]) => void
  ): () => void {
    const sId = resolveSchoolId(schoolId);
    const year = academicYear || getActiveAcademicYear();

    if (isDemoModeActive()) {
      return subscribeDemoEducacaoEspecialAtendimentos(items => {
        onUpdate(sortAtendimentosDesc(items.filter(a => matchesAcademicYear(a.anoLetivo, year))));
      });
    }

    onUpdate(educacaoEspecialFirestoreService.getCachedAtendimentos(sId, year));

    let unsubFirestore = () => {};
    if (auth.currentUser) {
      try {
        const colRef = collection(db, 'schools', sId, 'educacao_especial_atendimentos');
        unsubFirestore = onSnapshot(
          colRef,
          snap => {
            const all: EducacaoEspecialAtendimento[] = [];
            snap.forEach(docSnap => {
              const data = docSnap.data() as EducacaoEspecialAtendimento;
              if (data) {
                all.push({
                  ...data,
                  id: data.id || docSnap.id,
                  schoolId: data.schoolId || sId,
                });
              }
            });
            writeAtendimentosCache(sId, sortAtendimentosDesc(all));
            onUpdate(
              sortAtendimentosDesc(all.filter(a => matchesAcademicYear(a.anoLetivo, year)))
            );
          },
          err => {
            console.warn(
              '[EducacaoEspecial] Erro ao assinar atendimentos AEE:',
              err?.message || err
            );
          }
        );
      } catch (err) {
        console.warn('[EducacaoEspecial] Falha ao iniciar listener de atendimentos AEE:', err);
      }
    }

    const handleLocalUpdate = () => {
      onUpdate(educacaoEspecialFirestoreService.getCachedAtendimentos(sId, year));
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(
        'eduscope:educacao_especial_atendimentos_updated',
        handleLocalUpdate
      );
    }

    return () => {
      unsubFirestore();
      if (typeof window !== 'undefined') {
        window.removeEventListener(
          'eduscope:educacao_especial_atendimentos_updated',
          handleLocalUpdate
        );
      }
    };
  },

  async saveAtendimento(
    input: Omit<
      EducacaoEspecialAtendimento,
      'id' | 'schoolId' | 'registradoPor' | 'registradoPorId' | 'createdAt' | 'updatedAt'
    > & {
      id?: string;
      createdAt?: string;
    },
    currentUser: UserSession,
    schoolId?: string
  ): Promise<EducacaoEspecialAtendimento> {
    const sId = resolveSchoolId(schoolId);
    const now = new Date().toISOString();
    const anoLetivo = input.anoLetivo || getActiveAcademicYear();
    if (!assertAcademicYearWritable(sId, anoLetivo, 'Salvar atendimento AEE')) {
      throw new Error(`Ano letivo ${anoLetivo} está arquivado (somente consulta).`);
    }
    const docId = sanitizeDocId(
      input.id || `aee_${anoLetivo}_${Date.now()}_${Math.floor(Math.random() * 1000)}`
    );

    const payload: EducacaoEspecialAtendimento = {
      ...input,
      id: docId,
      schoolId: sId,
      anoLetivo,
      objetivo: String(input.objetivo || '').trim(),
      evolucao: String(input.evolucao || '').trim(),
      participantes: String(input.participantes || '').trim(),
      encaminhamentos: String(input.encaminhamentos || '').trim(),
      sigiloso: Boolean(
        input.sigiloso || input.tipo === 'devolutiva_familia' || input.tipo === 'rede_apoio'
      ),
      registradoPor: currentUser.name,
      registradoPorId: currentUser.id || currentUser.uid,
      createdAt: input.createdAt || now,
      updatedAt: now,
    };

    const existing = readAtendimentosCache(sId);
    const isEdit = existing.some(a => a.id === docId);
    const merged = sortAtendimentosDesc([...existing.filter(a => a.id !== docId), payload]);

    if (isDemoModeActive()) {
      writeAtendimentosCache(DEMO_SCHOOL_ID, merged);
    } else {
      writeAtendimentosCache(sId, merged);
      await trackFirestoreWrite(
        setDoc(
          doc(db, 'schools', sId, 'educacao_especial_atendimentos', docId),
          sanitizeForFirestore(payload),
          { merge: true }
        )
      );
    }

    const actionCode =
      payload.tipo === 'devolutiva_familia' || payload.tipo === 'rede_apoio'
        ? 'REGISTROU_DEVOLUTIVA_AEE'
        : 'REGISTROU_ATENDIMENTO_AEE';

    void registrarAuditoria(
      actionCode,
      'educacao_especial',
      docId,
      `${isEdit ? 'Atualizou' : 'Registrou'} ${
        payload.tipo === 'aee_sala_recursos'
          ? 'atendimento AEE'
          : payload.tipo === 'devolutiva_familia'
          ? 'devolutiva com família'
          : payload.tipo === 'rede_apoio'
          ? 'articulação com rede de apoio'
          : 'articulação docente'
      } de ${payload.studentName} (${payload.className}) em ${payload.data}.`
    );

    dispatchSyncEvent('atendimentos');
    return payload;
  },

  async deleteAtendimento(
    item: EducacaoEspecialAtendimento,
    schoolId?: string
  ): Promise<void> {
    const sId = resolveSchoolId(schoolId || item.schoolId);
    if (!assertAcademicYearWritable(sId, item.anoLetivo || getActiveAcademicYear(), 'Excluir atendimento AEE')) {
      throw new Error('Ano letivo arquivado (somente consulta).');
    }
    const docId = sanitizeDocId(item.id);
    const remaining = readAtendimentosCache(sId).filter(a => a.id !== docId);

    if (isDemoModeActive()) {
      writeAtendimentosCache(DEMO_SCHOOL_ID, remaining);
    } else {
      writeAtendimentosCache(sId, remaining);
      await trackFirestoreWrite(
        deleteDoc(doc(db, 'schools', sId, 'educacao_especial_atendimentos', docId))
      );
    }

    void registrarAuditoria(
      'EXCLUIU_ATENDIMENTO_AEE',
      'educacao_especial',
      docId,
      `Excluiu registro AEE/Devolutiva (${item.data}) de ${item.studentName} (${item.className}).`
    );

    dispatchSyncEvent('atendimentos');
  },
};
