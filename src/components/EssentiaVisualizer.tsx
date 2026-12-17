import React, { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Radio } from 'lucide-react';
import { AudioTrackItem } from '../types/audio';
import { HPCP_PITCH_CLASSES } from '../utils/camelot';
import { RealtimeEssentiaFrame } from '../services/essentiaEngine';

interface EssentiaVisualizerProps {
  track: AudioTrackItem | null;
  realtimeFrame: RealtimeEssentiaFrame | null;
  micActive: boolean;
  onToggleMic: () => void;
  isFr: boolean;
}

type DemoTab =
  | 'overview'
  | 'metering'
  | 'mel'
  | 'hpcp-pitch'
  | 'onsets'
  | 'mood-discogs';

export const EssentiaVisualizer: React.FC<EssentiaVisualizerProps> = ({
  track,
  realtimeFrame,
  micActive,
  onToggleMic,
  isFr,
}) => {
  const [demoTab, setDemoTab] = useState<DemoTab>('overview');
  const melCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const onsetCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rtMelHistoryRef = useRef<number[][]>([]);

  const analysis = track?.analysis;

  // Push live RT mel frames into rolling buffer when playing or mic active
  useEffect(() => {
    if (realtimeFrame?.melBands?.length) {
      rtMelHistoryRef.current.push(realtimeFrame.melBands);
      if (rtMelHistoryRef.current.length > 90) {
        rtMelHistoryRef.current.shift();
      }
    }
  }, [realtimeFrame]);

  // Render Mel-Spectrogram Canvas
  useEffect(() => {
    const canvas = melCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const matrix =
      realtimeFrame && rtMelHistoryRef.current.length > 4
        ? rtMelHistoryRef.current
        : analysis?.melSpectrogram || [];

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#080B10';
    ctx.fillRect(0, 0, w, h);

    if (matrix.length === 0) {
      ctx.fillStyle = '#475569';
      ctx.font = '12px JetBrains Mono, monospace';
      ctx.fillText(
        isFr ? 'Lancez un scan ou la lecture audio pour afficher le Mel-Spectrogramme' : 'Run scan or play audio to render Mel-Spectrogram',
        16,
        h / 2
      );
      return;
    }

    const cols = matrix.length;
    const rows = matrix[0]?.length || 40;
    const colW = w / cols;
    const rowH = h / rows;

    let maxVal = 0.01;
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        if (matrix[c][r] > maxVal) maxVal = matrix[c][r];
      }
    }

    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const norm = Math.min(1, Math.max(0, matrix[c][r] / maxVal));
        const y = h - (r + 1) * rowH;
        // Studio amber-cyan thermal ramp
        const red = Math.round(norm > 0.55 ? 245 : norm * 160);
        const green = Math.round(norm > 0.7 ? 158 + (norm - 0.7) * 260 : norm * 190);
        const blue = Math.round(norm < 0.5 ? 60 + norm * 280 : (1 - norm) * 180);
        ctx.fillStyle = `rgb(${red},${Math.min(255, green)},${Math.max(20, blue)})`;
        ctx.fillRect(c * colW, y, Math.ceil(colW), Math.ceil(rowH));
      }
    }
  }, [analysis, realtimeFrame, demoTab, isFr]);

  // Render Onsets & Cue Points Canvas
  useEffect(() => {
    const canvas = onsetCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#080B10';
    ctx.fillRect(0, 0, w, h);

    const peaks = analysis?.waveformPeaks || [];
    const duration = analysis?.duration || track?.duration || 1;
    if (peaks.length === 0) return;

    const midY = h / 2;
    const barW = w / peaks.length;

    // Waveform bars
    peaks.forEach((p, idx) => {
      const barH = Math.max(2, p * (h * 0.72));
      ctx.fillStyle = '#334155';
      ctx.fillRect(idx * barW, midY - barH / 2, Math.max(1, barW - 1), barH);
    });

    // Transient onset spikes
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
    ctx.lineWidth = 1;
    (analysis?.onsetTimes || []).forEach((t) => {
      const x = (t / duration) * w;
      ctx.beginPath();
      ctx.moveTo(x, 6);
      ctx.lineTo(x, h - 6);
      ctx.stroke();
    });

    // DJ Cue Points
    (analysis?.cues || []).forEach((cue) => {
      const x = (cue.time / duration) * w;
      ctx.strokeStyle = cue.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();

      ctx.fillStyle = cue.color;
      ctx.fillRect(x, 0, 56, 16);
      ctx.fillStyle = '#0B0E14';
      ctx.font = 'bold 10px JetBrains Mono, monospace';
      ctx.fillText(cue.label, x + 4, 11);
    });
  }, [analysis, track, demoTab]);

  const activeHpcp = realtimeFrame?.hpcp?.length ? realtimeFrame.hpcp : analysis?.hpcp || new Array(12).fill(0);
  const activeRms = realtimeFrame ? realtimeFrame.rms : analysis?.rms ?? 0;
  const activePeakDb = realtimeFrame ? realtimeFrame.peakDb : analysis?.peakDb ?? -60;
  const activePitchHz = realtimeFrame?.pitchHz ? realtimeFrame.pitchHz : analysis?.pitchHz ?? 0;
  const activePitchNote = realtimeFrame?.pitchHz ? realtimeFrame.pitchNote : analysis?.pitchNote ?? '--';
  const activePitchConf = realtimeFrame?.pitchHz ? realtimeFrame.pitchConfidence : analysis?.pitchConfidence ?? 0;

  return (
    <div className="bg-[#121620] border border-slate-800/80 rounded-xl p-5 flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-100">
            {track
              ? `${track.existingTags.title || track.originalFilename}`
              : isFr
              ? 'Inspecteur DSP Essentia.js'
              : 'Essentia.js DSP & Demo Inspector'}
          </h3>
          <p className="text-xs text-slate-400 mt-0.5 font-mono">
            {realtimeFrame
              ? isFr
                ? 'Flux temps réel actif (Essentia WASM RT)'
                : 'Live real-time stream active (Essentia WASM RT)'
              : analysis
              ? `${analysis.bpm} BPM · ${analysis.camelot} (${analysis.key} ${analysis.scale}) · ${analysis.loudnessDb} dB · ${analysis.primaryGenre}`
              : isFr
              ? 'Sélectionnez ou scannez un track pour explorer les modules Essentia'
              : 'Select or scan a track to inspect Essentia DSP modules'}
          </p>
        </div>

        <button
          type="button"
          onClick={onToggleMic}
          className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
            micActive
              ? 'bg-rose-500/20 border-rose-500/60 text-rose-300'
              : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:text-white'
          }`}
        >
          {micActive ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
          <span>{micActive ? (isFr ? 'Couper Micro RT' : 'Stop Live Mic') : (isFr ? 'Test Micro RT' : 'Live Mic RT')}</span>
        </button>
      </div>

      {/* Essentia Demo Module Tabs */}
      <div className="flex items-center gap-1 p-1 bg-[#0B0E14] rounded-lg border border-slate-800/80 overflow-x-auto">
        {(
          [
            ['overview', isFr ? 'Vue Globale' : 'Overview'],
            ['metering', 'Audio Metering'],
            ['mel', 'Mel-Spectrogram'],
            ['hpcp-pitch', 'HPCP Chroma & PitchYinFFT'],
            ['onsets', 'Onsets & Cue Grid'],
            ['mood-discogs', 'Mood & Discogs Tags'],
          ] as Array<[DemoTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setDemoTab(id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              demoTab === id
                ? 'bg-slate-800 text-amber-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* OVERVIEW */}
      {demoTab === 'overview' && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="p-3.5 rounded-lg bg-[#0B0E14] border border-slate-800/70">
            <div className="text-[11px] text-slate-400">Tempo & Rhythm</div>
            <div className="text-xl font-mono font-semibold text-amber-400 mt-1 tabular-nums">
              {analysis ? `${analysis.bpm} BPM` : '--'}
            </div>
            <div className="text-[11px] font-mono text-slate-500 mt-1">
              Danceability {analysis ? analysis.danceability.toFixed(2) : '--'}
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-[#0B0E14] border border-slate-800/70">
            <div className="text-[11px] text-slate-400">Camelot & Key</div>
            <div className="text-xl font-mono font-semibold text-sky-400 mt-1 tabular-nums">
              {analysis ? analysis.camelot : '--'}
            </div>
            <div className="text-[11px] font-mono text-slate-500 mt-1">
              {analysis ? `${analysis.key} ${analysis.scale} (${Math.round(analysis.keyStrength * 100)}%)` : '--'}
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-[#0B0E14] border border-slate-800/70">
            <div className="text-[11px] text-slate-400">Loudness & Peak</div>
            <div className="text-xl font-mono font-semibold text-emerald-400 mt-1 tabular-nums">
              {analysis ? `${analysis.loudnessDb} dB` : '--'}
            </div>
            <div className="text-[11px] font-mono text-slate-500 mt-1">
              Peak {analysis ? `${analysis.peakDb} dBFS` : '--'}
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-[#0B0E14] border border-slate-800/70">
            <div className="text-[11px] text-slate-400">Mood & Energy</div>
            <div className="text-base font-semibold text-slate-100 mt-1 truncate">
              {analysis ? analysis.primaryMood : '--'}
            </div>
            <div className="text-[11px] font-mono text-slate-500 mt-1">
              Energy {analysis ? `${analysis.energyScore}/10` : '--'} · {analysis?.cues?.length ?? 0} Cues
            </div>
          </div>
        </div>
      )}

      {/* AUDIO METERING */}
      {(demoTab === 'metering' || demoTab === 'overview') && (
        <div className="p-4 rounded-lg bg-[#0B0E14] border border-slate-800/70 flex flex-col gap-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-200 flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-emerald-400" />
              Audio Metering (RMS / Peak dBFS / ReplayGain / Dynamic Complexity)
            </span>
            <span className="font-mono text-slate-400 tabular-nums">
              RMS {activeRms.toFixed(3)} · Peak {activePeakDb.toFixed(1)} dBFS
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                <span>Signal RMS Level</span>
                <span className="font-mono tabular-nums">{Math.min(100, Math.round(activeRms * 300))}%</span>
              </div>
              <div className="h-2.5 rounded bg-slate-900 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-emerald-500 via-amber-400 to-rose-500 transition-all duration-75"
                  style={{ width: `${Math.min(100, Math.round(activeRms * 320))}%` }}
                />
              </div>
            </div>

            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                <span>Peak Headroom (-60 to 0 dBFS)</span>
                <span className="font-mono tabular-nums">{activePeakDb.toFixed(1)} dBFS</span>
              </div>
              <div className="h-2.5 rounded bg-slate-900 overflow-hidden">
                <div
                  className={`h-full transition-all duration-75 ${
                    activePeakDb > -1 ? 'bg-rose-500' : 'bg-sky-400'
                  }`}
                  style={{ width: `${Math.min(100, Math.max(2, ((activePeakDb + 60) / 60) * 100))}%` }}
                />
              </div>
            </div>
          </div>

          {analysis && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-1 text-[11px] font-mono text-slate-400 tabular-nums">
              <div>ReplayGain: {analysis.replayGainDb} dB</div>
              <div>Dynamic Complexity: {analysis.dynamicComplexity}</div>
              <div>Spectral Centroid: {analysis.spectralCentroid} Hz</div>
              <div>ZCR: {analysis.zeroCrossingRate}</div>
            </div>
          )}
        </div>
      )}

      {/* MEL SPECTROGRAM */}
      {(demoTab === 'mel' || demoTab === 'overview') && (
        <div className="p-4 rounded-lg bg-[#0B0E14] border border-slate-800/70 flex flex-col gap-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-200">
              Mel-Spectrogram (40 HTK Mel Bands · 20 Hz – 18 kHz)
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              {realtimeFrame ? 'RT Stream' : `${analysis?.melSpectrogram?.length ?? 0} frames`}
            </span>
          </div>
          <canvas
            ref={melCanvasRef}
            width={760}
            height={148}
            className="w-full h-36 rounded border border-slate-800/80"
          />
        </div>
      )}

      {/* HPCP CHROMA & PITCH YIN FFT */}
      {(demoTab === 'hpcp-pitch' || demoTab === 'overview') && (
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-8 p-4 rounded-lg bg-[#0B0E14] border border-slate-800/70">
            <div className="flex items-center justify-between text-xs mb-3">
              <span className="font-medium text-slate-200">HPCP 12-Bin Harmonic Chroma</span>
              <span className="font-mono text-sky-400">
                {analysis ? `${analysis.key} ${analysis.scale} · ${analysis.camelot}` : 'Live HPCP'}
              </span>
            </div>
            <div className="grid grid-cols-12 gap-1.5 items-end h-28">
              {HPCP_PITCH_CLASSES.map((note, idx) => {
                const val = activeHpcp[idx] || 0;
                const pct = Math.min(100, Math.max(4, Math.round(val * 100)));
                return (
                  <div key={note} className="flex flex-col items-center justify-end h-full gap-1">
                    <div className="w-full bg-slate-900 rounded-t h-20 flex items-end overflow-hidden">
                      <div
                        className="w-full bg-sky-400/90 transition-all duration-75 rounded-t"
                        style={{ height: `${pct}%` }}
                      />
                    </div>
                    <span className="text-[10px] font-mono text-slate-400">{note}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="md:col-span-4 p-4 rounded-lg bg-[#0B0E14] border border-slate-800/70 flex flex-col justify-between">
            <div>
              <div className="text-xs font-medium text-slate-200">PitchYinFFT</div>
              <div className="text-[11px] text-slate-500">Fundamental F0 & Confidence</div>
            </div>
            <div className="my-2">
              <div className="text-2xl font-mono font-semibold text-amber-400 tabular-nums">
                {activePitchHz > 0 ? `${activePitchHz.toFixed(1)} Hz` : '-- Hz'}
              </div>
              <div className="text-sm font-mono text-slate-200 mt-1">
                Note: <span className="text-sky-400">{activePitchNote}</span>
              </div>
            </div>
            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                <span>Pitch Confidence</span>
                <span className="font-mono">{Math.round(activePitchConf * 100)}%</span>
              </div>
              <div className="h-2 rounded bg-slate-900 overflow-hidden">
                <div
                  className="h-full bg-amber-400 transition-all duration-75"
                  style={{ width: `${Math.min(100, Math.round(activePitchConf * 100))}%` }}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ONSETS & CUE GRID */}
      {(demoTab === 'onsets' || demoTab === 'overview') && (
        <div className="p-4 rounded-lg bg-[#0B0E14] border border-slate-800/70 flex flex-col gap-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-200">
              Onset Detection & Auto DJ Cue Points
            </span>
            <span className="font-mono text-slate-400 tabular-nums">
              {analysis?.onsetTimes?.length ?? 0} transients · {analysis?.cues?.length ?? 0} cues
            </span>
          </div>
          <canvas
            ref={onsetCanvasRef}
            width={760}
            height={112}
            className="w-full h-28 rounded border border-slate-800/80"
          />
          {analysis?.cues && analysis.cues.length > 0 && (
            <div className="flex flex-wrap gap-3 text-xs font-mono">
              {analysis.cues.map((c) => (
                <div key={c.id} className="flex items-center gap-1.5 text-slate-300">
                  <span
                    className="w-2.5 h-2.5 rounded-sm inline-block"
                    style={{ backgroundColor: c.color }}
                  />
                  <span>{c.label}:</span>
                  <span className="text-slate-400">{c.time.toFixed(1)}s</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* MOOD & DISCOGS AUTO-TAGGING */}
      {(demoTab === 'mood-discogs' || demoTab === 'overview') && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="p-4 rounded-lg bg-[#0B0E14] border border-slate-800/70 flex flex-col gap-2.5">
            <div className="text-xs font-medium text-slate-200">
              Mood Classifiers (Acoustic Valence & Arousal)
            </div>
            {analysis ? (
              Object.entries(analysis.moods).map(([key, score]) => (
                <div key={key} className="flex items-center gap-2 text-xs">
                  <span className="w-20 capitalize text-slate-400">{key}</span>
                  <div className="flex-1 h-2 rounded bg-slate-900 overflow-hidden">
                    <div
                      className="h-full bg-amber-400"
                      style={{ width: `${Math.round(score * 100)}%` }}
                    />
                  </div>
                  <span className="w-10 text-right font-mono text-slate-300 tabular-nums">
                    {Math.round(score * 100)}%
                  </span>
                </div>
              ))
            ) : (
              <div className="text-xs text-slate-500">
                {isFr ? 'Aucune donnée de mood analysée' : 'Scan track to compute mood probabilities'}
              </div>
            )}
          </div>

          <div className="p-4 rounded-lg bg-[#0B0E14] border border-slate-800/70 flex flex-col gap-2.5">
            <div className="text-xs font-medium text-slate-200">
              Discogs Style & Auto-Tagging
            </div>
            {analysis ? (
              <>
                {analysis.discogsTags.map((tag) => (
                  <div key={tag.label} className="flex items-center gap-2 text-xs">
                    <span className="flex-1 text-slate-300 truncate">{tag.label}</span>
                    <div className="w-24 h-2 rounded bg-slate-900 overflow-hidden shrink-0">
                      <div
                        className="h-full bg-sky-400"
                        style={{ width: `${Math.round(tag.score * 100)}%` }}
                      />
                    </div>
                    <span className="w-10 text-right font-mono text-slate-300 tabular-nums">
                      {Math.round(tag.score * 100)}%
                    </span>
                  </div>
                ))}
                <div className="pt-2 border-t border-slate-800/70 text-[11px] font-mono text-slate-400">
                  HFC: {analysis.hfc} · Rolloff: {analysis.spectralRolloff} Hz · Flux: {analysis.spectralFlux}
                </div>
              </>
            ) : (
              <div className="text-xs text-slate-500">
                {isFr ? 'Aucune classification Discogs disponible' : 'Scan track to extract Discogs-style tags'}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
