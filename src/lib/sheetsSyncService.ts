// Serviço de Sincronização em Nuvem (Firebase Firestore Subcoleções + Cache Local Offline)
// Remove integrações legadas do Google Apps Script e opera 100% via Firestore isolado por escola.

import ocorrenciasBaseline from '../data/ocorrenciasBaseline.json';
import tabletsBaseline from '../data/tabletsBaseline.json';
import { firestoreService } from './firestoreService';
import { DEFAULT_SCHOOL_ID } from '../data/fallbackData';
import { DEFAULT_ACADEMIC_YEAR } from '../types';
import { assertAcademicYearWritable, getActiveAcademicYear, matchesAcademicYear, normalizeAcademicYear } from './academicYearState';
import { DEMO_ACADEMIC_YEAR, DEMO_SCHOOL_ID, getDemoStore, isDemoModeActive } from './demoSimulationStore';
import { normalizeActiveSchoolId } from './firestoreSanitizers';

export interface SyncResult<T> {
  success: boolean;
  data: T | null;
  source: 'api' | 'direct' | 'cache' | 'fallback' | 'firestore';
  message?: string;
  error?: string;
}

/**
 * Valida com segurança se uma string de texto é JSON e não contém tags HTML ou doctype
 */
export function isLikelyHtml(text: string): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  return (
    trimmed.startsWith('<') ||
    trimmed.toLowerCase().startsWith('<!doctype') ||
    trimmed.toLowerCase().includes('<html') ||
    trimmed.toLowerCase().includes('<head') ||
    trimmed.toLowerCase().includes('<body')
  );
}

/**
 * Faz fetch seguro garantindo que a resposta seja JSON válido
 */
export async function safeFetchJson<T = any>(
  url: string,
  options?: RequestInit
): Promise<{ ok: boolean; data: T | null; isHtml: boolean; rawText?: string }> {
  try {
    const res = await fetch(url, {
      ...options,
      headers: {
        Accept: 'application/json',
        ...(options?.headers || {}),
      },
    });

    const contentType = res.headers.get('content-type') || '';
    const text = await res.text();

    if (isLikelyHtml(text) || contentType.includes('text/html')) {
      return { ok: false, data: null, isHtml: true, rawText: text };
    }

    if (!res.ok) {
      return { ok: false, data: null, isHtml: false, rawText: text };
    }

    try {
      const json = JSON.parse(text);
      return { ok: true, data: json as T, isHtml: false };
    } catch {
      return { ok: false, data: null, isHtml: false, rawText: text };
    }
  } catch (err: any) {
    return { ok: false, data: null, isHtml: false, rawText: err.message };
  }
}

/**
 * Converte qualquer formato de data de ocorrência para timestamp numérico
 */
export function parseDataOcorrenciaToTimestamp(dStr: string): number {
  if (!dStr) return 0;
  const str = String(dStr).trim();
  if (str.includes('/')) {
    const parts = str.split('/');
    if (parts.length === 3) {
      const [d, m, y] = parts;
      const ano = y.length === 2 ? `20${y}` : y;
      const ms = new Date(`${ano}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T12:00:00`).getTime();
      if (!isNaN(ms)) return ms;
    }
  }
  if (str.includes('-')) {
    const parts = str.split('T')[0].split('-');
    if (parts.length === 3) {
      const [y, m, d] = parts;
      const ano = y.length === 2 ? `20${y}` : y;
      const ms = new Date(`${ano}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T12:00:00`).getTime();
      if (!isNaN(ms)) return ms;
    }
  }
  const parsed = new Date(str).getTime();
  return isNaN(parsed) ? 0 : parsed;
}

/**
 * Ordena ocorrências com as mais recentes em primeiro lugar
 */
export function ordenarOcorrenciasPorMaisRecentes(registros: any[]): any[] {
  if (!registros || !Array.isArray(registros)) return [];
  return [...registros].sort((a, b) => {
    const timeA = parseDataOcorrenciaToTimestamp(a.data);
    const timeB = parseDataOcorrenciaToTimestamp(b.data);
    if (timeB !== timeA) return timeB - timeA;

    const extractNum = (idStr: string) => {
      const match = String(idStr || '').match(/\d+/g);
      return match ? Number(match.join('')) : 0;
    };
    const numA = extractNum(a.id);
    const numB = extractNum(b.id);
    if (numB !== numA) return numB - numA;

    const extrairAula = (aulaStr: string) => {
      const match = String(aulaStr || '').match(/\d+/);
      return match ? Number(match[0]) : 0;
    };
    const aulaA = extrairAula(a.aula);
    const aulaB = extrairAula(b.aula);
    if (aulaB !== aulaA) return aulaB - aulaA;

    return (b.id || '').localeCompare(a.id || '', 'pt-BR', { numeric: true });
  });
}

function getCurrentSchoolId(): string {
  if (isDemoModeActive()) {
    return DEMO_SCHOOL_ID;
  }
  try {
    const s = localStorage.getItem('sigaescola_active_school_id');
    return normalizeActiveSchoolId(s, DEFAULT_SCHOOL_ID);
  } catch {
    return DEFAULT_SCHOOL_ID;
  }
}

function isStaleSeptemberOcorrencias(data: any): boolean {
  if (!data || !Array.isArray(data.registros) || data.registros.length === 0) return true;
  if (data.registros.length > 65) return false;
  let maxTs = 0;
  for (const r of data.registros) {
    const ts = parseDataOcorrenciaToTimestamp(r.data);
    if (ts > maxTs) maxTs = ts;
  }
  const cutoff = new Date('2026-09-25T23:59:59').getTime();
  return maxTs > 0 && maxTs <= cutoff;
}

