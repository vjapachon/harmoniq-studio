import React, { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bug,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  Play,
  SlidersHorizontal,
  Square,
  Trash2,
  Zap,
  Filter,
} from 'lucide-react';
import { AppSettings, AudioTrackItem, ScanOptionsConfig, SkipProcessedConfig } from '../types/audio';
import {
  analyzeAudioBufferWithEssentia,
  formatEssentiaError,
  getHardwareThreads,
  getOptimalWorkerCount,
  RealtimeEssentiaFrame,
  runEssentiaSelfTest,
} from '../services/essentiaEngine';
import { decodeTrackAudioBuffer, formatDuration } from '../services/trackLoader';
import { EssentiaVisualizer } from './EssentiaVisualizer';
import { detectTrackProcessingStatus, matchesSkipRule } from '../utils/renamer';
import { toCamelot } from '../utils/camelot';

interface ProcessPageProps {
  settings: AppSettings;
  tracks: AudioTrackItem[];
  activeTrackId: string | null;
  realtimeFrame: RealtimeEssentiaFrame | null;
  micActive: boolean;
  onToggleMic: () => void;
  onUpdateScanOptions: (next: ScanOptionsConfig) => void;
  onUpdateSkipProcessed?: (next: SkipProcessedConfig) => void;
  onUpdateTrack: (id: string, patch: Partial<AudioTrackItem>) => void;
  onRemoveTracks?: (ids: string[]) => void;
  onClearTracks?: () => void;
  onSelectActiveTrack: (track: AudioTrackItem) => void;
  onPlayTrack: (track: AudioTrackItem) => void;
  onGoToTagger: () => void;
}

