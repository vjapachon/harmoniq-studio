import Essentia from 'essentia.js/dist/essentia.js-core.es.js';
import { EssentiaWASM } from 'essentia.js/dist/essentia-wasm.es.js';
import { CuePoint, EssentiaAnalysisResult, ScanOptionsConfig } from '../types/audio';
import { hzToMidiNote, toCamelot } from '../utils/camelot';

let essentiaPromise: Promise<Essentia> | null = null;

interface EmscriptenModuleLike {
  calledRun?: boolean;
  onRuntimeInitialized?: () => void;
  onAbort?: (what: unknown) => void;
  getExceptionMessage?: (ptr: number) => string;
}

export function formatEssentiaError(err: unknown, stage: string): Error {
  if (err instanceof Error) {
    if (err.message.startsWith('[')) return err;
    return new Error(
      `[${stage}] ${err.name && err.name !== 'Error' ? `${err.name}: ` : ''}${err.message}`
    );
  }
  if (typeof err === 'number') {
    const mod = EssentiaWASM as unknown as EmscriptenModuleLike;
    let decoded = '';
    try {
      if (typeof mod.getExceptionMessage === 'function') {
        decoded = String(mod.getExceptionMessage(err) || '');
      }
    } catch {
      decoded = '';
    }
    return new Error(
      `[${stage}] Essentia WASM C++ exception (#${err}${decoded ? `: ${decoded}` : ''})`
    );
  }
  if (typeof err === 'string') {
    return new Error(`[${stage}] ${err}`);
  }
  return new Error(`[${stage}] ${String(err)}`);
}

export function getEssentiaInstance(): Promise<Essentia> {
  if (essentiaPromise) return essentiaPromise;

  essentiaPromise = new Promise<Essentia>((resolve, reject) => {
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      essentiaPromise = null;
      reject(formatEssentiaError(err, 'Essentia WASM Init'));
    };
    const instantiate = () => {
      if (settled) return;
      try {
        const instance = new Essentia(EssentiaWASM, false);
        settled = true;
        resolve(instance);
      } catch (err) {
        fail(err);
      }
    };

    try {
      const mod = EssentiaWASM as unknown as EmscriptenModuleLike;
      if (!mod) {
        fail('EssentiaWASM module is undefined');
        return;
      }
      if (mod.calledRun) {
        instantiate();
        return;
      }

      const prevInit = mod.onRuntimeInitialized;
      mod.onRuntimeInitialized = () => {
        if (typeof prevInit === 'function') prevInit();
        instantiate();
      };

      const prevAbort = mod.onAbort;
      mod.onAbort = (what: unknown) => {
        if (typeof prevAbort === 'function') prevAbort(what);
        fail(`WASM aborted: ${String(what)}`);
      };

      const started = Date.now();
      const poll = setInterval(() => {
        if (settled) {
          clearInterval(poll);
          return;
        }
        if ((EssentiaWASM as unknown as EmscriptenModuleLike).calledRun) {
          clearInterval(poll);
          instantiate();
          return;
        }
        if (Date.now() - started > 10000) {
          clearInterval(poll);
          fail('Timed out after 10s waiting for Essentia WASM runtime initialization');
        }
      }, 50);
    } catch (err) {
      fail(err);
    }
  });

  return essentiaPromise;
}

export function safeDelete(vec: unknown) {
  try {
    if (vec && typeof (vec as { delete?: () => void }).delete === 'function') {
      (vec as { delete: () => void }).delete();
    }
  } catch {
    // Ignore Emscripten handle cleanup errors
  }
}

function buildWaveformPeaks(mono: Float32Array, bins = 240): number[] {
  const peaks: number[] = [];
  const step = Math.max(1, Math.floor(mono.length / bins));
  let maxGlobal = 0.0001;
  for (let b = 0; b < bins; b++) {
    const start = b * step;
    const end = Math.min(mono.length, start + step);
    let peak = 0;
    for (let i = start; i < end; i++) {
      const v = Math.abs(mono[i]);
      if (v > peak) peak = v;
    }
    if (peak > maxGlobal) maxGlobal = peak;
    peaks.push(peak);
  }
  return peaks.map((p) => Number((p / maxGlobal).toFixed(3)));
}