function isStaleSeptemberTablets(data: any): boolean {
  if (!data || !Array.isArray(data.agendamentos) || data.agendamentos.length === 0) return true;
  if (data.agendamentos.length > 85) return false;
  let maxDate = '';
  for (const a of data.agendamentos) {
    const d = String(a.data || '').trim();
    if (d > maxDate) maxDate = d;
  }
  return !!maxDate && maxDate <= '2026-09-30';
}

function mergeUniqueOcorrencias(primary: any[], secondary: any[]): any[] {
  const seen = new Set<string>();
  const merged: any[] = [];
  for (const list of [primary, secondary]) {
    for (const r of (list || [])) {
      const key = r.id
        ? `id:${String(r.id).trim()}`
        : `k:${String(r.data || '').trim()}|${String(r.aula || '').trim()}|${String(r.estudante || '').trim()}|${String(r.ocorrencia || '').trim()}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(r);
      }
    }
  }
  return ordenarOcorrenciasPorMaisRecentes(merged);
}

function mergeUniqueAgendamentos(primary: any[], secondary: any[]): any[] {
  const seen = new Set<string>();
  const merged: any[] = [];
  for (const list of [primary, secondary]) {
    for (const ag of (list || [])) {
      const tipo = (ag.equipmentType || 'Tablet').trim().toLowerCase();
      const qty = Number(ag.quantity ?? ag.tablets ?? 0);
      const key = ag.id
        ? `id:${String(ag.id).trim()}`
        : `k:${String(ag.data || '').trim()}|${String(ag.aula || '').trim()}|${String(ag.professor || '').trim()}|${String(ag.turma || '').trim()}|${tipo}|${qty}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(ag);
      }
    }
  }
  return merged;
}

/**
 * Carrega a base de Ocorrências via subcoleções Firestore (com fallback seguro em cache local).
 */
export async function carregarOcorrenciasSeguro(
  classes: any[] = [],
  students: any[] = [],
  forceRefresh = false,
  academicYear?: number
): Promise<SyncResult<any>> {
  const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
  if (isDemoModeActive()) {
    const demoOc = getDemoStore().ocorrencias;
    return {
      success: true,
      data: {
        ...demoOc,
        schoolId: DEMO_SCHOOL_ID,
        anoLetivo: targetYear,
        registros: ordenarOcorrenciasPorMaisRecentes(
          (demoOc.registros || []).filter((r: any) => matchesAcademicYear(r?.anoLetivo, targetYear))
        ),
        tratativasFamilia: (demoOc.tratativasFamilia || []).filter((t: any) =>
          matchesAcademicYear(t?.anoLetivo, targetYear)
        ),
      },
      source: 'cache',
      message: `Modo Simulação (${targetYear}) — dados 100% locais e isolados`,
    };
  }
  const schoolId = getCurrentSchoolId();
  const isDefaultSchool = schoolId === DEFAULT_SCHOOL_ID;
  const cached = lerCacheOcorrencias(schoolId, targetYear);

  // 1. Firestore Cloud (subcoleções escaláveis por escola e ano letivo)
  try {
    const cloudData = await firestoreService.getOcorrencias(schoolId, forceRefresh, targetYear);
    if (cloudData && Array.isArray(cloudData.registros)) {
      let registrosFinais = ordenarOcorrenciasPorMaisRecentes(cloudData.registros);
      if (
        targetYear === DEFAULT_ACADEMIC_YEAR &&
        cached &&
        Array.isArray(cached.registros) &&
        cached.registros.length > registrosFinais.length &&
        isStaleSeptemberOcorrencias(cloudData) &&
        !isStaleSeptemberOcorrencias(cached)
      ) {
        registrosFinais = mergeUniqueOcorrencias(cached.registros, registrosFinais);
      }
      const defaults = gerarFallbackOcorrencias(classes, students);
      const sortedCloudData = {
        ...defaults,
        ...cloudData,
        anoLetivo: targetYear,
        registros: registrosFinais,
        ocorrencias: Array.isArray(cloudData.ocorrencias) && cloudData.ocorrencias.length > 0 ? cloudData.ocorrencias : defaults.ocorrencias,
        medidas: Array.isArray(cloudData.medidas) && cloudData.medidas.length > 0 ? cloudData.medidas : defaults.medidas,
        aulas: Array.isArray(cloudData.aulas) && cloudData.aulas.length > 0 ? cloudData.aulas : defaults.aulas,
        auxilio: Array.isArray(cloudData.auxilio) && cloudData.auxilio.length > 0 ? cloudData.auxilio : defaults.auxilio,
      };
      salvarCacheOcorrencias(sortedCloudData, schoolId, targetYear);
      return {
        success: true,
        data: sortedCloudData,
        source: 'firestore',
        message: 'Base sincronizada diretamente com o Firebase Firestore',
      };
    }
  } catch (err) {
    console.warn('Falha ao consultar Firestore para ocorrências:', err);
  }

  // 2. Cache local da unidade escolar (isolado por ano letivo)
  if (cached && Array.isArray(cached.registros) && cached.registros.length > 0) {
    const sortedCached = {
      ...cached,
      registros: ordenarOcorrenciasPorMaisRecentes(cached.registros),
    };
    return {
      success: true,
      data: sortedCached,
      source: 'cache',
      message: 'Operando com registros salvos localmente no navegador',
    };
  }

  // 3. Fallback em memória apenas para unidade legada em 2026
  if (
    targetYear === DEFAULT_ACADEMIC_YEAR &&
    isDefaultSchool &&
    ocorrenciasBaseline &&
    Array.isArray((ocorrenciasBaseline as any).registros) &&
    (ocorrenciasBaseline as any).registros.length > 0
  ) {
    const sortedBaseline = {
      ...ocorrenciasBaseline,
      registros: ordenarOcorrenciasPorMaisRecentes((ocorrenciasBaseline as any).registros),
    };
    return {
      success: true,
      data: sortedBaseline,
      source: 'fallback',
      message: 'Base inicial de referência carregada em modo somente leitura',
    };
  }

  const fallback = gerarFallbackOcorrencias(classes, students);
  return {
    success: true,
    data: { ...fallback, anoLetivo: targetYear },
    source: 'fallback',
    message: 'Base inicial limpa da unidade escolar carregada',
  };
}

