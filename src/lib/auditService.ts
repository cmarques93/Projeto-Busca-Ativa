import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { auth, db, trackFirestoreWrite } from './firebase';
import { UserRole, UserSession } from '../types';
import { DEFAULT_SCHOOL_ID } from '../data/fallbackData';
import { DEMO_SCHOOL_ID, getDemoStore, isDemoModeActive } from './demoSimulationStore';

export type AuditAction =
  | 'VISUALIZOU_DOSSIE'
  | 'VISUALIZOU_VULNERABILIDADE'
  | 'EDITOU_VULNERABILIDADE'
  | 'VISUALIZOU_ATESTADO_MEDICO'
  | 'EDITOU_ATESTADO_MEDICO'
  | 'VISUALIZOU_CONSELHO_TUTELAR'
  | 'EDITOU_CONSELHO_TUTELAR'
  | 'EXPORTOU_PDF'
  | 'EXPORTOU_EXCEL'
  | 'EXPORTOU_LGPD_TITULAR'
  | 'ABRIU_OCORRENCIA'
  | 'EDITOU_MEDIACAO_FAMILIAR'
  | 'CONFIRMACAO_SESSAO_GOOGLE'
  | 'LOGIN_GOOGLE'
  | 'VINCULO_PRIMEIRO_ACESSO_GOOGLE'
  | 'ALTERNOU_PAPEL_MASTER'
  | (string & {});

export interface AuditContextOverride {
  schoolId?: string;
  userRole?: UserRole;
  operatorName?: string;
}

export interface AuditLogEntry {
  id: string;
  schoolId: string;
  userId: string;
  userEmail: string;
  userRole: string;
  acao: string;
  modulo: string;
  registroId: string;
  detalhes: string;
  timestampIso: string;
  timestampMs: number;
}

const VALID_ROLES = new Set<UserRole>([
  'super_admin',
  'admin_escola',
  'admin',
  'gestao_paac',
  'aoe',
  'professor',
]);

let activeAuditSession: UserSession | null = null;
let activeAuditSchoolId: string = DEFAULT_SCHOOL_ID;

/**
 * Sincroniza o contexto da sessão ativa (operador + escola) para que qualquer módulo
 * possa invocar registrarAuditoria(acao, modulo, registroId, detalhes) de forma centralizada.
 */
export function setAuditSessionContext(session: UserSession | null, schoolId?: string): void {
  activeAuditSession = session;
  if (schoolId && schoolId.trim()) {
    activeAuditSchoolId = schoolId.trim();
  } else if (session?.schoolId && session.schoolId.trim()) {
    activeAuditSchoolId = session.schoolId.trim();
  }
}

function sanitizeText(value: unknown, maxLen: number, fallback = '-'): string {
  const raw = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return fallback;
  return raw.length > maxLen ? `${raw.slice(0, Math.max(1, maxLen - 1))}…` : raw;
}

function resolveSchoolId(override?: AuditContextOverride): string {
  if (isDemoModeActive()) return DEMO_SCHOOL_ID;
  const fromOverride = override?.schoolId?.trim();
  if (fromOverride) return sanitizeText(fromOverride, 100, DEFAULT_SCHOOL_ID);

  const fromSession = activeAuditSession?.schoolId?.trim();
  if (fromSession) return sanitizeText(fromSession, 100, DEFAULT_SCHOOL_ID);

  if (activeAuditSchoolId) return sanitizeText(activeAuditSchoolId, 100, DEFAULT_SCHOOL_ID);

  try {
    const stored = localStorage.getItem('sigaescola_active_school_id');
    if (stored && stored.trim()) return sanitizeText(stored.trim(), 100, DEFAULT_SCHOOL_ID);
  } catch {
    // ignora acesso indisponível ao localStorage
  }

  return DEFAULT_SCHOOL_ID;
}

function resolveUserRole(override?: AuditContextOverride): UserRole {
  const candidate = override?.userRole || activeAuditSession?.role || 'professor';
  return VALID_ROLES.has(candidate) ? candidate : 'professor';
}

function generateAuditLogId(): string {
  const randomPart = Math.random().toString(36).slice(2, 10);
  return `audit_${Date.now()}_${randomPart}`;
}