function detectCuePoints(
  mono: Float32Array,
  duration: number,
  onsetTimes: number[]
): CuePoint[] {
  if (duration < 4) {
    return [{ id: 'cue-intro', label: 'Intro', time: 0, type: 'intro', color: '#10B981' }];
  }

  const segCount = Math.min(64, Math.max(16, Math.floor(duration / 2)));
  const segLen = Math.floor(mono.length / segCount);
  const segRms: number[] = [];
  for (let s = 0; s < segCount; s++) {
    let sumSq = 0;
    const start = s * segLen;
    const end = Math.min(mono.length, start + segLen);
    for (let i = start; i < end; i++) {
      sumSq += mono[i] * mono[i];
    }
    segRms.push(Math.sqrt(sumSq / Math.max(1, end - start)));
  }

  const maxRms = Math.max(...segRms, 0.0001);
  const normRms = segRms.map((v) => v / maxRms);

  let introTime = onsetTimes[0] ?? 0;
  for (let s = 0; s < segCount; s++) {
    if (normRms[s] >= 0.14) {
      introTime = (s / segCount) * duration;
      break;
    }
  }

  let drop1Idx = Math.floor(segCount * 0.2);
  let bestJump = -1;
  for (let s = 1; s < Math.floor(segCount * 0.6); s++) {
    const jump = normRms[s] - normRms[s - 1] * 0.65 + (normRms[s] > 0.65 ? 0.25 : 0);
    if (jump > bestJump) {
      bestJump = jump;
      drop1Idx = s;
    }
  }
  const drop1Time = (drop1Idx / segCount) * duration;

  let breakIdx = Math.floor(segCount * 0.5);
  let minValley = 999;
  for (let s = Math.floor(segCount * 0.35); s < Math.floor(segCount * 0.75); s++) {
    if (normRms[s] < minValley) {
      minValley = normRms[s];
      breakIdx = s;
    }
  }
  const breakTime = (breakIdx / segCount) * duration;

  let drop2Idx = Math.min(segCount - 2, breakIdx + 2);
  let maxAfter = -1;
  for (let s = breakIdx + 1; s < Math.floor(segCount * 0.9); s++) {
    if (normRms[s] > maxAfter) {
      maxAfter = normRms[s];
      drop2Idx = s;
    }
  }
  const drop2Time = (drop2Idx / segCount) * duration;

  let outroTime = Math.max(duration * 0.82, duration - 16);
  for (let s = segCount - 1; s > Math.floor(segCount * 0.7); s--) {
    if (normRms[s] >= 0.32) {
      outroTime = (s / segCount) * duration;
      break;
    }
  }

  const snapToOnset = (t: number) => {
    if (!onsetTimes.length) return Number(t.toFixed(2));
    let closest = t;
    let minDiff = 1.2;
    for (const o of onsetTimes) {
      const diff = Math.abs(o - t);
      if (diff < minDiff) {
        minDiff = diff;
        closest = o;
      }
    }
    return Number(closest.toFixed(2));
  };

  const cues: CuePoint[] = [
    { id: 'cue-intro', label: 'Intro', time: snapToOnset(introTime), type: 'intro', color: '#10B981' },
    { id: 'cue-drop1', label: 'Drop 1', time: snapToOnset(drop1Time), type: 'drop', color: '#F43F5E' },
    { id: 'cue-break', label: 'Breakdown', time: snapToOnset(breakTime), type: 'breakdown', color: '#38BDF8' },
    { id: 'cue-drop2', label: 'Drop 2', time: snapToOnset(drop2Time), type: 'drop', color: '#F59E0B' },
    { id: 'cue-outro', label: 'Outro', time: snapToOnset(outroTime), type: 'outro', color: '#94A3B8' },
  ];
  return cues.sort((a, b) => a.time - b.time);
}

