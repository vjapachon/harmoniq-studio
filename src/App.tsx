import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppPage, AppSettings, AudioTrackItem, CuePoint } from './types/audio';
import { ImportPage } from './components/ImportPage';
import { ProcessPage } from './components/ProcessPage';
import { TaggerPage } from './components/TaggerPage';
import { OptionsPage } from './components/OptionsPage';
import { PlayerBar } from './components/PlayerBar';
import { analyzeRealtimeBuffer, RealtimeEssentiaFrame } from './services/essentiaEngine';
import { generateRekordboxXml } from './utils/rekordboxXml';
import { evaluateTrackRenamePlan, matchesSkipRule } from './utils/renamer';
import {
  clearWorkbenchSession,
  loadWorkbenchSession,
  saveWorkbenchSession,
} from './utils/sessionStore';

const SETTINGS_STORAGE_KEY = 'harmoniq_studio_settings_v1';

const DEFAULT_SETTINGS: AppSettings = {
  language: 'fr',
  serverRoots: [],
  navidrome: {
    url: '',
    username: '',
    password: '',
    connected: false,
    localRootMapping: '',
  },
  scanOptions: {
    bpmAndRhythm: true,
    keyAndCamelot: true,
    onsetsAndCues: true,
    audioMetering: true,
    hpcpAndPitch: true,
    melSpectrogram: true,
    moodAndDiscogs: true,
    keyProfile: 'edma',
    analysisWindowSec: 90,
    smartSkipExisting: true,
  },
  renameConfig: {
    template: '{camelot} - {bpm} - {track} - {artist} - {album} - {year} - {title}',
    trackPadding: 2,
    bpmRound: 'integer',
    sanitizeChars: true,
    mergePolicy: 'fill-missing',
    writeId3ToWav: true,
    writeCamelotToInitialKey: true,
    embedMoodInComment: true,
    dedupeKeyBpmInName: true,
    applyMode: 'tags-and-rename',
  },
  skipProcessed: {
    enabled: true,
    criteria: 'name-or-tags-complete',
    action: 'uncheck',
  },
  audiomuseUrl: '',
  rekordboxCompatibility: 'cdj-3000',
};

function loadInitialSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const legacyDefaultTpl = '{camelot} - {bpm} - {track} - {id} - {artist} - {album} - {year} - {title}';
    const loadedRename = {
      ...DEFAULT_SETTINGS.renameConfig,
      ...(parsed.renameConfig || {}),
    };
    if (loadedRename.template === legacyDefaultTpl) {
      loadedRename.template = DEFAULT_SETTINGS.renameConfig.template;
    }
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      navidrome: {
        ...DEFAULT_SETTINGS.navidrome,
        ...(parsed.navidrome || {}),
        password: '',
      },
      scanOptions: {
        ...DEFAULT_SETTINGS.scanOptions,
        ...(parsed.scanOptions || {}),
      },
      renameConfig: loadedRename,
      skipProcessed: {
        enabled: DEFAULT_SETTINGS.skipProcessed!.enabled,
        criteria: DEFAULT_SETTINGS.skipProcessed!.criteria,
        action: DEFAULT_SETTINGS.skipProcessed!.action,
        ...(parsed.skipProcessed || {}),
      },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export default function App() {
  const [page, setPage] = useState<AppPage>('import');
  const [settings, setSettings] = useState<AppSettings>(loadInitialSettings);

  // Page 1 staging tracks & Page 2/3 processing queue
  const [stagedTracks, setStagedTracks] = useState<AudioTrackItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [processingTracks, setProcessingTracks] = useState<AudioTrackItem[]>([]);
  const [activeTrackId, setActiveTrackId] = useState<string | null>(null);
  const [writingTrackId, setWritingTrackId] = useState<string | null>(null);

  // Live RT Essentia frame (shared between PlayerBar & Mic RT)
  const [realtimeFrame, setRealtimeFrame] = useState<RealtimeEssentiaFrame | null>(null);
  const [micActive, setMicActive] = useState(false);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micRafRef = useRef<number | null>(null);
  const micFluxRef = useRef<{ value: number }>({ value: 0 });

  const isFr = settings.language === 'fr';

  const sessionHydratedRef = useRef(false);
  const userMutatedBeforeHydrateRef = useRef(false);
  const latestSessionRef = useRef({
    page,
    activeTrackId,
    selectedIds,
    stagedTracks,
    processingTracks,
  });

  latestSessionRef.current = {
    page,
    activeTrackId,
    selectedIds,
    stagedTracks,
    processingTracks,
  };

  // Persist non-secret preferences locally
  useEffect(() => {
    try {
      const toSave = {
        ...settings,
        navidrome: { ...settings.navidrome, password: '' },
      };
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(toSave));
    } catch {
      // Ignore storage quota errors
    }
  }, [settings]);

  // Restore staged/processing queues + Essentia scan results after browser refresh or idle tab reload
  useEffect(() => {
    let cancelled = false;
    void loadWorkbenchSession().then((saved) => {
      if (cancelled || userMutatedBeforeHydrateRef.current) {
        sessionHydratedRef.current = true;
        return;
      }
      if (saved && (saved.stagedTracks.length > 0 || saved.processingTracks.length > 0)) {
        setStagedTracks(saved.stagedTracks);
        setProcessingTracks(saved.processingTracks);
        setSelectedIds(new Set(saved.selectedIds));
        if (saved.page) setPage(saved.page);
        if (saved.activeTrackId) setActiveTrackId(saved.activeTrackId);
      }
      sessionHydratedRef.current = true;
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced auto-save to IndexedDB + immediate flush on tab hide/close
  useEffect(() => {
    if (!sessionHydratedRef.current) return;
    const timer = window.setTimeout(() => {
      void saveWorkbenchSession({
        page,
        activeTrackId,
        selectedIds,
        stagedTracks,
        processingTracks,
      });
    }, 550);
    return () => window.clearTimeout(timer);
  }, [page, activeTrackId, selectedIds, stagedTracks, processingTracks]);

  useEffect(() => {
    const flushSession = () => {
      if (!sessionHydratedRef.current) return;
      const snap = latestSessionRef.current;
      void saveWorkbenchSession(snap);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushSession();
    };
    window.addEventListener('pagehide', flushSession);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flushSession);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Sync server /api/health on mount & re-register user-added serverRoots
  useEffect(() => {
    const syncRootsAndHealth = async () => {
      try {
        const resp = await fetch('/api/health');
        const data = await resp.json();
        const envRoots: string[] = Array.isArray(data.serverRoots) ? data.serverRoots : [];

        // Re-register any locally saved roots that aren't in .env yet
        const savedRoots = settings.serverRoots || [];
        let mergedRoots = [...envRoots];
        for (const sr of savedRoots) {
          if (!mergedRoots.some((er) => er.toLowerCase() === sr.toLowerCase())) {
            try {
              const r = await fetch('/api/fs/roots', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'add', rootPath: sr }),
              });
              if (r.ok) {
                const rd = await r.json();
                if (Array.isArray(rd.roots)) mergedRoots = rd.roots;
              }
            } catch {
              // Ignore invalid saved root
            }
          }
        }

        setSettings((prev) => ({
          ...prev,
          serverRoots: mergedRoots.length > 0 ? mergedRoots : prev.serverRoots,
          navidrome: {
            ...prev.navidrome,
            connected: Boolean(data.navidromeConfigured),
            url: data.navidromeUrl || prev.navidrome.url,
            username: data.navidromeUser || prev.navidrome.username,
            localRootMapping: prev.navidrome.localRootMapping || mergedRoots[0] || '',
          },
        }));
      } catch {
        // Ignore offline health check failure
      }
    };
    void syncRootsAndHealth();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Microphone Live RT Loop
  const stopMic = useCallback(() => {
    if (micRafRef.current) {
      cancelAnimationFrame(micRafRef.current);
      micRafRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((tr) => tr.stop());
      micStreamRef.current = null;
    }
    if (micCtxRef.current) {
      void micCtxRef.current.close().catch(() => undefined);
      micCtxRef.current = null;
    }
    setMicActive(false);
    setRealtimeFrame(null);
  }, []);

  const toggleMic = useCallback(async () => {
    if (micActive) {
      stopMic();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      src.connect(analyser);

      micStreamRef.current = stream;
      micCtxRef.current = ctx;
      setMicActive(true);

      const buf = new Float32Array(analyser.fftSize);
      let lastTick = 0;

      const tick = (ts: number) => {
        micRafRef.current = requestAnimationFrame(tick);
        if (ts - lastTick < 55) return;
        lastTick = ts;
        analyser.getFloatTimeDomainData(buf);
        void analyzeRealtimeBuffer(buf, ctx.sampleRate, micFluxRef.current)
          .then((frame) => setRealtimeFrame(frame))
          .catch(() => undefined);
      };
      micRafRef.current = requestAnimationFrame(tick);
    } catch {
      stopMic();
    }
  }, [micActive, stopMic]);

  useEffect(() => stopMic, [stopMic]);

  const handleAddTracks = (newTracks: AudioTrackItem[]) => {
    userMutatedBeforeHydrateRef.current = true;
    const trackKey = (t: AudioTrackItem) =>
      t.filePath
        ? `path:${t.filePath.toLowerCase()}`
        : t.navidromeId
        ? `nav:${t.navidromeId}`
        : `loc:${t.directoryPath.toLowerCase()}::${t.originalFilename.toLowerCase()}`;

    const skipRule = settings.skipProcessed;
    const existingKeys = new Set(stagedTracks.map(trackKey));
    const uniqueNew: AudioTrackItem[] = [];
    for (const t of newTracks) {
      const k = trackKey(t);
      if (existingKeys.has(k)) continue;
      if (
        skipRule?.enabled &&
        skipRule.action === 'exclude' &&
        t.source !== 'reference' &&
        matchesSkipRule(t, skipRule).matched
      ) {
        continue;
      }
      existingKeys.add(k);
      uniqueNew.push(t);
    }
    if (uniqueNew.length === 0) return;

    setStagedTracks((prev) => [...prev, ...uniqueNew]);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      uniqueNew.forEach((t) => {
        const shouldUncheck =
          skipRule?.enabled &&
          skipRule.action === 'uncheck' &&
          t.source !== 'reference' &&
          matchesSkipRule(t, skipRule).matched;
        if (!shouldUncheck) {
          next.add(t.id);
        }
      });
      return next;
    });
    if (!activeTrackId && uniqueNew.length > 0) {
      setActiveTrackId(uniqueNew[0].id);
    }
  };

  const handleToggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAll = (ids: string[]) => {
    setSelectedIds(new Set(ids));
  };

  const handleRemoveTracks = (ids: string[]) => {
    const removeSet = new Set(ids);
    setStagedTracks((prev) => prev.filter((t) => !removeSet.has(t.id)));
    setProcessingTracks((prev) => prev.filter((t) => !removeSet.has(t.id)));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => next.delete(id));
      return next;
    });
    if (activeTrackId && removeSet.has(activeTrackId)) {
      setActiveTrackId(null);
    }
  };

  const handleClearStagedTracks = () => {
    userMutatedBeforeHydrateRef.current = true;
    setStagedTracks([]);
    setSelectedIds(new Set());
    if (activeTrackId && !processingTracks.some((p) => p.id === activeTrackId)) {
      setActiveTrackId(null);
    }
    if (processingTracks.length === 0) {
      void clearWorkbenchSession();
    }
  };

  const handleClearProcessingTracks = () => {
    userMutatedBeforeHydrateRef.current = true;
    setProcessingTracks([]);
    if (activeTrackId && !stagedTracks.some((s) => s.id === activeTrackId)) {
      setActiveTrackId(null);
    }
    if (stagedTracks.length === 0) {
      void clearWorkbenchSession();
    }
  };

  const handleClearTaggerTracks = () => {
    if (processingTracks.length > 0) {
      handleClearProcessingTracks();
    } else {
      handleClearStagedTracks();
    }
  };

  const handleSendToProcessing = () => {
    userMutatedBeforeHydrateRef.current = true;
    const chosen =
      selectedIds.size > 0
        ? stagedTracks.filter((t) => selectedIds.has(t.id))
        : stagedTracks;
    if (chosen.length === 0) return;

    setProcessingTracks((prev) => {
      const existingIds = new Set(prev.map((p) => p.id));
      const merged = [...prev];
      for (const item of chosen) {
        if (!existingIds.has(item.id)) merged.push(item);
      }
      return merged;
    });

    if (!activeTrackId || !chosen.some((c) => c.id === activeTrackId)) {
      setActiveTrackId(chosen[0].id);
    }
    setPage('process');
  };

  const handleUpdateTrack = useCallback((id: string, patch: Partial<AudioTrackItem>) => {
    setProcessingTracks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
    // Skip re-cloning stagedTracks on intermediate progress ticks; mirror final results/errors/tags
    if (patch.scanStatus !== 'scanning') {
      setStagedTracks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
    }
  }, []);

  const handleAddCuePoint = useCallback((trackId: string, cue: CuePoint) => {
    const updater = (list: AudioTrackItem[]) =>
      list.map((t) => {
        if (t.id !== trackId) return t;
        const existingAnalysis = t.analysis || {
          bpm: Number(t.existingTags.bpm) || 120,
          bpmConfidence: 0.8,
          danceability: 1,
          key: 'A',
          scale: 'minor',
          keyStrength: 0.7,
          camelot: t.existingTags.camelotKey || '--',
          openKey: '--',
          loudnessDb: -14,
          replayGainDb: 0,
          rms: 0.2,
          peakDb: -1,
          dynamicComplexity: 4,
          zeroCrossingRate: 0.05,
          spectralCentroid: 1500,
          spectralRolloff: 4000,
          spectralFlux: 0.1,
          hfc: 100,
          pitchHz: 0,
          pitchNote: '--',
          pitchConfidence: 0,
          hpcp: new Array(12).fill(0),
          melBandsAvg: new Array(40).fill(0),
          melSpectrogram: [],
          waveformPeaks: [],
          onsetTimes: [],
          cues: [],
          moods: { happy: 0.5, aggressive: 0.3, relaxed: 0.3, sad: 0.2, party: 0.6, electronic: 0.8, acoustic: 0.1 },
          primaryMood: 'Party',
          energyScore: 7,
          discogsTags: [],
          primaryGenre: 'Electronic',
          analyzedAt: new Date().toISOString(),
          duration: t.duration,
          sampleRate: 44100,
        };
        return {
          ...t,
          analysis: {
            ...existingAnalysis,
            cues: [...existingAnalysis.cues, cue].sort((a, b) => a.time - b.time),
          },
        };
      });
    setProcessingTracks(updater);
    setStagedTracks(updater);
  }, []);

  const activeTrack =
    processingTracks.find((t) => t.id === activeTrackId) ||
    stagedTracks.find((t) => t.id === activeTrackId) ||
    null;

  const handleTopPrimaryAction = () => {
    if (page === 'import') {
      handleSendToProcessing();
    } else {
      const list = processingTracks.length > 0 ? processingTracks : stagedTracks;
      const prepared = list.map((t) => {
        const plan = evaluateTrackRenamePlan(t, settings.renameConfig);
        return { ...t, proposedTags: plan.proposedTags, proposedFilename: plan.proposedFilename };
      });
      const xml = generateRekordboxXml(prepared, 'Harmoniq Essentia Batch');
      const blob = new Blob([xml], { type: 'application/xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'rekordbox_harmoniq.xml';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-slate-100 flex flex-col">
      {/* Top Bar: 3-Zone Header Contract */}
      <header className="sticky top-0 z-30 bg-[#0B0E14]/95 backdrop-blur border-b border-slate-800/80 px-6 py-3.5">
        <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="#import"
            onClick={(e) => {
              e.preventDefault();
              setPage('import');
            }}
            className="flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <span className="font-mono text-xs text-amber-400 tracking-tighter">&gt;&gt;&gt;---</span>
            <span className="font-display text-base sm:text-lg font-bold tracking-tight text-slate-100">
              Harmoniq-Studio
            </span>
            <span className="font-mono text-xs text-amber-400 tracking-tighter">---&gt;</span>
            <span className="font-mono text-[11px] font-semibold text-amber-300">Beta 0.9</span>
            <span className="hidden sm:inline font-mono text-[11px] text-slate-400">
              By Apachon 2k25-26
            </span>
          </a>

          {/* Zone 2: 4 Single-line Navigation Links */}
          <nav className="hidden md:flex items-center gap-6 text-xs font-medium">
            {(
              [
                ['import', isFr ? '1. Import & Biblio' : '1. Import & Library'],
                ['process', isFr ? '2. Traitement Essentia' : '2. Track Processing'],
                ['tagger', isFr ? '3. ID3 & Auto-Rename' : '3. ID3 & Auto-Rename'],
                ['options', isFr ? '4. Options' : '4. Options'],
              ] as Array<[AppPage, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setPage(id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                  page === id
                    ? 'text-amber-400 border-amber-400'
                    : 'text-slate-400 hover:text-slate-100 border-transparent'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          {/* Zone 3: 1 Primary Action */}
          <button
            type="button"
            onClick={handleTopPrimaryAction}
            disabled={
              page === 'import'
                ? stagedTracks.length === 0
                : processingTracks.length === 0 && stagedTracks.length === 0
            }
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 transition-colors whitespace-nowrap shrink-0"
          >
            {page === 'import'
              ? isFr
                ? 'Traitement des tracks'
                : 'Process Selected'
              : 'Export Rekordbox XML'}
          </button>
        </div>

        {/* Mobile Nav Fallback */}
        <div className="flex md:hidden items-center gap-3 mt-2.5 overflow-x-auto text-xs">
          {(
            [
              ['import', '1. Import'],
              ['process', '2. Essentia'],
              ['tagger', '3. ID3 & Rename'],
              ['options', '4. Options'],
            ] as Array<[AppPage, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setPage(id)}
              className={`px-2.5 py-1 rounded whitespace-nowrap shrink-0 ${
                page === id ? 'bg-amber-500 text-slate-950 font-semibold' : 'text-slate-400'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 lg:px-6 py-6 pb-32">
        {page === 'import' && (
          <ImportPage
            settings={settings}
            tracks={stagedTracks}
            selectedIds={selectedIds}
            activeTrackId={activeTrackId}
            onAddTracks={handleAddTracks}
            onUpdateTrack={handleUpdateTrack}
            onUpdateSkipProcessed={(skipProcessed) =>
              setSettings((prev) => ({ ...prev, skipProcessed }))
            }
            onToggleSelect={handleToggleSelect}
            onSelectAll={handleSelectAll}
            onRemoveTracks={handleRemoveTracks}
            onClearTracks={handleClearStagedTracks}
            onPlayTrack={(track) => setActiveTrackId(track.id)}
            onSendToProcessing={handleSendToProcessing}
            onGoToOptions={() => setPage('options')}
          />
        )}

        {page === 'process' && (
          <ProcessPage
            settings={settings}
            tracks={processingTracks}
            activeTrackId={activeTrackId}
            realtimeFrame={realtimeFrame}
            micActive={micActive}
            onToggleMic={toggleMic}
            onUpdateScanOptions={(scanOptions) =>
              setSettings((prev) => ({ ...prev, scanOptions }))
            }
            onUpdateSkipProcessed={(skipProcessed) =>
              setSettings((prev) => ({ ...prev, skipProcessed }))
            }
            onUpdateTrack={handleUpdateTrack}
            onRemoveTracks={handleRemoveTracks}
            onClearTracks={handleClearProcessingTracks}
            onSelectActiveTrack={(track) => setActiveTrackId(track.id)}
            onPlayTrack={(track) => setActiveTrackId(track.id)}
            onGoToTagger={() => setPage('tagger')}
          />
        )}

        {page === 'tagger' && (
          <TaggerPage
            settings={settings}
            tracks={processingTracks.length > 0 ? processingTracks : stagedTracks}
            activeTrackId={activeTrackId}
            onUpdateRenameConfig={(renameConfig) =>
              setSettings((prev) => ({ ...prev, renameConfig }))
            }
            onUpdateTrack={handleUpdateTrack}
            onClearTracks={handleClearTaggerTracks}
            onPlayTrack={(track) => setActiveTrackId(track.id)}
            onSetDiskWriteLock={setWritingTrackId}
          />
        )}

        {page === 'options' && (
          <OptionsPage settings={settings} onUpdateSettings={setSettings} />
        )}
      </main>

      {/* Persistent Bottom Audio Player & Cue Deck */}
      <PlayerBar
        track={activeTrack}
        suspendTrackId={writingTrackId}
        onAddCuePoint={handleAddCuePoint}
        onRealtimeFrame={setRealtimeFrame}
        micActive={micActive}
        isFr={isFr}
      />
    </div>
  );
}
