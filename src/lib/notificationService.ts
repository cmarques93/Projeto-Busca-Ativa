import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
  deleteDoc,
} from 'firebase/firestore';
import { db, auth, reportSnapshotPendingWrites, trackFirestoreWrite } from './firebase';
import {
  NotificationCategory,
  NotificationPriority,
  SchoolNotification,
  UserRole,
  UserSession,
} from '../types';
import { normalizeTeacherKey } from '../utils/timetableEngine';
import {
  DEMO_SCHOOL_ID,
  getDemoStore,
  isDemoModeActive,
  notifyDemoNotificationsUpdated,
  subscribeDemoNotifications,
} from './demoSimulationStore';
import { getActiveAcademicYear, normalizeAcademicYear } from './academicYearState';

const CACHE_KEY_PREFIX = 'eduscope_notifications_v1_';
const SOUND_PREF_KEY = 'eduscope_notification_sound_enabled';
const BROWSER_NOTIF_PREF_KEY = 'eduscope_notification_browser_enabled';
const MAX_STORED_NOTIFICATIONS = 120;

export const GESTAO_ADMIN_ROLES: UserRole[] = ['gestao_paac', 'admin_escola', 'admin'];
export const ALL_SCHOOL_ROLES: UserRole[] = ['gestao_paac', 'admin_escola', 'admin', 'professor', 'aoe'];

function getCacheKey(schoolId: string): string {
  return `${CACHE_KEY_PREFIX}${schoolId || 'default'}`;
}

