import { AudioTrackItem } from '../types/audio';
import { parseKeyAndBpmFromText } from './renamer';

const IGNORED_FOLDERS = new Set([
  '.git',
  '.ds_store',
  '@eadir',
  '#recycle',
  '.trash-1000',
  '$recycle.bin',
  'system volume information',
]);

const EXPORT_DIR_REGEX = /(?:^|\/)(rekordbox|pioneer|contents|playlist|playlists|export|exports|backup)(?:\/|$)/i;

function normAlpha(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function stripTrackNums(s: string): string {
  return s.replace(/^\s*(?:(?:\d{1,3}|\[\d{1,3}\])[\s._-]+)+/, '').trim();
}

export interface LinkedTrackHandleMatch {
  trackId: string;
  dirHandle: FileSystemDirectoryHandle;
  fileHandle: FileSystemFileHandle;
  matchedName: string;
  dirPath: string;
}

export interface BatchFolderLinkResult {
  rootName: string;
  scannedFiles: number;
  matches: LinkedTrackHandleMatch[];
  cancelled?: boolean;
}

/**
 * Opens ONE native directory permission dialog (mode: 'readwrite') and recursively scans
 * all subfolders to link all matching unlinked tracks in a single batch (no per-folder or per-file popups).
 */
export async function linkTracksFromDirectoryHandle(
  tracksToLink: AudioTrackItem[],
  options?: {
    onProgress?: (scannedFiles: number, matchedCount: number) => void;
    preferredTrackId?: string;
  }
): Promise<BatchFolderLinkResult> {
  const win = window as unknown as {
    showDirectoryPicker?: (opts?: {
      mode?: 'read' | 'readwrite';
    }) => Promise<FileSystemDirectoryHandle>;
  };

  if (!win.showDirectoryPicker) {
    throw new Error('Votre navigateur ne supporte pas la sélection de dossier en lecture/écriture (utilisez Chrome ou Edge).');
  }

  let rootDir: FileSystemDirectoryHandle;
  try {
    rootDir = await win.showDirectoryPicker({ mode: 'readwrite' });
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') {
      return { rootName: '', scannedFiles: 0, matches: [], cancelled: true };
    }
    throw err;
  }

  // Build candidate match profiles for every target track
  interface TargetProfile {
    track: AudioTrackItem;
    exactLower: string;
    baseAlpha: string;
    strippedAlpha: string;
    titleAlpha: string;
    artistAlpha: string;
    isPreferred: boolean;
  }

  const targets: TargetProfile[] = tracksToLink.map((t) => {
    const lower = t.originalFilename.toLowerCase();
    const dot = lower.lastIndexOf('.');
    const noExt = dot > 0 ? lower.slice(0, dot) : lower;
    const stripped = stripTrackNums(parseKeyAndBpmFromText(noExt).cleaned);
    return {
      track: t,
      exactLower: lower,
      baseAlpha: normAlpha(noExt),
      strippedAlpha: normAlpha(stripped),
      titleAlpha: normAlpha(t.existingTags.title || ''),
      artistAlpha: normAlpha(t.existingTags.artist || ''),
      isPreferred: t.id === options?.preferredTrackId,
    };
  });

  const exactLookup = new Map<string, TargetProfile[]>();
  const alphaLookup = new Map<string, TargetProfile[]>();
  const strippedLookup = new Map<string, TargetProfile[]>();

  const pushLookup = (map: Map<string, TargetProfile[]>, key: string, item: TargetProfile) => {
    if (!key) return;
    const arr = map.get(key);
    if (arr) arr.push(item);
    else map.set(key, [item]);
  };

  for (const prof of targets) {
    pushLookup(exactLookup, prof.exactLower, prof);
    if (prof.baseAlpha.length >= 4) pushLookup(alphaLookup, prof.baseAlpha, prof);
    if (prof.strippedAlpha.length >= 5) pushLookup(strippedLookup, prof.strippedAlpha, prof);
    if (prof.titleAlpha.length >= 5) pushLookup(strippedLookup, prof.titleAlpha, prof);
  }

  const bestMatchPerTrack = new Map<
    string,
    LinkedTrackHandleMatch & { score: number }
  >();
  const remainingTitleSearch = new Set<TargetProfile>(
    targets.filter((p) => p.titleAlpha.length >= 5)
  );

  let scannedFiles = 0;
  let lastYield = Date.now();
  let highConfidenceCount = 0;
  const highConfidenceIds = new Set<string>();

  const queue: Array<{ dir: FileSystemDirectoryHandle; relPath: string }> = [
    { dir: rootDir, relPath: rootDir.name },
  ];

  const recordCandidate = (
    prof: TargetProfile,
    dir: FileSystemDirectoryHandle,
    fh: FileSystemFileHandle,
    entryName: string,
    relPath: string,
    baseScore: number
  ) => {
    const isExportDir = EXPORT_DIR_REGEX.test(relPath);
    const score = baseScore - (isExportDir ? 25 : 0);
    const existing = bestMatchPerTrack.get(prof.track.id);
    if (!existing || score > existing.score) {
      bestMatchPerTrack.set(prof.track.id, {
        trackId: prof.track.id,
        dirHandle: dir,
        fileHandle: fh,
        matchedName: entryName,
        dirPath: relPath,
        score,
      });
    }
    if (score >= 80 && !highConfidenceIds.has(prof.track.id)) {
      highConfidenceIds.add(prof.track.id);
      highConfidenceCount = highConfidenceIds.size;
    }
  };

  const processDirectory = async (current: { dir: FileSystemDirectoryHandle; relPath: string }) => {
    if (highConfidenceCount >= targets.length) return;
    let iter: AsyncIterable<FileSystemHandle>;
    try {
      iter = (
        current.dir as unknown as {
          values: () => AsyncIterable<FileSystemHandle>;
        }
      ).values();
    } catch {
      return;
    }

    for await (const entry of iter) {
      if (highConfidenceCount >= targets.length) break;

      const now = Date.now();
      if (now - lastYield > 80) {
        lastYield = now;
        options?.onProgress?.(scannedFiles, bestMatchPerTrack.size);
        await new Promise((r) => setTimeout(r, 0));
      }

      if (entry.kind === 'directory') {
        const lowerDir = entry.name.toLowerCase();
        if (IGNORED_FOLDERS.has(lowerDir) || entry.name.startsWith('._')) continue;
        queue.push({
          dir: entry as FileSystemDirectoryHandle,
          relPath: `${current.relPath}/${entry.name}`,
        });
      } else if (entry.kind === 'file') {
        const lowerName = entry.name.toLowerCase();
        const dotIdx = lowerName.lastIndexOf('.');
        const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : '';
        if (!['.mp3', '.flac', '.wav', '.aiff', '.aif', '.m4a', '.ogg', '.opus'].includes(ext)) {
          continue;
        }
        scannedFiles++;
        const fh = entry as FileSystemFileHandle;
        const noExt = dotIdx > 0 ? lowerName.slice(0, dotIdx) : lowerName;
        const baseAlpha = normAlpha(noExt);
        const strippedAlpha = normAlpha(stripTrackNums(parseKeyAndBpmFromText(noExt).cleaned));

        const exactHits = exactLookup.get(lowerName);
        if (exactHits) {
          for (const prof of exactHits) {
            recordCandidate(prof, current.dir, fh, entry.name, current.relPath, 100);
            remainingTitleSearch.delete(prof);
          }
        }

        const alphaHits = alphaLookup.get(baseAlpha);
        if (alphaHits) {
          for (const prof of alphaHits) {
            recordCandidate(prof, current.dir, fh, entry.name, current.relPath, 80);
            remainingTitleSearch.delete(prof);
          }
        }

        const strippedHits = strippedLookup.get(strippedAlpha);
        if (strippedHits) {
          for (const prof of strippedHits) {
            recordCandidate(prof, current.dir, fh, entry.name, current.relPath, 65);
          }
        }

        // Fallback substring match for already-renamed tracks
        if (remainingTitleSearch.size > 0 && baseAlpha.length >= 5) {
          for (const prof of remainingTitleSearch) {
            const curScore = bestMatchPerTrack.get(prof.track.id)?.score ?? -999;
            if (curScore >= 65) continue;
            if (
              baseAlpha.includes(prof.titleAlpha) &&
              (!prof.artistAlpha ||
                baseAlpha.includes(prof.artistAlpha) ||
                normAlpha(current.relPath).includes(prof.artistAlpha))
            ) {
              recordCandidate(prof, current.dir, fh, entry.name, current.relPath, 50);
            }
          }
        }
      }
    }
  };

  // Run up to 4 concurrent directory workers so thousands of subfolders scan rapidly
  const WORKER_COUNT = 4;
  let activeWorkers = 0;
  await new Promise<void>((resolve) => {
    const pump = () => {
      if (highConfidenceCount >= targets.length) {
        if (activeWorkers === 0) resolve();
        return;
      }
      while (activeWorkers < WORKER_COUNT && queue.length > 0 && highConfidenceCount < targets.length) {
        const nextDir = queue.shift()!;
        activeWorkers++;
        void processDirectory(nextDir).finally(() => {
          activeWorkers--;
          if (activeWorkers === 0 && (queue.length === 0 || highConfidenceCount >= targets.length)) {
            resolve();
          } else {
            pump();
          }
        });
      }
      if (activeWorkers === 0 && queue.length === 0) {
        resolve();
      }
    };
    pump();
  });

  options?.onProgress?.(scannedFiles, bestMatchPerTrack.size);

  return {
    rootName: rootDir.name,
    scannedFiles,
    matches: Array.from(bestMatchPerTrack.values()).map(({ score: _s, ...rest }) => rest),
  };
}
