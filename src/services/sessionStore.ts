import { AppPage, AudioTrackItem } from '../types/audio';

const DB_NAME = 'harmoniq_studio_session_db';
const DB_VERSION = 1;
const STORE_NAME = 'workspace';
const SESSION_KEY = 'active_session_v1';

export interface PersistedWorkspaceSession {
  page: AppPage;
  stagedTracks: AudioTrackItem[];
  selectedIds: string[];
  processingTracks: AudioTrackItem[];
  activeTrackId: string | null;
  updatedAt: string;
}

function openSessionDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open session IndexedDB'));
  });
}

function sanitizeTrackForStorage(
  track: AudioTrackItem,
  stripHandles = false
): AudioTrackItem {
  // Never store binary File blobs in IndexedDB (could copy gigabytes of WAV/FLACs);
  // preserve lightweight native fileHandle/dirHandle references plus server/Navidrome IDs & Essentia results.
  const copy: AudioTrackItem = {
    ...track,
    fileObject: undefined,
  };
  if (stripHandles) {
    copy.fileHandle = undefined;
    copy.dirHandle = undefined;
  }
  return copy;
}

function normalizeRestoredTrack(track: AudioTrackItem): AudioTrackItem {
  // Interrupted in-flight scans shouldn't remain stuck in a spinning state after reload
  if (track.scanStatus === 'scanning' || track.scanStatus === 'queued') {
    return {
      ...track,
      scanStatus: 'idle',
      scanProgress: 0,
      scanStage: undefined,
    };
  }
  return track;
}

function writeRecord(db: IDBDatabase, payload: PersistedWorkspaceSession): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(payload, SESSION_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction error'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

export async function saveSessionState(session: Omit<PersistedWorkspaceSession, 'updatedAt'>): Promise<void> {
  let db: IDBDatabase | null = null;
  try {
    db = await openSessionDb();
    const updatedAt = new Date().toISOString();
    const payload: PersistedWorkspaceSession = {
      page: session.page,
      stagedTracks: session.stagedTracks.map((t) => sanitizeTrackForStorage(t, false)),
      selectedIds: session.selectedIds,
      processingTracks: session.processingTracks.map((t) => sanitizeTrackForStorage(t, false)),
      activeTrackId: session.activeTrackId,
      updatedAt,
    };

    try {
      await writeRecord(db, payload);
    } catch {
      // Fallback if FileSystemHandle cloning is blocked in a restricted environment
      const handleFreePayload: PersistedWorkspaceSession = {
        page: session.page,
        stagedTracks: session.stagedTracks.map((t) => sanitizeTrackForStorage(t, true)),
        selectedIds: session.selectedIds,
        processingTracks: session.processingTracks.map((t) => sanitizeTrackForStorage(t, true)),
        activeTrackId: session.activeTrackId,
        updatedAt,
      };
      await writeRecord(db, handleFreePayload);
    }
  } catch {
    // Ignore storage quota or private browsing IndexedDB failures
  } finally {
    db?.close();
  }
}

export async function loadSessionState(): Promise<PersistedWorkspaceSession | null> {
  let db: IDBDatabase | null = null;
  try {
    db = await openSessionDb();
    const raw = await new Promise<PersistedWorkspaceSession | undefined>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(SESSION_KEY);
      req.onsuccess = () => resolve(req.result as PersistedWorkspaceSession | undefined);
      req.onerror = () => reject(req.error || new Error('Failed to read session'));
    });

    if (!raw || (!Array.isArray(raw.stagedTracks) && !Array.isArray(raw.processingTracks))) {
      return null;
    }

    return {
      page: raw.page || 'import',
      stagedTracks: (raw.stagedTracks || []).map(normalizeRestoredTrack),
      selectedIds: Array.isArray(raw.selectedIds) ? raw.selectedIds : [],
      processingTracks: (raw.processingTracks || []).map(normalizeRestoredTrack),
      activeTrackId: raw.activeTrackId || null,
      updatedAt: raw.updatedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