/**
 * Carrega a base de Agendamento de Equipamentos via subcoleções Firestore (com fallback local).
 */
export async function carregarTabletsSeguro(
  classes: any[] = [],
  forceRefresh = false,
  academicYear?: number
): Promise<SyncResult<any>> {
  const targetYear = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
  if (isDemoModeActive()) {
    const demoTab = getDemoStore().tablets;
    const normalizedDemoAgs = (demoTab.agendamentos || [])
      .filter((ag: any) => matchesAcademicYear(ag?.anoLetivo, targetYear))
      .map((ag: any) => ({
        ...ag,
        anoLetivo: normalizeAcademicYear(ag?.anoLetivo ?? targetYear),
        aula: ag.aula || ag.horario || '',
        equipmentType: ag.equipmentType || ag.tipoEquipamento || 'Tablet',
        quantity: Number(ag.quantity ?? ag.tablets ?? ag.quantidade ?? 1),
        tablets: Number(ag.tablets ?? ag.quantity ?? ag.quantidade ?? 1),
      }));
    return {
      success: true,
      data: {
        ...demoTab,
        anoLetivo: targetYear,
        agendamentos: normalizedDemoAgs,
      },
      source: 'cache',
      message: `Modo Simulação (${targetYear}) — grade 100% local e isolada`,
    };
  }
  const schoolId = getCurrentSchoolId();
  const isDefaultSchool = schoolId === DEFAULT_SCHOOL_ID;
  const cached = lerCacheTablets(schoolId, targetYear);

  // 1. Firestore Cloud (subcoleções escaláveis por escola e ano letivo — respeita cache TTL salvo se forceRefresh=true)
  try {
    const cloudData = await firestoreService.getTablets(schoolId, forceRefresh, targetYear);
    if (cloudData && Array.isArray(cloudData.agendamentos)) {
      let agendamentosFinais = cloudData.agendamentos.filter((ag: any) =>
        matchesAcademicYear(ag?.anoLetivo, targetYear)
      );
      if (
        targetYear === DEFAULT_ACADEMIC_YEAR &&
        cached &&
        Array.isArray(cached.agendamentos) &&
        cached.agendamentos.length > agendamentosFinais.length &&
        isStaleSeptemberTablets(cloudData) &&
        !isStaleSeptemberTablets(cached)
      ) {
        const cachedYearAgs = cached.agendamentos.filter((ag: any) =>
          matchesAcademicYear(ag?.anoLetivo, targetYear)
        );
        agendamentosFinais = mergeUniqueAgendamentos(cachedYearAgs, agendamentosFinais);
      }
      const defaults = gerarFallbackTablets(classes);
      const mergedCloud = {
        ...defaults,
        ...cloudData,
        anoLetivo: targetYear,
        agendamentos: agendamentosFinais,
        horarios: Array.isArray(cloudData.horarios) && cloudData.horarios.length > 0 ? cloudData.horarios : defaults.horarios,
        equipamentos:
          Array.isArray(cloudData.equipamentos) && cloudData.equipamentos.length > 0
            ? cloudData.equipamentos
            : (cached?.equipamentos || defaults.equipamentos),
        gradeEquipamentoMap:
          cloudData.gradeEquipamentoMap && typeof cloudData.gradeEquipamentoMap === 'object'
            ? cloudData.gradeEquipamentoMap
            : (cached?.gradeEquipamentoMap || {}),
      };
      salvarCacheTablets(mergedCloud, schoolId, targetYear);
      return {
        success: true,
        data: mergedCloud,
        source: 'firestore',
        message: 'Grade sincronizada diretamente com o Firebase Firestore',
      };
    }
  } catch (err) {
    console.warn('Falha ao consultar Firestore para tablets:', err);
  }

  // 2. Cache local (isolado por ano letivo)
  if (cached && Array.isArray(cached.agendamentos) && cached.agendamentos.length > 0) {
    const filteredCached = {
      ...cached,
      anoLetivo: targetYear,
      agendamentos: cached.agendamentos.filter((ag: any) =>
        matchesAcademicYear(ag?.anoLetivo, targetYear)
      ),
    };
    return {
      success: true,
      data: filteredCached,
      source: 'cache',
      message: 'Operando com a grade salva localmente no navegador',
    };
  }

  // 3. Fallback em memória (somente leitura para unidade padrão vazia em 2026)
  if (
    targetYear === DEFAULT_ACADEMIC_YEAR &&
    isDefaultSchool &&
    tabletsBaseline &&
    Array.isArray((tabletsBaseline as any).agendamentos) &&
    (tabletsBaseline as any).agendamentos.length > 0
  ) {
    return {
      success: true,
      data: { ...(tabletsBaseline as any), anoLetivo: targetYear },
      source: 'fallback',
      message: 'Grade inicial de referência carregada em modo somente leitura',
    };
  }

  const fallback = gerarFallbackTablets(classes);
  return {
    success: true,
    data: { ...fallback, anoLetivo: targetYear },
    source: 'fallback',
    message: 'Grade inicial padrão da unidade escolar carregada',
  };
}