export const ProcessPage: React.FC<ProcessPageProps> = ({
  settings,
  tracks,
  activeTrackId,
  realtimeFrame,
  micActive,
  onToggleMic,
  onUpdateScanOptions,
  onUpdateSkipProcessed,
  onUpdateTrack,
  onRemoveTracks,
  onClearTracks,
  onSelectActiveTrack,
  onPlayTrack,
  onGoToTagger,
}) => {
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [overallPct, setOverallPct] = useState(0);
  const [currentLabel, setCurrentLabel] = useState('');
  const [expandedDiagId, setExpandedDiagId] = useState<string | null>(null);
  const [selfTestResult, setSelfTestResult] = useState<{ ok: boolean; logs: string[] } | null>(null);
  const [isTestingWasm, setIsTestingWasm] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [queuePage, setQueuePage] = useState(1);
  const QUEUE_PAGE_SIZE = 100;
  const cancelRef = useRef(false);

  const isFr = settings.language === 'fr';
  const opts = settings.scanOptions;
  const skipRule: SkipProcessedConfig = settings.skipProcessed || {
    enabled: true,
    criteria: 'name-or-tags-complete',
    action: 'uncheck',
  };
  const smartSkipEnabled = opts.smartSkipExisting !== false;
  const activeTrack = tracks.find((t) => t.id === activeTrackId) || tracks[0] || null;
  const doneCount = useMemo(
    () => tracks.filter((t) => t.scanStatus === 'done').length,
    [tracks]
  );
  const alreadyProcessedTracks = useMemo(
    () => tracks.filter((t) => t.source !== 'reference' && matchesSkipRule(t, skipRule).matched),
    [tracks, skipRule]
  );
  const totalQueuePages = Math.max(1, Math.ceil(tracks.length / QUEUE_PAGE_SIZE));
  const safeQueuePage = Math.min(queuePage, totalQueuePages);
  const pagedTracks = useMemo(
    () => tracks.slice((safeQueuePage - 1) * QUEUE_PAGE_SIZE, safeQueuePage * QUEUE_PAGE_SIZE),
    [tracks, safeQueuePage]
  );

  const toggleOpt = (key: keyof ScanOptionsConfig) => {
    if (typeof opts[key] === 'boolean') {
      onUpdateScanOptions({ ...opts, [key]: !opts[key] });
    }
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleRunSelfTest = async () => {
    setIsTestingWasm(true);
    try {
      const res = await runEssentiaSelfTest(opts.threads);
      setSelfTestResult(res);
    } finally {
      setIsTestingWasm(false);
    }
  };

  const scanSingleTrack = async (track: AudioTrackItem, selectActive = true, forceFull = false) => {
    const logs: string[] = [];
    const pushLog = (line: string) => {
      const stamp = new Date().toISOString().slice(11, 23);
      logs.push(`[${stamp}] ${line}`);
    };

    pushLog(
      `Start scan: "${track.originalFilename}" | source=${track.source} | ext=${track.extension} | filePath=${track.filePath || 'none'} | navidromeId=${track.navidromeId || 'none'}`
    );

    if (selectActive) onSelectActiveTrack(track);

    const detected = detectTrackProcessingStatus(track);
    const skipMatch = !forceFull && track.source !== 'reference' ? matchesSkipRule(track, skipRule) : { matched: false, reason: '', status: detected };

    // Full instant skip if track already matches skipProcessed rule during Smart Skip
    if (!forceFull && smartSkipEnabled && skipRule.enabled && skipMatch.matched) {
      pushLog(`Smart Skip: track already processed (${skipMatch.reason}) -> skipping audio download & DSP.`);
      onUpdateTrack(track.id, {
        scanStatus: 'done',
        scanProgress: 100,
        scanStage: isFr ? `Ignoré (${skipMatch.reason})` : `Skipped (${skipMatch.reason})`,
        scanError: undefined,
        scanLogs: [...logs],
      });
      return;
    }

    // Partial Smart Skip: only scan BPM or Key if the other metric is already present
    const effectiveOpts: ScanOptionsConfig = { ...opts };
    let skippedKeyVal: string | undefined;
    let skippedBpmVal: number | undefined;

    if (!forceFull && smartSkipEnabled && track.source !== 'reference') {
      if (effectiveOpts.keyAndCamelot && detected.effectiveCamelot) {
        effectiveOpts.keyAndCamelot = false;
        skippedKeyVal = detected.effectiveCamelot;
        pushLog(`Smart Skip: Camelot "${skippedKeyVal}" déjà présent -> KeyExtractor désactivé.`);
      }
      if (effectiveOpts.bpmAndRhythm && detected.effectiveBpm) {
        const parsedNum = Number(detected.effectiveBpm);
        if (Number.isFinite(parsedNum) && parsedNum > 20) {
          effectiveOpts.bpmAndRhythm = false;
          skippedBpmVal = parsedNum;
          pushLog(`Smart Skip: BPM "${parsedNum}" déjà présent -> PercivalBPM désactivé.`);
        }
      }
    }

    onUpdateTrack(track.id, {
      scanStatus: 'scanning',
      scanProgress: 3,
      scanStage: isFr ? 'Décodage audio...' : 'Decoding audio...',
      scanError: undefined,
      scanLogs: [...logs],
    });

    try {
      const audioBuffer = await decodeTrackAudioBuffer(track, pushLog);
      let lastProgressAt = 0;
      const result = await analyzeAudioBufferWithEssentia(
        audioBuffer,
        effectiveOpts,
        (pct, stage) => {
          const now = performance.now();
          if (pct < 98 && now - lastProgressAt < 180) return;
          lastProgressAt = now;
          onUpdateTrack(track.id, {
            scanStatus: 'scanning',
            scanProgress: pct,
            scanStage: stage,
            scanLogs: [...logs],
          });
        },
        pushLog
      );

      // Re-inject preserved Camelot/BPM values so downstream renamer & UI see complete metrics
      if (skippedBpmVal) {
        result.bpm = skippedBpmVal;
      }
      if (skippedKeyVal) {
        result.camelot = skippedKeyVal;
        const conv = toCamelot(skippedKeyVal, '');
        if (conv.openKey && conv.openKey !== '--') result.openKey = conv.openKey;
      }

      onUpdateTrack(track.id, {
        scanStatus: 'done',
        scanProgress: 100,
        scanStage:
          skippedKeyVal || skippedBpmVal
            ? isFr
              ? 'Complété (Smart Skip)'
              : 'Completed (Smart Skip)'
            : isFr
            ? 'Terminé'
            : 'Complete',
        duration: track.duration || result.duration,
        analysis: result,
        scanLogs: [...logs],
      });
    } catch (err) {
      const formatted = formatEssentiaError(err, 'Scan');
      pushLog(`ERROR: ${formatted.message}`);
      onUpdateTrack(track.id, {
        scanStatus: 'error',
        scanProgress: 0,
        scanError: formatted.message,
        scanLogs: [...logs],
      });
      setExpandedDiagId(track.id);
    }
  };

  const scanAllTracks = async () => {
    if (tracks.length === 0 || isBatchRunning) return;
    cancelRef.current = false;
    setIsBatchRunning(true);
    setOverallPct(0);

    const queue = tracks.filter((t) => t.scanStatus !== 'done');
    const targetList = queue.length > 0 ? queue : tracks;
    const concurrency = Math.min(targetList.length, getOptimalWorkerCount(opts.threads));

    let nextIdx = 0;
    let finished = 0;
    const activeNames = new Set<string>();

    const updateStatusLabel = () => {
      const running = Array.from(activeNames).slice(0, 2).join(' + ');
      setCurrentLabel(
        `${finished}/${targetList.length} (${concurrency} threads)${running ? ` · ${running}` : ''}`
      );
    };

    updateStatusLabel();

    const workerRunner = async () => {
      while (!cancelRef.current) {
        const idx = nextIdx++;
        if (idx >= targetList.length) break;
        const t = targetList[idx];
        activeNames.add(t.originalFilename);
        updateStatusLabel();
        await scanSingleTrack(t, idx === 0);
        activeNames.delete(t.originalFilename);
        finished++;
        setOverallPct(Math.round((finished / targetList.length) * 100));
        updateStatusLabel();
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => workerRunner()));

    setIsBatchRunning(false);
    setCurrentLabel('');
  };

  const stopBatch = () => {
    cancelRef.current = true;
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Top Row: Scan Options + Batch Progress Controls */}
      <section className="bg-[#121620] border border-slate-800/80 rounded-xl p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              {isFr ? 'Traitement Audio Essentia.js (WASM)' : 'Essentia.js Audio Processing Workbench'}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
              {tracks.length} {isFr ? 'tracks en file' : 'queued tracks'} · {doneCount}{' '}
              {isFr ? 'scanné(s)' : 'analyzed'}
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {alreadyProcessedTracks.length > 0 && !isBatchRunning && onRemoveTracks && (
              <button
                type="button"
                onClick={() => onRemoveTracks(alreadyProcessedTracks.map((t) => t.id))}
                className="px-3 py-2 text-xs font-medium rounded-lg bg-[#0B0E14] hover:border-emerald-500/60 border border-slate-700 text-emerald-300 whitespace-nowrap shrink-0 flex items-center gap-1.5 transition-colors"
                title={
                  isFr
                    ? 'Retirer de la file les pistes déjà traitées selon vos critères'
                    : 'Remove tracks matching your already-processed rule'
                }
              >
                <Filter className="w-3.5 h-3.5" />
                <span>
                  {isFr
                    ? `Ignorer déjà traités (${alreadyProcessedTracks.length})`
                    : `Remove Processed (${alreadyProcessedTracks.length})`}
                </span>
              </button>
            )}

            {tracks.length > 0 && !isBatchRunning && onClearTracks && (
              <button
                type="button"
                onClick={onClearTracks}
                className="px-3 py-2 text-xs font-medium rounded-lg bg-[#0B0E14] hover:border-rose-500/60 border border-slate-700 text-slate-300 hover:text-rose-300 whitespace-nowrap shrink-0 flex items-center gap-1.5 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isFr ? 'Vider la liste' : 'Clear List'}</span>
              </button>
            )}

            <button
              type="button"
              disabled={isTestingWasm}
              onClick={handleRunSelfTest}
              className="px-3 py-2 text-xs font-medium rounded-lg bg-[#0B0E14] hover:bg-slate-800 border border-slate-700 text-slate-300 whitespace-nowrap shrink-0 flex items-center gap-1.5"
              title={isFr ? 'Tester le moteur Essentia WASM sur un signal interne' : 'Run Essentia WASM self-test'}
            >
              {isTestingWasm ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
              ) : (
                <Bug className="w-3.5 h-3.5 text-amber-400" />
              )}
              <span>{isFr ? 'Test WASM' : 'Test WASM'}</span>
            </button>

            {isBatchRunning ? (
              <button
                type="button"
                onClick={stopBatch}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 whitespace-nowrap shrink-0 flex items-center gap-1.5"
              >
                <Square className="w-3.5 h-3.5" />
                <span>{isFr ? 'Arrêter le scan' : 'Stop Batch'}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={tracks.length === 0}
                onClick={scanAllTracks}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 whitespace-nowrap shrink-0 flex items-center gap-1.5"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>
                  {isFr
                    ? `Scanner toute la liste (${tracks.length})`
                    : `Scan Entire Queue (${tracks.length})`}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={tracks.length === 0}
              onClick={onGoToTagger}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-100 border border-slate-700 whitespace-nowrap shrink-0 flex items-center gap-1.5"
            >
              <span>{isFr ? 'ID3 Tag & Auto-Rename' : 'ID3 Tag & Auto-Rename'}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Essentia Module Options */}
        <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-400 flex items-center gap-1.5 mr-2">
            <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
            {isFr ? 'Modules :' : 'Modules:'}
          </span>
          {(
            [
              ['bpmAndRhythm', 'BPM & Danceability'],
              ['keyAndCamelot', 'Key & Camelot'],
              ['onsetsAndCues', 'Onsets & Cues'],
              ['audioMetering', 'Audio Metering'],
              ['hpcpAndPitch', 'HPCP & PitchYinFFT'],
              ['melSpectrogram', 'Mel-Spectrogram'],
              ['moodAndDiscogs', 'Mood & Discogs Tags'],
            ] as Array<[keyof ScanOptionsConfig, string]>
          ).map(([key, label]) => {
            const active = Boolean(opts[key]);
            return (
              <button
                key={key}
                type="button"
                onClick={() => toggleOpt(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                    : 'bg-[#0B0E14] border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() =>
              onUpdateScanOptions({ ...opts, smartSkipExisting: !smartSkipEnabled })
            }
            title={
              isFr
                ? 'Analyse uniquement le BPM ou la clé Camelot manquante et saute instantanément les pistes déjà complètes'
                : 'Analyze only missing BPM/Camelot and skip already-complete tracks'
            }
            className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              smartSkipEnabled
                ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                : 'bg-[#0B0E14] border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            {isFr ? 'Smart Skip (ce qui manque)' : 'Smart Skip (missing only)'}
          </button>

          {onUpdateSkipProcessed && (
            <button
              type="button"
              onClick={() =>
                onUpdateSkipProcessed({ ...skipRule, enabled: !skipRule.enabled })
              }
              className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                skipRule.enabled
                  ? 'bg-sky-500/15 border-sky-500/50 text-sky-300'
                  : 'bg-[#0B0E14] border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {isFr ? 'Sauter déjà traités' : 'Skip Processed'}
            </button>
          )}

          <div className="ml-auto flex items-center gap-2 text-xs">
            <label className="text-slate-400">Key Profile:</label>
            <select
              value={opts.keyProfile}
              onChange={(e) =>
                onUpdateScanOptions({
                  ...opts,
                  keyProfile: e.target.value as ScanOptionsConfig['keyProfile'],
                })
              }
              className="px-2.5 py-1 rounded-md bg-[#0B0E14] border border-slate-800 text-slate-200 text-xs"
            >
              <option value="edma">EDMA (Electronic)</option>
              <option value="krumhansl">Krumhansl</option>
              <option value="temperley">Temperley</option>
            </select>

            <label className="text-slate-400 ml-2">Window:</label>
            <select
              value={opts.analysisWindowSec}
              onChange={(e) =>
                onUpdateScanOptions({
                  ...opts,
                  analysisWindowSec: Number(e.target.value),
                })
              }
              className="px-2.5 py-1 rounded-md bg-[#0B0E14] border border-slate-800 text-slate-200 text-xs"
            >
              <option value={60}>60s (Fast)</option>
              <option value={90}>90s (Balanced)</option>
              <option value={0}>Full Track</option>
            </select>

            <label className="text-slate-400 ml-2">Threads:</label>
            <select
              value={opts.threads || 0}
              onChange={(e) =>
                onUpdateScanOptions({
                  ...opts,
                  threads: Number(e.target.value),
                })
              }
              className="px-2.5 py-1 rounded-md bg-[#0B0E14] border border-slate-800 text-slate-200 text-xs"
              title={`CPU cores detected: ${getHardwareThreads()}`}
            >
              <option value={0}>Auto ({getOptimalWorkerCount()} workers)</option>
              <option value={1}>1 thread</option>
              <option value={2}>2 threads</option>
              <option value={4}>4 threads</option>
              <option value={6}>6 threads</option>
              <option value={8}>8 threads</option>
            </select>
          </div>
        </div>

        {/* Batch Overall Progress Bar */}
        {(isBatchRunning || overallPct > 0) && (
          <div className="pt-2">
            <div className="flex justify-between text-xs mb-1.5">
              <span className="text-slate-300 truncate">{currentLabel || (isFr ? 'Batch terminé' : 'Batch complete')}</span>
              <span className="font-mono text-amber-400 tabular-nums">{overallPct}%</span>
            </div>
            <div className="h-2 rounded-full bg-[#0B0E14] border border-slate-800 overflow-hidden">
              <div
                className="h-full bg-amber-500 transition-all duration-200"
                style={{ width: `${overallPct}%` }}
              />
            </div>
          </div>
        )}

        {/* On-demand WASM Self-Test Diagnostic Result */}
        {selfTestResult && (
          <div
            className={`rounded-lg border p-3 text-xs font-mono flex flex-col gap-1.5 ${
              selfTestResult.ok
                ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/40 text-rose-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">
                {selfTestResult.ok
                  ? isFr
                    ? 'Essentia WASM : OK (si un track échoue, le problème vient du chargement/décodage du fichier audio)'
                    : 'Essentia WASM: OK (any scan error comes from audio file fetch/decode)'
                  : isFr
                  ? 'Essentia WASM : ÉCHEC'
                  : 'Essentia WASM: FAILED'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void copyText('selftest', selfTestResult.logs.join('\n'))}
                  className="px-2 py-0.5 rounded bg-slate-900/70 border border-slate-700 text-[11px] text-slate-200 flex items-center gap-1"
                >
                  {copiedId === 'selftest' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{isFr ? 'Copier' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelfTestResult(null)}
                  className="text-slate-400 hover:text-slate-200 text-[11px]"
                >
                  ✕
                </button>
              </div>
            </div>
            <pre className="whitespace-pre-wrap text-[11px] leading-relaxed opacity-90">
              {selfTestResult.logs.join('\n')}
            </pre>
          </div>
        )}
      </section>

      {/* Main Split: Track Queue Table + Interactive Essentia Demo Visualizer */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <section className="xl:col-span-5 bg-[#121620] border border-slate-800/80 rounded-xl p-4 flex flex-col gap-3">
          <h3 className="text-sm font-semibold text-slate-200">
            {isFr ? 'File de Traitement' : 'Processing Queue'}
          </h3>

          {tracks.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              {isFr
                ? 'Aucun track transféré. Importez des fichiers sur la page 1.'
                : 'No tracks queued yet. Import files on Page 1 first.'}
            </div>
          ) : (
            <div className="max-h-[540px] overflow-y-auto divide-y divide-slate-800/60 border border-slate-800/80 rounded-lg bg-[#0B0E14]">
              {pagedTracks.map((t) => {
                const isSelected = activeTrack?.id === t.id;
                const skipInfo = t.source !== 'reference' ? matchesSkipRule(t, skipRule) : { matched: false, reason: '', status: null };
                return (
                  <div
                    key={t.id}
                    onClick={() => onSelectActiveTrack(t)}
                    className={`p-3 cursor-pointer transition-colors flex flex-col gap-2 ${
                      isSelected ? 'bg-amber-500/10' : 'hover:bg-slate-800/35'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-slate-100 truncate flex items-center gap-1.5">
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
                        <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5 tabular-nums">
                          {t.analysis
                            ? `${t.analysis.bpm} BPM · ${t.analysis.camelot} · ${t.analysis.loudnessDb} dB · ${t.analysis.primaryMood}`
                            : `${t.formatLabel} · ${formatDuration(t.duration)}${
                                skipInfo.status?.effectiveCamelot || skipInfo.status?.effectiveBpm
                                  ? ` · ${skipInfo.status.effectiveBpm || '--'} BPM · ${skipInfo.status.effectiveCamelot || '--'}`
                                  : ''
                              }`}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onPlayTrack(t);
                          }}
                          className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200"
                          title="Play"
                        >
                          <Play className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={t.scanStatus === 'scanning'}
                          onClick={(e) => {
                            e.stopPropagation();
                            void scanSingleTrack(t, true, t.scanStatus === 'done');
                          }}
                          className="px-2.5 py-1 text-[11px] font-medium rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 whitespace-nowrap shrink-0 flex items-center gap-1"
                        >
                          {t.scanStatus === 'scanning' ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : t.scanStatus === 'done' ? (
                            <CheckCircle2 className="w-3 h-3" />
                          ) : (
                            <Activity className="w-3 h-3" />
                          )}
                          <span>
                            {t.scanStatus === 'scanning'
                              ? `${t.scanProgress}%`
                              : t.scanStatus === 'done'
                              ? (isFr ? 'Rescan' : 'Rescan')
                              : (isFr ? 'Scanner' : 'Scan')}
                          </span>
                        </button>
                      </div>
                    </div>

                    {t.scanStatus === 'scanning' && (
                      <div className="flex flex-col gap-1">
                        <div className="flex justify-between text-[10px] font-mono text-amber-300">
                          <span>{t.scanStage}</span>
                          <span>{t.scanProgress}%</span>
                        </div>
                        <div className="h-1.5 rounded bg-slate-900 overflow-hidden">
                          <div
                            className="h-full bg-amber-400 transition-all duration-150"
                            style={{ width: `${t.scanProgress}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {t.scanStatus === 'error' && (
                      <div
                        className="rounded-md bg-rose-500/10 border border-rose-500/30 p-2 flex flex-col gap-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-1.5 text-[11px] text-rose-300 break-all">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
                            <span>{t.scanError}</span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {t.scanLogs && t.scanLogs.length > 0 && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedDiagId((prev) => (prev === t.id ? null : t.id))
                                  }
                                  className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] text-slate-300 hover:text-white"
                                >
                                  {expandedDiagId === t.id
                                    ? isFr
                                      ? 'Masquer trace'
                                      : 'Hide trace'
                                    : isFr
                                    ? 'Trace'
                                    : 'Trace'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void copyText(
                                      t.id,
                                      `${t.scanError || ''}\n${(t.scanLogs || []).join('\n')}`
                                    )
                                  }
                                  className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] text-slate-300 hover:text-white flex items-center gap-1"
                                >
                                  {copiedId === t.id ? (
                                    <Check className="w-2.5 h-2.5 text-emerald-400" />
                                  ) : (
                                    <Copy className="w-2.5 h-2.5" />
                                  )}
                                  <span>{isFr ? 'Copier' : 'Copy'}</span>
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {expandedDiagId === t.id && t.scanLogs && t.scanLogs.length > 0 && (
                          <pre className="max-h-40 overflow-y-auto bg-[#07090D] border border-slate-800 rounded p-2 text-[10px] font-mono text-slate-300 whitespace-pre-wrap break-all">
                            {t.scanLogs.join('\n')}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {tracks.length > QUEUE_PAGE_SIZE && (
            <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono pt-1">
              <span>
                {(safeQueuePage - 1) * QUEUE_PAGE_SIZE + 1}–
                {Math.min(safeQueuePage * QUEUE_PAGE_SIZE, tracks.length)} / {tracks.length}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safeQueuePage <= 1}
                  onClick={() => setQueuePage((p) => Math.max(1, p - 1))}
                  className="px-2 py-0.5 rounded bg-[#0B0E14] border border-slate-800 disabled:opacity-40 hover:text-white"
                >
                  ‹
                </button>
                <span>
                  {safeQueuePage}/{totalQueuePages}
                </span>
                <button
                  type="button"
                  disabled={safeQueuePage >= totalQueuePages}
                  onClick={() => setQueuePage((p) => Math.min(totalQueuePages, p + 1))}
                  className="px-2 py-0.5 rounded bg-[#0B0E14] border border-slate-800 disabled:opacity-40 hover:text-white"
                >
                  ›
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="xl:col-span-7">
          <EssentiaVisualizer
            track={activeTrack}
            realtimeFrame={realtimeFrame}
            micActive={micActive}
            onToggleMic={onToggleMic}
            isFr={isFr}
          />
        </section>
      </div>
    </div>
  );
};