function readCachedNotifications(schoolId: string): SchoolNotification[] {
  if (isDemoModeActive()) {
    return [...getDemoStore().notifications];
  }
  try {
    const raw = localStorage.getItem(getCacheKey(schoolId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeCachedNotifications(schoolId: string, list: SchoolNotification[]): void {
  if (isDemoModeActive()) {
    if (schoolId !== DEMO_SCHOOL_ID) return;
    getDemoStore().notifications = list.slice(0, MAX_STORED_NOTIFICATIONS);
    notifyDemoNotificationsUpdated();
    return;
  }
  try {
    localStorage.setItem(
      getCacheKey(schoolId),
      JSON.stringify(list.slice(0, MAX_STORED_NOTIFICATIONS))
    );
  } catch {
    // Ignora limite de quota do localStorage
  }
}

function sanitizeStr(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(item => stripUndefined(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Gera uma chave segura (sem pontos ou barras) para indexar `readBy` e `dismissedBy` no Firestore.
 */
export function getNotificationUserKey(user: Pick<UserSession, 'id' | 'username' | 'name' | 'role'>): string {
  const base = user.id || user.username || normalizeTeacherKey(user.name) || user.role;
  const clean = String(base)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 60);
  return `u_${clean || 'operador'}`;
}

/**
 * Compara se um nome-alvo (ex: "Prof. Rogério Silva", "ROGERIO SILVA") corresponde ao usuário logado.
 */
export function doesNameMatchUser(targetName: string, user: Pick<UserSession, 'name' | 'username'>): boolean {
  const tKey = normalizeTeacherKey(targetName);
  const uKey = normalizeTeacherKey(user.name);
  if (!tKey || !uKey) return false;
  if (tKey === uKey) return true;
  if (tKey.length >= 6 && (uKey.includes(tKey) || tKey.includes(uKey))) return true;

  // Compara primeiro + último sobrenome quando ambos têm 2+ palavras
  const tTokens = tKey.split(' ').filter(w => w.length >= 2);
  const uTokens = uKey.split(' ').filter(w => w.length >= 2);
  if (tTokens.length >= 2 && uTokens.length >= 2) {
    if (tTokens[0] === uTokens[0] && tTokens[tTokens.length - 1] === uTokens[uTokens.length - 1]) {
      return true;
    }
  }
  return false;
}

/**
 * Decide se uma notificação deve aparecer na caixa de entrada do usuário logado.
 */
export function isNotificationForUser(
  notification: SchoolNotification,
  user: UserSession | null
): boolean {
  if (!user || user.isUniversal || user.role === 'super_admin') return false;

  const userKey = getNotificationUserKey(user);
  if (notification.dismissedBy && notification.dismissedBy[userKey]) {
    return false;
  }

  // Exclui o autor da ação (para não receber alerta do que acabou de cadastrar), exceto comunicados
  if (
    notification.excludeActorName &&
    notification.category !== 'comunicado' &&
    doesNameMatchUser(notification.excludeActorName, user)
  ) {
    return false;
  }

  const hasIdTargets =
    Array.isArray(notification.targetUserIds) && notification.targetUserIds.length > 0;
  const hasEmailTargets =
    Array.isArray(notification.targetUserEmails) && notification.targetUserEmails.length > 0;
  const hasNamedTargets =
    Array.isArray(notification.targetUserNames) && notification.targetUserNames.length > 0;
  const hasIndividualTargets = hasIdTargets || hasEmailTargets || hasNamedTargets;
  const hasRoleTargets =
    Array.isArray(notification.targetRoles) && notification.targetRoles.length > 0;

  if (hasIdTargets) {
    const userIds = [user.id, user.uid].filter((v): v is string => Boolean(v && v.trim()));
    if (userIds.some(uid => notification.targetUserIds!.includes(uid))) {
      return true;
    }
  }

  if (hasEmailTargets && user.email) {
    const normEmail = user.email.trim().toLowerCase();
    if (notification.targetUserEmails!.some(em => String(em || '').trim().toLowerCase() === normEmail)) {
      return true;
    }
  }

  if (hasNamedTargets && notification.targetUserNames!.some(n => doesNameMatchUser(n, user))) {
    return true;
  }

  if (hasRoleTargets && notification.targetRoles!.includes(user.role)) {
    return true;
  }

  // Se não especificou nem papéis nem destinatários individuais, considera broadcast escolar
  if (!hasIndividualTargets && !hasRoleTargets) {
    return true;
  }

  return false;
}

export function isNotificationReadByUser(
  notification: SchoolNotification,
  user: UserSession | null
): boolean {
  if (!user) return true;
  const userKey = getNotificationUserKey(user);
  return Boolean(notification.readBy && notification.readBy[userKey]);
}

export interface PublishNotificationInput {
  schoolId: string;
  anoLetivo?: number;
  category: NotificationCategory;
  priority: NotificationPriority;
  title: string;
  message: string;
  createdBy: string;
  createdByRole?: UserRole;
  targetRoles?: UserRole[];
  targetUserNames?: string[];
  targetUserIds?: string[];
  targetUserEmails?: string[];
  excludeActorName?: string;
  actionModule?: string;
  actionSubTab?: string;
  actionLabel?: string;
  referenceId?: string;
}

/**
 * Publica uma notificação em tempo real na subcoleção `/schools/{schoolId}/notificacoes`.
 * Nunca lança exceção bloqueante no fluxo principal do usuário.
 */
export async function publishSchoolNotification(
  input: PublishNotificationInput
): Promise<SchoolNotification | null> {
  if (!input.schoolId) return null;

  const nowIso = new Date().toISOString();
  const id = `ntf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const cleanTargetRoles = Array.isArray(input.targetRoles)
    ? Array.from(new Set(input.targetRoles)).slice(0, 10)
    : undefined;

  const cleanTargetNames = Array.isArray(input.targetUserNames)
    ? Array.from(
        new Set(
          input.targetUserNames
            .map(n => sanitizeStr(n, 160))
            .filter(Boolean)
        )
      ).slice(0, 30)
    : undefined;

  const cleanTargetIds = Array.isArray(input.targetUserIds)
    ? Array.from(new Set(input.targetUserIds.map(i => sanitizeStr(i, 128)).filter(Boolean))).slice(0, 30)
    : undefined;

  const cleanTargetEmails = Array.isArray(input.targetUserEmails)
    ? Array.from(
        new Set(input.targetUserEmails.map(em => sanitizeStr(em, 200).toLowerCase()).filter(Boolean))
      ).slice(0, 30)
    : undefined;

  const payload: SchoolNotification = stripUndefined({
    id,
    schoolId: sanitizeStr(input.schoolId, 100),
    anoLetivo: normalizeAcademicYear(input.anoLetivo ?? getActiveAcademicYear()),
    category: input.category,
    priority: input.priority,
    title: sanitizeStr(input.title, 200) || 'Nova atualização',
    message: sanitizeStr(input.message, 1200) || 'Novo registro no sistema.',
    createdBy: sanitizeStr(input.createdBy, 200) || 'Sistema',
    createdByRole: input.createdByRole,
    createdAt: nowIso,
    targetRoles: cleanTargetRoles,
    targetUserNames: cleanTargetNames,
    targetUserIds: cleanTargetIds,
    targetUserEmails: cleanTargetEmails,
    excludeActorName: input.excludeActorName ? sanitizeStr(input.excludeActorName, 200) : undefined,
    actionModule: input.actionModule ? sanitizeStr(input.actionModule, 60) : undefined,
    actionSubTab: input.actionSubTab ? sanitizeStr(input.actionSubTab, 60) : undefined,
    actionLabel: input.actionLabel ? sanitizeStr(input.actionLabel, 80) : undefined,
    referenceId: input.referenceId ? sanitizeStr(input.referenceId, 140) : undefined,
    readBy: {},
    dismissedBy: {},
  });

  // Atualiza cache local imediatamente e dispara evento para o mesmo computador
  const cached = readCachedNotifications(input.schoolId);
  const nextList = [payload, ...cached.filter(n => n.id !== payload.id)].slice(
    0,
    MAX_STORED_NOTIFICATIONS
  );
  writeCachedNotifications(input.schoolId, nextList);
  window.dispatchEvent(
    new CustomEvent('eduscope-notification-local', { detail: { schoolId: input.schoolId, item: payload } })
  );

  // Grava no Firestore se usuário estiver autenticado e fora do modo simulação
  if (isDemoModeActive() || !auth.currentUser) {
    return payload;
  }

  try {
    const ref = doc(db, 'schools', input.schoolId, 'notificacoes', id);
    await trackFirestoreWrite(setDoc(ref, payload));
  } catch (err) {
    console.warn('[notificationService] Falha ao gravar notificação no Firestore:', err);
  }

  return payload;
}

/**
 * Assina em tempo real as notificações da unidade escolar.
 */
export function subscribeSchoolNotifications(
  schoolId: string,
  onData: (items: SchoolNotification[]) => void
): () => void {
  if (!schoolId) {
    onData([]);
    return () => {};
  }

  if (isDemoModeActive()) {
    return subscribeDemoNotifications(onData);
  }

  // Entrega cache imediato enquanto Firestore responde
  const initialCache = readCachedNotifications(schoolId);
  if (initialCache.length > 0) {
    onData(initialCache);
  }

  const handleLocalEvent = (ev: Event) => {
    if (isDemoModeActive()) return;
    const detail = (ev as CustomEvent)?.detail;
    if (detail?.schoolId === schoolId) {
      onData(readCachedNotifications(schoolId));
    }
  };
  window.addEventListener('eduscope-notification-local', handleLocalEvent);

  const colRef = collection(db, 'schools', schoolId, 'notificacoes');
  const q = query(colRef, orderBy('createdAt', 'desc'), limit(MAX_STORED_NOTIFICATIONS));

  const snapshotSourceKey = `notifications:${schoolId}`;
  const unsubscribe = onSnapshot(
    q,
    { includeMetadataChanges: true },
    snap => {
      if (isDemoModeActive()) return;
      reportSnapshotPendingWrites(snapshotSourceKey, snap.metadata.hasPendingWrites);
      const items: SchoolNotification[] = snap.docs.map(d => {
        const raw = d.data() as SchoolNotification;
        return { ...raw, id: d.id };
      });
      writeCachedNotifications(schoolId, items);
      onData(items);
    },
    err => {
      reportSnapshotPendingWrites(snapshotSourceKey, false);
      console.warn('[notificationService] Erro na assinatura em tempo real:', err);
    }
  );

  return () => {
    reportSnapshotPendingWrites(snapshotSourceKey, false);
    window.removeEventListener('eduscope-notification-local', handleLocalEvent);
    unsubscribe();
  };
}

export async function markNotificationAsRead(
  schoolId: string,
  notification: SchoolNotification,
  user: UserSession
): Promise<void> {
  if (!schoolId || !notification?.id) return;
  const userKey = getNotificationUserKey(user);
  if (notification.readBy && notification.readBy[userKey]) return;

  const nowIso = new Date().toISOString();
  const nextReadBy = { ...(notification.readBy || {}), [userKey]: nowIso };

  // Atualiza cache otimista
  const cached = readCachedNotifications(schoolId);
  const updated = cached.map(n =>
    n.id === notification.id ? { ...n, readBy: nextReadBy } : n
  );
  writeCachedNotifications(schoolId, updated);
  window.dispatchEvent(
    new CustomEvent('eduscope-notification-local', { detail: { schoolId } })
  );

  if (isDemoModeActive() || !auth.currentUser) return;
  try {
    const ref = doc(db, 'schools', schoolId, 'notificacoes', notification.id);
    await trackFirestoreWrite(updateDoc(ref, { [`readBy.${userKey}`]: nowIso }));
  } catch (err) {
    console.warn('[notificationService] Erro ao marcar notificação como lida:', err);
  }
}

export async function markAllNotificationsAsRead(
  schoolId: string,
  notifications: SchoolNotification[],
  user: UserSession
): Promise<void> {
  const unread = notifications.filter(n => !isNotificationReadByUser(n, user));
  if (unread.length === 0) return;

  const userKey = getNotificationUserKey(user);
  const nowIso = new Date().toISOString();
  const unreadIds = new Set(unread.map(u => u.id));

  const cached = readCachedNotifications(schoolId);
  const updated = cached.map(n =>
    unreadIds.has(n.id)
      ? { ...n, readBy: { ...(n.readBy || {}), [userKey]: nowIso } }
      : n
  );
  writeCachedNotifications(schoolId, updated);
  window.dispatchEvent(
    new CustomEvent('eduscope-notification-local', { detail: { schoolId } })
  );

  if (isDemoModeActive() || !auth.currentUser) return;
  await Promise.allSettled(
    unread.slice(0, 40).map(n => {
      const ref = doc(db, 'schools', schoolId, 'notificacoes', n.id);
      return updateDoc(ref, { [`readBy.${userKey}`]: nowIso });
    })
  );
}

export async function dismissNotificationForUser(
  schoolId: string,
  notification: SchoolNotification,
  user: UserSession
): Promise<void> {
  if (!schoolId || !notification?.id) return;
  const userKey = getNotificationUserKey(user);
  const nowIso = new Date().toISOString();

  const cached = readCachedNotifications(schoolId);
  const updated = cached.map(n =>
    n.id === notification.id
      ? {
          ...n,
          readBy: { ...(n.readBy || {}), [userKey]: nowIso },
          dismissedBy: { ...(n.dismissedBy || {}), [userKey]: nowIso },
        }
      : n
  );
  writeCachedNotifications(schoolId, updated);
  window.dispatchEvent(
    new CustomEvent('eduscope-notification-local', { detail: { schoolId } })
  );

  if (isDemoModeActive() || !auth.currentUser) return;
  try {
    const ref = doc(db, 'schools', schoolId, 'notificacoes', notification.id);
    await trackFirestoreWrite(
      updateDoc(ref, {
        [`readBy.${userKey}`]: nowIso,
        [`dismissedBy.${userKey}`]: nowIso,
      })
    );
  } catch (err) {
    console.warn('[notificationService] Erro ao arquivar notificação:', err);
  }
}

export async function deleteNotificationPermanently(
  schoolId: string,
  notificationId: string
): Promise<void> {
  if (!schoolId || !notificationId) return;
  const cached = readCachedNotifications(schoolId);
  writeCachedNotifications(
    schoolId,
    cached.filter(n => n.id !== notificationId)
  );
  window.dispatchEvent(
    new CustomEvent('eduscope-notification-local', { detail: { schoolId } })
  );
  if (isDemoModeActive() || !auth.currentUser) return;
  try {
    await deleteDoc(doc(db, 'schools', schoolId, 'notificacoes', notificationId));
  } catch (err) {
    console.warn('[notificationService] Erro ao excluir notificação:', err);
  }
}

// =========================================================================
// PREFERÊNCIAS DE SOM SUAVE E NOTIFICAÇÃO DO NAVEGADOR
// =========================================================================

export function isNotificationSoundEnabled(): boolean {
  try {
    const val = localStorage.getItem(SOUND_PREF_KEY);
    return val === null ? true : val === 'true';
  } catch {
    return true;
  }
}

export function setNotificationSoundEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SOUND_PREF_KEY, enabled ? 'true' : 'false');
  } catch {}
}

export function isBrowserPushEnabled(): boolean {
  try {
    return localStorage.getItem(BROWSER_NOTIF_PREF_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setBrowserPushEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(BROWSER_NOTIF_PREF_KEY, enabled ? 'true' : 'false');
  } catch {}
}

export function playNotificationChime(priority: NotificationPriority = 'media'): void {
  if (!isNotificationSoundEnabled()) return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const freqs = priority === 'alta' ? [659.25, 880] : [587.33, 783.99];
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.24);
    });
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 650);
  } catch {
    // Navegador pode bloquear áudio antes de gesto do usuário
  }
}

export function triggerDesktopBrowserNotification(title: string, body: string): void {
  if (!isBrowserPushEnabled()) return;
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (window.Notification.permission !== 'granted') return;
  try {
    new window.Notification(title, {
      body,
      tag: 'eduscope-alert',
    });
  } catch {
    // Silencioso em ambientes sandbox/iframe
  }
}

export function formatRelativeTimePtBr(isoDate: string): string {
  const ts = new Date(isoDate).getTime();
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 45) return 'agora';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `há ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `há ${diffHours}h`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) {
    const time = new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    return `ontem às ${time}`;
  }
  return new Date(ts).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
