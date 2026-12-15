import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  User as FirebaseUser,
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  persistentSingleTabManager,
  memoryLocalCache,
  onSnapshotsInSync,
  waitForPendingWrites,
  doc,
  getDocFromServer,
  Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { isDemoModeActive } from './demoSimulationStore';

export const MASTER_ADMIN_EMAIL = 'cmfotosport@gmail.com';

export type FirestorePersistenceMode =
  | 'multi_tab_indexeddb'
  | 'single_tab_indexeddb'
  | 'memory';

export type ConnectionSyncVisualStatus = 'online' | 'offline' | 'syncing';

export interface FirestoreSyncState {
  status: ConnectionSyncVisualStatus;
  isOnline: boolean;
  pendingWritesCount: number;
  hasPendingSnapshotWrites: boolean;
  isManualSyncing: boolean;
  persistenceMode: FirestorePersistenceMode;
  lastSyncedAt: string | null;
}

export const app: FirebaseApp =
  getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();

let detectedPersistenceMode: FirestorePersistenceMode = 'memory';

function isRunningInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export const FIRESTORE_DATABASE_ID: string =
  (firebaseConfig.firestoreDatabaseId || '').trim() || '(default)';

function createFirestoreInstance(firebaseApp: FirebaseApp): Firestore {
  const databaseId = FIRESTORE_DATABASE_ID;
  if (databaseId === '(default)') {
    console.warn(
      '[Firebase] ATENÇÃO: firestoreDatabaseId ausente em firebase-applet-config.json; conectando ao banco "(default)".'
    );
  }
  // Usa auto-detecção nativa do SDK v12 (HTTP/2 Fetch streaming com fallback automático para long-polling
  // apenas quando um proxy/firewall bloquear streaming), evitando timeouts de 10s causados por
  // experimentalForceLongPolling: true.
  const baseSettings = {
    experimentalAutoDetectLongPolling: true,
    ignoreUndefinedProperties: true,
  };

  const embeddedIframe = isRunningInIframe();

  // Em iframes (ex.: preview embutido / Google Sites), evita deadlock de lease multi-aba no IndexedDB
  // priorizando persistência single-tab com posse direta e fallback seguro em memória.
  if (!embeddedIframe) {
    // 1. Tenta persistência offline real via IndexedDB com suporte a múltiplas abas (aba top-level)
    try {
      const instance = initializeFirestore(
        firebaseApp,
        {
          ...baseSettings,
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        },
        databaseId
      );
      detectedPersistenceMode = 'multi_tab_indexeddb';
      return instance;
    } catch (multiTabErr) {
      // Se a instância já havia sido inicializada (ex: reimport), recupera a existente
      try {
        const existing = getFirestore(firebaseApp, databaseId);
        if (existing) {
          if (detectedPersistenceMode === 'memory') {
            detectedPersistenceMode = 'multi_tab_indexeddb';
          }
          return existing;
        }
      } catch {
        // prossegue para fallback single-tab
      }

      console.info(
        '[Firebase] Fallback de persistência multi-aba para aba única:',
        multiTabErr instanceof Error ? multiTabErr.message : String(multiTabErr)
      );
    }
  }

  // 2. Persistência IndexedDB em aba única (padrão em iframe ou fallback de multi-aba)
  try {
    const singleTabInstance = initializeFirestore(
      firebaseApp,
      {
        ...baseSettings,
        localCache: persistentLocalCache({
          tabManager: persistentSingleTabManager({ forceOwnership: embeddedIframe }),
        }),
      },
      databaseId
    );
    detectedPersistenceMode = 'single_tab_indexeddb';
    return singleTabInstance;
  } catch {
    // Se já inicializado anteriormente, recupera instância existente
    try {
      const existing = getFirestore(firebaseApp, databaseId);
      if (existing) {
        return existing;
      }
    } catch {
      // prossegue para fallback em memória
    }

    // 3. Fallback seguro em memória caso IndexedDB esteja bloqueado pelo navegador/iframe
    try {
      const memInstance = initializeFirestore(
        firebaseApp,
        {
          ...baseSettings,
          localCache: memoryLocalCache(),
        },
        databaseId
      );
      detectedPersistenceMode = 'memory';
      return memInstance;
    } catch {
      return getFirestore(firebaseApp, databaseId);
    }
  }
}