function parseFirestoreTimestamp(raw: any): { iso: string; ms: number } {
  if (!raw) return { iso: '', ms: 0 };
  if (typeof raw === 'object' && typeof raw.toDate === 'function') {
    const dt: Date = raw.toDate();
    if (!Number.isNaN(dt.getTime())) {
      return { iso: dt.toISOString(), ms: dt.getTime() };
    }
  }
  if (typeof raw === 'object' && typeof raw.seconds === 'number') {
    const ms = raw.seconds * 1000 + Math.floor((raw.nanoseconds || 0) / 1e6);
    return { iso: new Date(ms).toISOString(), ms };
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { iso: new Date(raw).toISOString(), ms: raw };
  }
  const dt = new Date(String(raw));
  if (!Number.isNaN(dt.getTime())) {
    return { iso: dt.toISOString(), ms: dt.getTime() };
  }
  return { iso: String(raw), ms: 0 };
}

/**
 * Grava um registro imutável de auditoria na coleção "audit_logs" do Firestore (LGPD).
 * Execução não bloqueante e compatível com a fila offline (IndexedDB) do Firestore,
 * garantindo que fluxos operacionais como chamada e ocorrências nunca sejam interrompidos.
 */
export async function registrarAuditoria(
  acao: AuditAction,
  modulo: string,
  registroId: string,
  detalhes: string,
  contextOverride?: AuditContextOverride
): Promise<boolean> {
  if (isDemoModeActive()) {
    try {
      const store = getDemoStore();
      const userRole = resolveUserRole(contextOverride);
      const isMasterSimulatingTeacher =
        activeAuditSession?.isMasterAccount === true && activeAuditSession?.role === 'professor';
      const rawOperator = contextOverride?.operatorName || activeAuditSession?.name || 'Operador Simulação';
      const operatorTag =
        isMasterSimulatingTeacher && !rawOperator.toLowerCase().includes('master simulando')
          ? `Master simulando professor: ${activeAuditSession?.name || rawOperator}`
          : rawOperator;
      const userEmail = activeAuditSession?.email || 'demo@escola.sp.gov.br';
      const enrichedDetails = operatorTag
        ? `[Operador: ${operatorTag} | Acesso: modo_simulacao] ${detalhes || ''}`.trim()
        : detalhes || '-';
      store.auditLogs.unshift({
        id: generateAuditLogId(),
        schoolId: DEMO_SCHOOL_ID,
        userId: activeAuditSession?.id || 'demo-user',
        userEmail: sanitizeText(userEmail.toLowerCase(), 200, 'demo@escola.sp.gov.br'),
        userRole,
        acao: sanitizeText(acao, 80, 'ACAO_SISTEMA'),
        modulo: sanitizeText(modulo, 80, 'sistema'),
        registroId: sanitizeText(registroId, 160, 'sem_id'),
        detalhes: sanitizeText(enrichedDetails, 1000, '-'),
        timestamp: new Date().toISOString(),
      });
      if (store.auditLogs.length > 300) store.auditLogs.length = 300;
    } catch {
      // noop
    }
    return true;
  }
  try {
    const firebaseUser = auth.currentUser;
    if (!firebaseUser || !firebaseUser.uid || !firebaseUser.email) {
      return false;
    }

    const schoolId = resolveSchoolId(contextOverride);
    const userRole = resolveUserRole(contextOverride);
    const operatorTag = contextOverride?.operatorName || activeAuditSession?.name;
    const authModeTag = activeAuditSession?.authMethod || 'google_individual';
    const masterActingTag =
      activeAuditSession?.isMasterAccount && activeAuditSession.role !== 'super_admin'
        ? ` | Master atuando como: ${activeAuditSession.role}`
        : '';

    const enrichedDetails = operatorTag
      ? `[Operador: ${operatorTag} | Acesso: ${authModeTag}${masterActingTag}] ${detalhes || ''}`.trim()
      : detalhes || 'Registro de auditoria LGPD.';

    // Exatamente os 9 campos exigidos por isValidAuditLogPayload em firestore.rules (sem campos extras)
    const payload = {
      schoolId: sanitizeText(schoolId, 100, DEFAULT_SCHOOL_ID),
      userId: firebaseUser.uid,
      userEmail: firebaseUser.email.trim().toLowerCase().slice(0, 200),
      userRole,
      acao: sanitizeText(acao, 80, 'ACAO_SISTEMA'),
      modulo: sanitizeText(modulo, 80, 'sistema'),
      registroId: sanitizeText(registroId, 160, 'sem_id'),
      detalhes: sanitizeText(enrichedDetails, 1000, '-'),
      timestamp: serverTimestamp(),
    };

    const logId = generateAuditLogId();
    const ref = doc(db, 'audit_logs', logId);
    await trackFirestoreWrite(setDoc(ref, payload));
    return true;
  } catch (err) {
    console.warn('[LGPD Auditoria] Não foi possível gravar log em audit_logs:', err);
    return false;
  }
}