function classifyMoodAndDiscogs(params: {
  bpm: number;
  danceability: number;
  scale: string;
  rms: number;
  dynamicComplexity: number;
  centroid: number;
  hfc: number;
  zcr: number;
  melBandsAvg: number[];
}) {
  const { bpm, danceability, scale, rms, dynamicComplexity, centroid, zcr, melBandsAvg } = params;
  const isMajor = scale.toLowerCase().includes('maj');

  const lowMel = melBandsAvg.slice(0, 10).reduce((a, b) => a + b, 0) / 10;
  const midMel = melBandsAvg.slice(10, 24).reduce((a, b) => a + b, 0) / 14;
  const highMel = melBandsAvg.slice(24, 40).reduce((a, b) => a + b, 0) / 16;
  const totalMel = Math.max(0.0001, lowMel + midMel + highMel);
  const bassRatio = lowMel / totalMel;
  const brightRatio = highMel / totalMel;

  const normBpm = Math.min(1, Math.max(0, (bpm - 70) / 110));
  const normDance = Math.min(1, Math.max(0, danceability / 2.2));
  const normEnergy = Math.min(1, Math.max(0, rms * 3.8));
  const normBright = Math.min(1, Math.max(0, centroid / 4500));

  const clamp01 = (v: number) => Number(Math.min(0.99, Math.max(0.05, v)).toFixed(2));

  const moods = {
    happy: clamp01((isMajor ? 0.52 : 0.22) + normDance * 0.28 + normBright * 0.16),
    aggressive: clamp01(normBpm * 0.35 + normEnergy * 0.35 + normBright * 0.25 + (isMajor ? 0 : 0.12)),
    relaxed: clamp01((1 - normBpm) * 0.42 + (1 - normEnergy) * 0.35 + (1 - zcr * 4) * 0.2),
    sad: clamp01((isMajor ? 0.15 : 0.48) + (1 - normBpm) * 0.25 + (1 - normBright) * 0.2),
    party: clamp01(normDance * 0.48 + normEnergy * 0.32 + (bpm >= 118 && bpm <= 136 ? 0.18 : 0.05)),
    electronic: clamp01(bassRatio * 0.45 + normDance * 0.32 + (dynamicComplexity < 6 ? 0.22 : 0.08)),
    acoustic: clamp01((1 - normDance) * 0.3 + (dynamicComplexity / 12) * 0.42 + (1 - bassRatio) * 0.22),
  };

  const moodEntries = [
    { name: 'Party / Peak', score: moods.party },
    { name: 'Aggressive / Driving', score: moods.aggressive },
    { name: 'Happy / Uplifting', score: moods.happy },
    { name: 'Relaxed / Deep', score: moods.relaxed },
    { name: 'Melancholic / Dark', score: moods.sad },
  ].sort((a, b) => b.score - a.score);

  const discogsCandidates: Array<{ label: string; score: number }> = [
    {
      label: 'Electronic · Techno / Peak Time',
      score:
        (bpm >= 128 && bpm <= 148 ? 0.5 : 0.15) +
        moods.electronic * 0.25 +
        moods.aggressive * 0.2 +
        (isMajor ? 0 : 0.08),
    },
    {
      label: 'Electronic · Deep House / Tech House',
      score:
        (bpm >= 118 && bpm <= 129 ? 0.52 : 0.14) +
        moods.party * 0.25 +
        moods.electronic * 0.2 +
        bassRatio * 0.12,
    },
    {
      label: 'Electronic · Drum & Bass / Jungle',
      score: (bpm >= 160 && bpm <= 185 ? 0.62 : 0.08) + moods.electronic * 0.22 + brightRatio * 0.15,
    },
    {
      label: 'Electronic · Trance / Melodic',
      score: (bpm >= 132 && bpm <= 145 ? 0.4 : 0.12) + moods.happy * 0.28 + normBright * 0.2,
    },
    {
      label: 'Electronic · Ambient / Downtempo',
      score: (bpm < 110 ? 0.45 : 0.1) + moods.relaxed * 0.35 + (1 - normDance) * 0.18,
    },
    {
      label: 'Hip-Hop / Trap / Bass',
      score: (bpm >= 75 && bpm <= 108 ? 0.44 : 0.12) + bassRatio * 0.38 + (isMajor ? 0 : 0.12),
    },
    {
      label: 'Funk / Disco / Nu-Disco',
      score: (bpm >= 110 && bpm <= 124 ? 0.42 : 0.12) + moods.happy * 0.3 + moods.party * 0.22,
    },
  ]
    .map((item) => ({ label: item.label, score: clamp01(item.score) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  const energyScore = Math.min(
    10,
    Math.max(1, Math.round((normEnergy * 0.55 + normDance * 0.25 + normBpm * 0.2) * 10))
  );

  return {
    moods,
    primaryMood: moodEntries[0].name,
    energyScore,
    discogsTags: discogsCandidates,
    primaryGenre: discogsCandidates[0].label,
  };
}

export async function analyzeMonoWithEssentia(
  rawMono: Float32Array,
  sampleRate: number,
  fullDuration: number,
  options: ScanOptionsConfig,
  onProgress?: (pct: number, stage: string) => void,
  onLog?: (msg: string) => void
): Promise<EssentiaAnalysisResult> {
  const log = (msg: string) => onLog?.(msg);
  let currentStage = 'Init Essentia WASM';

  try {
    onProgress?.(16, 'Initializing Essentia WASM');
    const essentia = await getEssentiaInstance();
    log(`Essentia WASM ready (v${essentia.version || 'unknown'})`);

    const mono =
      rawMono.length >= 4096
        ? rawMono
        : (() => {
            const padded = new Float32Array(4096);
            padded.set(rawMono);
            return padded;
          })();

    const windowSamples =
      options.analysisWindowSec > 0 && mono.length > options.analysisWindowSec * sampleRate
        ? Math.floor(options.analysisWindowSec * sampleRate)
        : mono.length;
    const startOffset =
      mono.length > windowSamples ? Math.floor((mono.length - windowSamples) / 2) : 0;
    const slice = mono.subarray(startOffset, startOffset + windowSamples);

    // Focused 45s centered sub-slice for heavy extractors (KeyExtractor / Danceability) to ~2x scan speed
    const fastSamples = Math.min(slice.length, Math.floor(45 * sampleRate));
    const fastOffset = slice.length > fastSamples ? Math.floor((slice.length - fastSamples) / 2) : 0;
    const fastSlice = slice.subarray(fastOffset, fastOffset + fastSamples);

    log(
      `Analysis window: ${slice.length} samples (${(slice.length / sampleRate).toFixed(1)}s @ ${sampleRate}Hz)`
    );

    const waveformPeaks = buildWaveformPeaks(mono, 240);

    let vectorSlice: unknown = null;
    let vectorFast: unknown = null;
    try {
      currentStage = 'WASM arrayToVector';
      vectorSlice = essentia.arrayToVector(slice);
      vectorFast = fastSlice.length === slice.length ? vectorSlice : essentia.arrayToVector(fastSlice);

      // 1. Audio Metering
      let rms = 0;
      let peakDb = -60;
      let loudnessDb = -18;
      let replayGainDb = 0;
      let dynamicComplexity = 4.5;
      let zeroCrossingRate = 0.05;

      if (options.audioMetering) {
        currentStage = 'Audio Metering';
        onProgress?.(28, 'Audio metering (RMS, Loudness, ReplayGain)');
        let maxSample = 0.00001;
        for (let i = 0; i < mono.length; i++) {
          const a = Math.abs(mono[i]);
          if (a > maxSample) maxSample = a;
        }
        peakDb = Number((20 * Math.log10(maxSample)).toFixed(2));
        try {
          rms = Number((essentia.RMS(vectorSlice) as { rms: number }).rms.toFixed(4));
        } catch (e) {
          log(`Warning RMS: ${formatEssentiaError(e, 'RMS').message}`);
        }
        try {
          zeroCrossingRate = Number(
            (essentia.ZeroCrossingRate(vectorSlice) as { zeroCrossingRate: number }).zeroCrossingRate.toFixed(4)
          );
        } catch (e) {
          log(`Warning ZeroCrossingRate: ${formatEssentiaError(e, 'ZCR').message}`);
        }
        try {
          const rg = essentia.ReplayGain(vectorFast, sampleRate) as { replayGain: number };
          replayGainDb = Number((rg.replayGain || 0).toFixed(2));
          loudnessDb = Number((-18 - replayGainDb).toFixed(2));
        } catch {
          loudnessDb = Number((20 * Math.log10(Math.max(0.0001, rms)) - 0.7).toFixed(2));
        }
        try {
          const dc = essentia.DynamicComplexity(vectorFast, 8820, sampleRate) as {
            dynamicComplexity: number;
            loudness: number;
          };
          dynamicComplexity = Number((dc.dynamicComplexity || 4.5).toFixed(2));
        } catch {
          // Keep default
        }
      }

      // 2. BPM & Rhythm
      let bpm = 120;
      let bpmConfidence = 0.82;
      let danceability = 1.2;
      if (options.bpmAndRhythm) {
        currentStage = 'BPM & Danceability';
        onProgress?.(46, 'Estimating BPM & rhythmic danceability');
        try {
          const percival = essentia.PercivalBpmEstimator(
            vectorSlice,
            1024,
            2048,
            128,
            128,
            210,
            60,
            sampleRate
          ) as { bpm: number };
          bpm = Number((percival.bpm || 120).toFixed(1));
        } catch (e) {
          log(`Warning PercivalBpmEstimator: ${formatEssentiaError(e, 'BPM').message}`);
          bpm = 120;
        }
        try {
          const dance = essentia.Danceability(vectorFast, 8800, 310, sampleRate, 1.1) as {
            danceability: number;
            dfa: unknown;
          };
          danceability = Number((dance.danceability || 1.2).toFixed(3));
          safeDelete(dance.dfa);
          bpmConfidence = Number(Math.min(0.98, Math.max(0.55, danceability / 1.9)).toFixed(2));
        } catch {
          // Fallback confidence
        }
      }

      // 3. Key & Camelot
      let key = 'A';
      let scale = 'minor';
      let keyStrength = 0.75;
      if (options.keyAndCamelot) {
        currentStage = 'KeyExtractor';
        onProgress?.(62, 'Extracting harmonic Key & Camelot');
        try {
          const keyRes = essentia.KeyExtractor(
            vectorFast,
            true,
            4096,
            2048,
            12,
            3500,
            60,
            40,
            0.2,
            options.keyProfile,
            sampleRate,
            0.0001,
            440,
            'cosine',
            'hann'
          ) as { key: string; scale: string; strength: number };
          key = keyRes.key || 'A';
          scale = keyRes.scale || 'minor';
          keyStrength = Number((keyRes.strength || 0.75).toFixed(2));
        } catch (e) {
          log(`Warning KeyExtractor: ${formatEssentiaError(e, 'KeyExtractor').message}`);
        }
      }
      const { camelot, openKey } = toCamelot(key, scale);

      // 4. Frame-level Spectral, HPCP, MelSpectrogram, PitchYinFFT, Onsets
      const runMel = Boolean(options.melSpectrogram || options.moodAndDiscogs);
      const runHpcp = Boolean(options.hpcpAndPitch);
      const runSpectralStats = Boolean(options.onsetsAndCues || options.moodAndDiscogs);
      const runFrameLoop = runMel || runHpcp || runSpectralStats;

      const hpcpAccum = new Array(12).fill(0);
      const melAccum = new Array(40).fill(0);
      const melSpectrogram: number[][] = [];
      const pitchSamples: Array<{ hz: number; conf: number }> = [];
      const fluxValues: Array<{ time: number; flux: number }> = [];
      let centroidSum = 0;
      let rolloffSum = 0;
      let hfcSum = 0;
      let framesProcessed = 0;
      let frameErrorLogged = false;

      if (runFrameLoop) {
        currentStage = 'Spectral Frame Loop';
        onProgress?.(76, 'Computing Mel-Spectrogram, HPCP, Pitch & Onsets');
        const frameSize = 2048;
        const totalFramesTarget = 96;
        const hop = Math.max(frameSize, Math.floor((mono.length - frameSize) / totalFramesTarget));

        for (let pos = 0; pos + frameSize <= mono.length && framesProcessed < totalFramesTarget; pos += hop) {
          const frameArr = mono.subarray(pos, pos + frameSize);
          const frameVec = essentia.arrayToVector(frameArr);
          let winOut: { frame: unknown } | null = null;
          let specOut: { spectrum: unknown } | null = null;
          let peaksOut: { frequencies: unknown; magnitudes: unknown } | null = null;
          let hpcpOut: { hpcp: unknown } | null = null;
          let melOut: { bands: unknown } | null = null;

          try {
            currentStage = `Frame #${framesProcessed} Windowing/Spectrum`;
            winOut = essentia.Windowing(frameVec, true, frameSize, 'hann', 0, true);
            specOut = essentia.Spectrum(winOut.frame, frameSize);

            if (runMel) {
              try {
                currentStage = `Frame #${framesProcessed} MelBands`;
                melOut = essentia.MelBands(
                  specOut.spectrum,
                  Math.min(18000, sampleRate * 0.45),
                  frameSize / 2 + 1,
                  true,
                  20,
                  'unit_sum',
                  40,
                  sampleRate
                );
                const melArr = Array.from(essentia.vectorToArray(melOut.bands));
                if (options.melSpectrogram) {
                  melSpectrogram.push(melArr.map((v) => Number(v.toFixed(3))));
                }
                for (let i = 0; i < 40 && i < melArr.length; i++) {
                  melAccum[i] += melArr[i];
                }
              } catch (e) {
                if (!frameErrorLogged) {
                  frameErrorLogged = true;
                  log(`Warning MelBands: ${formatEssentiaError(e, 'MelBands').message}`);
                }
              }
            }

            if (runHpcp) {
              try {
                currentStage = `Frame #${framesProcessed} SpectralPeaks/HPCP`;
                peaksOut = essentia.SpectralPeaks(
                  specOut.spectrum,
                  0.0001,
                  4500,
                  60,
                  40,
                  'magnitude',
                  sampleRate
                );
                hpcpOut = essentia.HPCP(
                  peaksOut.frequencies,
                  peaksOut.magnitudes,
                  true,
                  500,
                  4,
                  4500,
                  false,
                  40,
                  false,
                  'unitMax',
                  440,
                  sampleRate,
                  12,
                  'squaredCosine',
                  1
                );
                const hpcpArr = essentia.vectorToArray(hpcpOut.hpcp);
                for (let i = 0; i < 12; i++) {
                  hpcpAccum[i] += hpcpArr[i] || 0;
                }
              } catch (e) {
                if (!frameErrorLogged) {
                  frameErrorLogged = true;
                  log(`Warning HPCP: ${formatEssentiaError(e, 'HPCP').message}`);
                }
              }

              try {
                const pitchRes = essentia.PitchYinFFT(
                  specOut.spectrum,
                  frameSize,
                  true,
                  1200,
                  45,
                  sampleRate,
                  0.15
                );
                if (pitchRes.pitch > 30 && pitchRes.pitchConfidence > 0.25) {
                  pitchSamples.push({ hz: pitchRes.pitch, conf: pitchRes.pitchConfidence });
                }
              } catch {
                // Skip silent/unvoiced frame
              }
            }

            if (runSpectralStats) {
              try {
                currentStage = `Frame #${framesProcessed} Flux/HFC/RollOff/Centroid`;
                const fluxRes = essentia.Flux(specOut.spectrum, true);
                fluxValues.push({ time: pos / sampleRate, flux: fluxRes.flux || 0 });
                if (options.moodAndDiscogs) {
                  const hfcRes = essentia.HFC(specOut.spectrum, sampleRate, 'Masri');
                  const rollRes = essentia.RollOff(specOut.spectrum, 0.85, sampleRate);
                  const centRes = essentia.Centroid(specOut.spectrum);
                  hfcSum += hfcRes.hfc || 0;
                  rolloffSum += rollRes.rollOff || 0;
                  centroidSum += (centRes.centroid || 0) * (sampleRate / 2);
                }
              } catch (e) {
                if (!frameErrorLogged) {
                  frameErrorLogged = true;
                  log(`Warning Spectral: ${formatEssentiaError(e, 'Spectral').message}`);
                }
              }
            }
            framesProcessed++;
          } finally {
            safeDelete(hpcpOut?.hpcp);
            safeDelete(melOut?.bands);
            safeDelete(peaksOut?.frequencies);
            safeDelete(peaksOut?.magnitudes);
            safeDelete(specOut?.spectrum);
            safeDelete(winOut?.frame);
            safeDelete(frameVec);
          }
        }
      }

      const nFrames = Math.max(1, framesProcessed);
      const hpcpAvg = hpcpAccum.map((v) => Number((v / nFrames).toFixed(3)));
      const hpcpMax = Math.max(...hpcpAvg, 0.0001);
      const hpcpNorm = hpcpAvg.map((v) => Number((v / hpcpMax).toFixed(3)));

      const melBandsAvg = melAccum.map((v) => Number((v / nFrames).toFixed(3)));

      let pitchHz = 0;
      let pitchConfidence = 0;
      if (pitchSamples.length > 0) {
        pitchSamples.sort((a, b) => b.conf - a.conf);
        const top = pitchSamples.slice(0, Math.max(1, Math.floor(pitchSamples.length * 0.3)));
        pitchHz = Number((top.reduce((s, p) => s + p.hz, 0) / top.length).toFixed(1));
        pitchConfidence = Number((top.reduce((s, p) => s + p.conf, 0) / top.length).toFixed(2));
      }

      currentStage = 'Onsets & Cues';
      const meanFlux = fluxValues.reduce((s, f) => s + f.flux, 0) / Math.max(1, fluxValues.length);
      const onsetTimes: number[] = [];
      if (options.onsetsAndCues) {
        for (let i = 1; i < fluxValues.length - 1; i++) {
          const cur = fluxValues[i];
          if (
            cur.flux > meanFlux * 1.45 &&
            cur.flux >= fluxValues[i - 1].flux &&
            cur.flux >= fluxValues[i + 1].flux
          ) {
            if (onsetTimes.length === 0 || cur.time - onsetTimes[onsetTimes.length - 1] > 0.35) {
              onsetTimes.push(Number(cur.time.toFixed(2)));
            }
          }
        }
      }

      const cues = options.onsetsAndCues
        ? detectCuePoints(mono, fullDuration, onsetTimes)
        : [];

      const spectralCentroid = Number((centroidSum / nFrames).toFixed(1));
      const spectralRolloff = Number((rolloffSum / nFrames).toFixed(1));
      const spectralFlux = Number(meanFlux.toFixed(4));
      const hfc = Number((hfcSum / nFrames).toFixed(2));

      let moods = {
        happy: 0.5,
        aggressive: 0.3,
        relaxed: 0.3,
        sad: 0.2,
        party: 0.5,
        electronic: 0.7,
        acoustic: 0.1,
      };
      let primaryMood = '';
      let energyScore = 5;
      let discogsTags: Array<{ label: string; score: number }> = [];
      let primaryGenre = '';

      if (options.moodAndDiscogs) {
        currentStage = 'Mood & Discogs Classification';
        onProgress?.(92, 'Running Mood & Discogs style classification');
        const cls = classifyMoodAndDiscogs({
          bpm,
          danceability,
          scale,
          rms,
          dynamicComplexity,
          centroid: spectralCentroid,
          hfc,
          zcr: zeroCrossingRate,
          melBandsAvg,
        });
        moods = cls.moods;
        primaryMood = cls.primaryMood;
        energyScore = cls.energyScore;
        discogsTags = cls.discogsTags;
        primaryGenre = cls.primaryGenre;
      }

      onProgress?.(100, 'Complete');
      log(`Scan complete: ${bpm} BPM, ${camelot} (${key} ${scale}), ${framesProcessed} spectral frames`);

      return {
        bpm,
        bpmConfidence,
        danceability,
        key,
        scale,
        keyStrength,
        camelot,
        openKey,
        loudnessDb,
        replayGainDb,
        rms,
        peakDb,
        dynamicComplexity,
        zeroCrossingRate,
        spectralCentroid,
        spectralRolloff,
        spectralFlux,
        hfc,
        pitchHz,
        pitchNote: hzToMidiNote(pitchHz),
        pitchConfidence,
        hpcp: hpcpNorm,
        melBandsAvg,
        melSpectrogram,
        waveformPeaks,
        onsetTimes,
        cues,
        moods,
        primaryMood,
        energyScore,
        discogsTags,
        primaryGenre,
        analyzedAt: new Date().toISOString(),
        duration: fullDuration,
        sampleRate,
      };
    } finally {
      if (vectorFast && vectorFast !== vectorSlice) {
        safeDelete(vectorFast);
      }
      safeDelete(vectorSlice);
    }
  } catch (err) {
    throw formatEssentiaError(err, currentStage);
  }
}

export async function runEssentiaSelfTestCore(label = 'Thread'): Promise<{ ok: boolean; logs: string[] }> {
  const logs: string[] = [];
  try {
    const mod = EssentiaWASM as unknown as EmscriptenModuleLike;
    logs.push(`[${label}] EssentiaWASM typeof=${typeof EssentiaWASM}, calledRun=${String(mod?.calledRun)}`);
    const essentia = await getEssentiaInstance();
    logs.push(`[${label}] Essentia initialized OK (version=${essentia.version || 'n/a'})`);

    const sr = 44100;
    const len = sr * 2;
    const arr = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      arr[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sr);
    }
    const vec = essentia.arrayToVector(arr);
    try {
      const rms = (essentia.RMS(vec) as { rms: number }).rms;
      const keyRes = essentia.KeyExtractor(
        vec,
        true,
        4096,
        2048,
        12,
        3500,
        60,
        40,
        0.2,
        'edma',
        sr,
        0.0001,
        440,
        'cosine',
        'hann'
      ) as { key: string; scale: string };
      const fv = essentia.arrayToVector(arr.subarray(0, 2048));
      const w = essentia.Windowing(fv, true, 2048, 'hann', 0, true);
      const s = essentia.Spectrum(w.frame, 2048);
      const mel = essentia.MelBands(
        s.spectrum,
        Math.min(18000, sr * 0.45),
        1025,
        true,
        20,
        'unit_sum',
        40,
        sr
      );
      logs.push(
        `[${label}] DSP OK: RMS=${rms.toFixed(4)}, Key=${keyRes.key} ${keyRes.scale}, MelBands=${essentia.vectorToArray(mel.bands).length}`
      );
      safeDelete(mel.bands);
      safeDelete(s.spectrum);
      safeDelete(w.frame);
      safeDelete(fv);
    } finally {
      safeDelete(vec);
    }
    return { ok: true, logs };
  } catch (err) {
    const formatted = formatEssentiaError(err, `${label} SelfTest`);
    logs.push(`[${label}] FAIL: ${formatted.message}`);
    return { ok: false, logs };
  }
}

export interface RealtimeEssentiaFrame {
  rms: number;
  peakDb: number;
  zcr: number;
  hpcp: number[];
  melBands: number[];
  pitchHz: number;
  pitchNote: string;
  pitchConfidence: number;
  flux: number;
  onsetDetected: boolean;
}

export async function analyzeRealtimeBuffer(
  timeDomain: Float32Array,
  sampleRate: number,
  prevFluxRef: { value: number }
): Promise<RealtimeEssentiaFrame> {
  const essentia = await getEssentiaInstance();
  const size = timeDomain.length;
  const vec = essentia.arrayToVector(timeDomain);
  let winOut: { frame: unknown } | null = null;
  let specOut: { spectrum: unknown } | null = null;
  let peaksOut: { frequencies: unknown; magnitudes: unknown } | null = null;
  let hpcpOut: { hpcp: unknown } | null = null;
  let melOut: { bands: unknown } | null = null;

  try {
    let maxAbs = 0.00001;
    for (let i = 0; i < size; i++) {
      const a = Math.abs(timeDomain[i]);
      if (a > maxAbs) maxAbs = a;
    }
    const peakDb = 20 * Math.log10(maxAbs);
    const rms = (essentia.RMS(vec) as { rms: number }).rms || 0;
    const zcr = (essentia.ZeroCrossingRate(vec) as { zeroCrossingRate: number }).zeroCrossingRate || 0;

    winOut = essentia.Windowing(vec, true, size, 'hann', 0, true);
    specOut = essentia.Spectrum(winOut.frame, size);

    melOut = essentia.MelBands(
      specOut.spectrum,
      Math.min(18000, sampleRate * 0.45),
      size / 2 + 1,
      true,
      20,
      'unit_sum',
      40,
      sampleRate
    );
    const melBands = Array.from(essentia.vectorToArray(melOut.bands));

    peaksOut = essentia.SpectralPeaks(specOut.spectrum, 0.0001, 4500, 48, 40, 'magnitude', sampleRate);
    hpcpOut = essentia.HPCP(
      peaksOut.frequencies,
      peaksOut.magnitudes,
      true,
      500,
      4,
      4500,
      false,
      40,
      false,
      'unitMax',
      440,
      sampleRate,
      12,
      'squaredCosine',
      1
    );
    const hpcp = Array.from(essentia.vectorToArray(hpcpOut.hpcp));

    const pitchRes = essentia.PitchYinFFT(specOut.spectrum, size, true, 1200, 45, sampleRate, 0.18);
    const fluxRes = essentia.Flux(specOut.spectrum, true);
    const flux = fluxRes.flux || 0;
    const onsetDetected = flux > Math.max(0.08, prevFluxRef.value * 1.75);
    prevFluxRef.value = prevFluxRef.value * 0.8 + flux * 0.2;

    return {
      rms,
      peakDb,
      zcr,
      hpcp,
      melBands,
      pitchHz: pitchRes.pitch || 0,
      pitchNote: hzToMidiNote(pitchRes.pitch || 0),
      pitchConfidence: pitchRes.pitchConfidence || 0,
      flux,
      onsetDetected,
    };
  } finally {
    safeDelete(hpcpOut?.hpcp);
    safeDelete(melOut?.bands);
    safeDelete(peaksOut?.frequencies);
    safeDelete(peaksOut?.magnitudes);
    safeDelete(specOut?.spectrum);
    safeDelete(winOut?.frame);
    safeDelete(vec);
  }
}
