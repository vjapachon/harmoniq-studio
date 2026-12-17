import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import * as mm from 'music-metadata';
import { File as TagLibFile, Id3v2Settings } from 'node-taglib-sharp';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const SUPPORTED_EXTENSIONS = new Set([
  '.mp3',
  '.flac',
  '.wav',
  '.aiff',
  '.aif',
  '.m4a',
  '.ogg',
  '.opus',
]);

// Server-side in-memory configuration state (secrets never leaked back to client)
interface ServerNavidromeState {
  url: string;
  username: string;
  password: string;
}

const navidromeState: ServerNavidromeState = {
  url: process.env.NAVIDROME_URL || '',
  username: process.env.NAVIDROME_USER || '',
  password: process.env.NAVIDROME_PASSWORD || '',
};

const envRoots = (process.env.MUSIC_LIBRARY_ROOTS || '')
  .split(',')
  .map((r) => r.trim())
  .filter(Boolean)
  .map((r) => path.resolve(r));

const configuredRoots = new Set<string>(envRoots);

function validateExternalHttpUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS protocols are permitted.');
  }
  const host = parsed.hostname.toLowerCase();
  // Block cloud metadata addresses
  if (
    host === '169.254.169.254' ||
    host === 'metadata.google.internal' ||
    host.startsWith('169.254.')
  ) {
    throw new Error('Blocked metadata network host.');
  }
  return parsed;
}

function isPathAllowed(targetPath: string): { allowed: boolean; resolved: string } {
  const resolved = path.resolve(targetPath);
  const normResolved = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  for (const root of configuredRoots) {
    const normRoot = process.platform === 'win32' ? root.toLowerCase() : root;
    const prefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
    if (normResolved === normRoot || normResolved.startsWith(prefix)) {
      return { allowed: true, resolved };
    }
  }
  return { allowed: false, resolved };
}

function buildSubsonicParams(cfg: ServerNavidromeState, extra: Record<string, string> = {}) {
  const salt = crypto.randomBytes(8).toString('hex');
  const token = crypto
    .createHash('md5')
    .update(cfg.password + salt)
    .digest('hex');

  const params = new URLSearchParams({
    u: cfg.username,
    t: token,
    s: salt,
    v: '1.16.1',
    c: 'HarmoniqStudio',
    f: 'json',
    ...extra,
  });
  return params;
}

async function callSubsonic(
  cfg: ServerNavidromeState,
  endpoint: string,
  extra: Record<string, string> = {}
) {
  const baseUrl = validateExternalHttpUrl(cfg.url);
  const cleanBase = baseUrl.toString().replace(/\/+$/, '');
  const params = buildSubsonicParams(cfg, extra);
  const target = `${cleanBase}/rest/${endpoint}?${params.toString()}`;

  const response = await fetch(target, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) {
    throw new Error(`Navidrome responded with HTTP ${response.status}`);
  }
  const json = (await response.json()) as {
    'subsonic-response'?: {
      status: string;
      version?: string;
      error?: { code: number; message: string };
      [key: string]: unknown;
    };
  };
  const sub = json['subsonic-response'];
  if (!sub) {
    throw new Error('Invalid Subsonic response format.');
  }
  if (sub.status === 'failed') {
    throw new Error(sub.error?.message || 'Navidrome authentication or API error.');
  }
  return sub;
}

function resolveNavidromeConfig(bodyCfg?: Partial<ServerNavidromeState>): ServerNavidromeState {
  const url = (bodyCfg?.url || navidromeState.url || '').trim();
  const username = (bodyCfg?.username || navidromeState.username || '').trim();
  const password = bodyCfg?.password !== undefined && bodyCfg.password !== ''
    ? bodyCfg.password
    : navidromeState.password;
  if (!url || !username || !password) {
    throw new Error('Navidrome server URL, username, and password are required.');
  }
  return { url, username, password };
}

function sanitizeFilenameSegment(val: string): string {
  return val
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
}

async function readAudioTagsFromPath(filePath: string) {
  let title = '';
  let artist = '';
  let album = '';
  let year = '';
  let trackNumber = '';
  let bpm = '';
  let initialKey = '';
  let genre = '';
  let comment = '';
  let duration = 0;
  let bitrate: number | undefined;
  let sampleRate: number | undefined;

  try {
    const metadata = await mm.parseFile(filePath, { duration: true, skipCovers: true });
    const common = metadata.common;
    title = common.title || '';
    artist = common.artist || common.artists?.join(', ') || '';
    album = common.album || '';
    year = common.year ? String(common.year) : '';
    trackNumber = common.trackNumber ? String(common.trackNumber) : '';
    bpm = common.bpm ? String(common.bpm) : '';
    initialKey = common.key || '';
    genre = common.genres?.join(', ') || '';
    comment = Array.isArray(common.comments)
      ? common.comments.map((c) => (typeof c === 'string' ? c : c.text || '')).filter(Boolean).join(' ')
      : '';
    duration = metadata.format.duration || 0;
    bitrate = metadata.format.bitrate ? Math.round(metadata.format.bitrate / 1000) : undefined;
    sampleRate = metadata.format.sampleRate;
  } catch {
    // Fallback to TagLib if music-metadata fails
  }

  // Also inspect TagLib for WAV/FLAC/ID3 initialKey/BPM if missing
  try {
    const tf = TagLibFile.createFromPath(filePath);
    try {
      if (!title && tf.tag.title) title = tf.tag.title;
      if (!artist && tf.tag.performers?.length) artist = tf.tag.performers.join(', ');
      if (!album && tf.tag.album) album = tf.tag.album;
      if (!year && tf.tag.year) year = String(tf.tag.year);
      if (!trackNumber && tf.tag.track) trackNumber = String(tf.tag.track);
      if (!bpm && tf.tag.beatsPerMinute) bpm = String(tf.tag.beatsPerMinute);
      if (!initialKey && tf.tag.initialKey) initialKey = tf.tag.initialKey;
      if (!genre && tf.tag.genres?.length) genre = tf.tag.genres.join(', ');
      if (!comment && tf.tag.comment) comment = tf.tag.comment;
      if (!duration && tf.properties?.durationMilliseconds) {
        duration = tf.properties.durationMilliseconds / 1000;
      }
    } finally {
      tf.dispose();
    }
  } catch {
    // Ignore TagLib read errors on exotic files
  }

  return {
    title,
    artist,
    album,
    year,
    trackNumber,
    bpm,
    initialKey,
    genre,
    comment,
    duration,
    bitrate,
    sampleRate,
  };
}

