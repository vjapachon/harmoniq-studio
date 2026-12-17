declare module 'essentia.js/dist/essentia-wasm.es.js' {
  export const EssentiaWASM: {
    ready?: Promise<unknown>;
    onRuntimeInitialized?: () => void;
    [key: string]: unknown;
  };
}

declare module 'essentia.js/dist/essentia.js-core.es.js' {
  export default class Essentia {
    constructor(wasmModule: unknown, isDebug?: boolean);
    version: string;
    arrayToVector(arr: Float32Array | number[]): unknown;
    vectorToArray(vec: unknown): Float32Array;
    delete(vec: unknown): void;
    Windowing(frame: unknown, normalized?: boolean, size?: number, type?: string, zeroPadding?: number, zeroPhase?: boolean): { frame: unknown };
    Spectrum(frame: unknown, size?: number): { spectrum: unknown };
    SpectralPeaks(spectrum: unknown, magnitudeThreshold?: number, maxFrequency?: number, maxPeaks?: number, minFrequency?: number, orderBy?: string, sampleRate?: number): { frequencies: unknown; magnitudes: unknown };
    HPCP(frequencies: unknown, magnitudes: unknown, bandPreset?: boolean, bandSplitFrequency?: number, harmonics?: number, maxFrequency?: number, maxShifted?: boolean, minFrequency?: number, nonLinear?: boolean, normalized?: string, referenceFrequency?: number, sampleRate?: number, size?: number, weightType?: string, windowSize?: number): { hpcp: unknown };
    MelBands(spectrum: unknown, highFrequencyBound?: number, inputSize?: number, log?: boolean, lowFrequencyBound?: number, normalize?: string, numberBands?: number, sampleRate?: number, type?: string, warpingFormula?: string, weighting?: string): { bands: unknown };
    BarkBands(spectrum: unknown, numberBands?: number, sampleRate?: number): { bands: unknown };
    PitchYinFFT(spectrum: unknown, frameSize?: number, interpolate?: boolean, maxFrequency?: number, minFrequency?: number, sampleRate?: number, tolerance?: number): { pitch: number; pitchConfidence: number };
    KeyExtractor(audio: unknown, averageDetuningCorrection?: boolean, frameSize?: number, hopSize?: number, hpcpSize?: number, maxFrequency?: number, maximumSpectralPeaks?: number, minFrequency?: number, pcpThreshold?: number, profileType?: string, sampleRate?: number, spectralPeaksThreshold?: number, tuningFrequency?: number, weightType?: string, windowType?: string): { key: string; scale: string; strength: number };
    PercivalBpmEstimator(signal: unknown, frameSize?: number, frameSizeOSS?: number, hopSize?: number, hopSizeOSS?: number, maxBPM?: number, minBPM?: number, sampleRate?: number): { bpm: number };
    RhythmExtractor(signal: unknown, frameHop?: number, frameSize?: number, hopSize?: number, lastBeatInterval?: number, maxTempo?: number, minTempo?: number, numberFrames?: number, sampleRate?: number, tempoHints?: unknown[], tolerance?: number, useBands?: boolean, useOnset?: boolean): { bpm: number; ticks: unknown; confidence: number; estimates: unknown; bpmIntervals: unknown };
    Danceability(signal: unknown, maxTau?: number, minTau?: number, sampleRate?: number, tauMultiplier?: number): { danceability: number; dfa: unknown };
    DynamicComplexity(signal: unknown, frameSize?: number, sampleRate?: number): { dynamicComplexity: number; loudness: number };
    Loudness(signal: unknown): { loudness: number };
    ReplayGain(signal: unknown, sampleRate?: number): { replayGain: number };
    RMS(array: unknown): { rms: number };
    Energy(array: unknown): { energy: number };
    ZeroCrossingRate(signal: unknown, threshold?: number): { zeroCrossingRate: number };
    HFC(spectrum: unknown, sampleRate?: number, type?: string): { hfc: number };
    RollOff(spectrum: unknown, cutoff?: number, sampleRate?: number): { rollOff: number };
    FlatnessDB(array: unknown): { flatnessDB: number };
    Flux(spectrum: unknown, halfRectify?: boolean): { flux: number };
    Centroid(array: unknown): { centroid: number };
    OnsetDetectionGlobal(signal: unknown, frameSize?: number, hopSize?: number, method?: string, sampleRate?: number): { onsetDetections: unknown };
    [key: string]: (...args: unknown[]) => unknown;
  }
}
