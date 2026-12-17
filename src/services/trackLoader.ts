import { parseBlob } from 'music-metadata';
import { ID3Writer } from 'browser-id3-writer';
import { AudioTrackItem, RenameTemplateConfig, TagMetadata } from '../types/audio';
import { toCamelot } from '../utils/camelot';

export const AUDIO_EXTENSIONS = ['.mp3', '.flac', '.wav', '.aiff', '.aif', '.m4a', '.ogg', '.opus'];

export function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '.mp3';
}

export function isSupportedAudioFile(filename: string): boolean {
  return AUDIO_EXTENSIONS.includes(getExtension(filename));
}

export function formatDuration(seconds: number): string {
  if (!seconds || !Number.isFinite(seconds)) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export async function parseLocalFileToTrack(
  file: File,
  directoryPath: string,
  extra?: {
    fileHandle?: FileSystemFileHandle;
    dirHandle?: FileSystemDirectoryHandle;
    source?: AudioTrackItem['source'];
    presetTags?: Partial<TagMetadata>;
  }
): Promise<AudioTrackItem> {
  const ext = getExtension(file.name);
  const existingTags: TagMetadata = {
    title: extra?.presetTags?.title || '',
    artist: extra?.presetTags?.artist || '',
    album: extra?.presetTags?.album || '',
    year: extra?.presetTags?.year || '',
    trackNumber: extra?.presetTags?.trackNumber || '',
    trackId: extra?.presetTags?.trackId || '',
    bpm: extra?.presetTags?.bpm || '',
    initialKey: extra?.presetTags?.initialKey || '',
    camelotKey: extra?.presetTags?.camelotKey || '',
    genre: extra?.presetTags?.genre || '',
    mood: extra?.presetTags?.mood || '',
    comment: extra?.presetTags?.comment || '',
  };

  let duration = 0;
  let bitrate: number | undefined;
  let sampleRate: number | undefined;

  try {
    const meta = await parseBlob(file, { duration: true, skipCovers: true });
    const c = meta.common;
    if (!existingTags.title && c.title) existingTags.title = c.title;
    if (!existingTags.artist && (c.artist || c.artists?.length)) {
      existingTags.artist = c.artist || c.artists?.join(', ') || '';
    }
    if (!existingTags.album && c.album) existingTags.album = c.album;
    if (!existingTags.year && c.year) existingTags.year = String(c.year);
    if (!existingTags.trackNumber && c.trackNumber) existingTags.trackNumber = String(c.trackNumber);
    if (!existingTags.bpm && c.bpm) existingTags.bpm = String(c.bpm);
    if (!existingTags.initialKey && c.key) existingTags.initialKey = c.key;
    if (!existingTags.genre && c.genres?.length) existingTags.genre = c.genres.join(', ');
    if (!existingTags.comment && c.comments?.length) {
      existingTags.comment = c.comments
        .map((item) => (typeof item === 'string' ? item : item.text || ''))
        .filter(Boolean)
        .join(' ');
    }
    if (existingTags.initialKey) {
      const cam = toCamelot(existingTags.initialKey, '');
      if (cam.camelot !== '--') existingTags.camelotKey = cam.camelot;
    }
    duration = meta.format.duration || 0;
    bitrate = meta.format.bitrate ? Math.round(meta.format.bitrate / 1000) : undefined;
    sampleRate = meta.format.sampleRate;
  } catch {
    // Fallback if metadata parse fails on partial or raw WAV
  }

  return {
    id: crypto.randomUUID(),
    source: extra?.source || (extra?.fileHandle ? 'local-handle' : 'local-file'),
    originalFilename: file.name,
    extension: ext,
    directoryPath,
    fileObject: file,
    fileHandle: extra?.fileHandle,
    dirHandle: extra?.dirHandle,
    duration,
    bitrate,
    sampleRate,
    formatLabel: ext.replace('.', '').toUpperCase(),
    existingTags,
    scanStatus: 'idle',
    scanProgress: 0,
    renameStatus: 'pending',
  };
}

export interface PlaybackCandidate {
  url: string;
  revoke: boolean;
  label: string;
}

export function getPlaybackCandidates(track: AudioTrackItem): PlaybackCandidate[] {
  const list: PlaybackCandidate[] = [];
  if (track.fileObject) {
    list.push({
      url: URL.createObjectURL(track.fileObject),
      revoke: true,
      label: 'local-blob',
    });
  }
  if (track.filePath) {
    list.push({
      url: `/api/fs/stream?path=${encodeURIComponent(track.filePath)}`,
      revoke: false,
      label: 'server-fs',
    });
  }
  if (track.source === 'navidrome' && track.navidromeId) {
    list.push({
      url: `/api/navidrome/stream/${encodeURIComponent(track.navidromeId)}`,
      revoke: false,
      label: 'navidrome',
    });
  }
  return list;
}

export function getPlaybackUrl(track: AudioTrackItem): { url: string; revoke: boolean } | null {
  const first = getPlaybackCandidates(track)[0];
  return first ? { url: first.url, revoke: first.revoke } : null;
}

export async function decodeTrackAudioBuffer(
  track: AudioTrackItem,
  onLog?: (msg: string) => void
): Promise<AudioBuffer> {
  const log = (msg: string) => onLog?.(msg);
  let arrayBuffer: ArrayBuffer | null = null;
  let sourceUsed = '';

  const readErrorPayload = async (resp: Response): Promise<string> => {
    try {
      const text = await resp.text();
      try {
        const parsed = JSON.parse(text) as { error?: string };
        if (parsed?.error) return parsed.error;
      } catch {
        // Non-JSON error body
      }
      return text.slice(0, 220) || resp.statusText;
    } catch {
      return resp.statusText || 'Unknown HTTP error';
    }
  };

  if (track.fileObject) {
    sourceUsed = `Browser File (${track.fileObject.name}, ${track.fileObject.size} bytes)`;
    log(`Reading ${sourceUsed}`);
    arrayBuffer = await track.fileObject.arrayBuffer();
  } else if (track.fileHandle) {
    sourceUsed = `FileSystemHandle (${track.originalFilename})`;
    log(`Reading ${sourceUsed}`);
    const handlePerm = track.fileHandle as FileSystemFileHandle & {
      queryPermission?: (desc: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
      requestPermission?: (desc: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
    };
    const curRead = await handlePerm.queryPermission?.({ mode: 'read' });
    if (curRead && curRead !== 'granted' && typeof handlePerm.requestPermission === 'function') {
      await handlePerm.requestPermission({ mode: 'read' });
    }
    const file = await track.fileHandle.getFile();
    arrayBuffer = await file.arrayBuffer();
  } else {
    // Try mapped local file or Navidrome stream with automatic fallback when both exist
    let lastFetchErr = '';
    if (track.filePath) {
      sourceUsed = `Server FS (/api/fs/stream?path=${track.filePath})`;
      log(`Fetching ${sourceUsed}`);
      const resp = await fetch(`/api/fs/stream?path=${encodeURIComponent(track.filePath)}`);
      if (resp.ok) {
        arrayBuffer = await resp.arrayBuffer();
      } else {
        lastFetchErr = `Server FS HTTP ${resp.status}: ${await readErrorPayload(resp)}`;
        log(lastFetchErr);
      }
    }

    if (!arrayBuffer && track.source === 'navidrome' && track.navidromeId) {
      sourceUsed = `Navidrome stream (/api/navidrome/stream/${track.navidromeId})`;
      log(`Fetching ${sourceUsed}`);
      const resp = await fetch(`/api/navidrome/stream/${encodeURIComponent(track.navidromeId)}`);
      if (resp.ok) {
        arrayBuffer = await resp.arrayBuffer();
      } else {
        const navErr = `Navidrome stream HTTP ${resp.status}: ${await readErrorPayload(resp)}`;
        log(navErr);
        lastFetchErr = lastFetchErr ? `${lastFetchErr} | ${navErr}` : navErr;
      }
    }

    if (!arrayBuffer) {
      throw new Error(
        lastFetchErr || 'No readable audio source found (missing fileObject, fileHandle, filePath, or navidromeId).'
      );
    }
  }

  if (!arrayBuffer || arrayBuffer.byteLength === 0) {
    throw new Error(`[Audio Load] Empty buffer (0 bytes) from ${sourceUsed}`);
  }

  log(`Loaded ${arrayBuffer.byteLength} bytes from ${sourceUsed}. Decoding with WebAudio...`);

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('[Audio Decode] Web Audio API AudioContext is not available in this browser.');
  }
  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    log(
      `Decoded OK: ${decoded.duration.toFixed(2)}s, ${decoded.sampleRate} Hz, ${decoded.numberOfChannels} ch (${decoded.length} samples)`
    );
    return decoded;
  } catch (err) {
    const detail =
      err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    throw new Error(
      `[Audio Decode] Failed to decode ${track.extension || 'audio'} (${arrayBuffer.byteLength} bytes from ${sourceUsed}) -> ${detail}`
    );
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

export async function applyTagsAndRenameTrack(
  track: AudioTrackItem,
  proposedTags: TagMetadata,
  proposedFilename: string,
  config: RenameTemplateConfig,
  rekordboxCompatibility: 'cdj-3000' | 'cdj-2000nxs2' | 'standard',
  allowBrowserDownload = false
): Promise<{
  finalFilename: string;
  finalFilePath?: string;
  renamed: boolean;
  message: string;
  updatedFile?: File;
  updatedFileHandle?: FileSystemFileHandle;
}> {
  const tagPayload = {
    title: proposedTags.title,
    artist: proposedTags.artist,
    album: proposedTags.album,
    year: proposedTags.year,
    trackNumber: proposedTags.trackNumber,
    bpm: proposedTags.bpm,
    initialKey: proposedTags.initialKey,
    camelotKey: proposedTags.camelotKey,
    genre: proposedTags.genre,
    mood: proposedTags.mood,
    comment: proposedTags.comment,
    replayGainDb: track.analysis?.replayGainDb,
    mergePolicy: config.mergePolicy,
    writeCamelotToInitialKey: config.writeCamelotToInitialKey,
    rekordboxCompatibility,
  };

  const skipTagWrite = config.applyMode === 'rename-only';

  // Case 1: Server-accessible file (server-fs or Navidrome mapped to local root)
  if (track.filePath) {
    const resp = await fetch('/api/fs/apply-tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filePath: track.filePath,
        newFilename: proposedFilename,
        tags: tagPayload,
        skipTagWrite,
      }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Server tagging failed.');
    return {
      finalFilename: data.finalFilename,
      finalFilePath: data.finalPath,
      renamed: Boolean(data.renamed),
      message: skipTagWrite
        ? data.renamed
          ? 'Renommé sur disque (tags non modifiés)'
          : 'Nom déjà conforme'
        : data.renamed
        ? `Renommé + ${data.changedFields.length} tag(s) écrit(s)`
        : `${data.changedFields.length} tag(s) écrit(s) (nom déjà conforme)`,
    };
  }

  // Case 2: Browser File System Access API Handle (writes directly to user's SSD/folder!)
  if (track.fileHandle || track.dirHandle) {
    type PermFileHandle = FileSystemFileHandle & {
      queryPermission?: (desc: { mode: 'readwrite' }) => Promise<PermissionState>;
      requestPermission?: (desc: { mode: 'readwrite' }) => Promise<PermissionState>;
      move?: (newName: string) => Promise<void>;
    };

    if (track.dirHandle) {
      const dirPerm = track.dirHandle as FileSystemDirectoryHandle & {
        queryPermission?: (desc: { mode: 'readwrite' }) => Promise<PermissionState>;
        requestPermission?: (desc: { mode: 'readwrite' }) => Promise<PermissionState>;
      };
      const curDirPerm = await dirPerm.queryPermission?.({ mode: 'readwrite' });
      if (curDirPerm !== 'granted' && typeof dirPerm.requestPermission === 'function') {
        const state = await dirPerm.requestPermission({ mode: 'readwrite' });
        if (state !== 'granted') {
          throw new Error('Permission refusée sur le dossier parent.');
        }
      }
    }

    let writeFileHandle: PermFileHandle | undefined = track.fileHandle as PermFileHandle | undefined;
    if (track.dirHandle) {
      try {
        writeFileHandle = (await track.dirHandle.getFileHandle(track.originalFilename)) as PermFileHandle;
      } catch {
        // Keep existing handle if lookup fails
      }
    }

    if (!writeFileHandle) {
      throw new Error(`Fichier introuvable dans le dossier : ${track.originalFilename}`);
    }

    const curPerm = await writeFileHandle.queryPermission?.({ mode: 'readwrite' });
    if (curPerm !== 'granted' && typeof writeFileHandle.requestPermission === 'function') {
      const state = await writeFileHandle.requestPermission({ mode: 'readwrite' });
      if (state !== 'granted') {
        throw new Error('Write permission denied for local SSD file.');
      }
    }

    const needsRename = proposedFilename !== track.originalFilename;

    // Fast path for rename-only mode without tag serialization
    if (skipTagWrite) {
      if (!needsRename) {
        return {
          finalFilename: track.originalFilename,
          renamed: false,
          updatedFileHandle: writeFileHandle,
          message: 'Nom déjà conforme',
        };
      }
      if (typeof writeFileHandle.move === 'function') {
        try {
          await writeFileHandle.move(proposedFilename);
          let movedHandle: FileSystemFileHandle = writeFileHandle;
          if (track.dirHandle) {
            try {
              movedHandle = await track.dirHandle.getFileHandle(proposedFilename);
            } catch {
              // Keep existing handle reference
            }
          }
          const movedFile = await movedHandle.getFile().catch(() => track.fileObject);
          return {
            finalFilename: proposedFilename,
            renamed: true,
            updatedFile: movedFile,
            updatedFileHandle: movedHandle,
            message: 'Renommé sur le SSD (tags non modifiés)',
          };
        } catch {
          // Fall back to copy+remove via dirHandle below
        }
      }
    }

    let sourceType = track.fileObject?.type || '';
    let origBuffer: ArrayBuffer;
    try {
      const sourceFile = await writeFileHandle.getFile();
      sourceType = sourceFile.type || sourceType;
      origBuffer = await sourceFile.arrayBuffer();
    } catch (readErr) {
      // Re-acquire fresh handle from dirHandle once if Chromium cached state changed
      try {
        if (track.dirHandle) {
          const fresh = (await track.dirHandle.getFileHandle(track.originalFilename)) as PermFileHandle;
          writeFileHandle = fresh;
          const sourceFile = await fresh.getFile();
          sourceType = sourceFile.type || sourceType;
          origBuffer = await sourceFile.arrayBuffer();
        } else if (track.fileObject) {
          origBuffer = await track.fileObject.arrayBuffer();
        } else {
          throw readErr;
        }
      } catch (innerErr) {
        const msg = innerErr instanceof Error ? innerErr.message : String(innerErr);
        if ((innerErr as { name?: string })?.name === 'NotFoundError' || msg.includes('could not be found')) {
          throw new Error(
            `Fichier introuvable sur le disque : « ${track.originalFilename} » dans « ${track.dirHandle?.name || track.directoryPath} » (déjà renommé ou déplacé hors de l’application).`
          );
        }
        throw innerErr;
      }
    }

    let taggedBytes: ArrayBuffer;

    if (skipTagWrite) {
      taggedBytes = origBuffer;
    } else if (track.extension === '.mp3' && config.mergePolicy === 'overwrite-all') {
      const writer = new ID3Writer(origBuffer);
      if (proposedTags.title) writer.setFrame('TIT2', proposedTags.title);
      if (proposedTags.artist) writer.setFrame('TPE1', proposedTags.artist.split(',').map((s) => s.trim()));
      if (proposedTags.album) writer.setFrame('TALB', proposedTags.album);
      const yearNum = Number(proposedTags.year);
      if (Number.isFinite(yearNum) && yearNum > 1900) writer.setFrame('TYER', Math.round(yearNum));
      if (proposedTags.trackNumber) writer.setFrame('TRCK', proposedTags.trackNumber);
      const bpmNum = Number(proposedTags.bpm);
      if (Number.isFinite(bpmNum) && bpmNum > 0) writer.setFrame('TBPM', Math.round(bpmNum));
      if (proposedTags.initialKey) writer.setFrame('TKEY', proposedTags.initialKey);
      if (proposedTags.genre) writer.setFrame('TCON', proposedTags.genre.split(',').map((s) => s.trim()));
      if (proposedTags.comment) {
        writer.setFrame('COMM', { description: 'Harmoniq', text: proposedTags.comment, language: 'eng' });
      }
      taggedBytes = writer.addTag();
    } else {
      // Use server TagLib# buffer endpoint for lossless FLAC/WAV/AIFF/M4A & safe Fill-Missing merge
      const metaBase64 = btoa(unescape(encodeURIComponent(JSON.stringify(tagPayload))));
      const resp = await fetch('/api/fs/tag-buffer', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Ext': track.extension,
          'X-Tag-Patch': metaBase64,
        },
        body: origBuffer,
      });
      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(errText || 'Failed to write audio tags to buffer.');
      }
      taggedBytes = await resp.arrayBuffer();
    }

    let renamed = false;
    let activeHandle: FileSystemFileHandle = writeFileHandle;

    if (needsRename && track.dirHandle) {
      // Single-pass write directly to renamed destination via parent directory handle (avoids double write & handle cache invalidation)
      const caseOnlyChange =
        track.originalFilename.toLowerCase() === proposedFilename.toLowerCase();
      if (caseOnlyChange) {
        const tmpName = `.__harmoniq_ren_${Date.now()}${track.extension}`;
        const tmpHandle = await track.dirHandle.getFileHandle(tmpName, { create: true });
        const wt = await tmpHandle.createWritable();
        await wt.write(taggedBytes);
        await wt.close();
        await track.dirHandle.removeEntry(track.originalFilename);
        const finalHandle = await track.dirHandle.getFileHandle(proposedFilename, { create: true });
        const wf = await finalHandle.createWritable();
        await wf.write(taggedBytes);
        await wf.close();
        await track.dirHandle.removeEntry(tmpName);
        activeHandle = finalHandle;
      } else {
        const newHandle = await track.dirHandle.getFileHandle(proposedFilename, { create: true });
        const w = await newHandle.createWritable();
        await w.write(taggedBytes);
        await w.close();
        await track.dirHandle.removeEntry(track.originalFilename);
        activeHandle = newHandle;
      }
      renamed = true;
    } else {
      // Same filename (or single-file handle without parent folder): write tags in place
      if (!skipTagWrite) {
        const writable = await writeFileHandle.createWritable();
        await writable.write(taggedBytes);
        await writable.close();
        if (track.dirHandle) {
          try {
            activeHandle = await track.dirHandle.getFileHandle(track.originalFilename);
          } catch {
            activeHandle = writeFileHandle;
          }
        }
      }

      if (needsRename) {
        if (typeof writeFileHandle.move === 'function') {
          try {
            await writeFileHandle.move(proposedFilename);
            renamed = true;
          } catch {
            // Browser rejected single-file move without dirHandle
          }
        }
        if (!renamed) {
          throw new Error(
            'Le navigateur ne peut pas renommer un fichier isolé sans accès à son dossier parent. Cliquez sur « Dossier parent » à droite ou importez via « Ouvrir Dossier SSD (Read/Write) » / « Réseau / NAS ».'
          );
        }
      }
    }

    const updatedFile = new File([taggedBytes], proposedFilename, { type: sourceType });
    return {
      finalFilename: proposedFilename,
      renamed,
      updatedFile,
      updatedFileHandle: activeHandle,
      message: skipTagWrite
        ? 'Renommé sur le SSD (tags non modifiés)'
        : renamed
        ? 'Tags écrits & fichier renommé sur le SSD'
        : 'Tags écrits sur le disque (nom déjà conforme)',
    };
  }

  // Case 3: Read-only File or unmapped Navidrome -> block silent Downloads copies unless explicitly enabled
  if (!allowBrowserDownload) {
    throw new Error(
      'Fichier importé en lecture seule (aucun accès écriture disque). Importez via "Ouvrir Dossier SSD (Read/Write)", "Réseau / NAS", ou mappez le dossier SSD dans Options pour renommer l’original sans copie.'
    );
  }

  let rawBuf: ArrayBuffer;
  if (track.fileObject) {
    rawBuf = await track.fileObject.arrayBuffer();
  } else if (track.source === 'navidrome' && track.navidromeId) {
    const resp = await fetch(`/api/navidrome/stream/${encodeURIComponent(track.navidromeId)}`);
    if (!resp.ok) throw new Error('Unable to download Navidrome track for tagging.');
    rawBuf = await resp.arrayBuffer();
  } else {
    throw new Error('No writable handle or path mapped for this track.');
  }

  const metaBase64 = btoa(unescape(encodeURIComponent(JSON.stringify(tagPayload))));
  const resp = await fetch('/api/fs/tag-buffer', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Ext': track.extension,
      'X-Tag-Patch': metaBase64,
    },
    body: rawBuf,
  });
  if (!resp.ok) throw new Error('Tagging buffer failed.');
  const taggedBytes = await resp.arrayBuffer();
  const blob = new Blob([taggedBytes], { type: 'application/octet-stream' });
  const dlUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = dlUrl;
  a.download = proposedFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(dlUrl), 1500);

  return {
    finalFilename: proposedFilename,
    renamed: false,
    updatedFile: new File([taggedBytes], proposedFilename),
    message: 'Copie taggée exportée dans Téléchargements',
  };
}
