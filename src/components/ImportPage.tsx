import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckSquare,
  Database,
  Disc3,
  FolderOpen,
  HardDrive,
  ListMusic,
  Music2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Server,
  Square,
  Trash2,
  Upload,
  Waves,
  Filter,
} from 'lucide-react';
import { AppSettings, AudioTrackItem, SkipProcessedAction, SkipProcessedConfig, SkipProcessedCriteria } from '../types/audio';
import { formatDuration, isSupportedAudioFile, parseLocalFileToTrack } from '../services/trackLoader';
import { REFERENCE_PRESETS, synthesizeReferenceWavFile } from '../utils/referenceAudio';
import { toCamelot } from '../utils/camelot';
import { linkTracksFromDirectoryHandle } from '../utils/folderLinker';
import { matchesSkipRule, sanitizePlaceholderTag } from '../utils/renamer';

interface ImportPageProps {
  settings: AppSettings;
  tracks: AudioTrackItem[];
  selectedIds: Set<string>;
  activeTrackId: string | null;
  onAddTracks: (newTracks: AudioTrackItem[]) => void;
  onUpdateTrack?: (id: string, patch: Partial<AudioTrackItem>) => void;
  onUpdateSkipProcessed?: (next: SkipProcessedConfig) => void;
  onToggleSelect: (id: string) => void;
  onSelectAll: (ids: string[]) => void;
  onRemoveTracks: (ids: string[]) => void;
  onClearTracks?: () => void;
  onPlayTrack: (track: AudioTrackItem) => void;
  onSendToProcessing: () => void;
  onGoToOptions: () => void;
}

type SourceTab = 'local' | 'navidrome' | 'server';
type NavidromeView = 'playlists' | 'folders' | 'albums' | 'search';

interface SubsonicSong {
  id: string;
  title?: string;
  artist?: string;
  album?: string;
  year?: number;
  track?: number;
  duration?: number;
  bitRate?: number;
  suffix?: string;
  path?: string;
  coverArt?: string;
  bpm?: number;
  genre?: string;
}

interface SubsonicPlaylist {
  id: string;
  name: string;
  songCount?: number;
  duration?: number;
}

interface SubsonicAlbum {
  id: string;
  name: string;
  artist?: string;
  songCount?: number;
  year?: number;
}

interface ServerFileEntry {
  filePath: string;
  filename: string;
  extension: string;
  directoryPath: string;
  tags: {
    title: string;
    artist: string;
    album: string;
    year: string;
    trackNumber: string;
    bpm: string;
    initialKey: string;
    genre: string;
    comment: string;
    duration: number;
    bitrate?: number;
    sampleRate?: number;
  };
}