export interface FetchAuditLogsParams {
  schoolId?: string; // Obrigatório para admin_escola; opcional para super_admin ('__ALL__' ou undefined)
  isSuperAdmin?: boolean;
  maxResults?: number;
}

/**
 * Lê registros imutáveis da coleção `audit_logs` com isolamento por escola.
 * - Em Modo Simulação: lê exclusivamente a memória local isolada (`getDemoStore().auditLogs`).
 * - Em Produção: utiliza consultas de índice único (sem exigir índice composto) e ordenação determinística em memória.
 */
export async function fetchAuditLogs(params: FetchAuditLogsParams): Promise<AuditLogEntry[]> {
  const cap = Math.min(Math.max(params.maxResults || 400, 50), 800);

  if (isDemoModeActive()) {
    const demoLogs = getDemoStore().auditLogs || [];
    const targetSchool = !params.isSuperAdmin
      ? DEMO_SCHOOL_ID
      : params.schoolId && params.schoolId !== '__ALL__'
      ? params.schoolId
      : null;

    return demoLogs
      .map(item => {
        const parsed = parseFirestoreTimestamp(item.timestamp);
        return {
          id: item.id,
          schoolId: item.schoolId || DEMO_SCHOOL_ID,
          userId: item.userId || 'demo-user',
          userEmail: item.userEmail || 'direcao.demo@escola.sp.gov.br',
          userRole: item.userRole || 'admin_escola',
          acao: item.acao || 'ACAO_SISTEMA',
          modulo: item.modulo || 'sistema',
          registroId: item.registroId || '-',
          detalhes: item.detalhes || '-',
          timestampIso: parsed.iso,
          timestampMs: parsed.ms,
        };
      })
      .filter(entry => (!targetSchool ? true : entry.schoolId === targetSchool))
      .sort((a, b) => b.timestampMs - a.timestampMs)
      .slice(0, cap);
  }

  const lockedSchoolId = !params.isSuperAdmin
    ? (params.schoolId || resolveSchoolId()).trim()
    : params.schoolId && params.schoolId !== '__ALL__'
    ? params.schoolId.trim()
    : '';

  const colRef = collection(db, 'audit_logs');

  try {
    let snap;
    if (lockedSchoolId) {
      // Índice simples de campo único (`schoolId`) — evita FAILED_PRECONDITION por índice composto
      const q = query(colRef, where('schoolId', '==', lockedSchoolId), limit(cap));
      snap = await getDocs(q);
    } else {
      try {
        const q = query(colRef, orderBy('timestamp', 'desc'), limit(cap));
        snap = await getDocs(q);
      } catch {
        const qFallback = query(colRef, limit(cap));
        snap = await getDocs(qFallback);
      }
    }

    const entries: AuditLogEntry[] = snap.docs.map(d => {
      const data = d.data() as Record<string, any>;
      const parsed = parseFirestoreTimestamp(data.timestamp);
      return {
        id: d.id,
        schoolId: String(data.schoolId || DEFAULT_SCHOOL_ID),
        userId: String(data.userId || '-'),
        userEmail: String(data.userEmail || '-'),
        userRole: String(data.userRole || 'professor'),
        acao: String(data.acao || 'ACAO_SISTEMA'),
        modulo: String(data.modulo || 'sistema'),
        registroId: String(data.registroId || '-'),
        detalhes: String(data.detalhes || '-'),
        timestampIso: parsed.iso,
        timestampMs: parsed.ms,
      };
    });

    const filtered = lockedSchoolId
      ? entries.filter(e => e.schoolId === lockedSchoolId)
      : entries;

    return filtered.sort((a, b) => b.timestampMs - a.timestampMs);
  } catch (err) {
    console.warn('[LGPD Auditoria] Falha ao consultar audit_logs:', err);
    throw err;
  }
}
