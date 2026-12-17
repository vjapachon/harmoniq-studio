import { AppPage, AudioTrackItem } from '../types/audio';
import { sanitizePlaceholderTag } from './renamer';

export interface PersistedWorkbenchSession {
  version: 1;
  savedAt: number;
  page: AppPage;
  activeTrackId: string | null;
  selectedIds: string[];
  stagedTracks: AudioTrackItem[];
  processingTracks: AudioTrackItem[];
}

const DB_NAME = 'harmoniq-studio-db';
const DB_VERSION = 1;
const STORE_NAME = 'sessions';
const SESSION_KEY = 'active-session';

function openDb(): Promise<IDBDatabase> {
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
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

function downsampleMatrix<T>(arr: T[] | undefined, maxLen: number): T[] {
  if (!arr || arr.length <= maxLen) return arr ? [...arr] : [];
  const out: T[] = [];
  const step = arr.length / maxLen;
  for (let i = 0; i < maxLen; i++) {
    out.push(arr[Math.min(arr.length - 1, Math.floor(i * step))]);
  }
  return out;
}

function compactTrackForStorage(
  t: AudioTrackItem,
  includeHandles: boolean
): AudioTrackItem {
  const {
    fileObject: _omitFileObject,
    fileHandle,
    dirHandle,
    analysis,
    scanLogs,
    ...rest
  } = t;

  const normalizedScanStatus =
    rest.scanStatus === 'scanning' ? 'idle' : rest.scanStatus;

  const compactAnalysis = analysis
    ? {
        ...analysis,
        waveformPeaks: downsampleMatrix(analysis.waveformPeaks, 120),
        melSpectrogram: downsampleMatrix(analysis.melSpectrogram, 48),
        onsetTimes:
          analysis.onsetTimes && analysis.onsetTimes.length > 300
            ? analysis.onsetTimes.slice(0, 300)
            : analysis.onsetTimes,
      }
    : undefined;

  return {
    ...rest,
    scanStatus: normalizedScanStatus,
    scanProgress: normalizedScanStatus === 'done' ? 100 : 0,
    scanStage: normalizedScanStatus === 'idle' ? undefined : rest.scanStage,
    scanLogs: scanLogs && scanLogs.length > 20 ? scanLogs.slice(-20) : scanLogs,
    analysis: compactAnalysis,
    ...(includeHandles && fileHandle ? { fileHandle } : {}),
    ...(includeHandles && dirHandle ? { dirHandle } : {}),
  };
}

function sanitizeLoadedTrack(t: AudioTrackItem): AudioTrackItem {
  const existing = t.existingTags || ({} as AudioTrackItem['existingTags']);
  const rawTrackId = (existing.trackId || '').trim();
  const isNavHash =
    Boolean(t.navidromeId && rawTrackId === t.navidromeId) ||
    (t.source === 'navidrome' && /^[A-Za-z0-9]{20,24}$/.test(rawTrackId));

  return {
    ...t,
    existingTags: {
      ...existing,
      title: sanitizePlaceholderTag(existing.title),
      artist: sanitizePlaceholderTag(existing.artist),
      album: sanitizePlaceholderTag(existing.album),
      genre: sanitizePlaceholderTag(existing.genre),
      trackId: isNavHash ? '' : rawTrackId,
    },
    scanStatus: t.scanStatus === 'scanning' ? 'idle' : t.scanStatus,
    scanProgress: t.scanStatus === 'done' ? 100 : 0,
    scanStage: t.scanStatus === 'scanning' ? undefined : t.scanStage,
  };
}

function putRecord(db: IDBDatabase, payload: PersistedWorkbenchSession): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(payload, SESSION_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
  });
}

export async function saveWorkbenchSession(input: {
  page: AppPage;
  activeTrackId: string | null;
  selectedIds: Set<string> | string[];
  stagedTracks: AudioTrackItem[];
  processingTracks: AudioTrackItem[];
}): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const selectedArr = Array.isArray(input.selectedIds)
    ? input.selectedIds
    : Array.from(input.selectedIds);

  if (input.stagedTracks.length === 0 && input.processingTracks.length === 0) {
    await clearWorkbenchSession();
    return;
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openDb();
    const withHandles: PersistedWorkbenchSession = {
      version: 1,
      savedAt: Date.now(),
      page: input.page,
      activeTrackId: input.activeTrackId,
      selectedIds: selectedArr,
      stagedTracks: input.stagedTracks.map((t) => compactTrackForStorage(t, true)),
      processingTracks: input.processingTracks.map((t) => compactTrackForStorage(t, true)),
    };
    try {
      await putRecord(db, withHandles);
    } catch {
      // Fallback if a browser refuses structured cloning FileSystemHandle objects
      const withoutHandles: PersistedWorkbenchSession = {
        ...withHandles,
        stagedTracks: input.stagedTracks.map((t) => compactTrackForStorage(t, false)),
        processingTracks: input.processingTracks.map((t) => compactTrackForStorage(t, false)),
      };
      await putRecord(db, withoutHandles);
    }
  } catch {
    // Ignore IndexedDB quota/private-mode errors cleanly
  } finally {
    db?.close();
  }
}

export async function loadWorkbenchSession(): Promise<PersistedWorkbenchSession | null> {
  if (typeof indexedDB === 'undefined') return null;
  let db: IDBDatabase | null = null;
  try {
    db = await openDb();
    const raw = await new Promise<PersistedWorkbenchSession | null>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(SESSION_KEY);
      req.onsuccess = () => resolve((req.result as PersistedWorkbenchSession) || null);
      req.onerror = () => reject(req.error || new Error('IndexedDB read failed'));
    });
    if (!raw || raw.version !== 1) return null;
    return {
      ...raw,
      stagedTracks: Array.isArray(raw.stagedTracks) ? raw.stagedTracks.map(sanitizeLoadedTrack) : [],
      processingTracks: Array.isArray(raw.processingTracks)
        ? raw.processingTracks.map(sanitizeLoadedTrack)
        : [],
      selectedIds: Array.isArray(raw.selectedIds) ? raw.selectedIds : [],
    };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function clearWorkbenchSession(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  let db: IDBDatabase | null = null;
  try {
    db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(SESSION_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore cleanup errors
  } finally {
    db?.close();
  }
}