export const ImportPage: React.FC<ImportPageProps> = ({
  settings,
  tracks,
  selectedIds,
  activeTrackId,
  onAddTracks,
  onUpdateTrack,
  onUpdateSkipProcessed,
  onToggleSelect,
  onSelectAll,
  onRemoveTracks,
  onClearTracks,
  onPlayTrack,
  onSendToProcessing,
  onGoToOptions,
}) => {
  const [sourceTab, setSourceTab] = useState<SourceTab>(
    settings.navidrome.connected ? 'navidrome' : 'local'
  );
  const [searchFilter, setSearchFilter] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Navidrome browser state
  const [navView, setNavView] = useState<NavidromeView>('playlists');
  const [playlists, setPlaylists] = useState<SubsonicPlaylist[]>([]);
  const [albums, setAlbums] = useState<SubsonicAlbum[]>([]);
  const [navFolders, setNavFolders] = useState<Array<{ id: string; name: string; isDir?: boolean }>>([]);
  const [navSongs, setNavSongs] = useState<SubsonicSong[]>([]);
  const [navQuery, setNavQuery] = useState('');
  const [navLoading, setNavLoading] = useState(false);
  const [navBreadcrumb, setNavBreadcrumb] = useState<string>('Root');
  const [selectedNavContainers, setSelectedNavContainers] = useState<Set<string>>(new Set());
  const [selectedNavSongs, setSelectedNavSongs] = useState<Set<string>>(new Set());

  // Server FS browser state
  const [serverCurrentPath, setServerCurrentPath] = useState<string>('');
  const [serverDirs, setServerDirs] = useState<Array<{ name: string; path: string }>>([]);
  const [serverFiles, setServerFiles] = useState<ServerFileEntry[]>([]);
  const [serverLoading, setServerLoading] = useState(false);
  const [selectedServerDirs, setSelectedServerDirs] = useState<Set<string>>(new Set());
  const [selectedServerFiles, setSelectedServerFiles] = useState<Set<string>>(new Set());

  // Responsive pagination for 1000+ track playlists & folders (selection & batch actions still apply to ALL items)
  const [navSongPage, setNavSongPage] = useState(1);
  const [serverFilePage, setServerFilePage] = useState(1);
  const [queuePage, setQueuePage] = useState(1);
  const [queuePageSize, setQueuePageSize] = useState<100 | 250 | 500>(100);
  const BROWSER_PAGE_SIZE = 100;

  const isFr = settings.language === 'fr';
  const skipRule: SkipProcessedConfig = settings.skipProcessed || {
    enabled: true,
    criteria: 'name-or-tags-complete',
    action: 'uncheck',
  };

  const checkNavSongSkip = useCallback(
    (s: SubsonicSong) =>
      matchesSkipRule(
        {
          path: s.path,
          filename: s.path?.split(/[\\/]/).pop(),
          title: s.title,
          artist: s.artist,
          bpm: s.bpm,
        },
        skipRule
      ),
    [skipRule]
  );

  const checkServerFileSkip = useCallback(
    (f: ServerFileEntry) =>
      matchesSkipRule(
        {
          filename: f.filename,
          title: f.tags.title,
          artist: f.tags.artist,
          bpm: f.tags.bpm,
          initialKey: f.tags.initialKey,
          comment: f.tags.comment,
        },
        skipRule
      ),
    [skipRule]
  );

  const loadNavidromePlaylists = useCallback(async () => {
    setNavLoading(true);
    setErrorBanner(null);
    try {
      const resp = await fetch('/api/navidrome/playlists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to load playlists.');
      setPlaylists(data.playlists || []);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Navidrome error');
    } finally {
      setNavLoading(false);
    }
  }, []);

  const loadNavidromeAlbums = useCallback(async () => {
    setNavLoading(true);
    setErrorBanner(null);
    try {
      const resp = await fetch('/api/navidrome/albums', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'alphabeticalByName', size: 500 }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to load albums.');
      setAlbums(data.albums || []);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Navidrome error');
    } finally {
      setNavLoading(false);
    }
  }, []);

  const loadNavidromeFolders = useCallback(async () => {
    setNavLoading(true);
    setErrorBanner(null);
    try {
      const resp = await fetch('/api/navidrome/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to load folders.');
      const artistsFromIndexes: Array<{ id: string; name: string; isDir?: boolean }> = [];
      for (const idx of data.indexes || []) {
        for (const artist of idx.artist || []) {
          artistsFromIndexes.push({ id: artist.id, name: artist.name, isDir: true });
        }
      }
      setNavFolders(artistsFromIndexes);
      setNavBreadcrumb('Music Folders');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Navidrome error');
    } finally {
      setNavLoading(false);
    }
  }, []);

  useEffect(() => {
    if (sourceTab === 'navidrome' && settings.navidrome.connected) {
      if (navView === 'playlists' && playlists.length === 0) void loadNavidromePlaylists();
      if (navView === 'albums' && albums.length === 0) void loadNavidromeAlbums();
      if (navView === 'folders' && navFolders.length === 0) void loadNavidromeFolders();
    }
  }, [
    sourceTab,
    navView,
    settings.navidrome.connected,
    playlists.length,
    albums.length,
    navFolders.length,
    loadNavidromePlaylists,
    loadNavidromeAlbums,
    loadNavidromeFolders,
  ]);

  const browseServerPath = useCallback(async (dirPath: string) => {
    setServerLoading(true);
    setErrorBanner(null);
    try {
      const resp = await fetch('/api/fs/browse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dirPath }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to browse server path.');
      setServerCurrentPath(data.currentPath || '');
      setServerDirs(data.directories || []);
      setServerFiles(data.files || []);
      setServerFilePage(1);
      setSelectedServerDirs(new Set());
      setSelectedServerFiles(new Set());
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Server browse error');
    } finally {
      setServerLoading(false);
    }
  }, []);

  useEffect(() => {
    if (sourceTab === 'server') {
      void browseServerPath(serverCurrentPath);
    }
  }, [sourceTab, browseServerPath, serverCurrentPath]);

  const openNavidromePlaylist = async (pl: SubsonicPlaylist) => {
    setNavLoading(true);
    try {
      const resp = await fetch(`/api/navidrome/playlist/${encodeURIComponent(pl.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      const songs: SubsonicSong[] = data.songs || [];
      setNavSongs(songs);
      setNavSongPage(1);
      setSelectedNavSongs(
        new Set(songs.filter((s) => !(skipRule.enabled && checkNavSongSkip(s).matched)).map((s) => s.id))
      );
      setNavBreadcrumb(`Playlist: ${pl.name}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to open playlist');
    } finally {
      setNavLoading(false);
    }
  };

  const openNavidromeAlbum = async (alb: SubsonicAlbum) => {
    setNavLoading(true);
    try {
      const resp = await fetch(`/api/navidrome/album/${encodeURIComponent(alb.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      const songs: SubsonicSong[] = data.songs || [];
      setNavSongs(songs);
      setNavSongPage(1);
      setSelectedNavSongs(
        new Set(songs.filter((s) => !(skipRule.enabled && checkNavSongSkip(s).matched)).map((s) => s.id))
      );
      setNavBreadcrumb(`Album: ${alb.name}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to open album');
    } finally {
      setNavLoading(false);
    }
  };

  const openNavidromeDir = async (dir: { id: string; name: string }) => {
    setNavLoading(true);
    try {
      const resp = await fetch('/api/navidrome/directory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: dir.id }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      const children: Array<SubsonicSong & { isDir?: boolean; name?: string }> = data.children || [];
      const subDirs = children.filter((c) => c.isDir).map((c) => ({ id: c.id, name: c.name || c.title || 'Folder', isDir: true }));
      const songs = children.filter((c) => !c.isDir);
      if (subDirs.length > 0) {
        setNavFolders(subDirs);
        setSelectedNavContainers(new Set());
      }
      setNavSongs(songs);
      setNavSongPage(1);
      setSelectedNavSongs(
        new Set(songs.filter((s) => !(skipRule.enabled && checkNavSongSkip(s).matched)).map((s) => s.id))
      );
      setNavBreadcrumb(dir.name);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to open folder');
    } finally {
      setNavLoading(false);
    }
  };

  const runNavidromeSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    setNavLoading(true);
    try {
      const resp = await fetch('/api/navidrome/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: navQuery, songCount: 1500 }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      const songs: SubsonicSong[] = data.songs || [];
      setNavSongs(songs);
      setNavSongPage(1);
      setSelectedNavSongs(
        new Set(songs.filter((s) => !(skipRule.enabled && checkNavSongSkip(s).matched)).map((s) => s.id))
      );
      setNavBreadcrumb(`Search: "${navQuery || 'All'}"`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setNavLoading(false);
    }
  };

  const importNavidromeSongs = async (rawSongsToImport: SubsonicSong[]) => {
    if (rawSongsToImport.length === 0) return;
    const songsToImport =
      skipRule.enabled && skipRule.action === 'exclude'
        ? rawSongsToImport.filter((s) => !checkNavSongSkip(s).matched)
        : rawSongsToImport;
    if (songsToImport.length === 0) {
      setErrorBanner(
        isFr
          ? `Toutes les pistes sélectionnées (${rawSongsToImport.length}) sont déjà traitées selon votre filtre et ont été ignorées.`
          : `All ${rawSongsToImport.length} selected track(s) match your already-processed filter and were skipped.`
      );
      return;
    }
    const rawRoot = settings.navidrome.localRootMapping || settings.serverRoots[0] || '';
    const rootMap = rawRoot.trim().replace(/[\\/]+$/, '');
    const sep = rootMap.includes('\\') ? '\\' : '/';
    const rootBase = rootMap.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() || '';

    // Verify which Navidrome paths actually exist on local disk / mounted NAS share (chunked for 1,000+ track playlists)
    const resolvedMap = new Map<string, { filePath: string | null; foundOnDisk: boolean }>();
    let resolveCalled = false;
    let checkedRoots: string[] = [];
    let rootsReport: string[] = [];
    let indexedCount = 0;
    const RESOLVE_CHUNK = 250;
    try {
      for (let i = 0; i < songsToImport.length; i += RESOLVE_CHUNK) {
        const chunk = songsToImport.slice(i, i + RESOLVE_CHUNK);
        setBusyMessage(
          isFr
            ? `Résolution sur disque local : ${Math.min(i + chunk.length, songsToImport.length)} / ${songsToImport.length} piste(s)...`
            : `Resolving tracks on local disk: ${Math.min(i + chunk.length, songsToImport.length)} / ${songsToImport.length}...`
        );
        const resp = await fetch('/api/fs/resolve-paths', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rootHint: rootMap || undefined,
            items: chunk.map((s) => ({
              id: s.id,
              navPath: s.path || '',
              title: s.title || '',
              artist: s.artist || '',
              album: s.album || '',
            })),
          }),
        });
        if (resp.ok) {
          resolveCalled = true;
          const data = (await resp.json()) as {
            resolved?: Array<{ id: string; filePath: string | null; foundOnDisk: boolean }>;
            checkedRoots?: string[];
            rootsReport?: string[];
            indexedCount?: number;
          };
          checkedRoots = data.checkedRoots || checkedRoots;
          rootsReport = data.rootsReport || rootsReport;
          indexedCount = data.indexedCount || indexedCount;
          for (const r of data.resolved || []) {
            resolvedMap.set(r.id, { filePath: r.filePath, foundOnDisk: r.foundOnDisk });
          }
        }
      }
    } catch {
      // Fall back to deterministic path join below
    } finally {
      setBusyMessage(null);
    }

    let missingOnDiskCount = 0;
    let firstMissingNavPath = '';

    const mapped: AudioTrackItem[] = songsToImport.map((s) => {
      const rawNavPath = (s.path || '').trim();
      const relPath = rawNavPath.replace(/^[\\/]+/, '');
      let relParts = relPath.split(/[\\/]+/).filter(Boolean);

      // Avoid duplicating root folder name if Navidrome includes it as first segment
      if (rootBase && relParts.length > 1 && relParts[0].toLowerCase() === rootBase) {
        relParts = relParts.slice(1);
      }

      const normalizedRel = relParts.join(sep);
      const filename =
        rawNavPath.split(/[\\/]/).pop() ||
        `${s.artist || 'Unknown'} - ${s.title || s.id}.${s.suffix || 'mp3'}`;
      const extMatch = filename.match(/\.[^.]+$/);
      const ext = extMatch ? extMatch[0].toLowerCase() : `.${s.suffix || 'mp3'}`;
      const dirPart =
        relPath.includes('/') || relPath.includes('\\')
          ? relPath.slice(0, Math.max(relPath.lastIndexOf('/'), relPath.lastIndexOf('\\')))
          : 'Navidrome';

      const fallbackJoined =
        rootMap && rawNavPath.toLowerCase().startsWith(rootMap.toLowerCase())
          ? rawNavPath
          : rootMap && normalizedRel
          ? `${rootMap}${sep}${normalizedRel}`
          : undefined;

      const resolvedInfo = resolvedMap.get(s.id);
      let localFilePath: string | undefined;
      if (resolveCalled && resolvedInfo) {
        if (resolvedInfo.foundOnDisk && resolvedInfo.filePath) {
          localFilePath = resolvedInfo.filePath;
        } else {
          missingOnDiskCount++;
          if (!firstMissingNavPath && rawNavPath) firstMissingNavPath = rawNavPath;
          localFilePath = undefined;
        }
      } else {
        localFilePath = fallbackJoined;
      }

      return {
        id: `nav-${s.id}-${crypto.randomUUID().slice(0, 6)}`,
        source: 'navidrome',
        originalFilename: filename,
        extension: ext,
        directoryPath: localFilePath
          ? localFilePath.slice(0, Math.max(localFilePath.lastIndexOf('/'), localFilePath.lastIndexOf('\\')))
          : rawNavPath
          ? `${dirPart} (Navidrome distant)`
          : dirPart,
        filePath: localFilePath,
        navidromeId: s.id,
        navidromeCoverArtId: s.coverArt,
        navidromePath: s.path,
        duration: s.duration || 0,
        bitrate: s.bitRate,
        formatLabel: (s.suffix || ext.replace('.', '')).toUpperCase(),
        existingTags: {
          title: sanitizePlaceholderTag(s.title),
          artist: sanitizePlaceholderTag(s.artist),
          album: sanitizePlaceholderTag(s.album),
          year: s.year ? String(s.year) : '',
          trackNumber: s.track && s.track > 0 ? String(s.track) : '',
          trackId: '',
          bpm: s.bpm ? String(s.bpm) : '',
          initialKey: '',
          camelotKey: '',
          genre: sanitizePlaceholderTag(s.genre),
          mood: '',
          comment: '',
        },
        scanStatus: 'idle',
        scanProgress: 0,
        renameStatus: 'pending',
      };
    });

    if (missingOnDiskCount > 0) {
      const rootsLabel =
        rootsReport.length > 0
          ? rootsReport.join(', ')
          : checkedRoots.length > 0
          ? checkedRoots.join(', ')
          : rootMap || 'aucun';
      const sampleLabel = firstMissingNavPath ? ` Chemin Navidrome : « ${firstMissingNavPath} ».` : '';
      const countLabel = indexedCount > 0 ? ` (${indexedCount} fichiers audio indexés sur disque)` : '';
      setErrorBanner(
        isFr
          ? `${missingOnDiskCount} piste(s) Navidrome sont lisibles/scannables en streaming, mais introuvables sur le disque local. Dossiers vérifiés : ${rootsLabel}${countLabel}.${sampleLabel} Vérifiez dans Options > Disques & Dossiers Réseau Montés ou importez directement depuis l’onglet « Réseau / NAS ».`
          : `${missingOnDiskCount} Navidrome track(s) can stream & scan, but were not found on local disk. Checked roots: ${rootsLabel}${countLabel}.${sampleLabel}`
      );
    }

    onAddTracks(mapped);
  };

  const walkDirectoryHandle = async (
    dirHandle: FileSystemDirectoryHandle,
    relPath: string,
    collected: AudioTrackItem[]
  ) => {
    const iter = (dirHandle as unknown as {
      values: () => AsyncIterable<FileSystemHandle>;
    }).values();
    for await (const entry of iter) {
      if (entry.kind === 'file') {
        if (isSupportedAudioFile(entry.name)) {
          const fh = entry as FileSystemFileHandle;
          const file = await fh.getFile();
          const item = await parseLocalFileToTrack(file, relPath, {
            fileHandle: fh,
            dirHandle,
            source: 'local-handle',
          });
          collected.push(item);
        }
      } else if (entry.kind === 'directory' && !entry.name.startsWith('.')) {
        await walkDirectoryHandle(entry as FileSystemDirectoryHandle, `${relPath}/${entry.name}`, collected);
      }
    }
  };

  // Recursive Browser File System Access API folder picker
  const handlePickLocalDirectory = async () => {
    setErrorBanner(null);
    const win = window as unknown as {
      showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
    };
    if (!win.showDirectoryPicker) {
      setErrorBanner(
        isFr
          ? 'Votre navigateur ne supporte pas showDirectoryPicker (utilisez Chrome/Edge ou le bouton Dossier classique ci-dessous).'
          : 'Your browser does not support File System Access API directory picker. Use the Folder Upload fallback below.'
      );
      return;
    }

    try {
      const rootHandle = await win.showDirectoryPicker({ mode: 'readwrite' });
      setBusyMessage(isFr ? 'Scan du dossier SSD/disque en cours...' : 'Scanning local directory...');
      const collected: AudioTrackItem[] = [];
      await walkDirectoryHandle(rootHandle, rootHandle.name, collected);
      onAddTracks(collected);
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        setErrorBanner(err instanceof Error ? err.message : 'Folder access failed.');
      }
    } finally {
      setBusyMessage(null);
    }
  };

  const handlePickLocalFilesReadWrite = async () => {
    setErrorBanner(null);
    const win = window as unknown as {
      showOpenFilePicker?: (opts?: {
        multiple?: boolean;
        types?: Array<{ description?: string; accept: Record<string, string[]> }>;
      }) => Promise<FileSystemFileHandle[]>;
    };
    if (!win.showOpenFilePicker) {
      document.getElementById('classic-file-input')?.click();
      return;
    }
    try {
      const handles = await win.showOpenFilePicker({
        multiple: true,
        types: [
          {
            description: 'Audio Files',
            accept: {
              'audio/*': ['.mp3', '.flac', '.wav', '.aiff', '.aif', '.m4a', '.ogg', '.opus'],
            },
          },
        ],
      });
      setBusyMessage(
        isFr ? `Lecture des tags sur ${handles.length} fichier(s)...` : `Reading metadata from ${handles.length} file(s)...`
      );
      const collected: AudioTrackItem[] = [];
      for (const fh of handles) {
        if (!isSupportedAudioFile(fh.name)) continue;
        const file = await fh.getFile();
        collected.push(
          await parseLocalFileToTrack(file, 'Local SSD (Read/Write)', {
            fileHandle: fh,
            source: 'local-handle',
          })
        );
      }
      onAddTracks(collected);
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        setErrorBanner(err instanceof Error ? err.message : 'File picker failed.');
      }
    } finally {
      setBusyMessage(null);
    }
  };

  const handleDropLocal = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    setErrorBanner(null);

    const items = e.dataTransfer.items;
    if (items && items.length > 0) {
      const handleFnAvailable = typeof (items[0] as DataTransferItem & { getAsFileSystemHandle?: unknown }).getAsFileSystemHandle === 'function';
      if (handleFnAvailable) {
        setBusyMessage(isFr ? 'Lecture des fichiers/dossiers déposés...' : 'Scanning dropped files/folders...');
        try {
          const collected: AudioTrackItem[] = [];
          const handlePromises = Array.from(items).map((item) =>
            (item as DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }).getAsFileSystemHandle?.()
          );
          const handles = await Promise.all(handlePromises);
          for (const h of handles) {
            if (!h) continue;
            if (h.kind === 'directory') {
              const dh = h as FileSystemDirectoryHandle & {
                queryPermission?: (d: { mode: 'readwrite' }) => Promise<PermissionState>;
                requestPermission?: (d: { mode: 'readwrite' }) => Promise<PermissionState>;
              };
              const cur = await dh.queryPermission?.({ mode: 'readwrite' });
              if (cur !== 'granted') {
                await dh.requestPermission?.({ mode: 'readwrite' });
              }
              await walkDirectoryHandle(dh, dh.name, collected);
            } else if (h.kind === 'file' && isSupportedAudioFile(h.name)) {
              const fh = h as FileSystemFileHandle;
              const file = await fh.getFile();
              collected.push(
                await parseLocalFileToTrack(file, 'Dropped (Read/Write)', {
                  fileHandle: fh,
                  source: 'local-handle',
                })
              );
            }
          }
          if (collected.length > 0) {
            onAddTracks(collected);
            return;
          }
        } catch {
          // Fall through to plain FileList
        } finally {
          setBusyMessage(null);
        }
      }
    }

    if (e.dataTransfer.files?.length) {
      await handleLocalFileList(e.dataTransfer.files);
    }
  };

  const handleLocalFileList = async (files: FileList | File[]) => {
    setErrorBanner(null);
    const list = Array.from(files).filter((f) => isSupportedAudioFile(f.name));
    if (list.length === 0) return;
    setBusyMessage(
      isFr
        ? `Lecture des tags sur ${list.length} fichier(s)...`
        : `Reading metadata from ${list.length} audio file(s)...`
    );
    try {
      const parsed: AudioTrackItem[] = [];
      for (const f of list) {
        const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || '';
        const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : 'Local Upload';
        parsed.push(await parseLocalFileToTrack(f, dir, { source: 'local-file' }));
      }
      onAddTracks(parsed);
    } finally {
      setBusyMessage(null);
    }
  };

  const handleGenerateReferenceSignals = async () => {
    setBusyMessage(
      isFr ? 'Génération de 3 signaux audio WAV réels...' : 'Synthesizing 3 real WAV reference tracks...'
    );
    try {
      const created: AudioTrackItem[] = [];
      for (const preset of REFERENCE_PRESETS) {
        const file = await synthesizeReferenceWavFile(preset);
        const item = await parseLocalFileToTrack(file, 'Studio Reference Bus', {
          source: 'reference',
          presetTags: {
            title: preset.title,
            artist: preset.artist,
            album: preset.album,
            year: preset.year,
            trackNumber: preset.trackNumber,
          },
        });
        created.push(item);
      }
      onAddTracks(created);
    } finally {
      setBusyMessage(null);
    }
  };

  const importServerFiles = (rawEntries: ServerFileEntry[]) => {
    const entries =
      skipRule.enabled && skipRule.action === 'exclude'
        ? rawEntries.filter((e) => !checkServerFileSkip(e).matched)
        : rawEntries;
    if (entries.length === 0 && rawEntries.length > 0) {
      setErrorBanner(
        isFr
          ? `Tous les fichiers sélectionnés (${rawEntries.length}) sont déjà traités selon votre filtre et ont été ignorés.`
          : `All ${rawEntries.length} selected file(s) match your already-processed filter and were skipped.`
      );
      return;
    }
    const mapped: AudioTrackItem[] = entries.map((e) => {
      const cam = e.tags.initialKey ? toCamelot(e.tags.initialKey, '') : { camelot: '' };
      return {
        id: `srv-${crypto.randomUUID().slice(0, 8)}`,
        source: 'server-fs',
        originalFilename: e.filename,
        extension: e.extension,
        directoryPath: e.directoryPath,
        filePath: e.filePath,
        duration: e.tags.duration || 0,
        bitrate: e.tags.bitrate,
        sampleRate: e.tags.sampleRate,
        formatLabel: e.extension.replace('.', '').toUpperCase(),
        existingTags: {
          title: sanitizePlaceholderTag(e.tags.title),
          artist: sanitizePlaceholderTag(e.tags.artist),
          album: sanitizePlaceholderTag(e.tags.album),
          year: e.tags.year || '',
          trackNumber: e.tags.trackNumber && !/^0+$/.test(e.tags.trackNumber) ? e.tags.trackNumber : '',
          trackId: '',
          bpm: e.tags.bpm || '',
          initialKey: e.tags.initialKey || '',
          camelotKey: cam.camelot !== '--' ? cam.camelot : '',
          genre: sanitizePlaceholderTag(e.tags.genre),
          mood: '',
          comment: e.tags.comment || '',
        },
        scanStatus: 'idle',
        scanProgress: 0,
        renameStatus: 'pending',
      };
    });
    onAddTracks(mapped);
  };

  const toggleSetItem = (
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
    id: string
  ) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleImportCheckedNavContainers = async () => {
    const ids = Array.from(selectedNavContainers);
    if (ids.length === 0) return;
    setNavLoading(true);
    setErrorBanner(null);
    setBusyMessage(
      isFr
        ? `Import de ${ids.length} sélection(s) Navidrome...`
        : `Importing ${ids.length} Navidrome selection(s)...`
    );
    try {
      const allSongs: SubsonicSong[] = [];
      const seen = new Set<string>();
      const pushSongs = (list: SubsonicSong[]) => {
        for (const s of list) {
          if (!seen.has(s.id)) {
            seen.add(s.id);
            allSongs.push(s);
          }
        }
      };

      const collectDirRecursive = async (dirId: string, depth = 0) => {
        if (depth > 6) return;
        const resp = await fetch('/api/navidrome/directory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: dirId }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || 'Failed to read Navidrome directory');
        const children: Array<SubsonicSong & { isDir?: boolean }> = data.children || [];
        pushSongs(children.filter((c) => !c.isDir));
        for (const sub of children.filter((c) => c.isDir)) {
          await collectDirRecursive(sub.id, depth + 1);
        }
      };

      for (const id of ids) {
        if (navView === 'playlists') {
          const resp = await fetch(`/api/navidrome/playlist/${encodeURIComponent(id)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });
          const data = await resp.json();
          if (resp.ok) pushSongs(data.songs || []);
        } else if (navView === 'albums') {
          const resp = await fetch(`/api/navidrome/album/${encodeURIComponent(id)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });
          const data = await resp.json();
          if (resp.ok) pushSongs(data.songs || []);
        } else if (navView === 'folders') {
          await collectDirRecursive(id);
        }
      }

      if (allSongs.length > 0) {
        await importNavidromeSongs(allSongs);
      }
      setSelectedNavContainers(new Set());
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Navidrome import error');
    } finally {
      setNavLoading(false);
      setBusyMessage(null);
    }
  };

  const handleImportCheckedServer = async () => {
    const dirPaths = Array.from(selectedServerDirs);
    const filePaths = Array.from(selectedServerFiles);
    if (dirPaths.length === 0 && filePaths.length === 0) return;

    setServerLoading(true);
    setErrorBanner(null);
    setBusyMessage(
      isFr
        ? 'Lecture des dossiers & fichiers sélectionnés...'
        : 'Collecting tracks from selected folders & files...'
    );
    try {
      if (dirPaths.length === 0) {
        const chosen = serverFiles.filter((f) => selectedServerFiles.has(f.filePath));
        importServerFiles(chosen);
      } else {
        const resp = await fetch('/api/fs/collect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dirPaths, filePaths }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || 'Failed to collect selected server items.');
        importServerFiles(data.files || []);
      }
      setSelectedServerDirs(new Set());
      setSelectedServerFiles(new Set());
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Server import failed');
    } finally {
      setServerLoading(false);
      setBusyMessage(null);
    }
  };

  const processedInStaged = useMemo(
    () => tracks.filter((t) => t.source !== 'reference' && matchesSkipRule(t, skipRule).matched),
    [tracks, skipRule]
  );
  const processedStagedIds = useMemo(
    () => new Set(processedInStaged.map((t) => t.id)),
    [processedInStaged]
  );

  const visibleNavSongs = useMemo(
    () =>
      skipRule.enabled && skipRule.action === 'exclude'
        ? navSongs.filter((s) => !checkNavSongSkip(s).matched)
        : navSongs,
    [navSongs, skipRule, checkNavSongSkip]
  );

  const navSongTotalPages = Math.max(1, Math.ceil(visibleNavSongs.length / BROWSER_PAGE_SIZE));
  const safeNavSongPage = Math.min(navSongPage, navSongTotalPages);
  const pagedNavSongs = useMemo(
    () =>
      visibleNavSongs.slice(
        (safeNavSongPage - 1) * BROWSER_PAGE_SIZE,
        safeNavSongPage * BROWSER_PAGE_SIZE
      ),
    [visibleNavSongs, safeNavSongPage]
  );

  const visibleServerFiles = useMemo(
    () =>
      skipRule.enabled && skipRule.action === 'exclude'
        ? serverFiles.filter((f) => !checkServerFileSkip(f).matched)
        : serverFiles,
    [serverFiles, skipRule, checkServerFileSkip]
  );

  const serverFileTotalPages = Math.max(1, Math.ceil(visibleServerFiles.length / BROWSER_PAGE_SIZE));
  const safeServerFilePage = Math.min(serverFilePage, serverFileTotalPages);
  const pagedServerFiles = useMemo(
    () =>
      visibleServerFiles.slice(
        (safeServerFilePage - 1) * BROWSER_PAGE_SIZE,
        safeServerFilePage * BROWSER_PAGE_SIZE
      ),
    [visibleServerFiles, safeServerFilePage]
  );

  const filteredTracks = useMemo(() => {
    if (!searchFilter.trim()) return tracks;
    const q = searchFilter.toLowerCase();
    return tracks.filter(
      (t) =>
        t.originalFilename.toLowerCase().includes(q) ||
        t.existingTags.title.toLowerCase().includes(q) ||
        t.existingTags.artist.toLowerCase().includes(q) ||
        t.existingTags.album.toLowerCase().includes(q) ||
        t.directoryPath.toLowerCase().includes(q)
    );
  }, [tracks, searchFilter]);

  const queueTotalPages = Math.max(1, Math.ceil(filteredTracks.length / queuePageSize));
  const safeQueuePage = Math.min(queuePage, queueTotalPages);
  const pagedFilteredTracks = useMemo(
    () =>
      filteredTracks.slice(
        (safeQueuePage - 1) * queuePageSize,
        safeQueuePage * queuePageSize
      ),
    [filteredTracks, safeQueuePage, queuePageSize]
  );

  const allFilteredSelected =
    filteredTracks.length > 0 && filteredTracks.every((t) => selectedIds.has(t.id));

  const unlinkedNavTracks = useMemo(
    () => tracks.filter((t) => t.source === 'navidrome' && !t.filePath && !t.fileHandle),
    [tracks]
  );

  const handleBatchLinkNavidromeFolder = async () => {
    if (!onUpdateTrack || unlinkedNavTracks.length === 0) return;
    setErrorBanner(null);
    setBusyMessage(
      isFr
        ? `Sélectionnez le dossier racine sur disque pour lier ${unlinkedNavTracks.length} piste(s) en 1 clic...`
        : `Select root music folder to link ${unlinkedNavTracks.length} track(s) in 1 click...`
    );
    try {
      const res = await linkTracksFromDirectoryHandle(unlinkedNavTracks, {
        onProgress: (scanned, matched) => {
          setBusyMessage(
            isFr
              ? `Scan du dossier en cours : ${scanned} fichiers parcourus · ${matched}/${unlinkedNavTracks.length} piste(s) trouvée(s)...`
              : `Scanning folder: ${scanned} files checked · ${matched}/${unlinkedNavTracks.length} matched...`
          );
        },
      });
      if (res.cancelled) return;
      for (const m of res.matches) {
        onUpdateTrack(m.trackId, {
          dirHandle: m.dirHandle,
          fileHandle: m.fileHandle,
          originalFilename: m.matchedName,
          directoryPath: m.dirPath,
          renameStatus: 'pending',
          applyMessage: undefined,
        });
      }
      if (res.matches.length === 0) {
        setErrorBanner(
          isFr
            ? `Aucune des ${unlinkedNavTracks.length} piste(s) n'a été trouvée dans « ${res.rootName} » (${res.scannedFiles} fichiers audio parcourus).`
            : `None of the ${unlinkedNavTracks.length} track(s) were found inside "${res.rootName}" (${res.scannedFiles} audio files checked).`
        );
      } else if (res.matches.length < unlinkedNavTracks.length) {
        const remaining = unlinkedNavTracks.length - res.matches.length;
        setErrorBanner(
          isFr
            ? `${res.matches.length} piste(s) liée(s) sur disque dans « ${res.rootName} » (${res.scannedFiles} parcourus). ${remaining} piste(s) restante(s) introuvable(s) dans ce dossier.`
            : `Linked ${res.matches.length} track(s) in "${res.rootName}". ${remaining} still unlinked.`
        );
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Folder linking failed');
    } finally {
      setBusyMessage(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Global Already-Processed Skip Filter Bar */}
      <section className="bg-[#121620] border border-slate-800/80 rounded-xl px-4 py-3 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer shrink-0">
          <input
            type="checkbox"
            checked={skipRule.enabled}
            onChange={(e) =>
              onUpdateSkipProcessed?.({ ...skipRule, enabled: e.target.checked })
            }
            className="accent-amber-500"
          />
          <Filter className="w-3.5 h-3.5 text-amber-400" />
          <span>{isFr ? 'Ignorer fichiers déjà traités' : 'Skip already-processed files'}</span>
        </label>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-400">{isFr ? 'Critère :' : 'Criteria:'}</span>
          <select
            value={skipRule.criteria}
            disabled={!skipRule.enabled}
            onChange={(e) =>
              onUpdateSkipProcessed?.({
                ...skipRule,
                criteria: e.target.value as SkipProcessedCriteria,
              })
            }
            className="px-2.5 py-1 rounded-md bg-[#0B0E14] border border-slate-800 text-slate-200 text-xs disabled:opacity-50"
          >
            <option value="name-or-tags-complete">
              {isFr ? 'Nom OU Tags (Camelot + BPM)' : 'Filename OR Tags (Camelot + BPM)'}
            </option>
            <option value="name-camelot-bpm">
              {isFr ? 'Nom contient Camelot + BPM' : 'Filename has Camelot + BPM'}
            </option>
            <option value="name-camelot-bpm-energy">
              {isFr ? 'Nom contient Camelot + BPM + Energy' : 'Filename has Camelot + BPM + Energy'}
            </option>
            <option value="tags-camelot-bpm">
              {isFr ? 'Tags ID3 contiennent Clé/Camelot + BPM' : 'Tags have Key/Camelot + BPM'}
            </option>
          </select>

          <span className="text-slate-400 ml-1">{isFr ? 'Action :' : 'Action:'}</span>
          <select
            value={skipRule.action}
            disabled={!skipRule.enabled}
            onChange={(e) =>
              onUpdateSkipProcessed?.({
                ...skipRule,
                action: e.target.value as SkipProcessedAction,
              })
            }
            className="px-2.5 py-1 rounded-md bg-[#0B0E14] border border-slate-800 text-slate-200 text-xs disabled:opacity-50"
          >
            <option value="uncheck">
              {isFr ? 'Décocher automatiquement' : 'Auto-uncheck in lists'}
            </option>
            <option value="exclude">
              {isFr ? 'Exclure / Masquer à l’import' : 'Exclude / Hide on import'}
            </option>
          </select>
        </div>

        {tracks.length > 0 && processedInStaged.length > 0 && (
          <div className="ml-auto flex items-center gap-2 text-xs">
            <span className="text-emerald-400 font-mono tabular-nums">
              {processedInStaged.length} {isFr ? 'déjà traité(s)' : 'processed'}
            </span>
            <button
              type="button"
              onClick={() =>
                onSelectAll(
                  Array.from(selectedIds).filter((id) => !processedStagedIds.has(id))
                )
              }
              className="px-2.5 py-1 rounded bg-[#0B0E14] border border-slate-700 hover:border-amber-500/60 text-slate-200 text-[11px]"
            >
              {isFr ? 'Désélectionner traités' : 'Uncheck Processed'}
            </button>
            <button
              type="button"
              onClick={() => onRemoveTracks(processedInStaged.map((t) => t.id))}
              className="px-2.5 py-1 rounded bg-[#0B0E14] border border-slate-700 hover:border-rose-500/60 text-rose-300 text-[11px]"
            >
              {isFr ? 'Retirer traités' : 'Remove Processed'}
            </button>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Column: Library & Drive Sources */}
      <section className="lg:col-span-5 bg-[#121620] border border-slate-800/80 rounded-xl p-5 flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              {isFr ? 'Sources Audio & Bibliothèques' : 'Audio Sources & Libraries'}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {isFr
                ? 'Navidrome, SSD local, disques externes ou dossiers réseau'
                : 'Navidrome, local SSD, external drives, or mounted network paths'}
            </p>
          </div>
        </div>

        {/* Source Segmented Tabs */}
        <div className="grid grid-cols-3 gap-1 p-1 bg-[#0B0E14] rounded-lg border border-slate-800/80">
          <button
            type="button"
            onClick={() => setSourceTab('local')}
            className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 ${
              sourceTab === 'local'
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <HardDrive className="w-3.5 h-3.5" />
            <span>{isFr ? 'Disque / SSD' : 'Local SSD'}</span>
          </button>
          <button
            type="button"
            onClick={() => setSourceTab('navidrome')}
            className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 ${
              sourceTab === 'navidrome'
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            <span>Navidrome</span>
          </button>
          <button
            type="button"
            onClick={() => setSourceTab('server')}
            className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 ${
              sourceTab === 'server'
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <Server className="w-3.5 h-3.5" />
            <span>{isFr ? 'Réseau / NAS' : 'Server / NAS'}</span>
          </button>
        </div>

        {errorBanner && (
          <div className="px-3 py-2.5 rounded-lg bg-rose-950/50 border border-rose-800/70 text-xs text-rose-200 flex flex-col gap-2">
            <span>{errorBanner}</span>
            {unlinkedNavTracks.length > 0 && onUpdateTrack && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleBatchLinkNavidromeFolder()}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 transition-colors inline-flex items-center gap-1.5"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>
                    {isFr
                      ? `Valider le dossier SSD en 1 clic (${unlinkedNavTracks.length} piste(s))`
                      : `Link Root Folder Once (${unlinkedNavTracks.length} tracks)`}
                  </span>
                </button>
              </div>
            )}
          </div>
        )}

        {busyMessage && (
          <div className="px-3 py-2 rounded-lg bg-amber-950/40 border border-amber-700/60 text-xs text-amber-200 flex items-center gap-2">
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>{busyMessage}</span>
          </div>
        )}

        {/* TAB 1: LOCAL SSD / EXTERNAL DRIVES */}
        {sourceTab === 'local' && (
          <div className="flex flex-col gap-3">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => void handleDropLocal(e)}
              className={`border border-dashed rounded-xl p-5 text-center transition-colors ${
                isDragging
                  ? 'border-amber-400 bg-amber-500/10'
                  : 'border-slate-700 bg-[#0B0E14]/60 hover:border-slate-600'
              }`}
            >
              <Upload className="w-6 h-6 text-amber-400 mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-200">
                {isFr
                  ? 'Glissez-déposez vos dossiers ou fichiers MP3, FLAC, WAV, AIFF, M4A'
                  : 'Drag and drop folders or MP3, FLAC, WAV, AIFF, M4A tracks'}
              </p>
              <p className="text-xs text-slate-400 mt-1">
                {isFr
                  ? 'Utilisez « Ouvrir Dossier SSD (Read/Write) » ou « Réseau / NAS » pour renommer directement l’original sans copie'
                  : 'Use "Open SSD Folder (Read/Write)" or "Server / NAS" to tag & rename original files in-place'}
              </p>

              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={handlePickLocalDirectory}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>{isFr ? 'Ouvrir Dossier SSD (Read/Write)' : 'Open SSD Folder (Read/Write)'}</span>
                </button>

                <button
                  type="button"
                  onClick={handlePickLocalFilesReadWrite}
                  className="px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors whitespace-nowrap shrink-0"
                >
                  {isFr ? 'Choisir Fichiers (Read/Write)' : 'Select Files (Read/Write)'}
                </button>

                <input
                  id="classic-file-input"
                  type="file"
                  multiple
                  accept=".mp3,.flac,.wav,.aiff,.aif,.m4a,.ogg,.opus,audio/*"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) void handleLocalFileList(e.target.files);
                    e.target.value = '';
                  }}
                />

                <label className="px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer transition-colors whitespace-nowrap shrink-0">
                  <span>{isFr ? 'Importer Dossier' : 'Upload Folder'}</span>
                  <input
                    type="file"
                    multiple
                    {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files) void handleLocalFileList(e.target.files);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            </div>

            <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-3">
              <div className="text-xs text-slate-400">
                {isFr
                  ? 'Besoin de tester Essentia.js sans fichiers sous la main ?'
                  : 'Want to test Essentia.js DSP without local files yet?'}
              </div>
              <button
                type="button"
                onClick={handleGenerateReferenceSignals}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 hover:border-amber-500/60 text-slate-200 hover:text-amber-300 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
              >
                <Waves className="w-3.5 h-3.5 text-amber-400" />
                <span>{isFr ? 'Générer 3 WAV Test' : 'Generate 3 Test WAVs'}</span>
              </button>
            </div>
          </div>
        )}

        {/* TAB 2: NAVIDROME */}
        {sourceTab === 'navidrome' && (
          <div className="flex flex-col gap-3">
            {!settings.navidrome.connected ? (
              <div className="p-5 rounded-xl bg-[#0B0E14] border border-slate-800 text-center">
                <Database className="w-7 h-7 text-amber-400 mx-auto mb-2" />
                <p className="text-sm font-medium text-slate-200">
                  {isFr ? 'Navidrome non connecté' : 'Navidrome server not connected'}
                </p>
                <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                  {isFr
                    ? 'Configurez l’URL, le compte et le mappage de dossier SSD dans Options pour importer vos playlists et albums.'
                    : 'Configure your server URL, credentials, and SSD folder mapping in Options to browse playlists and albums.'}
                </p>
                <button
                  type="button"
                  onClick={onGoToOptions}
                  className="mt-4 px-4 py-2 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 transition-colors"
                >
                  {isFr ? 'Configurer Navidrome' : 'Configure Navidrome'}
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {(['playlists', 'folders', 'albums', 'search'] as NavidromeView[]).map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => {
                        setNavView(v);
                        setSelectedNavContainers(new Set());
                      }}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        navView === v
                          ? 'bg-slate-800 text-amber-300 border border-amber-500/40'
                          : 'bg-[#0B0E14] text-slate-400 hover:text-slate-200 border border-slate-800'
                      }`}
                    >
                      {v === 'playlists' && (isFr ? 'Playlists' : 'Playlists')}
                      {v === 'folders' && (isFr ? 'Dossiers' : 'Folders')}
                      {v === 'albums' && (isFr ? 'Albums' : 'Albums')}
                      {v === 'search' && (isFr ? 'Recherche' : 'Search')}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      if (navView === 'playlists') void loadNavidromePlaylists();
                      else if (navView === 'albums') void loadNavidromeAlbums();
                      else if (navView === 'folders') void loadNavidromeFolders();
                    }}
                    className="ml-auto p-1.5 rounded-md text-slate-400 hover:text-slate-200 hover:bg-slate-800"
                    title="Refresh"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${navLoading ? 'animate-spin' : ''}`} />
                  </button>
                </div>

                {navView !== 'search' && (
                  <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const allIds =
                            navView === 'playlists'
                              ? playlists.map((p) => p.id)
                              : navView === 'albums'
                              ? albums.map((a) => a.id)
                              : navFolders.map((d) => d.id);
                          setSelectedNavContainers(new Set(allIds));
                        }}
                        className="px-2 py-1 rounded bg-[#0B0E14] border border-slate-800 text-slate-300 hover:text-white"
                      >
                        {isFr ? 'Tout sélectionner' : 'Select All'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedNavContainers(new Set())}
                        className="px-2 py-1 rounded bg-[#0B0E14] border border-slate-800 text-slate-400 hover:text-white"
                      >
                        {isFr ? 'Tout désélectionner' : 'Deselect All'}
                      </button>
                    </div>
                    {selectedNavContainers.size > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleImportCheckedNavContainers()}
                        className="px-3 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" />
                        <span>
                          {isFr
                            ? `Importer sélection (${selectedNavContainers.size})`
                            : `Import Selected (${selectedNavContainers.size})`}
                        </span>
                      </button>
                    )}
                  </div>
                )}

                {navView === 'search' && (
                  <form onSubmit={runNavidromeSearch} className="flex gap-2">
                    <input
                      type="text"
                      value={navQuery}
                      onChange={(e) => setNavQuery(e.target.value)}
                      placeholder={isFr ? 'Artiste, titre, album...' : 'Artist, track, album...'}
                      className="flex-1 px-3 py-1.5 text-xs rounded-lg bg-[#0B0E14] border border-slate-800 text-slate-100 focus:outline-none focus:border-amber-500"
                    />
                    <button
                      type="submit"
                      className="px-3 py-1.5 text-xs font-medium rounded-lg bg-amber-500 text-slate-950 whitespace-nowrap shrink-0"
                    >
                      <Search className="w-3.5 h-3.5" />
                    </button>
                  </form>
                )}

                <div className="max-h-72 overflow-y-auto border border-slate-800/80 rounded-lg divide-y divide-slate-800/60 bg-[#0B0E14]">
                  {navView === 'playlists' &&
                    playlists.map((pl) => {
                      const checked = selectedNavContainers.has(pl.id);
                      return (
                        <div
                          key={pl.id}
                          className={`px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                            checked ? 'bg-amber-500/10' : 'hover:bg-slate-800/50'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => toggleSetItem(setSelectedNavContainers, pl.id)}
                            className="text-slate-400 hover:text-amber-400 shrink-0"
                            aria-label="Select playlist"
                          >
                            {checked ? (
                              <CheckSquare className="w-4 h-4 text-amber-400" />
                            ) : (
                              <Square className="w-4 h-4" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => openNavidromePlaylist(pl)}
                            className="flex-1 min-w-0 text-left flex items-center justify-between"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <ListMusic className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                              <span className="text-xs font-medium text-slate-200 truncate">{pl.name}</span>
                            </div>
                            <span className="text-xs font-mono text-slate-400 shrink-0 ml-2">
                              {pl.songCount ?? 0} tracks
                            </span>
                          </button>
                        </div>
                      );
                    })}

                  {navView === 'albums' &&
                    albums.map((alb) => {
                      const checked = selectedNavContainers.has(alb.id);
                      return (
                        <div
                          key={alb.id}
                          className={`px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                            checked ? 'bg-amber-500/10' : 'hover:bg-slate-800/50'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => toggleSetItem(setSelectedNavContainers, alb.id)}
                            className="text-slate-400 hover:text-amber-400 shrink-0"
                            aria-label="Select album"
                          >
                            {checked ? (
                              <CheckSquare className="w-4 h-4 text-amber-400" />
                            ) : (
                              <Square className="w-4 h-4" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => openNavidromeAlbum(alb)}
                            className="flex-1 min-w-0 text-left flex items-center justify-between"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <Disc3 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                              <span className="text-xs font-medium text-slate-200 truncate">
                                {alb.name} {alb.artist ? `· ${alb.artist}` : ''}
                              </span>
                            </div>
                            <span className="text-xs font-mono text-slate-400 shrink-0 ml-2">
                              {alb.songCount ?? 0}
                            </span>
                          </button>
                        </div>
                      );
                    })}

                  {navView === 'folders' &&
                    navFolders.map((dir) => {
                      const checked = selectedNavContainers.has(dir.id);
                      return (
                        <div
                          key={dir.id}
                          className={`px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                            checked ? 'bg-amber-500/10' : 'hover:bg-slate-800/50'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => toggleSetItem(setSelectedNavContainers, dir.id)}
                            className="text-slate-400 hover:text-amber-400 shrink-0"
                            aria-label="Select folder"
                          >
                            {checked ? (
                              <CheckSquare className="w-4 h-4 text-amber-400" />
                            ) : (
                              <Square className="w-4 h-4" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => openNavidromeDir(dir)}
                            className="flex-1 min-w-0 text-left flex items-center gap-2"
                          >
                            <FolderOpen className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                            <span className="text-xs font-medium text-slate-200 truncate">{dir.name}</span>
                          </button>
                        </div>
                      );
                    })}

                  {((navView === 'playlists' && playlists.length === 0) ||
                    (navView === 'albums' && albums.length === 0) ||
                    (navView === 'folders' && navFolders.length === 0)) &&
                    !navLoading && (
                      <div className="p-4 text-xs text-slate-500 text-center">
                        {isFr ? 'Aucun élément chargé' : 'No items loaded yet'}
                      </div>
                    )}
                </div>

                {/* Navidrome Track Results Preview */}
                {navSongs.length > 0 && (
                  <div className="flex flex-col gap-2 pt-1">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs text-slate-400 truncate">
                        {navBreadcrumb} · {visibleNavSongs.length}
                        {visibleNavSongs.length !== navSongs.length ? `/${navSongs.length}` : ''} tracks (
                        {selectedNavSongs.size} {isFr ? 'coché(s)' : 'checked'})
                      </span>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setSelectedNavSongs(new Set(visibleNavSongs.map((s) => s.id)))}
                          className="px-2 py-1 text-[11px] rounded bg-[#0B0E14] border border-slate-800 text-slate-300 hover:text-white"
                        >
                          {isFr ? 'Tout cocher' : 'Select All'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedNavSongs(
                              new Set(
                                visibleNavSongs
                                  .filter((s) => !checkNavSongSkip(s).matched)
                                  .map((s) => s.id)
                              )
                            )
                          }
                          className="px-2 py-1 text-[11px] rounded bg-[#0B0E14] border border-slate-800 text-emerald-300 hover:text-white"
                          title={
                            isFr
                              ? 'Ne cocher que les pistes qui n’ont pas encore été traitées'
                              : 'Select only tracks not yet processed'
                          }
                        >
                          {isFr ? 'Non traités' : 'Unprocessed'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedNavSongs(new Set())}
                          className="px-2 py-1 text-[11px] rounded bg-[#0B0E14] border border-slate-800 text-slate-400 hover:text-white"
                        >
                          {isFr ? 'Désélectionner' : 'Deselect'}
                        </button>
                        <button
                          type="button"
                          disabled={selectedNavSongs.size === 0}
                          onClick={() =>
                            void importNavidromeSongs(
                              visibleNavSongs.filter((s) => selectedNavSongs.has(s.id))
                            )
                          }
                          className="px-3 py-1.5 text-xs font-semibold rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 whitespace-nowrap shrink-0 flex items-center gap-1"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>
                            {isFr
                              ? `Ajouter sélection (${selectedNavSongs.size})`
                              : `Add Selected (${selectedNavSongs.size})`}
                          </span>
                        </button>
                      </div>
                    </div>
                    <div className="max-h-48 overflow-y-auto border border-slate-800/80 rounded-lg divide-y divide-slate-800/50 bg-[#0B0E14]">
                      {pagedNavSongs.map((s) => {
                        const checked = selectedNavSongs.has(s.id);
                        const skipInfo = checkNavSongSkip(s);
                        return (
                          <div
                            key={s.id}
                            className={`px-3 py-1.5 flex items-center justify-between gap-2 ${
                              checked ? 'bg-amber-500/10' : 'hover:bg-slate-800/40'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => toggleSetItem(setSelectedNavSongs, s.id)}
                              className="text-slate-400 hover:text-amber-400 shrink-0"
                            >
                              {checked ? (
                                <CheckSquare className="w-3.5 h-3.5 text-amber-400" />
                              ) : (
                                <Square className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <div
                              onClick={() => toggleSetItem(setSelectedNavSongs, s.id)}
                              className="min-w-0 flex-1 cursor-pointer"
                            >
                              <div className="text-xs text-slate-200 truncate flex items-center gap-1.5">
                                <span className="truncate">{s.title || s.path}</span>
                                {skipInfo.matched && (
                                  <span
                                    className="text-[10px] font-mono text-emerald-400 shrink-0"
                                    title={skipInfo.reason}
                                  >
                                    ✓ {skipInfo.reason}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-400 truncate">
                                {s.artist || 'Unknown'} · {s.album || 'Single'}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void importNavidromeSongs([s])}
                              className="p-1.5 rounded text-amber-400 hover:bg-slate-800 shrink-0"
                              title="Add track"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                    {navSongTotalPages > 1 && (
                      <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
                        <span>
                          {(safeNavSongPage - 1) * BROWSER_PAGE_SIZE + 1}–
                          {Math.min(safeNavSongPage * BROWSER_PAGE_SIZE, visibleNavSongs.length)} /{' '}
                          {visibleNavSongs.length}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={safeNavSongPage <= 1}
                            onClick={() => setNavSongPage((p) => Math.max(1, p - 1))}
                            className="px-2 py-0.5 rounded bg-[#0B0E14] border border-slate-800 disabled:opacity-40 hover:text-white"
                          >
                            ‹
                          </button>
                          <span className="px-1.5">
                            {safeNavSongPage}/{navSongTotalPages}
                          </span>
                          <button
                            type="button"
                            disabled={safeNavSongPage >= navSongTotalPages}
                            onClick={() => setNavSongPage((p) => Math.min(navSongTotalPages, p + 1))}
                            className="px-2 py-0.5 rounded bg-[#0B0E14] border border-slate-800 disabled:opacity-40 hover:text-white"
                          >
                            ›
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* TAB 3: SERVER / MOUNTED NETWORK DRIVES */}
        {sourceTab === 'server' && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
              <span className="font-mono truncate">
                {serverCurrentPath || (isFr ? 'Racines configurées' : 'Configured Library Roots')}
              </span>
              {serverCurrentPath && (
                <button
                  type="button"
                  onClick={() => {
                    const sepIdx = Math.max(
                      serverCurrentPath.lastIndexOf('/'),
                      serverCurrentPath.lastIndexOf('\\')
                    );
                    const parent = sepIdx > 2 ? serverCurrentPath.slice(0, sepIdx) : '';
                    void browseServerPath(parent);
                  }}
                  className="px-2.5 py-1 rounded bg-slate-800 text-slate-200 hover:bg-slate-700 whitespace-nowrap shrink-0"
                >
                  {isFr ? 'Dossier parent' : 'Up'}
                </button>
              )}
            </div>

            {serverDirs.length === 0 && serverFiles.length === 0 && !serverLoading ? (
              <div className="p-5 rounded-xl bg-[#0B0E14] border border-slate-800 text-center">
                <Server className="w-7 h-7 text-slate-400 mx-auto mb-2" />
                <p className="text-xs text-slate-300">
                  {isFr
                    ? 'Aucun dossier réseau ou disque monté configuré sur le serveur.'
                    : 'No server or network library roots configured yet.'}
                </p>
                <button
                  type="button"
                  onClick={onGoToOptions}
                  className="mt-3 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                >
                  {isFr ? 'Ajouter un chemin dans Options' : 'Add Root Path in Options'}
                </button>
              </div>
            ) : (
              <>
                {/* Select All / Deselect All Toolbar for Folders & Tracks */}
                <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedServerDirs(new Set(serverDirs.map((d) => d.path)));
                        setSelectedServerFiles(
                          new Set(
                            visibleServerFiles
                              .filter((f) => !(skipRule.enabled && checkServerFileSkip(f).matched))
                              .map((f) => f.filePath)
                          )
                        );
                      }}
                      className="px-2.5 py-1 rounded bg-[#0B0E14] border border-slate-800 text-slate-300 hover:text-white flex items-center gap-1"
                    >
                      <CheckSquare className="w-3 h-3 text-amber-400" />
                      <span>{isFr ? 'Sélectionner non traités' : 'Select Unprocessed'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedServerDirs(new Set());
                        setSelectedServerFiles(new Set());
                      }}
                      className="px-2.5 py-1 rounded bg-[#0B0E14] border border-slate-800 text-slate-400 hover:text-white flex items-center gap-1"
                    >
                      <Square className="w-3 h-3" />
                      <span>{isFr ? 'Tout désélectionner' : 'Deselect All'}</span>
                    </button>
                  </div>
                  <span className="font-mono text-slate-400">
                    {selectedServerDirs.size} {isFr ? 'dossier(s)' : 'dir(s)'} ·{' '}
                    {selectedServerFiles.size} {isFr ? 'track(s)' : 'track(s)'}
                  </span>
                </div>

                <div className="max-h-64 overflow-y-auto border border-slate-800/80 rounded-lg divide-y divide-slate-800/50 bg-[#0B0E14]">
                  {serverDirs.map((d) => {
                    const checked = selectedServerDirs.has(d.path);
                    return (
                      <div
                        key={d.path}
                        className={`px-3 py-2 flex items-center gap-2 transition-colors ${
                          checked ? 'bg-amber-500/10' : 'hover:bg-slate-800/50'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleSetItem(setSelectedServerDirs, d.path)}
                          className="text-slate-400 hover:text-amber-400 shrink-0"
                          aria-label="Select folder"
                        >
                          {checked ? (
                            <CheckSquare className="w-4 h-4 text-amber-400" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void browseServerPath(d.path)}
                          className="flex-1 min-w-0 text-left flex items-center gap-2"
                        >
                          <FolderOpen className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span className="text-xs font-medium text-slate-200 truncate">{d.name}</span>
                        </button>
                      </div>
                    );
                  })}
                  {pagedServerFiles.map((f) => {
                    const checked = selectedServerFiles.has(f.filePath);
                    const skipInfo = checkServerFileSkip(f);
                    return (
                      <div
                        key={f.filePath}
                        className={`px-3 py-2 flex items-center justify-between gap-2 ${
                          checked ? 'bg-amber-500/10' : 'hover:bg-slate-800/40'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleSetItem(setSelectedServerFiles, f.filePath)}
                          className="text-slate-400 hover:text-amber-400 shrink-0"
                          aria-label="Select track"
                        >
                          {checked ? (
                            <CheckSquare className="w-4 h-4 text-amber-400" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                        <div
                          onClick={() => toggleSetItem(setSelectedServerFiles, f.filePath)}
                          className="min-w-0 flex-1 cursor-pointer"
                        >
                          <div className="text-xs text-slate-200 truncate flex items-center gap-1.5">
                            <span className="truncate">{f.filename}</span>
                            {skipInfo.matched && (
                              <span
                                className="text-[10px] font-mono text-emerald-400 shrink-0"
                                title={skipInfo.reason}
                              >
                                ✓ {skipInfo.reason}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate">
                            {f.tags.artist || 'Unknown'} · {f.extension.replace('.', '').toUpperCase()}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => importServerFiles([f])}
                          className="p-1.5 rounded text-amber-400 hover:bg-slate-800 shrink-0"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
                {serverFileTotalPages > 1 && (
                  <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
                    <span>
                      {(safeServerFilePage - 1) * BROWSER_PAGE_SIZE + 1}–
                      {Math.min(safeServerFilePage * BROWSER_PAGE_SIZE, visibleServerFiles.length)} /{' '}
                      {visibleServerFiles.length}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={safeServerFilePage <= 1}
                        onClick={() => setServerFilePage((p) => Math.max(1, p - 1))}
                        className="px-2 py-0.5 rounded bg-[#0B0E14] border border-slate-800 disabled:opacity-40 hover:text-white"
                      >
                        ‹
                      </button>
                      <span className="px-1.5">
                        {safeServerFilePage}/{serverFileTotalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safeServerFilePage >= serverFileTotalPages}
                        onClick={() => setServerFilePage((p) => Math.min(serverFileTotalPages, p + 1))}
                        className="px-2 py-0.5 rounded bg-[#0B0E14] border border-slate-800 disabled:opacity-40 hover:text-white"
                      >
                        ›
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  {(selectedServerDirs.size > 0 || selectedServerFiles.size > 0) && (
                    <button
                      type="button"
                      onClick={() => void handleImportCheckedServer()}
                      className="flex-1 px-4 py-2 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 transition-colors"
                    >
                      {isFr
                        ? `Importer la sélection (${selectedServerDirs.size} dossier(s), ${selectedServerFiles.size} track(s))`
                        : `Import Selected (${selectedServerDirs.size} dir(s), ${selectedServerFiles.size} track(s))`}
                    </button>
                  )}
                  {visibleServerFiles.length > 0 && (
                    <button
                      type="button"
                      onClick={() => importServerFiles(visibleServerFiles)}
                      className="px-4 py-2 text-xs font-medium rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
                    >
                      {isFr
                        ? `Tout le dossier (${visibleServerFiles.length})`
                        : `Entire Folder (${visibleServerFiles.length})`}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </section>

      {/* Right Column: Staged Track List + Send to Processing */}
      <section className="lg:col-span-7 bg-[#121620] border border-slate-800/80 rounded-xl p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              {isFr ? 'Liste des Tracks Sélectionnés' : 'Staged Track Queue'}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
              {tracks.length} {isFr ? 'fichiers importés' : 'tracks loaded'} · {selectedIds.size}{' '}
              {isFr ? 'sélectionné(s)' : 'selected'}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {unlinkedNavTracks.length > 0 && onUpdateTrack && (
              <button
                type="button"
                onClick={() => void handleBatchLinkNavidromeFolder()}
                title={
                  isFr
                    ? 'Ouvrir une seule fenêtre pour autoriser le dossier racine et relier toutes les pistes Navidrome en 1 clic'
                    : 'Open one folder picker to link all unmapped Navidrome tracks in 1 click'
                }
                className="px-3 py-2 text-xs font-medium rounded-lg bg-sky-500/15 border border-sky-500/40 hover:bg-sky-500 hover:text-slate-950 text-sky-300 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>
                  {isFr
                    ? `Valider dossier (${unlinkedNavTracks.length})`
                    : `Link Folder (${unlinkedNavTracks.length})`}
                </span>
              </button>
            )}
            {tracks.length > 0 && (
              <button
                type="button"
                onClick={() => (onClearTracks ? onClearTracks() : onRemoveTracks(tracks.map((t) => t.id)))}
                className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-700 hover:border-rose-500/60 text-slate-300 hover:text-rose-300 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isFr ? 'Vider la liste' : 'Clear List'}</span>
              </button>
            )}
            {selectedIds.size > 0 && (
              <button
                type="button"
                onClick={() => onRemoveTracks(Array.from(selectedIds))}
                className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-700 hover:border-rose-500/60 text-slate-300 hover:text-rose-300 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isFr ? 'Retirer' : 'Remove'}</span>
              </button>
            )}
            <button
              type="button"
              disabled={selectedIds.size === 0 && tracks.length === 0}
              onClick={onSendToProcessing}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 transition-colors whitespace-nowrap shrink-0 flex items-center gap-2"
            >
              <span>
                {isFr ? 'Traitement des tracks' : 'Send to Track Processing'} (
                {selectedIds.size > 0 ? selectedIds.size : tracks.length})
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Search & Select All / Deselect All Toolbar */}
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchFilter}
              onChange={(e) => {
                setSearchFilter(e.target.value);
                setQueuePage(1);
              }}
              placeholder={
                isFr ? 'Filtrer par titre, artiste, fichier, dossier...' : 'Filter by title, artist, filename, folder...'
              }
              className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg bg-[#0B0E14] border border-slate-800 text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>
          <button
            type="button"
            disabled={filteredTracks.length === 0 || allFilteredSelected}
            onClick={() => onSelectAll(filteredTracks.map((t) => t.id))}
            className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-[#0B0E14] border border-slate-800 text-slate-300 hover:text-white disabled:opacity-40 whitespace-nowrap shrink-0 flex items-center gap-1.5"
          >
            <CheckSquare className="w-3.5 h-3.5 text-amber-400" />
            <span>{isFr ? 'Tout sélectionner' : 'Select All'}</span>
          </button>
          <button
            type="button"
            disabled={selectedIds.size === 0}
            onClick={() => onSelectAll([])}
            className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-[#0B0E14] border border-slate-800 text-slate-400 hover:text-white disabled:opacity-40 whitespace-nowrap shrink-0 flex items-center gap-1.5"
          >
            <Square className="w-3.5 h-3.5" />
            <span>{isFr ? 'Tout désélectionner' : 'Deselect All'}</span>
          </button>
        </div>

        {/* Track Table */}
        {tracks.length === 0 ? (
          <div className="py-14 px-6 text-center border border-slate-800/60 rounded-xl bg-[#0B0E14]/60">
            <Music2 className="w-8 h-8 text-slate-600 mx-auto mb-3" />
            <p className="text-sm font-medium text-slate-300">
              {isFr ? 'Aucun track dans la file d’import' : 'No tracks in your staging queue yet'}
            </p>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              {isFr
                ? 'Importez des dossiers locaux, connectez votre serveur Navidrome ou générez 3 fichiers WAV de référence à gauche.'
                : 'Load audio files from your SSD, browse a Navidrome playlist/folder, or generate 3 WAV reference tracks on the left.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-800/80 rounded-xl bg-[#0B0E14]">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400">
                  <th className="py-2.5 px-3 w-9"></th>
                  <th className="py-2.5 px-2 w-9"></th>
                  <th className="py-2.5 px-3">{isFr ? 'Fichier / Titre' : 'Track / Filename'}</th>
                  <th className="py-2.5 px-3">{isFr ? 'Artiste · Album' : 'Artist · Album'}</th>
                  <th className="py-2.5 px-3 text-right">BPM / Key</th>
                  <th className="py-2.5 px-3 text-right">{isFr ? 'Durée' : 'Time'}</th>
                  <th className="py-2.5 px-3 text-right">{isFr ? 'Source' : 'Origin'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-xs">
                {pagedFilteredTracks.map((t) => {
                  const checked = selectedIds.has(t.id);
                  const isPlaying = activeTrackId === t.id;
                  const skipInfo = t.source !== 'reference' ? matchesSkipRule(t, skipRule) : { matched: false, reason: '', status: null };
                  return (
                    <tr
                      key={t.id}
                      className={`h-11 transition-colors ${
                        isPlaying
                          ? 'bg-amber-500/10'
                          : checked
                          ? 'bg-slate-800/35 hover:bg-slate-800/55'
                          : 'hover:bg-slate-800/30'
                      }`}
                    >
                      <td className="px-3">
                        <button
                          type="button"
                          onClick={() => onToggleSelect(t.id)}
                          className="text-slate-400 hover:text-amber-400"
                        >
                          {checked ? (
                            <CheckSquare className="w-4 h-4 text-amber-400" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                      </td>
                      <td className="px-2">
                        <button
                          type="button"
                          onClick={() => onPlayTrack(t)}
                          className={`p-1.5 rounded-md transition-colors ${
                            isPlaying
                              ? 'bg-amber-500 text-slate-950'
                              : 'text-slate-400 hover:text-white hover:bg-slate-800'
                          }`}
                          title="Preview track"
                        >
                          <Play className="w-3.5 h-3.5" />
                        </button>
                      </td>
                      <td className="px-3 max-w-[230px]">
                        <div className="font-medium text-slate-100 truncate flex items-center gap-1.5">
                          <span className="truncate">{t.existingTags.title || t.originalFilename}</span>
                          {skipInfo.matched && (
                            <span
                              className="text-[10px] font-mono text-emerald-400 shrink-0"
                              title={skipInfo.reason}
                            >
                              ✓ {isFr ? 'Déjà traité' : 'Processed'}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 truncate">
                          {t.originalFilename}
                        </div>
                      </td>
                      <td className="px-3 max-w-[180px]">
                        <div className="text-slate-300 truncate">
                          {t.existingTags.artist || '—'}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {t.existingTags.album || t.directoryPath}
                        </div>
                      </td>
                      <td className="px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {t.analysis?.bpm || t.existingTags.bpm || skipInfo.status?.effectiveBpm || '—'} ·{' '}
                        <span className="text-sky-400">
                          {t.analysis?.camelot ||
                            t.existingTags.camelotKey ||
                            t.existingTags.initialKey ||
                            skipInfo.status?.effectiveCamelot ||
                            '—'}
                        </span>
                      </td>
                      <td className="px-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {t.formatLabel} · {formatDuration(t.duration || t.analysis?.duration || 0)}
                      </td>
                      <td className="px-3 text-right text-[11px] text-slate-400 whitespace-nowrap">
                        {t.source === 'navidrome' &&
                          (t.filePath
                            ? 'Navidrome + Disk'
                            : t.fileHandle
                            ? 'Navidrome + SSD (R/W)'
                            : 'Navidrome')}
                        {t.source === 'local-handle' && 'SSD (R/W)'}
                        {t.source === 'local-file' && 'Local File'}
                        {t.source === 'server-fs' && 'Server Disk'}
                        {t.source === 'reference' && 'WAV Ref'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {filteredTracks.length > 100 && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 font-mono">
            <span>
              {(safeQueuePage - 1) * queuePageSize + 1}–
              {Math.min(safeQueuePage * queuePageSize, filteredTracks.length)} / {filteredTracks.length}{' '}
              {isFr ? 'pistes affichées' : 'shown'}
            </span>
            <div className="flex items-center gap-2">
              <select
                value={queuePageSize}
                onChange={(e) => {
                  setQueuePageSize(Number(e.target.value) as 100 | 250 | 500);
                  setQueuePage(1);
                }}
                className="px-2 py-1 rounded bg-[#0B0E14] border border-slate-800 text-slate-200 text-xs"
              >
                <option value={100}>100 / page</option>
                <option value={250}>250 / page</option>
                <option value={500}>500 / page</option>
              </select>
              <button
                type="button"
                disabled={safeQueuePage <= 1}
                onClick={() => setQueuePage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded bg-[#0B0E14] border border-slate-800 disabled:opacity-40 hover:text-white"
              >
                ‹
              </button>
              <span>
                {safeQueuePage} / {queueTotalPages}
              </span>
              <button
                type="button"
                disabled={safeQueuePage >= queueTotalPages}
                onClick={() => setQueuePage((p) => Math.min(queueTotalPages, p + 1))}
                className="px-2.5 py-1 rounded bg-[#0B0E14] border border-slate-800 disabled:opacity-40 hover:text-white"
              >
                ›
              </button>
            </div>
          </div>
        )}
      </section>
      </div>
    </div>
  );
};