export const db: Firestore = createFirestoreInstance(app);
export const firestorePersistenceMode: FirestorePersistenceMode = detectedPersistenceMode;
export const auth = getAuth(app);

export function getConnectedFirestoreDatabaseId(): string {
  const runtimeDbId = (db as unknown as { _databaseId?: { database?: string } })?._databaseId?.database;
  return runtimeDbId && runtimeDbId.trim().length > 0 ? runtimeDbId.trim() : FIRESTORE_DATABASE_ID;
}

// =========================================================================
// MONITOR REATIVO DE CONEXÃO E FILA OFFLINE DO FIRESTORE
// =========================================================================

type SyncStatusListener = (state: FirestoreSyncState) => void;

const syncListeners = new Set<SyncStatusListener>();
const pendingSnapshotSources = new Map<string, boolean>();
let isBrowserOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
let activeWriteOperations = 0;
let manualSyncInProgress = false;
let flushingReconnectQueue = false;
let lastSyncedTimestamp: string | null = null;
let monitorInitialized = false;

function computeSyncState(): FirestoreSyncState {
  let hasPendingSnapshotWrites = false;
  for (const pending of pendingSnapshotSources.values()) {
    if (pending) {
      hasPendingSnapshotWrites = true;
      break;
    }
  }

  const effectivePendingCount =
    activeWriteOperations + (hasPendingSnapshotWrites && activeWriteOperations === 0 ? 1 : 0);

  let status: ConnectionSyncVisualStatus = 'online';
  if (!isBrowserOnline) {
    status = 'offline';
  } else if (
    manualSyncInProgress ||
    flushingReconnectQueue ||
    activeWriteOperations > 0 ||
    hasPendingSnapshotWrites
  ) {
    status = 'syncing';
  }

  return {
    status,
    isOnline: isBrowserOnline,
    pendingWritesCount: effectivePendingCount,
    hasPendingSnapshotWrites,
    isManualSyncing: manualSyncInProgress,
    persistenceMode: firestorePersistenceMode,
    lastSyncedAt: lastSyncedTimestamp,
  };
}

function emitSyncState(): void {
  const snapshot = computeSyncState();
  syncListeners.forEach(listener => {
    try {
      listener(snapshot);
    } catch {
      // ignora erro isolado de ouvinte UI
    }
  });
}

let snapshotsInSyncAttached = false;

function attachSnapshotsInSyncIfAuthenticated(): void {
  if (snapshotsInSyncAttached || !auth.currentUser || isDemoModeActive()) return;
  snapshotsInSyncAttached = true;
  try {
    onSnapshotsInSync(db, () => {
      if (isDemoModeActive()) return;
      if (isBrowserOnline && !manualSyncInProgress) {
        lastSyncedTimestamp = new Date().toISOString();
      }
      emitSyncState();
    });
  } catch {
    snapshotsInSyncAttached = false;
  }
}

function ensureConnectionMonitorInitialized(): void {
  if (typeof window === 'undefined') return;
  if (auth.currentUser) {
    attachSnapshotsInSyncIfAuthenticated();
  }
  if (monitorInitialized) return;
  monitorInitialized = true;

  const handleOffline = () => {
    isBrowserOnline = false;
    flushingReconnectQueue = false;
    emitSyncState();
  };

  const handleOnline = () => {
    isBrowserOnline = true;
    if (isDemoModeActive() || !auth.currentUser) {
      flushingReconnectQueue = false;
      emitSyncState();
      return;
    }
    attachSnapshotsInSyncIfAuthenticated();
    flushingReconnectQueue = true;
    emitSyncState();

    // Aguarda a fila de gravações pendentes do IndexedDB sincronizar com o servidor
    const safetyTimer = window.setTimeout(() => {
      if (flushingReconnectQueue) {
        flushingReconnectQueue = false;
        emitSyncState();
      }
    }, 8000);

    waitForPendingWrites(db)
      .then(() => {
        window.clearTimeout(safetyTimer);
        flushingReconnectQueue = false;
        if (!isDemoModeActive()) {
          lastSyncedTimestamp = new Date().toISOString();
        }
        emitSyncState();
      })
      .catch(() => {
        window.clearTimeout(safetyTimer);
        flushingReconnectQueue = false;
        emitSyncState();
      });
  };

  window.addEventListener('offline', handleOffline);
  window.addEventListener('online', handleOnline);
}