/**
 * Persiste ocorrência de forma atômica na subcoleção Firestore (1 documento por ocorrência) e atualiza cache local.
 */
export async function salvarOcorrenciaSeguro(payload: any, currentDb?: any): Promise<boolean> {
  const schoolId = getCurrentSchoolId();
  const targetYear = normalizeAcademicYear(payload?.anoLetivo ?? currentDb?.anoLetivo ?? getActiveAcademicYear());
  if (!assertAcademicYearWritable(schoolId, targetYear, 'Salvar Ocorrência')) {
    throw new Error(`Ano letivo ${targetYear} está arquivado (somente consulta).`);
  }

  try {
    let base = currentDb;
    if (!base) {
      base = (await firestoreService.getOcorrencias(schoolId, false, targetYear)) || lerCacheOcorrencias(schoolId, targetYear) || gerarFallbackOcorrencias();
    }

    if (payload.action === 'excluir' || payload.acao === 'excluir') {
      const registros = (base.registros || []).filter((r: any) => r.id !== payload.id);
      base = { ...base, registros };
      salvarCacheOcorrencias(base, schoolId, targetYear);
      if (!firestoreService.isQuotaCurrentlyExceeded() && payload.id) {
        await firestoreService.deleteOcorrenciaRecord(schoolId, payload.id);
      }
      return true;
    }

    if (payload.action === 'mediacao') {
      let updatedRecord: any = null;
      const registros = (base.registros || []).map((r: any) => {
        if (r.id === payload.id) {
          updatedRecord = { ...r, anoLetivo: normalizeAcademicYear(r.anoLetivo ?? targetYear), status: payload.status, mediacao: payload.mediacao, mediador: payload.mediador };
          return updatedRecord;
        }
        return r;
      });
      base = { ...base, registros };
      salvarCacheOcorrencias(base, schoolId, targetYear);
      if (!firestoreService.isQuotaCurrentlyExceeded() && updatedRecord) {
        await firestoreService.saveOcorrenciaRecord(schoolId, updatedRecord, targetYear);
      }
      return true;
    }

    if (payload.action === 'editar' || payload.acao === 'editar' || payload.action === 'atualizar') {
      const agora = new Date();
      const diaFmt = String(agora.getDate()).padStart(2, '0') + '/' + String(agora.getMonth() + 1).padStart(2, '0') + '/' + agora.getFullYear();
      const horaFmt = String(agora.getHours()).padStart(2, '0') + ':' + String(agora.getMinutes()).padStart(2, '0');
      const editadoEmStr = payload.editadoEm || `${diaFmt} às ${horaFmt}`;
      let updatedRecord: any = null;

      const registros = (base.registros || []).map((r: any) => {
        if (r.id === payload.id) {
          updatedRecord = {
            ...r,
            anoLetivo: normalizeAcademicYear(r.anoLetivo ?? targetYear),
            ...(payload.data !== undefined ? { data: payload.data } : {}),
            ...(payload.aula !== undefined ? { aula: payload.aula } : {}),
            ...(payload.turma !== undefined ? { turma: payload.turma } : {}),
            ...(payload.estudante !== undefined ? { estudante: payload.estudante } : {}),
            ...(payload.tutor !== undefined ? { tutor: payload.tutor } : {}),
            ...(payload.professor !== undefined ? { professor: payload.professor } : {}),
            ...(payload.ocorrencia !== undefined ? { ocorrencia: payload.ocorrencia } : {}),
            ...(payload.medida !== undefined ? { medida: payload.medida } : {}),
            ...(payload.auxilio !== undefined ? { auxilio: payload.auxilio } : {}),
            ...(payload.descricao !== undefined ? { descricao: payload.descricao } : {}),
            ...(payload.status !== undefined ? { status: payload.status } : {}),
            ...(payload.mediacao !== undefined ? { mediacao: payload.mediacao } : {}),
            ...(payload.mediador !== undefined ? { mediador: payload.mediador } : {}),
            editadoEm: editadoEmStr,
            editadoPor: payload.editadoPor || r.editadoPor,
          };
          return updatedRecord;
        }
        return r;
      });
      base = { ...base, registros };
      salvarCacheOcorrencias(base, schoolId, targetYear);
      if (!firestoreService.isQuotaCurrentlyExceeded() && updatedRecord) {
        await firestoreService.saveOcorrenciaRecord(schoolId, updatedRecord, targetYear);
      }
      return true;
    }

    if (payload.action === 'tratativa_familia') {
      const novaTratativa = {
        ...payload,
        anoLetivo: targetYear,
        id: payload.id || `trat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      };
      const tratativas = [...(base.tratativasFamilia || []), novaTratativa];
      base = { ...base, tratativasFamilia: tratativas };
      salvarCacheOcorrencias(base, schoolId, targetYear);
      if (!firestoreService.isQuotaCurrentlyExceeded()) {
        await firestoreService.saveTratativaFamilia(schoolId, novaTratativa, targetYear);
      }
      return true;
    }

    // Nova ocorrência com carimbo de auditoria e anoLetivo
    const agora = new Date();
    const diaFmt = String(agora.getDate()).padStart(2, '0') + '/' + String(agora.getMonth() + 1).padStart(2, '0') + '/' + agora.getFullYear();
    const horaFmt = String(agora.getHours()).padStart(2, '0') + ':' + String(agora.getMinutes()).padStart(2, '0');
    const horarioRegistroStr = payload.horarioRegistro || payload.dataPreenchimento || `${diaFmt} às ${horaFmt}`;
    const criadoEmStr = payload.criadoEm || agora.toISOString();
    const tsPreenchimento = payload.timestampPreenchimento || agora.getTime();

    const novaOcorr = {
      id: payload.id || '#OC-' + Math.floor(100000 + Math.random() * 900000),
      anoLetivo: targetYear,
      data: payload.data,
      aula: payload.aula,
      turma: payload.turma,
      estudante: payload.estudante,
      tutor: payload.tutor || '',
      professor: payload.professor,
      ocorrencia: payload.ocorrencia,
      medida: payload.medida,
      auxilio: payload.auxilio,
      descricao: payload.descricao,
      status: 'Pendente',
      mediacao: '',
      mediador: '',
      criadoEm: criadoEmStr,
      horarioRegistro: horarioRegistroStr,
      dataPreenchimento: horarioRegistroStr,
      timestampPreenchimento: tsPreenchimento,
    };
    const registros = [novaOcorr, ...(base.registros || [])];
    base = { ...base, registros };
    salvarCacheOcorrencias(base, schoolId, targetYear);

    if (!firestoreService.isQuotaCurrentlyExceeded()) {
      await firestoreService.saveOcorrenciaRecord(schoolId, novaOcorr, targetYear);
    }
  } catch (err) {
    console.warn('Erro ao atualizar ocorrência no Firestore:', err);
  }

  return true;
}

/**
 * Exclui ocorrência no Firestore e no cache local
 */
export async function excluirOcorrenciaSeguro(ocorrenciaId: string, currentDb?: any): Promise<boolean> {
  return salvarOcorrenciaSeguro({ action: 'excluir', id: ocorrenciaId }, currentDb);
}

/**
 * Salva as configurações de turmas, ocorrências principais e medidas pedagógicas (subcoleção module_config)
 */
export async function salvarConfigOcorrenciasSeguro(
  config: { turmas?: string[]; ocorrencias?: string[]; medidas?: string[]; aulas?: string[]; gradeHorarios?: any[] },
  currentDb?: any
): Promise<boolean> {
  const schoolId = getCurrentSchoolId();

  try {
    let base = currentDb;
    if (!base) {
      base = (await firestoreService.getOcorrencias(schoolId)) || lerCacheOcorrencias(schoolId) || gerarFallbackOcorrencias();
    }
    if (base) {
      const updatedBase = {
        ...base,
        turmasPersonalizadas: config.turmas !== undefined ? config.turmas : base.turmasPersonalizadas,
        ocorrencias: config.ocorrencias !== undefined ? config.ocorrencias : base.ocorrencias,
        medidas: config.medidas !== undefined ? config.medidas : base.medidas,
        aulas: config.aulas !== undefined ? config.aulas : base.aulas,
        gradeHorarios: config.gradeHorarios !== undefined ? config.gradeHorarios : base.gradeHorarios,
      };
      salvarCacheOcorrencias(updatedBase, schoolId);
      if (!firestoreService.isQuotaCurrentlyExceeded()) {
        await firestoreService.saveOcorrenciasConfig(schoolId, updatedBase);
      }
    }
  } catch (err) {
    console.warn('Erro ao salvar config de ocorrências no Firestore:', err);
  }

  return true;
}

/**
 * Envia reserva de tablets/equipamentos de forma atômica para a subcoleção Firestore
 */
export async function salvarReservaTabletsSeguro(
  payload: any,
  currentDb?: any,
  academicYear?: number
): Promise<{ ok: boolean; msg?: string }> {
  const schoolId = getCurrentSchoolId();
  const targetYear = normalizeAcademicYear(
    academicYear ?? payload?.anoLetivo ?? currentDb?.anoLetivo ?? getActiveAcademicYear()
  );
  if (!assertAcademicYearWritable(schoolId, targetYear, 'Salvar Reserva de Equipamentos')) {
    return {
      ok: false,
      msg: `Ano letivo ${targetYear} está arquivado (somente consulta).`,
    };
  }

  try {
    let base = currentDb;
    if (!base) {
      base =
        (await firestoreService.getTablets(schoolId, false, targetYear)) ||
        lerCacheTablets(schoolId, targetYear) ||
        gerarFallbackTablets();
    }

    if (payload.action === 'salvar_config_tablets') {
      base = {
        ...base,
        anoLetivo: targetYear,
        ...(payload.turmas ? { turmas: payload.turmas } : {}),
        ...(payload.horarios ? { horarios: payload.horarios } : {}),
        ...(payload.feriados ? { feriados: payload.feriados } : {}),
        ...(payload.maxTablets !== undefined ? { maxTablets: payload.maxTablets } : {}),
        ...(payload.equipamentos !== undefined ? { equipamentos: payload.equipamentos } : {}),
        ...(payload.equipmentTypes !== undefined ? { equipmentTypes: payload.equipmentTypes } : {}),
        ...(payload.gradeEquipamentoMap !== undefined ? { gradeEquipamentoMap: payload.gradeEquipamentoMap } : {}),
        ...(currentDb || {}),
      };
      salvarCacheTablets(base, schoolId, targetYear);
      if (!firestoreService.isQuotaCurrentlyExceeded()) {
        await firestoreService.saveTabletsConfig(schoolId, base);
      }
      return { ok: true };
    }

    if (payload.action === 'cancelar') {
      const removedIds: string[] = [];
      const agendamentos = (base.agendamentos || []).filter((ag: any) => {
        let shouldRemove = false;
        if (payload.id && ag.id) {
          shouldRemove = ag.id === payload.id;
        } else {
          const sameDate = (ag.data || '').trim() === (payload.data || '').trim();
          const sameAula = (ag.aula || '').trim() === (payload.aula || '').trim();
          const sameTurma = (ag.turma || '').trim() === (payload.turma || '').trim();
          const sameProf = !payload.professor || (ag.professor || '').trim() === (payload.professor || '').trim();
          const sameType =
            !payload.equipmentType ||
            (ag.equipmentType || 'Tablet').trim().toLowerCase() === String(payload.equipmentType).trim().toLowerCase();
          shouldRemove = sameDate && sameAula && sameTurma && sameProf && sameType;
        }
        if (shouldRemove && ag.id) {
          removedIds.push(ag.id);
        }
        return !shouldRemove;
      });
      base = { ...base, anoLetivo: targetYear, agendamentos };
      salvarCacheTablets(base, schoolId, targetYear);

      if (!firestoreService.isQuotaCurrentlyExceeded()) {
        const idsToDelete = removedIds.length > 0 ? removedIds : (payload.id ? [payload.id] : []);
        for (const id of idsToDelete) {
          await firestoreService.deleteTabletAgendamento(schoolId, id);
        }
      }
      return { ok: true };
    }

    if (payload.action === 'atualizar_status_agendamento') {
      let updatedAg: any = null;
      const agendamentos = (base.agendamentos || []).map((ag: any) => {
        const isMatch = payload.id && ag.id
          ? ag.id === payload.id
          : (ag.data || '').trim() === (payload.data || '').trim() &&
            (ag.aula || ag.horario || '').trim() === (payload.aula || '').trim() &&
            (ag.turma || '').trim() === (payload.turma || '').trim() &&
            (ag.professor || '').trim() === (payload.professor || '').trim();
        if (!isMatch) return ag;
        updatedAg = {
          ...ag,
          id: ag.id || payload.id || `ag-${Date.now()}`,
          anoLetivo: normalizeAcademicYear(ag.anoLetivo ?? targetYear),
          aula: ag.aula || ag.horario || payload.aula,
          equipmentType: ag.equipmentType || ag.tipoEquipamento || payload.equipmentType || 'Tablet',
          quantity: Number(ag.quantity ?? ag.tablets ?? ag.quantidade ?? 1),
          tablets: Number(ag.tablets ?? ag.quantity ?? ag.quantidade ?? 1),
          checkoutStatus: payload.checkoutStatus,
          ...(payload.retiradoEm !== undefined ? { retiradoEm: payload.retiradoEm } : {}),
          ...(payload.retiradoPor !== undefined ? { retiradoPor: payload.retiradoPor } : {}),
          ...(payload.quantidadeRetirada !== undefined ? { quantidadeRetirada: payload.quantidadeRetirada } : {}),
          ...(payload.devolvidoEm !== undefined ? { devolvidoEm: payload.devolvidoEm } : {}),
          ...(payload.devolvidoPor !== undefined ? { devolvidoPor: payload.devolvidoPor } : {}),
          ...(payload.ocorrenciaDevolucao !== undefined ? { ocorrenciaDevolucao: payload.ocorrenciaDevolucao } : {}),
          ...(payload.quantidadeAvariada !== undefined ? { quantidadeAvariada: payload.quantidadeAvariada } : {}),
          ...(payload.equipamentosAvariadosIds !== undefined ? { equipamentosAvariadosIds: payload.equipamentosAvariadosIds } : {}),
        };
        return updatedAg;
      });
      base = { ...base, anoLetivo: targetYear, agendamentos };
      salvarCacheTablets(base, schoolId, targetYear);

      if (updatedAg && !firestoreService.isQuotaCurrentlyExceeded()) {
        await firestoreService.saveTabletAgendamento(schoolId, updatedAg, targetYear);
      }
      return { ok: true };
    }

    // Novo agendamento de equipamento
    const qty = Number(payload.quantity ?? payload.tablets) || 1;
    const novoAg = {
      id: payload.id || `ag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      anoLetivo: targetYear,
      data: payload.data,
      aula: payload.aula,
      professor: payload.professor,
      turma: payload.turma,
      tablets: qty,
      quantity: qty,
      equipmentType: payload.equipmentType || 'Tablet',
      checkoutStatus: payload.checkoutStatus || 'aguardando_retirada',
    };
    const agendamentos = [novoAg, ...(base.agendamentos || [])];
    base = { ...base, anoLetivo: targetYear, agendamentos };
    salvarCacheTablets(base, schoolId, targetYear);

    if (!firestoreService.isQuotaCurrentlyExceeded()) {
      await firestoreService.saveTabletAgendamento(schoolId, novoAg, targetYear);
    }
  } catch (err) {
    console.warn('Erro ao atualizar tablets no Firestore:', err);
  }

  return { ok: true };
}

// Helpers de Cache Local (com fallback em memória caso localStorage esteja cheio)
const memoryOcorrenciasCache = new Map<string, any>();
const memoryTabletsCache = new Map<string, any>();

function freeLegacyStorageDuplicates() {
  const keys = [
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
  for (const k of keys) {
    try {
      localStorage.removeItem(k);
    } catch {}
  }
}

const pendingSheetsCacheWrites = new Map<string, () => void>();
let sheetsCacheFlushTimer: number | null = null;

function flushSheetsCacheWritesNow() {
  if (sheetsCacheFlushTimer !== null) {
    window.clearTimeout(sheetsCacheFlushTimer);
    sheetsCacheFlushTimer = null;
  }
  if (pendingSheetsCacheWrites.size === 0) return;
  const tasks = Array.from(pendingSheetsCacheWrites.values());
  pendingSheetsCacheWrites.clear();
  for (const fn of tasks) {
    try { fn(); } catch {}
  }
}

function scheduleSheetsCacheWrite(key: string, fn: () => void) {
  pendingSheetsCacheWrites.set(key, fn);
  if (typeof window === 'undefined') {
    flushSheetsCacheWritesNow();
    return;
  }
  if (sheetsCacheFlushTimer !== null) return;
  sheetsCacheFlushTimer = window.setTimeout(() => {
    sheetsCacheFlushTimer = null;
    if (typeof (window as any).requestIdleCallback === 'function') {
      (window as any).requestIdleCallback(flushSheetsCacheWritesNow, { timeout: 600 });
    } else {
      flushSheetsCacheWritesNow();
    }
  }, 140);
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushSheetsCacheWritesNow);
  window.addEventListener('beforeunload', flushSheetsCacheWritesNow);
}

export function salvarCacheOcorrencias(data: any, schoolId?: string, academicYear?: number) {
  if (isDemoModeActive()) {
    if (schoolId && schoolId !== DEMO_SCHOOL_ID) return;
    const year = normalizeAcademicYear(academicYear ?? data?.anoLetivo ?? getActiveAcademicYear());
    const current = getDemoStore().ocorrencias;
    const nextRegistros = Array.isArray(data?.registros)
      ? ordenarOcorrenciasPorMaisRecentes([
          ...(current.registros || []).filter((r: any) => !matchesAcademicYear(r?.anoLetivo, year)),
          ...data.registros.map((r: any) => ({ ...r, anoLetivo: normalizeAcademicYear(r?.anoLetivo ?? year) })),
        ])
      : current.registros;
    const nextTratativas = Array.isArray(data?.tratativasFamilia)
      ? [
          ...(current.tratativasFamilia || []).filter((t: any) => !matchesAcademicYear(t?.anoLetivo, year)),
          ...data.tratativasFamilia.map((t: any) => ({ ...t, anoLetivo: normalizeAcademicYear(t?.anoLetivo ?? year) })),
        ]
      : current.tratativasFamilia;
    getDemoStore().ocorrencias = {
      ...current,
      ...data,
      registros: nextRegistros,
      tratativasFamilia: nextTratativas,
    };
    return;
  }
  const sId = schoolId || getCurrentSchoolId();
  const year = normalizeAcademicYear(academicYear ?? data?.anoLetivo ?? getActiveAcademicYear());
  const baseKey = sId === DEFAULT_SCHOOL_ID ? 'CACHE_OCORRENCIAS_APP' : `CACHE_OCORRENCIAS_APP_${sId}`;
  const key = year === DEFAULT_ACADEMIC_YEAR ? baseKey : `${baseKey}_y${year}`;
  let payload = data;
  if (data && Array.isArray(data.registros)) {
    payload = {
      ...data,
      anoLetivo: year,
      registros: ordenarOcorrenciasPorMaisRecentes(data.registros),
    };
  }
  memoryOcorrenciasCache.set(key, payload);
  scheduleSheetsCacheWrite(key, () => {
    try {
      localStorage.setItem(key, JSON.stringify(payload));
    } catch {
      freeLegacyStorageDuplicates();
      try {
        localStorage.setItem(key, JSON.stringify(payload));
      } catch {
        if (payload && Array.isArray(payload.registros) && payload.registros.length > 300) {
          try {
            localStorage.setItem(key, JSON.stringify({
              ...payload,
              registros: payload.registros.slice(0, 300),
            }));
          } catch {}
        }
      }
    }
  });
}

export function lerCacheOcorrencias(schoolId?: string, academicYear?: number): any | null {
  const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
  if (isDemoModeActive()) {
    const demoOc = getDemoStore().ocorrencias;
    return {
      ...demoOc,
      anoLetivo: year,
      registros: (demoOc.registros || []).filter((r: any) => matchesAcademicYear(r?.anoLetivo, year)),
      tratativasFamilia: (demoOc.tratativasFamilia || []).filter((t: any) =>
        matchesAcademicYear(t?.anoLetivo, year)
      ),
    };
  }
  const sId = schoolId || getCurrentSchoolId();
  const baseKey = sId === DEFAULT_SCHOOL_ID ? 'CACHE_OCORRENCIAS_APP' : `CACHE_OCORRENCIAS_APP_${sId}`;
  const key = year === DEFAULT_ACADEMIC_YEAR ? baseKey : `${baseKey}_y${year}`;
  if (memoryOcorrenciasCache.has(key)) {
    return memoryOcorrenciasCache.get(key);
  }
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    memoryOcorrenciasCache.set(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function salvarCacheTablets(data: any, schoolId?: string, academicYear?: number) {
  if (isDemoModeActive()) {
    if (schoolId && schoolId !== DEMO_SCHOOL_ID) return;
    const year = normalizeAcademicYear(academicYear ?? data?.anoLetivo ?? getActiveAcademicYear());
    const current = getDemoStore().tablets;
    const nextAgendamentos = Array.isArray(data?.agendamentos)
      ? [
          ...(current.agendamentos || []).filter((ag: any) => !matchesAcademicYear(ag?.anoLetivo, year)),
          ...data.agendamentos.map((ag: any) => ({ ...ag, anoLetivo: normalizeAcademicYear(ag?.anoLetivo ?? year) })),
        ]
      : current.agendamentos;
    getDemoStore().tablets = {
      ...current,
      ...data,
      agendamentos: nextAgendamentos,
    };
    return;
  }
  const sId = schoolId || getCurrentSchoolId();
  const year = normalizeAcademicYear(academicYear ?? data?.anoLetivo ?? getActiveAcademicYear());
  const baseKey = sId === DEFAULT_SCHOOL_ID ? 'CACHE_TABLET_APP' : `CACHE_TABLET_APP_${sId}`;
  const key = year === DEFAULT_ACADEMIC_YEAR ? baseKey : `${baseKey}_y${year}`;
  const payload =
    data && typeof data === 'object'
      ? {
          ...data,
          anoLetivo: year,
          ...(Array.isArray(data.agendamentos)
            ? {
                agendamentos: data.agendamentos.filter((ag: any) =>
                  matchesAcademicYear(ag?.anoLetivo, year)
                ),
              }
            : {}),
        }
      : data;
  memoryTabletsCache.set(key, payload);
  scheduleSheetsCacheWrite(key, () => {
    try {
      localStorage.setItem(key, JSON.stringify(payload));
    } catch {
      freeLegacyStorageDuplicates();
      try {
        localStorage.setItem(key, JSON.stringify(payload));
      } catch {}
    }
  });
}

export function lerCacheTablets(schoolId?: string, academicYear?: number): any | null {
  const year = normalizeAcademicYear(academicYear ?? getActiveAcademicYear());
  if (isDemoModeActive()) {
    const demoTab = getDemoStore().tablets;
    return {
      ...demoTab,
      anoLetivo: year,
      agendamentos: (demoTab.agendamentos || []).filter((ag: any) =>
        matchesAcademicYear(ag?.anoLetivo, year)
      ),
    };
  }
  const sId = schoolId || getCurrentSchoolId();
  const baseKey = sId === DEFAULT_SCHOOL_ID ? 'CACHE_TABLET_APP' : `CACHE_TABLET_APP_${sId}`;
  const key = year === DEFAULT_ACADEMIC_YEAR ? baseKey : `${baseKey}_y${year}`;
  if (memoryTabletsCache.has(key)) {
    return memoryTabletsCache.get(key);
  }
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    memoryTabletsCache.set(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

function gerarFallbackOcorrencias(classes: any[] = [], students: any[] = []) {
  const listaEstudantes = students.map(s => {
    const cls = classes.find(c => c.id === s.classId);
    return {
      nome: s.name,
      turma: cls ? cls.name : 'Turma Geral',
      tutor: s.tutor || 'Equipe Pedagógica',
    };
  });

  return {
    estudantes: listaEstudantes,
    professores: [],
    ocorrencias: [
      'Indisciplina Leve: Conversas paralelas, uso indevido de celular, não realização de atividades.',
      'Desrespeito: Com colegas, com o professor ou com funcionários.',
      'Agressão verbal: Ofensas, xingamentos, ameaças ou humilhações.',
      'Agressão física: Ação intencional que cause dano corporal, dor ou lesão física.',
      'Dano ao patrimônio: Depredação voluntária de materiais, móveis ou instalações da escola.',
      'Uso inadequado de dispositivos eletrônicos: Celulares ou aparelhos sem autorização pedagógica.',
    ],
    medidas: [
      'Advertência Verbal: Conversa individual com o estudante.',
      'Advertência Escrita: Notificação formal anexada ao prontuário do estudante.',
      'Suspensão das Aulas: Afastamento temporário com atividades pedagógicas domiciliares.',
      'Termo de Ajustamento de Conduta Escolar (TAC): Pacto formal com responsáveis.',
      'Encaminhamento à Gestão: Avaliação pela direção ou coordenação pedagógica.',
    ],
    aulas: [
      '1ª AULA', '2ª AULA', '3ª AULA', '4ª AULA', '5ª AULA',
      '6ª AULA', '7ª AULA', '8ª AULA', '9ª AULA', 'INTERVALO', 'ALMOÇO', 'TUTORIA',
    ],
    auxilio: ['NENHUM AUXÍLIO', 'GESTÃO', 'COORDENAÇÃO', 'GESTÃO E COORDENAÇÃO'],
    registros: [],
    tratativasFamilia: [],
  };
}

function gerarFallbackTablets(classes: any[] = []) {
  const turmasNomes = classes.map(c => c.name);
  return {
    agendamentos: [],
    horarios: [
      '1ª Aula - (07h as 7h50)',
      '2ª Aula - (07h50 as 8h40)',
      '3ª Aula - (08h40 as 9h30)',
      'Intervalo - 09h30 as 9h45',
      '4ª Aula - (09h45 as 10h35)',
      '5ª Aula - (10h35 as 11h25)',
      '6ª Aula - (11h25 as 12h15)',
      'Almoço - 12h15 as 13h15',
      '7ª Aula - (13h15 as 14h05)',
      '8ª Aula - (14h05 as 14h55)',
      'Intervalo - 14h55 as 15h10',
      '9ª Aula - (15h10 as 16h)',
    ],
    professores: [],
    turmas: turmasNomes.length > 0 ? turmasNomes : [
      '6º Ano A', '6º Ano B', '6º Ano C',
      '7º Ano A', '8º Ano A', '8º Ano B',
      '9º Ano A', '9º Ano B', '1ª Série A',
      '1ª Série B', '2ª Série A', '3ª Série A',
    ],
    feriados: [
      { data: '2026-09-07', motivo: 'Independência do Brasil' },
      { data: '2026-10-12', motivo: 'Nossa Senhora Aparecida' },
    ],
    equipamentos: Array.from({ length: 23 }, (_, idx) => ({
      id: `eq-tablet-${String(idx + 1).padStart(2, '0')}`,
      nome: `Tablet ${String(idx + 1).padStart(2, '0')}`,
      tipo: 'Tablet',
      patrimonio: '',
      condicao: 'em_uso',
    })),
  };
}
