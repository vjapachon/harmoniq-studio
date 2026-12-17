import { EssentiaAnalysisResult, ScanOptionsConfig } from '../types/audio';
import {
  analyzeRealtimeBuffer,
  formatEssentiaError,
  getEssentiaInstance,
  RealtimeEssentiaFrame,
} from './essentiaCore';
import {
  essentiaWorkerPool,
  getHardwareThreads,
  getOptimalWorkerCount,
} from './essentiaWorkerPool';

export {
  analyzeRealtimeBuffer,
  formatEssentiaError,
  getEssentiaInstance,
  getHardwareThreads,
  getOptimalWorkerCount,
};
export type { RealtimeEssentiaFrame };

function linearResampleMono(mixed: Float32Array, srcRate: number, dstRate: number): Float32Array {
  if (srcRate === dstRate) return mixed;
  const ratio = srcRate / dstRate;
  const outLen = Math.max(1, Math.round(mixed.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = mixed[idx] ?? 0;
    const b = mixed[Math.min(mixed.length - 1, idx + 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function resampleToMono44100Fast(
  audioBuffer: AudioBuffer,
  analysisWindowSec: number,
  onLog?: (msg: string) => void
): { mono: Float32Array; sampleRate: number } {
  const targetRate = 44100;
  const fullLength = audioBuffer.length;
  const channels = audioBuffer.numberOfChannels;
  const srcRate = audioBuffer.sampleRate;

  if (!fullLength || !channels || !srcRate) {
    throw new Error(
      `[Resample] Invalid AudioBuffer (length=${fullLength}, ch=${channels}, sr=${srcRate})`
    );
  }

  // Extract centered analysis window BEFORE mixing/resampling to save memory & CPU on long tracks
  const windowSrcLen =
    analysisWindowSec > 0 && fullLength > Math.floor((analysisWindowSec + 2) * srcRate)
      ? Math.floor(analysisWindowSec * srcRate)
      : fullLength;
  const startIdx = fullLength > windowSrcLen ? Math.floor((fullLength - windowSrcLen) / 2) : 0;

  const mixed = new Float32Array(windowSrcLen);
  if (channels === 1) {
    mixed.set(audioBuffer.getChannelData(0).subarray(startIdx, startIdx + windowSrcLen));
  } else {
    const weight = 1 / channels;
    const chData: Float32Array[] = [];
    for (let ch = 0; ch < channels; ch++) {
      chData.push(audioBuffer.getChannelData(ch).subarray(startIdx, startIdx + windowSrcLen));
    }
    for (let i = 0; i < windowSrcLen; i++) {
      let sum = 0;
      for (let ch = 0; ch < channels; ch++) {
        sum += chData[ch][i];
      }
      mixed[i] = sum * weight;
    }
  }

  if (srcRate === targetRate) {
    return { mono: mixed, sampleRate: targetRate };
  }

  onLog?.(`Fast linear resample ${srcRate}Hz -> 44100Hz (${windowSrcLen} samples)`);
  return {
    mono: linearResampleMono(mixed, srcRate, targetRate),
    sampleRate: targetRate,
  };
}

export async function analyzeAudioBufferWithEssentia(
  audioBuffer: AudioBuffer,
  options: ScanOptionsConfig,
  onProgress?: (pct: number, stage: string) => void,
  onLog?: (msg: string) => void
): Promise<EssentiaAnalysisResult> {
  onProgress?.(10, 'Downmixing & resampling (44.1 kHz)');
  const { mono, sampleRate } = resampleToMono44100Fast(
    audioBuffer,
    options.analysisWindowSec,
    onLog
  );
  const fullDuration = audioBuffer.duration;
  return essentiaWorkerPool.analyze(mono, sampleRate, fullDuration, options, onProgress, onLog);
}

export async function runEssentiaSelfTest(
  threads?: number
): Promise<{ ok: boolean; logs: string[] }> {
  return essentiaWorkerPool.runSelfTest(threads);
}
