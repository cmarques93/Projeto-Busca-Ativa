import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
} from 'firebase/firestore';
import { auth, db, trackFirestoreWrite } from './firebase';
import {
  AnnouncementAudience,
  AnnouncementCategory,
  AnnouncementReadReceipt,
  InternalAnnouncement,
  UserAccount,
  UserRole,
  UserSession,
} from '../types';
import {
  ALL_SCHOOL_ROLES,
  doesNameMatchUser,
  getNotificationUserKey,
  publishSchoolNotification,
} from './notificationService';
import { DEMO_SCHOOL_ID, getDemoStore, isDemoModeActive } from './demoSimulationStore';

const CACHE_PREFIX = 'eduscope_internal_announcements_v1_';
const MAX_ANNOUNCEMENTS = 40;

const CATEGORY_PRIORITY: Record<AnnouncementCategory, number> = {
  urgente: 0,
  pedagogico: 1,
  administrativo: 2,
};

export const ANNOUNCEMENT_CATEGORY_META: Record<
  AnnouncementCategory,
  {
    label: string;
    badgeClass: string;
    borderClass: string;
    dotClass: string;
  }
> = {
  urgente: {
    label: 'Urgente',
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-200',
    borderClass: 'border-l-rose-500',
    dotClass: 'bg-rose-500',
  },
  pedagogico: {
    label: 'Pedagógico',
    badgeClass: 'bg-indigo-100 text-indigo-800 border-indigo-200',
    borderClass: 'border-l-indigo-500',
    dotClass: 'bg-indigo-500',
  },
  administrativo: {
    label: 'Administrativo',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
    borderClass: 'border-l-amber-500',
    dotClass: 'bg-amber-500',
  },
};

export const ANNOUNCEMENT_AUDIENCE_META: Record<
  AnnouncementAudience,
  {
    label: string;
    roles: UserRole[];
  }
> = {
  todos: {
    label: 'Todos os Servidores',
    roles: ALL_SCHOOL_ROLES,
  },
  professores: {
    label: 'Professores',
    roles: ['professor'],
  },
  gestao_secretaria: {
    label: 'Gestão / Secretaria',
    roles: ['admin_escola', 'admin', 'gestao_paac', 'aoe'],
  },
};

export function canManageAnnouncements(user?: UserSession | null): boolean {
  if (!user) return false;
  return (
    user.role === 'admin_escola' ||
    user.role === 'admin' ||
    user.role === 'gestao_paac' ||
    user.role === 'super_admin' ||
    Boolean(user.isUniversal)
  );
}

export function getTodayLocalIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getDefaultExpirationIso(daysAhead = 7): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysAhead);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isAnnouncementExpired(announcement: Pick<InternalAnnouncement, 'expiresAt'>): boolean {
  if (!announcement.expiresAt) return false;
  return announcement.expiresAt < getTodayLocalIso();
}