export function getFirestoreSyncState(): FirestoreSyncState {
  ensureConnectionMonitorInitialized();
  return computeSyncState();
}

export function subscribeFirestoreSyncStatus(listener: SyncStatusListener): () => void {
  ensureConnectionMonitorInitialized();
  syncListeners.add(listener);
  listener(computeSyncState());
  return () => {
    syncListeners.delete(listener);
  };
}

export function reportSnapshotPendingWrites(sourceKey: string, hasPendingWrites: boolean): void {
  ensureConnectionMonitorInitialized();
  const prev = pendingSnapshotSources.get(sourceKey) || false;
  if (prev === hasPendingWrites) return;
  if (hasPendingWrites) {
    pendingSnapshotSources.set(sourceKey, true);
  } else {
    pendingSnapshotSources.delete(sourceKey);
    if (isBrowserOnline) {
      lastSyncedTimestamp = new Date().toISOString();
    }
  }
  emitSyncState();
}

export function setManualSyncInProgress(active: boolean): void {
  ensureConnectionMonitorInitialized();
  if (manualSyncInProgress === active) return;
  manualSyncInProgress = active;
  if (!active && isBrowserOnline) {
    lastSyncedTimestamp = new Date().toISOString();
  }
  emitSyncState();
}

/**
 * Rastreia uma operação de escrita no Firestore para refletir imediatamente no indicador
 * do cabeçalho se há pendências sendo enviadas ou salvas na fila offline (IndexedDB).
 */
export function trackFirestoreWrite<T>(writePromise: Promise<T>): Promise<T> {
  ensureConnectionMonitorInitialized();
  activeWriteOperations += 1;
  emitSyncState();

  return writePromise
    .then(result => {
      activeWriteOperations = Math.max(0, activeWriteOperations - 1);
      if (isBrowserOnline) {
        lastSyncedTimestamp = new Date().toISOString();
      }
      emitSyncState();
      return result;
    })
    .catch(err => {
      activeWriteOperations = Math.max(0, activeWriteOperations - 1);
      emitSyncState();
      throw err;
    });
}

export async function waitForFirestoreSync(): Promise<void> {
  if (isDemoModeActive()) return;
  ensureConnectionMonitorInitialized();
  if (!isBrowserOnline) return;
  try {
    await waitForPendingWrites(db);
    lastSyncedTimestamp = new Date().toISOString();
    emitSyncState();
  } catch {
    // noop
  }
}

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: 'select_account',
});

export function isMasterAdminEmail(email?: string | null): boolean {
  return !!email && email.trim().toLowerCase() === MASTER_ADMIN_EMAIL;
}

export async function signInWithGoogle(): Promise<FirebaseUser> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}

export function subscribeToAuthChanges(
  callback: (user: FirebaseUser | null) => void
): () => void {
  return onAuthStateChanged(auth, callback);
}

let startupConnectionTested = false;
export async function validateFirestoreStartupConnection(): Promise<void> {
  if (isDemoModeActive()) return;
  if (!auth.currentUser) return;
  if (startupConnectionTested) return;
  startupConnectionTested = true;
  ensureConnectionMonitorInitialized();
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    lastSyncedTimestamp = new Date().toISOString();
    emitSyncState();
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('Firestore está temporariamente offline ou inacessível. Operando com cache local (IndexedDB).');
    }
  }
}