interface TagPatchPayload {
  title?: string;
  artist?: string;
  album?: string;
  year?: string;
  trackNumber?: string;
  bpm?: string;
  initialKey?: string;
  camelotKey?: string;
  genre?: string;
  mood?: string;
  comment?: string;
  replayGainDb?: number;
  mergePolicy?: 'fill-missing' | 'overwrite-all';
  writeCamelotToInitialKey?: boolean;
  rekordboxCompatibility?: 'cdj-3000' | 'cdj-2000nxs2' | 'standard';
}

function applyTagsToFile(filePath: string, patch: TagPatchPayload) {
  if (patch.rekordboxCompatibility === 'cdj-2000nxs2') {
    Id3v2Settings.defaultVersion = 3;
  } else {
    Id3v2Settings.defaultVersion = 4;
  }

  const tf = TagLibFile.createFromPath(filePath);
  const overwrite = patch.mergePolicy === 'overwrite-all';
  const changedFields: string[] = [];

  try {
    const tag = tf.tag;

    if (patch.title && (overwrite || !tag.title?.trim())) {
      tag.title = patch.title.trim();
      changedFields.push('title');
    }
    if (patch.artist && (overwrite || !tag.performers?.length || !tag.performers[0]?.trim())) {
      tag.performers = patch.artist.split(',').map((s) => s.trim()).filter(Boolean);
      changedFields.push('artist');
    }
    if (patch.album && (overwrite || !tag.album?.trim())) {
      tag.album = patch.album.trim();
      changedFields.push('album');
    }
    const parsedYear = Number(patch.year);
    if (Number.isFinite(parsedYear) && parsedYear > 1900 && (overwrite || !tag.year)) {
      tag.year = Math.round(parsedYear);
      changedFields.push('year');
    }
    const parsedTrack = Number(patch.trackNumber);
    if (Number.isFinite(parsedTrack) && parsedTrack > 0 && (overwrite || !tag.track)) {
      tag.track = Math.round(parsedTrack);
      changedFields.push('track');
    }
    const parsedBpm = Number(patch.bpm);
    if (Number.isFinite(parsedBpm) && parsedBpm > 0 && (overwrite || !tag.beatsPerMinute)) {
      tag.beatsPerMinute = Math.round(parsedBpm);
      changedFields.push('bpm');
    }
    const desiredKey = patch.writeCamelotToInitialKey
      ? patch.camelotKey || patch.initialKey
      : patch.initialKey || patch.camelotKey;
    if (desiredKey && (overwrite || !tag.initialKey?.trim())) {
      tag.initialKey = desiredKey.trim();
      changedFields.push('initialKey');
    }
    if (patch.genre && (overwrite || !tag.genres?.length || !tag.genres[0]?.trim())) {
      tag.genres = patch.genre.split(',').map((s) => s.trim()).filter(Boolean);
      changedFields.push('genre');
    }
    if (patch.comment && (overwrite || !tag.comment?.trim())) {
      tag.comment = patch.comment.trim();
      changedFields.push('comment');
    }
    if (
      typeof patch.replayGainDb === 'number' &&
      Number.isFinite(patch.replayGainDb) &&
      (overwrite || Number.isNaN(tag.replayGainTrackGain))
    ) {
      tag.replayGainTrackGain = Number(patch.replayGainDb.toFixed(2));
      changedFields.push('replayGain');
    }

    if (changedFields.length > 0) {
      tf.save();
    }
  } finally {
    tf.dispose();
  }

  return changedFields;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '50mb' }));

  // Health & initial server status (never exposes secrets)
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      navidromeConfigured: Boolean(navidromeState.url && navidromeState.username && navidromeState.password),
      navidromeUrl: navidromeState.url || '',
      navidromeUser: navidromeState.username || '',
      serverRoots: Array.from(configuredRoots),
    });
  });

  // --- Navidrome Subsonic Proxy Routes ---
  app.post('/api/navidrome/config', async (req, res) => {
    try {
      const { url, username, password } = req.body as Partial<ServerNavidromeState>;
      const cfg = resolveNavidromeConfig({ url, username, password });
      const sub = await callSubsonic(cfg, 'ping.view');
      navidromeState.url = cfg.url;
      navidromeState.username = cfg.username;
      navidromeState.password = cfg.password;
      res.json({
        connected: true,
        serverVersion: sub.version || '1.16.1',
        url: cfg.url,
        username: cfg.username,
      });
    } catch (err) {
      res.status(400).json({
        connected: false,
        error: err instanceof Error ? err.message : 'Failed to connect to Navidrome.',
      });
    }
  });

  app.post('/api/navidrome/playlists', async (req, res) => {
    try {
      const cfg = resolveNavidromeConfig(req.body?.config);
      const sub = await callSubsonic(cfg, 'getPlaylists.view');
      const playlistsObj = (sub.playlists as { playlist?: unknown[] }) || {};
      res.json({ playlists: playlistsObj.playlist || [] });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to fetch playlists.' });
    }
  });

  app.post('/api/navidrome/playlist/:id', async (req, res) => {
    try {
      const cfg = resolveNavidromeConfig(req.body?.config);
      const sub = await callSubsonic(cfg, 'getPlaylist.view', { id: req.params.id });
      const playlist = (sub.playlist as { entry?: unknown[]; name?: string }) || {};
      res.json({ playlist, songs: playlist.entry || [] });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to fetch playlist.' });
    }
  });

  app.post('/api/navidrome/folders', async (req, res) => {
    try {
      const cfg = resolveNavidromeConfig(req.body?.config);
      const foldersSub = await callSubsonic(cfg, 'getMusicFolders.view');
      const musicFolders = ((foldersSub.musicFolders as { musicFolder?: unknown[] })?.musicFolder) || [];
      const musicFolderId = req.body?.musicFolderId ? String(req.body.musicFolderId) : undefined;
      const indexesSub = await callSubsonic(
        cfg,
        'getIndexes.view',
        musicFolderId ? { musicFolderId } : {}
      );
      const indexes = ((indexesSub.indexes as { index?: unknown[] })?.index) || [];
      res.json({ musicFolders, indexes });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to fetch folders.' });
    }
  });

  app.post('/api/navidrome/directory', async (req, res) => {
    try {
      const cfg = resolveNavidromeConfig(req.body?.config);
      const id = String(req.body?.id || '');
      if (!id) throw new Error('Directory id is required.');
      const sub = await callSubsonic(cfg, 'getMusicDirectory.view', { id });
      const directory = (sub.directory as { child?: unknown[]; name?: string; id?: string }) || {};
      res.json({ directory, children: directory.child || [] });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to fetch directory.' });
    }
  });

  app.post('/api/navidrome/albums', async (req, res) => {
    try {
      const cfg = resolveNavidromeConfig(req.body?.config);
      const type = String(req.body?.type || 'alphabeticalByName');
      const size = String(req.body?.size || '500');
      const offset = String(req.body?.offset || '0');
      const sub = await callSubsonic(cfg, 'getAlbumList2.view', { type, size, offset });
      const albums = ((sub.albumList2 as { album?: unknown[] })?.album) || [];
      res.json({ albums });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to fetch albums.' });
    }
  });

  app.post('/api/navidrome/album/:id', async (req, res) => {
    try {
      const cfg = resolveNavidromeConfig(req.body?.config);
      const sub = await callSubsonic(cfg, 'getAlbum.view', { id: req.params.id });
      const album = (sub.album as { song?: unknown[] }) || {};
      res.json({ album, songs: album.song || [] });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to fetch album.' });
    }
  });

  app.post('/api/navidrome/search', async (req, res) => {
    try {
      const cfg = resolveNavidromeConfig(req.body?.config);
      const query = String(req.body?.query || '');
      const sub = await callSubsonic(cfg, 'search3.view', {
        query,
        songCount: String(req.body?.songCount || 1500),
        albumCount: '200',
        artistCount: '100',
      });
      const result = (sub.searchResult3 as { song?: unknown[]; album?: unknown[]; artist?: unknown[] }) || {};
      res.json({
        songs: result.song || [],
        albums: result.album || [],
        artists: result.artist || [],
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Search failed.' });
    }
  });

  app.post('/api/navidrome/scan', async (req, res) => {
    try {
      const cfg = resolveNavidromeConfig(req.body?.config);
      const sub = await callSubsonic(cfg, 'startScan.view');
      res.json({ ok: true, scanStatus: sub.scanStatus || null });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to trigger scan.' });
    }
  });

  // Stream audio bytes from Navidrome (solves CORS for WebAudio decodeAudioData)
  app.get('/api/navidrome/stream/:id', async (req, res) => {
    try {
      const cfg = resolveNavidromeConfig();
      const baseUrl = validateExternalHttpUrl(cfg.url).toString().replace(/\/+$/, '');
      const params = buildSubsonicParams(cfg, { id: req.params.id, format: 'raw' });
      const target = `${baseUrl}/rest/stream.view?${params.toString()}`;

      const upstreamHeaders: Record<string, string> = {};
      if (req.headers.range) {
        upstreamHeaders.Range = req.headers.range;
      }

      const upstream = await fetch(target, { headers: upstreamHeaders });
      if (!upstream.ok && upstream.status !== 206) {
        res.status(upstream.status).send('Upstream stream error');
        return;
      }

      res.status(upstream.status);
      const passHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges'];
      for (const h of passHeaders) {
        const v = upstream.headers.get(h);
        if (v) res.setHeader(h, v);
      }

      if (!upstream.body) {
        res.end();
        return;
      }
      const reader = upstream.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
      res.end();
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Stream proxy error.' });
    }
  });

  app.get('/api/navidrome/cover/:id', async (req, res) => {
    try {
      const cfg = resolveNavidromeConfig();
      const baseUrl = validateExternalHttpUrl(cfg.url).toString().replace(/\/+$/, '');
      const params = buildSubsonicParams(cfg, { id: req.params.id, size: '300' });
      const target = `${baseUrl}/rest/getCoverArt.view?${params.toString()}`;
      const upstream = await fetch(target);
      if (!upstream.ok) {
        res.status(404).end();
        return;
      }
      const ct = upstream.headers.get('content-type') || 'image/jpeg';
      res.setHeader('Content-Type', ct);
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.send(buf);
    } catch {
      res.status(404).end();
    }
  });

  // --- Server Mounted / Local Filesystem Roots & Tagging Routes ---
  app.post('/api/fs/roots', (req, res) => {
    const action = req.body?.action;
    const rawPath = String(req.body?.rootPath || '').trim();
    if (action === 'add' && rawPath) {
      const resolved = path.resolve(rawPath);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        res.status(400).json({ error: 'Directory does not exist on server host.' });
        return;
      }
      configuredRoots.add(resolved);
      cachedFileIndex = null;
    } else if (action === 'remove' && rawPath) {
      configuredRoots.delete(path.resolve(rawPath));
      cachedFileIndex = null;
    }
    res.json({ roots: Array.from(configuredRoots) });
  });

  app.post('/api/fs/browse', async (req, res) => {
    try {
      const dirPath = String(req.body?.dirPath || '').trim();
      if (!dirPath) {
        res.json({
          roots: Array.from(configuredRoots),
          directories: Array.from(configuredRoots).map((r) => ({
            name: path.basename(r) || r,
            path: r,
          })),
          files: [],
        });
        return;
      }

      const check = isPathAllowed(dirPath);
      if (!check.allowed) {
        res.status(403).json({ error: 'Path is outside configured library roots.' });
        return;
      }

      const entries = await fs.promises.readdir(check.resolved, { withFileTypes: true });
      const directories: Array<{ name: string; path: string }> = [];
      const files: Array<{
        filePath: string;
        filename: string;
        extension: string;
        directoryPath: string;
        tags: Awaited<ReturnType<typeof readAudioTagsFromPath>>;
      }> = [];

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(check.resolved, entry.name);
        if (entry.isDirectory()) {
          directories.push({ name: entry.name, path: full });
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (SUPPORTED_EXTENSIONS.has(ext)) {
            const tags = await readAudioTagsFromPath(full);
            files.push({
              filePath: full,
              filename: entry.name,
              extension: ext,
              directoryPath: check.resolved,
              tags,
            });
          }
        }
      }

      directories.sort((a, b) => a.name.localeCompare(b.name));
      files.sort((a, b) => a.filename.localeCompare(b.filename));
      res.json({ currentPath: check.resolved, directories, files });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to browse directory.' });
    }
  });

  // Recursively collect audio files from one or more checked server folders
  app.post('/api/fs/collect', async (req, res) => {
    try {
      const { dirPaths = [], filePaths = [] } = req.body as {
        dirPaths?: string[];
        filePaths?: string[];
      };

      const seen = new Set<string>();
      const candidatePaths: string[] = [];
      const MAX_FILES = 10000;

      const queueAudioPath = (fullPath: string) => {
        if (candidatePaths.length >= MAX_FILES) return;
        const normKey = process.platform === 'win32' ? fullPath.toLowerCase() : fullPath;
        if (seen.has(normKey)) return;
        const ext = path.extname(fullPath).toLowerCase();
        if (!SUPPORTED_EXTENSIONS.has(ext)) return;
        seen.add(normKey);
        candidatePaths.push(fullPath);
      };

      for (const fp of filePaths) {
        const check = isPathAllowed(fp);
        if (check.allowed && fs.existsSync(check.resolved)) {
          queueAudioPath(check.resolved);
        }
      }

      const walkDir = async (dir: string) => {
        if (candidatePaths.length >= MAX_FILES) return;
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue;
          if (candidatePaths.length >= MAX_FILES) break;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            await walkDir(full);
          } else if (entry.isFile()) {
            queueAudioPath(full);
          }
        }
      };

      for (const dp of dirPaths) {
        const check = isPathAllowed(dp);
        if (!check.allowed) {
          res.status(403).json({ error: `Path is outside configured library roots: ${dp}` });
          return;
        }
        if (fs.existsSync(check.resolved)) {
          await walkDir(check.resolved);
        }
      }

      // Read metadata concurrently (16 in parallel) so 1,000+ track folders finish rapidly
      const collected: Array<{
        filePath: string;
        filename: string;
        extension: string;
        directoryPath: string;
        tags: Awaited<ReturnType<typeof readAudioTagsFromPath>>;
      }> = new Array(candidatePaths.length);

      let cursor = 0;
      const workerCount = Math.min(16, Math.max(1, candidatePaths.length));
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (true) {
            const idx = cursor++;
            if (idx >= candidatePaths.length) break;
            const fullPath = candidatePaths[idx];
            const tags = await readAudioTagsFromPath(fullPath);
            collected[idx] = {
              filePath: fullPath,
              filename: path.basename(fullPath),
              extension: path.extname(fullPath).toLowerCase(),
              directoryPath: path.dirname(fullPath),
              tags,
            };
          }
        })
      );

      res.json({ files: collected });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to collect folder tracks.' });
    }
  });

  interface LibraryDiskIndex {
    fileIndex: Map<string, string[]>;
    dirIndex: Map<string, string[]>;
    dirFiles: Map<string, string[]>;
    strippedTitleIndex: Map<string, string[]>;
  }

  // Cached filename & folder index for fast Navidrome -> local root lookup
  let cachedIndexKey = '';
  let cachedIndexAt = 0;
  let cachedFileIndex: LibraryDiskIndex | null = null;
  let cachedIndexedCount = 0;

  // Resolve Navidrome relative/remote paths to verified existing files under configuredRoots
  async function resolveNavidromePathsBatch(
    items: Array<{ id: string; navPath: string; title?: string; artist?: string; album?: string }>,
    rootHint?: string
  ): Promise<{
    resolved: Array<{ id: string; filePath: string | null; foundOnDisk: boolean }>;
    checkedRoots: string[];
    rootsReport: string[];
    indexedCount: number;
  }> {
    const candidateRoots: string[] = [];
    const seenRoot = new Set<string>();
    const rootsReport: string[] = [];
    const addRoot = (r?: string) => {
      if (!r || !r.trim()) return;
      const resolved = path.resolve(r.trim());
      const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (seenRoot.has(key)) return;
      const allowed = isPathAllowed(resolved).allowed;
      const exists = fs.existsSync(resolved);
      rootsReport.push(`${resolved} [${!allowed ? 'NON AUTORISÉ' : exists ? 'OK' : 'INTROUVABLE'}]`);
      if (allowed && exists) {
        seenRoot.add(key);
        candidateRoots.push(resolved);
      }
    };
    addRoot(rootHint);
    for (const r of configuredRoots) addRoot(r);

    const normAlpha = (s: string) =>
      s
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, '');

    const stripTrackNum = (s: string) =>
      s.replace(/^\s*(?:(?:\d{1,3}|\[\d{1,3}\])[\s._-]+)+/, '').trim();

    const stripDjMetadata = (s: string) => {
      let t = (s || '').trim();
      const cam = '(?:1[0-2]|[1-9])[ABab]';
      const bpm = '(?:[4-9]\\d|1\\d{2}|2[0-3]\\d)(?:[.,]\\d{1,2})?';
      const eng = '(?:E(?:10|[1-9])|Energy\\s*(?:10|[1-9])(?:\\s*\\/\\s*10)?)';
      for (let i = 0; i < 4; i++) {
        const prev = t;
        t = stripTrackNum(t);
        t = t
          .replace(new RegExp(`^[\\[\\(]\\s*${cam}[^\\]\\)]*[\\]\\)]\\s*[-–_|]*\\s*`, 'i'), '')
          .replace(new RegExp(`^${cam}\\s*[-–_|\\s]+\\s*${bpm}(?:\\s*bpm)?(?:\\s*[-–_|\\s]+${eng})?(?:\\s*[-–_|]+\\s*|\\s+)`, 'i'), '')
          .replace(new RegExp(`^${bpm}(?:\\s*bpm)?\\s*[-–_|\\s]+\\s*${cam}(?:\\s*[-–_|\\s]+${eng})?(?:\\s*[-–_|]+\\s*|\\s+)`, 'i'), '')
          .replace(new RegExp(`^${cam}\\s*[-–_|]+\\s*`, 'i'), '')
          .replace(new RegExp(`^${bpm}\\s*bpm\\s*[-–_|]+\\s*`, 'i'), '')
          .replace(new RegExp(`^${eng}\\s*[-–_|]+\\s*`, 'i'), '')
          .replace(new RegExp(`\\s*[-–_|]*\\s*[\\[\\(][^\\]\\)]*${cam}[^\\]\\)]*[\\]\\)]\\s*$`, 'i'), '')
          .replace(new RegExp(`\\s*[-–_|]+\\s*${cam}\\s*[-–_|\\s]+${bpm}(?:\\s*bpm)?(?:\\s*[-–_|\\s]+${eng})?\\s*$`, 'i'), '')
          .trim();
        t = stripTrackNum(t);
        if (t === prev) break;
      }
      return t;
    };

    const pushToMap = (map: Map<string, string[]>, key: string, value: string) => {
      if (!key) return;
      const list = map.get(key);
      if (list) list.push(value);
      else map.set(key, [value]);
    };

    const IGNORED_SYSTEM_ENTRIES = new Set([
      '.git',
      '.DS_Store',
      '@eaDir',
      '#recycle',
      '.Trash-1000',
      '$RECYCLE.BIN',
      'System Volume Information',
    ]);

    const ensureIndex = async (): Promise<LibraryDiskIndex> => {
      const cacheKey = candidateRoots.join('|');
      if (cachedFileIndex && cachedIndexKey === cacheKey && Date.now() - cachedIndexAt < 300000) {
        return cachedFileIndex;
      }
      const fileIndex = new Map<string, string[]>();
      const dirIndex = new Map<string, string[]>();
      const dirFiles = new Map<string, string[]>();
      const strippedTitleIndex = new Map<string, string[]>();
      const visitedRealDirs = new Set<string>();
      const MAX_INDEX = 200000;
      let count = 0;

      const walk = async (dir: string) => {
        if (count >= MAX_INDEX) return;
        let realKey = process.platform === 'win32' ? dir.toLowerCase() : dir;
        try {
          const real = await fs.promises.realpath(dir);
          realKey = process.platform === 'win32' ? real.toLowerCase() : real;
        } catch {
          // Fall back to dir path if realpath fails on Windows junction/UNC/long paths
        }
        if (visitedRealDirs.has(realKey)) return;
        visitedRealDirs.add(realKey);

        let entries: fs.Dirent[];
        try {
          entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }

        const folderName = path.basename(dir).normalize('NFC');
        const folderLower = folderName.toLowerCase();
        const folderAlpha = normAlpha(folderName);
        pushToMap(dirIndex, `d:${folderLower}`, dir);
        if (folderAlpha) pushToMap(dirIndex, `da:${folderAlpha}`, dir);

        const filesInDir: string[] = [];

        for (const entry of entries) {
          if (count >= MAX_INDEX) break;
          if (IGNORED_SYSTEM_ENTRIES.has(entry.name) || entry.name.startsWith('._')) continue;
          const full = path.join(dir, entry.name);

          let isDir = entry.isDirectory();
          let isFile = entry.isFile();
          if (entry.isSymbolicLink()) {
            try {
              const st = await fs.promises.stat(full);
              isDir = st.isDirectory();
              isFile = st.isFile();
            } catch {
              continue;
            }
          }

          if (isDir) {
            await walk(full);
          } else if (isFile) {
            const ext = path.extname(entry.name).toLowerCase();
            if (SUPPORTED_EXTENSIONS.has(ext)) {
              const baseNoExt = path.basename(entry.name, path.extname(entry.name));
              const key = entry.name.normalize('NFC').toLowerCase();
              pushToMap(fileIndex, key, full);

              const baseAlpha = normAlpha(baseNoExt);
              if (baseAlpha) {
                pushToMap(fileIndex, `~${baseAlpha}${ext}`, full);
                pushToMap(fileIndex, `any:${baseAlpha}`, full);
              }

              const strippedClean = stripDjMetadata(baseNoExt);
              const strippedAlpha = normAlpha(strippedClean);
              if (strippedAlpha && strippedAlpha.length >= 3) {
                pushToMap(strippedTitleIndex, strippedAlpha, full);
              }
              const dashPos = strippedClean.indexOf(' - ');
              if (dashPos > 0 && dashPos < strippedClean.length - 3) {
                const rhsAlpha = normAlpha(strippedClean.slice(dashPos + 3));
                if (rhsAlpha && rhsAlpha.length >= 4) {
                  pushToMap(strippedTitleIndex, rhsAlpha, full);
                }
              }

              filesInDir.push(full);
              count++;
            }
          }
        }

        if (filesInDir.length > 0) {
          dirFiles.set(dir, filesInDir);
        }
      };

      for (const r of candidateRoots) {
        await walk(r);
      }

      const built: LibraryDiskIndex = {
        fileIndex,
        dirIndex,
        dirFiles,
        strippedTitleIndex,
      };
      cachedFileIndex = built;
      cachedIndexKey = cacheKey;
      cachedIndexAt = Date.now();
      cachedIndexedCount = count;
      return built;
    };

    const scoreCandidateByAncestors = (
      filePath: string,
      navDirParts: string[],
      albumAlpha: string,
      artistAlpha: string
    ): number => {
      const dir = path.dirname(filePath);
      const diskParts = dir.split(/[\\/]+/).filter(Boolean);
      const diskLower = diskParts.map((p) => p.normalize('NFC').toLowerCase());
      const diskAlpha = diskParts.map((p) => normAlpha(p));
      const parentNav = navDirParts.length > 0 ? navDirParts[navDirParts.length - 1] : '';
      const grandNav = navDirParts.length > 1 ? navDirParts[navDirParts.length - 2] : '';

      let score = 0;
      const diskParentLower = diskLower[diskLower.length - 1] || '';
      const diskParentAlpha = diskAlpha[diskAlpha.length - 1] || '';
      const diskGrandAlpha = diskAlpha.length > 1 ? diskAlpha[diskAlpha.length - 2] : '';

      if (parentNav) {
        const pLower = parentNav.normalize('NFC').toLowerCase();
        const pAlpha = normAlpha(parentNav);
        if (diskParentLower === pLower) score += 120;
        else if (pAlpha && diskParentAlpha === pAlpha) score += 80;
        else if (pAlpha && diskAlpha.includes(pAlpha)) score += 30;
      }

      if (grandNav) {
        const gLower = grandNav.normalize('NFC').toLowerCase();
        const gAlpha = normAlpha(grandNav);
        if (diskLower.length > 1 && diskLower[diskLower.length - 2] === gLower) score += 50;
        else if (gAlpha && diskGrandAlpha === gAlpha) score += 35;
        else if (gAlpha && diskAlpha.includes(gAlpha)) score += 15;
      }

      if (albumAlpha && diskParentAlpha === albumAlpha) score += 45;
      else if (albumAlpha && diskAlpha.includes(albumAlpha)) score += 20;

      if (artistAlpha && diskAlpha.includes(artistAlpha)) score += 25;

      // Also check matching earlier path segments
      for (const seg of navDirParts.slice(0, -2)) {
        const sAlpha = normAlpha(seg);
        if (sAlpha && diskAlpha.includes(sAlpha)) score += 10;
      }

      // Prefer original library folders over Rekordbox / USB export duplicates unless Navidrome itself points there
      const navJoinedLower = navDirParts.join('/').toLowerCase();
      const diskJoinedLower = dir.toLowerCase();
      if (
        /(?:^|[\\/])(rekordbox|pioneer|contents|playlist|playlists|export|exports|backup)(?:[\\/]|$)/i.test(
          diskJoinedLower
        ) &&
        !/(rekordbox|pioneer|contents|playlist|export|backup)/i.test(navJoinedLower)
      ) {
        score -= 20;
      }

      return score;
    };

    const quickMetaCache = new Map<
      string,
      { tAlpha: string; aAlpha: string; albAlpha: string } | null
    >();

    const readQuickMetaCached = async (cand: string) => {
      if (quickMetaCache.has(cand)) return quickMetaCache.get(cand) || null;
      try {
        const meta = await mm.parseFile(cand, { duration: false, skipCovers: true });
        const val = {
          tAlpha: normAlpha(meta.common.title || ''),
          aAlpha: normAlpha(meta.common.artist || meta.common.artists?.join(' ') || ''),
          albAlpha: normAlpha(meta.common.album || ''),
        };
        quickMetaCache.set(cand, val);
        return val;
      } catch {
        quickMetaCache.set(cand, null);
        return null;
      }
    };

    const matchByAudioMetadata = async (
      candidates: string[],
      titleAlpha: string,
      artistAlpha: string,
      albumAlpha: string
    ): Promise<string | null> => {
      if (!titleAlpha && !artistAlpha) return null;
      let bestMatch: string | null = null;
      let bestScore = 0;

      const slice = candidates.slice(0, 25);
      const metas = await Promise.all(slice.map((cand) => readQuickMetaCached(cand)));

      for (let i = 0; i < slice.length; i++) {
        const parsed = metas[i];
        if (!parsed) continue;
        const { tAlpha, aAlpha, albAlpha } = parsed;

        let score = 0;
        if (titleAlpha && tAlpha) {
          if (tAlpha === titleAlpha) score += 100;
          else if (tAlpha.includes(titleAlpha) || titleAlpha.includes(tAlpha)) score += 45;
        }
        if (artistAlpha && aAlpha) {
          if (aAlpha === artistAlpha || aAlpha.includes(artistAlpha) || artistAlpha.includes(aAlpha)) {
            score += 60;
          }
        }
        if (albumAlpha && albAlpha && (albAlpha === albumAlpha || albAlpha.includes(albumAlpha))) {
          score += 30;
        }

        if (score > bestScore && score >= 90) {
          bestScore = score;
          bestMatch = slice[i];
        }
      }
      return bestMatch;
    };

    const results: Array<{ id: string; filePath: string | null; foundOnDisk: boolean }> = [];

    for (const item of items) {
      const raw = (item.navPath || '').trim().normalize('NFC');
      const cleanedTitle = stripDjMetadata(item.title || '');
      const titleAlpha = normAlpha(cleanedTitle || item.title || '');
      const artistAlpha = normAlpha(item.artist || '');
      const albumAlpha = normAlpha(item.album || '');
      let found: string | null = null;

      if (raw) {
        const directCheck = isPathAllowed(raw);
        if (directCheck.allowed && fs.existsSync(directCheck.resolved)) {
          found = directCheck.resolved;
        }

        const parts = raw.replace(/^[\\/]+/, '').split(/[\\/]+/).filter(Boolean);
        if (!found && parts.length > 0) {
          for (const root of candidateRoots) {
            for (let skip = 0; skip < Math.min(5, parts.length); skip++) {
              const candidate = path.join(root, ...parts.slice(skip));
              const check = isPathAllowed(candidate);
              if (check.allowed && fs.existsSync(check.resolved)) {
                found = check.resolved;
                break;
              }
            }
            if (found) break;
          }
        }

        if (!found && parts.length > 0 && candidateRoots.length > 0) {
          const baseName = parts[parts.length - 1].normalize('NFC');
          const baseLower = baseName.toLowerCase();
          const ext = path.extname(baseLower);
          const baseNoExt = path.basename(baseLower, ext);
          const baseAlpha = normAlpha(baseNoExt);
          const alphaKey = `~${baseAlpha}${ext}`;
          const anyExtKey = `any:${baseAlpha}`;
          const navDirParts = parts.slice(0, -1);
          const parentLower = navDirParts.length > 0 ? navDirParts[navDirParts.length - 1].toLowerCase() : '';
          const parentAlpha = parentLower ? normAlpha(parentLower) : '';

          const idx = await ensureIndex();
          const exactMatches = idx.fileIndex.get(baseLower) || [];
          const alphaMatches = exactMatches.length > 0 ? exactMatches : idx.fileIndex.get(alphaKey) || [];
          const matches = alphaMatches.length > 0 ? alphaMatches : idx.fileIndex.get(anyExtKey) || [];

          if (matches.length === 1) {
            found = matches[0];
          } else if (matches.length > 1) {
            const ranked = matches
              .map((m) => ({
                path: m,
                score: scoreCandidateByAncestors(m, navDirParts, albumAlpha, artistAlpha),
              }))
              .sort((a, b) => b.score - a.score);

            const topScore = ranked[0].score;
            const tiedTop = ranked.length > 1 && ranked[1].score === topScore;

            if (topScore > 0 && !tiedTop) {
              found = ranked[0].path;
            } else {
              // Tie-break or ambiguous folder: inspect embedded audio tags in ranked order
              const tagWinner = await matchByAudioMetadata(
                ranked.map((r) => r.path),
                titleAlpha,
                artistAlpha,
                albumAlpha
              );
              if (tagWinner) {
                found = tagWinner;
              } else if (topScore > 0 || exactMatches.length > 1) {
                // Untagged duplicate (e.g. WAV) or tied exact filename: keep highest-ranked library copy
                found = ranked[0].path;
              }
            }
          }

          // Fallback 4: Folder-scoped search (handles already-renamed files or changed track-number prefixes inside the album folder)
          if (!found) {
            const candidateDirs = new Set<string>();
            if (parentLower) {
              for (const d of idx.dirIndex.get(`d:${parentLower}`) || []) candidateDirs.add(d);
            }
            if (parentAlpha) {
              for (const d of idx.dirIndex.get(`da:${parentAlpha}`) || []) candidateDirs.add(d);
            }
            if (albumAlpha) {
              for (const d of idx.dirIndex.get(`da:${albumAlpha}`) || []) candidateDirs.add(d);
            }

            const strippedNavAlpha = normAlpha(stripDjMetadata(baseNoExt));
            const sortedDirs = Array.from(candidateDirs).sort((a, b) => {
              const sa = scoreCandidateByAncestors(path.join(a, baseName), navDirParts, albumAlpha, artistAlpha);
              const sb = scoreCandidateByAncestors(path.join(b, baseName), navDirParts, albumAlpha, artistAlpha);
              return sb - sa;
            });

            for (const d of sortedDirs) {
              const filesInDir = idx.dirFiles.get(d) || [];
              if (filesInDir.length === 0) continue;

              const nameMatches = filesInDir.filter((f) => {
                const fb = path.basename(f, path.extname(f));
                const fbAlpha = normAlpha(fb);
                const fbStripped = normAlpha(stripDjMetadata(fb));
                if (strippedNavAlpha && fbStripped === strippedNavAlpha) return true;
                if (titleAlpha && fbStripped === titleAlpha) return true;
                if (titleAlpha && titleAlpha.length >= 4 && fbAlpha.includes(titleAlpha)) return true;
                return false;
              });

              if (nameMatches.length === 1) {
                found = nameMatches[0];
                break;
              } else if (nameMatches.length > 1) {
                const tagWinner = await matchByAudioMetadata(nameMatches, titleAlpha, artistAlpha, albumAlpha);
                if (tagWinner) {
                  found = tagWinner;
                  break;
                }
              }

              // If filename was completely renamed inside the matching folder, verify tags directly
              if (filesInDir.length <= 40 && (titleAlpha || artistAlpha)) {
                const tagWinner = await matchByAudioMetadata(filesInDir, titleAlpha, artistAlpha, albumAlpha);
                if (tagWinner) {
                  found = tagWinner;
                  break;
                }
              }
            }
          }

          // Fallback 5: Library-wide stripped title lookup verified by ancestor folder or embedded tags
          if (!found) {
            const strippedFileLookup = normAlpha(stripDjMetadata(baseNoExt));
            const artistTitleLookup =
              artistAlpha && titleAlpha ? `${artistAlpha}${titleAlpha}` : '';
            const lookupKeys = Array.from(
              new Set(
                [strippedFileLookup, artistTitleLookup, titleAlpha].filter(
                  (k) => k && k.length >= 5
                )
              )
            );
            const hasRealParent =
              parentLower &&
              !parentLower.includes('unknown artist') &&
              !parentLower.includes('unknown album');

            for (const lookupKey of lookupKeys) {
              const titleMatches = idx.strippedTitleIndex.get(lookupKey) || [];
              if (titleMatches.length === 0) continue;
              const ranked = titleMatches
                .map((m) => ({
                  path: m,
                  score: scoreCandidateByAncestors(m, navDirParts, albumAlpha, artistAlpha),
                }))
                .sort((a, b) => b.score - a.score);

              if (
                ranked.length === 1 &&
                (!hasRealParent ||
                  !artistAlpha ||
                  ranked[0].score > 0 ||
                  lookupKey === strippedFileLookup)
              ) {
                found = ranked[0].path;
                break;
              }
              const tagWinner = await matchByAudioMetadata(
                ranked.map((r) => r.path),
                titleAlpha || lookupKey,
                artistAlpha,
                albumAlpha
              );
              if (tagWinner) {
                found = tagWinner;
                break;
              }
              // Untagged WAV / duplicate fallback: pick highest-ranked library copy when full stripped filename or artist+title matches
              if (lookupKey === strippedFileLookup || lookupKey === artistTitleLookup || ranked[0].score > 0) {
                found = ranked[0].path;
                break;
              }
            }
          }
        }
      } else if (titleAlpha && titleAlpha.length >= 4 && candidateRoots.length > 0) {
        // Navidrome path missing entirely: match by title + artist/album via index + embedded tags
        const idx = await ensureIndex();
        const artistTitleLookup = artistAlpha ? `${artistAlpha}${titleAlpha}` : '';
        const titleMatches =
          (artistTitleLookup ? idx.strippedTitleIndex.get(artistTitleLookup) : undefined) ||
          idx.strippedTitleIndex.get(titleAlpha) ||
          [];
        if (titleMatches.length === 1) {
          found = titleMatches[0];
        } else if (titleMatches.length > 1) {
          found =
            (await matchByAudioMetadata(titleMatches, titleAlpha, artistAlpha, albumAlpha)) ||
            titleMatches[0];
        }
      }

      results.push({
        id: item.id,
        filePath: found,
        foundOnDisk: Boolean(found),
      });
    }

    return {
      resolved: results,
      checkedRoots: candidateRoots,
      rootsReport,
      indexedCount: cachedIndexedCount,
    };
  }

  app.post('/api/fs/resolve-paths', async (req, res) => {
    try {
      const { items = [], rootHint } = req.body as {
        items?: Array<{ id: string; navPath: string; title?: string; artist?: string; album?: string }>;
        rootHint?: string;
      };
      const out = await resolveNavidromePathsBatch(items, rootHint);
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to resolve paths.' });
    }
  });

  app.get('/api/fs/stream', async (req, res) => {
    try {
      const filePath = String(req.query.path || '');
      const check = isPathAllowed(filePath);
      if (!check.allowed || !fs.existsSync(check.resolved)) {
        res.status(403).send('Forbidden or missing file');
        return;
      }
      res.sendFile(check.resolved);
    } catch {
      res.status(404).end();
    }
  });

  // Apply ID3/Vorbis/RIFF tags + rename original file in its original directory
  app.post('/api/fs/apply-tags', async (req, res) => {
    try {
      const { filePath, newFilename, tags, skipTagWrite } = req.body as {
        filePath: string;
        newFilename?: string;
        tags: TagPatchPayload;
        skipTagWrite?: boolean;
      };
      let check = isPathAllowed(filePath);
      if (!check.allowed) {
        res.status(403).json({ error: 'Target path is outside configured library roots.' });
        return;
      }

      if (!fs.existsSync(check.resolved)) {
        // Attempt fallback path resolution against configured roots before failing
        const retried = await resolveNavidromePathsBatch([{ id: 'single', navPath: filePath }]);
        const foundPath = retried.resolved[0]?.filePath;
        if (foundPath && fs.existsSync(foundPath)) {
          check = isPathAllowed(foundPath);
        } else {
          res.status(404).json({
            error: `Original file not found on disk: ${check.resolved}`,
          });
          return;
        }
      }

      const changedFields = skipTagWrite ? [] : applyTagsToFile(check.resolved, tags);
      let finalPath = check.resolved;
      let renamed = false;

      if (newFilename && newFilename.trim()) {
        const dir = path.dirname(check.resolved);
        const origExt = path.extname(check.resolved);
        const safeBase = sanitizeFilenameSegment(path.basename(newFilename.trim(), path.extname(newFilename.trim())));
        const desiredFilename = `${safeBase}${origExt}`;
        const targetPath = path.join(dir, desiredFilename);

        if (targetPath !== check.resolved) {
          const isCaseOnlyRename =
            process.platform === 'win32' &&
            targetPath.toLowerCase() === check.resolved.toLowerCase();
          if (!isCaseOnlyRename && fs.existsSync(targetPath)) {
            throw new Error(`Target file already exists: ${desiredFilename}`);
          }
          await fs.promises.rename(check.resolved, targetPath);
          if (!fs.existsSync(targetPath)) {
            throw new Error(`Rename verification failed on disk: ${targetPath}`);
          }
          finalPath = targetPath;
          renamed = true;
          cachedFileIndex = null;
        }
      }

      res.json({
        ok: true,
        changedFields,
        renamed,
        finalPath,
        finalFilename: path.basename(finalPath),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to apply tags or rename.' });
    }
  });

  // Tag an uploaded binary buffer (for browser-picked FLAC/WAV/AIFF/M4A/MP3 files via File System Access API)
  const rawAudioParser = express.raw({ type: 'application/octet-stream', limit: '1500mb' });
  app.post(
    '/api/fs/tag-buffer',
    (req, res, next) => {
      rawAudioParser(req, res, (err) => {
        if (err) {
          const status = (err as { status?: number })?.status || 413;
          res.status(status).send(
            status === 413
              ? 'Fichier trop volumineux (> 1.5 Go) pour le mode navigateur. Utilisez « Réseau / NAS » ou un mapping disque pour écrire directement sur le disque sans transfert.'
              : err instanceof Error
              ? err.message
              : 'Invalid binary upload.'
          );
          return;
        }
        next();
      });
    },
    async (req, res) => {
      const extRaw = String(req.headers['x-file-ext'] || '.mp3').toLowerCase();
      const ext = SUPPORTED_EXTENSIONS.has(extRaw) ? extRaw : '.mp3';
      const rawMeta = String(req.headers['x-tag-patch'] || '{}');

      let patch: TagPatchPayload = {};
      try {
        patch = JSON.parse(Buffer.from(rawMeta, 'base64').toString('utf-8')) as TagPatchPayload;
      } catch {
        res.status(400).json({ error: 'Invalid x-tag-patch header.' });
        return;
      }

      const tmpFile = path.join(os.tmpdir(), `harmoniq_${crypto.randomUUID()}${ext}`);
      try {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          res.status(400).json({ error: 'Empty audio buffer.' });
          return;
        }
        await fs.promises.writeFile(tmpFile, req.body);
        const changedFields = applyTagsToFile(tmpFile, patch);
        const taggedBuffer = await fs.promises.readFile(tmpFile);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('X-Changed-Fields', changedFields.join(','));
        res.send(taggedBuffer);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Buffer tagging failed.' });
      } finally {
        fs.promises.unlink(tmpFile).catch(() => undefined);
      }
    }
  );

  // Vite dev middleware or production static build
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Harmoniq Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server startup error:', err);
  process.exit(1);
});