export function sortAnnouncementsByPriorityAndDate(
  items: InternalAnnouncement[]
): InternalAnnouncement[] {
  return [...items].sort((a, b) => {
    const pA = CATEGORY_PRIORITY[a.category] ?? 9;
    const pB = CATEGORY_PRIORITY[b.category] ?? 9;
    if (pA !== pB) return pA - pB;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
}

export function isAnnouncementVisibleToUser(
  announcement: InternalAnnouncement,
  user: UserSession
): boolean {
  if (!announcement.active || isAnnouncementExpired(announcement)) return false;

  // Gestão e criador sempre veem o comunicado para poder gerenciar e acompanhar leitura
  if (canManageAnnouncements(user)) return true;
  if (
    announcement.createdByOperatorId &&
    user.id &&
    announcement.createdByOperatorId === user.id
  ) {
    return true;
  }

  if (announcement.audience === 'todos') return true;
  const targetRoles = ANNOUNCEMENT_AUDIENCE_META[announcement.audience]?.roles || ALL_SCHOOL_ROLES;
  return targetRoles.includes(user.role);
}

export function canViewReadTracking(
  announcement: InternalAnnouncement,
  user: UserSession
): boolean {
  if (canManageAnnouncements(user)) return true;
  if (
    announcement.createdByOperatorId &&
    user.id &&
    announcement.createdByOperatorId === user.id
  ) {
    return true;
  }
  return doesNameMatchUser(announcement.createdByName, user);
}

export function findUserReadReceipt(
  announcement: InternalAnnouncement,
  user: UserSession
): AnnouncementReadReceipt | null {
  const receipts = announcement.receipts || [];
  if (receipts.length === 0) return null;
  const myKey = getNotificationUserKey(user);

  return (
    receipts.find(
      r =>
        r.id === myKey ||
        (user.id && r.operatorId && r.operatorId === user.id) ||
        doesNameMatchUser(r.nome, user)
    ) || null
  );
}

export interface AnnouncementTrackingSummary {
  confirmed: Array<{
    key: string;
    name: string;
    roleLabel: string;
    role: UserRole;
    confirmedAt: string;
  }>;
  pending: Array<{
    key: string;
    name: string;
    roleLabel: string;
    role: UserRole;
  }>;
  confirmedCount: number;
  totalTargetCount: number;
}

/**
 * Cruza o público-alvo do comunicado com os operadores ativos da escola para montar
 * o contador ("X de Y servidores cientes") e as listas de confirmados e pendentes.
 */
export function computeAnnouncementReadTracking(
  announcement: InternalAnnouncement,
  schoolUsers: UserAccount[]
): AnnouncementTrackingSummary {
  const targetRoles =
    ANNOUNCEMENT_AUDIENCE_META[announcement.audience]?.roles || ALL_SCHOOL_ROLES;
  const receipts = announcement.receipts || [];

  const activeTargets = (schoolUsers || []).filter(
    u =>
      u.active !== false &&
      !u.isUniversal &&
      u.role !== 'super_admin' &&
      u.id !== 'usr-master' &&
      targetRoles.includes(u.role)
  );

  const matchedReceiptIds = new Set<string>();
  const confirmed: AnnouncementTrackingSummary['confirmed'] = [];
  const pending: AnnouncementTrackingSummary['pending'] = [];

  for (const op of activeTargets) {
    const opKey = getNotificationUserKey(op);
    const match = receipts.find(
      r =>
        r.id === opKey ||
        (r.operatorId && r.operatorId === op.id) ||
        doesNameMatchUser(r.nome, op)
    );

    if (match) {
      matchedReceiptIds.add(match.id);
      confirmed.push({
        key: op.id || opKey,
        name: op.name,
        roleLabel: op.roleLabel || match.roleLabel || op.role,
        role: op.role,
        confirmedAt: match.confirmedAt,
      });
    } else {
      pending.push({
        key: op.id || opKey,
        name: op.name,
        roleLabel: op.roleLabel || op.role,
        role: op.role,
      });
    }
  }

  // Inclui eventuais confirmações de usuários extras (ex: perfil Master ou operador recém-criado)
  for (const r of receipts) {
    if (!matchedReceiptIds.has(r.id)) {
      confirmed.push({
        key: r.id,
        name: r.nome,
        roleLabel: r.roleLabel || r.perfil,
        role: r.perfil,
        confirmedAt: r.confirmedAt,
      });
    }
  }

  confirmed.sort((a, b) => String(b.confirmedAt).localeCompare(String(a.confirmedAt)));
  pending.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  return {
    confirmed,
    pending,
    confirmedCount: confirmed.length,
    totalTargetCount: Math.max(activeTargets.length, confirmed.length),
  };
}

function getCacheKey(schoolId: string): string {
  return `${CACHE_PREFIX}${schoolId || 'default'}`;
}

export function readCachedAnnouncements(schoolId: string): InternalAnnouncement[] {
  if (isDemoModeActive()) {
    return sortAnnouncementsByPriorityAndDate(getDemoStore().announcements);
  }
  try {
    const raw = localStorage.getItem(getCacheKey(schoolId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? sortAnnouncementsByPriorityAndDate(parsed) : [];
  } catch {
    return [];
  }
}

function writeCachedAnnouncements(schoolId: string, items: InternalAnnouncement[]): void {
  if (isDemoModeActive()) {
    if (schoolId !== DEMO_SCHOOL_ID) return;
    getDemoStore().announcements = sortAnnouncementsByPriorityAndDate(items).slice(0, MAX_ANNOUNCEMENTS);
    return;
  }
  try {
    localStorage.setItem(
      getCacheKey(schoolId),
      JSON.stringify(sortAnnouncementsByPriorityAndDate(items).slice(0, MAX_ANNOUNCEMENTS))
    );
  } catch {
    // ignora quota de localStorage
  }
}

function sanitizeStr(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

/**
 * Consulta sob demanda (getDocs com aproveitamento do cache offline IndexedDB)
 * os comunicados da unidade escolar e suas respectivas confirmações de leitura.
 */
export async function fetchSchoolAnnouncements(
  schoolId: string
): Promise<InternalAnnouncement[]> {
  if (!schoolId) return [];
  if (isDemoModeActive()) {
    return sortAnnouncementsByPriorityAndDate(getDemoStore().announcements);
  }
  if (!auth.currentUser) {
    return readCachedAnnouncements(schoolId);
  }

  try {
    const colRef = collection(db, 'schools', schoolId, 'comunicados');
    const q = query(colRef, orderBy('createdAt', 'desc'), limit(MAX_ANNOUNCEMENTS));
    const snap = await getDocs(q);

    const announcements: InternalAnnouncement[] = await Promise.all(
      snap.docs.map(async docSnap => {
        const raw = docSnap.data() as Omit<InternalAnnouncement, 'receipts'>;
        let receipts: AnnouncementReadReceipt[] = [];
        try {
          const receiptsSnap = await getDocs(
            collection(db, 'schools', schoolId, 'comunicados', docSnap.id, 'leituras')
          );
          receipts = receiptsSnap.docs.map(r => ({
            ...(r.data() as AnnouncementReadReceipt),
            id: r.id,
          }));
        } catch (receiptErr) {
          console.warn('[announcementsService] Falha ao ler confirmações de leitura:', receiptErr);
        }
        return {
          ...raw,
          id: docSnap.id,
          receipts,
        };
      })
    );

    if (isDemoModeActive()) {
      return sortAnnouncementsByPriorityAndDate(getDemoStore().announcements);
    }
    const sorted = sortAnnouncementsByPriorityAndDate(announcements);
    writeCachedAnnouncements(schoolId, sorted);
    return sorted;
  } catch (err) {
    console.warn('[announcementsService] Usando cache local de comunicados:', err);
    return readCachedAnnouncements(schoolId);
  }
}

export interface CreateAnnouncementInput {
  schoolId: string;
  title: string;
  message: string;
  category: AnnouncementCategory;
  audience: AnnouncementAudience;
  expiresAt: string;
  author: UserSession;
}

export async function createSchoolAnnouncement(
  input: CreateAnnouncementInput
): Promise<InternalAnnouncement> {
  const nowIso = new Date().toISOString();
  const id = `com_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const createdByUid = auth.currentUser?.uid || input.author.id || 'local-operator';

  const docPayload: Omit<InternalAnnouncement, 'receipts'> = {
    id,
    schoolId: sanitizeStr(input.schoolId, 100),
    title: sanitizeStr(input.title, 160),
    message: sanitizeStr(input.message, 3000),
    category: input.category,
    audience: input.audience,
    expiresAt: sanitizeStr(input.expiresAt || getDefaultExpirationIso(7), 20),
    createdAt: nowIso,
    createdByUid: sanitizeStr(createdByUid, 128),
    ...(input.author.id ? { createdByOperatorId: sanitizeStr(input.author.id, 128) } : {}),
    createdByName: sanitizeStr(input.author.name, 200) || 'Gestão Escolar',
    createdByRole: input.author.role,
    active: true,
  };

  const fullItem: InternalAnnouncement = { ...docPayload, receipts: [] };

  // Atualiza cache local imediatamente
  const cached = readCachedAnnouncements(input.schoolId);
  writeCachedAnnouncements(input.schoolId, [fullItem, ...cached.filter(c => c.id !== id)]);

  if (!isDemoModeActive() && auth.currentUser) {
    const ref = doc(db, 'schools', input.schoolId, 'comunicados', id);
    await trackFirestoreWrite(setDoc(ref, docPayload));
  }

  // Integra com a Central de Notificações em tempo real para avisar imediatamente o público-alvo
  const targetRoles = ANNOUNCEMENT_AUDIENCE_META[input.audience]?.roles || ALL_SCHOOL_ROLES;
  const catLabel = ANNOUNCEMENT_CATEGORY_META[input.category]?.label || 'Comunicado';
  void publishSchoolNotification({
    schoolId: input.schoolId,
    category: 'comunicado',
    priority: input.category === 'urgente' ? 'alta' : 'media',
    title: `[Mural • ${catLabel}] ${docPayload.title}`,
    message: `${docPayload.message.slice(0, 220)}${docPayload.message.length > 220 ? '…' : ''}`,
    createdBy: docPayload.createdByName,
    createdByRole: docPayload.createdByRole,
    targetRoles,
    actionModule: 'inicio',
    actionLabel: 'Ver no Mural',
    referenceId: id,
  });

  return fullItem;
}

export async function confirmAnnouncementRead(
  schoolId: string,
  announcementId: string,
  user: UserSession
): Promise<AnnouncementReadReceipt> {
  const ackId = getNotificationUserKey(user);
  const nowIso = new Date().toISOString();
  const uid = auth.currentUser?.uid || user.id || ackId;

  const receipt: AnnouncementReadReceipt = {
    id: sanitizeStr(ackId, 128),
    announcementId: sanitizeStr(announcementId, 128),
    schoolId: sanitizeStr(schoolId, 100),
    uid: sanitizeStr(uid, 128),
    ...(user.id ? { operatorId: sanitizeStr(user.id, 128) } : {}),
    nome: sanitizeStr(user.name, 200) || 'Servidor',
    perfil: user.role,
    ...(user.roleLabel ? { roleLabel: sanitizeStr(user.roleLabel, 120) } : {}),
    confirmedAt: nowIso,
  };

  // Atualiza cache local otimista
  const cached = readCachedAnnouncements(schoolId);
  const next = cached.map(item => {
    if (item.id !== announcementId) return item;
    const existing = item.receipts || [];
    const filtered = existing.filter(r => r.id !== receipt.id);
    return { ...item, receipts: [receipt, ...filtered] };
  });
  writeCachedAnnouncements(schoolId, next);

  if (!isDemoModeActive() && auth.currentUser) {
    const ref = doc(db, 'schools', schoolId, 'comunicados', announcementId, 'leituras', receipt.id);
    try {
      const existingSnap = await getDoc(ref);
      if (existingSnap.exists()) {
        // Comprovante já existe no Firestore (evita operação de update bloqueada por allow update: if false)
        const existingData = existingSnap.data() as AnnouncementReadReceipt;
        return { ...receipt, ...existingData, id: existingSnap.id };
      }
      await trackFirestoreWrite(setDoc(ref, receipt));
    } catch (err: any) {
      const code = String(err?.code || '').toLowerCase();
      if (code === 'permission-denied') {
        // Em condição de corrida entre duas abas, o comprovante pode já ter sido criado pela outra aba
        console.warn('[announcementsService] Confirmação de leitura já registrada em outra sessão.');
      } else {
        throw err;
      }
    }
  }

  return receipt;
}

export async function deleteSchoolAnnouncement(
  schoolId: string,
  announcement: InternalAnnouncement
): Promise<void> {
  const cached = readCachedAnnouncements(schoolId);
  writeCachedAnnouncements(
    schoolId,
    cached.filter(item => item.id !== announcement.id)
  );

  if (isDemoModeActive() || !auth.currentUser) return;

  // Remove confirmações da subcoleção antes de excluir o comunicado
  const receipts = announcement.receipts || [];
  if (receipts.length > 0) {
    await Promise.allSettled(
      receipts.map(r =>
        deleteDoc(doc(db, 'schools', schoolId, 'comunicados', announcement.id, 'leituras', r.id))
      )
    );
  }
  await trackFirestoreWrite(
    deleteDoc(doc(db, 'schools', schoolId, 'comunicados', announcement.id))
  );
}
