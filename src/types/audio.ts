export type AppPage = 'import' | 'process' | 'tagger' | 'options';

export type TrackSource = 'navidrome' | 'local-handle' | 'local-file' | 'server-fs' | 'reference';

export type ScanStatus = 'idle' | 'queued' | 'scanning' | 'done' | 'error';

export type RenameStatus =
  | 'pending'
  | 'already-compliant'
  | 'ready'
  | 'needs-tags-only'
  | 'needs-rename-only'
  | 'applied'
  | 'error';

export interface CuePoint {
  id: string;
  label: string;
  time: number; // seconds
  type: 'intro' | 'drop' | 'breakdown' | 'outro' | 'hot';
  color: string;
}

export interface TagMetadata {
  title: string;
  artist: string;
  album: string;
  year: string;
  trackNumber: string;
  trackId: string;
  bpm: string;
  initialKey: string;
  camelotKey: string;
  genre: string;
  mood: string;
  comment: string;
  energy?: string;
}

export interface EssentiaAnalysisResult {
  bpm: number;
  bpmConfidence: number;
  danceability: number;
  key: string;
  scale: string;
  keyStrength: number;
  camelot: string;
  openKey: string;
  loudnessDb: number;
  replayGainDb: number;
  rms: number;
  peakDb: number;
  dynamicComplexity: number;
  zeroCrossingRate: number;
  spectralCentroid: number;
  spectralRolloff: number;
  spectralFlux: number;
  hfc: number;
  pitchHz: number;
  pitchNote: string;
  pitchConfidence: number;
  hpcp: number[]; // 12 bins A..G#
  melBandsAvg: number[]; // 40 bins
  melSpectrogram: number[][]; // frames x 40
  waveformPeaks: number[]; // ~240 normalized peaks
  onsetTimes: number[]; // seconds
  cues: CuePoint[];
  moods: {
    happy: number;
    aggressive: number;
    relaxed: number;
    sad: number;
    party: number;
    electronic: number;
    acoustic: number;
  };
  primaryMood: string;
  energyScore: number; // 1..10
  discogsTags: Array<{ label: string; score: number }>;
  primaryGenre: string;
  analyzedAt: string;
  duration: number;
  sampleRate: number;
}

export interface AudioTrackItem {
  id: string;
  source: TrackSource;
  originalFilename: string;
  extension: string; // .mp3, .flac, .wav, etc.
  directoryPath: string; // original directory path or handle breadcrumb
  filePath?: string; // full server path when source === 'server-fs' or mapped navidrome
  navidromeId?: string;
  navidromeCoverArtId?: string;
  navidromePath?: string; // relative path reported by Navidrome
  fileObject?: File;
  fileHandle?: FileSystemFileHandle;
  dirHandle?: FileSystemDirectoryHandle;
  duration: number; // seconds
  bitrate?: number;
  sampleRate?: number;
  formatLabel: string;
  existingTags: TagMetadata;
  analysis?: EssentiaAnalysisResult;
  scanStatus: ScanStatus;
  scanProgress: number; // 0..100
  scanStage?: string;
  scanError?: string;
  scanLogs?: string[];
  renameStatus: RenameStatus;
  proposedTags?: TagMetadata;
  proposedFilename?: string;
  applyMessage?: string;
}

export interface ScanOptionsConfig {
  bpmAndRhythm: boolean;
  keyAndCamelot: boolean;
  onsetsAndCues: boolean;
  audioMetering: boolean;
  hpcpAndPitch: boolean;
  melSpectrogram: boolean;
  moodAndDiscogs: boolean;
  keyProfile: 'edma' | 'krumhansl' | 'temperley';
  analysisWindowSec: number; // 0 = full track, else e.g. 90s
  threads?: number; // 0/undefined = auto CPU cores
  smartSkipExisting?: boolean; // skip analyzing BPM/Key already detected in filename or tags
}

export type TagMergePolicy = 'fill-missing' | 'overwrite-all';
export type TagApplyMode = 'tags-and-rename' | 'tags-only' | 'rename-only';

export type SkipProcessedCriteria =
  | 'name-camelot-bpm'
  | 'name-camelot-bpm-energy'
  | 'tags-camelot-bpm'
  | 'name-or-tags-complete';

export type SkipProcessedAction = 'uncheck' | 'exclude';

export interface SkipProcessedConfig {
  enabled: boolean;
  criteria: SkipProcessedCriteria;
  action: SkipProcessedAction;
}

export interface RenameTemplateConfig {
  template: string; // e.g. "{camelot} - {bpm} - {track} - {id} - {artist} - {album} - {year} - {title}"
  trackPadding: number; // e.g. 2 -> 01
  bpmRound: 'integer' | 'decimal';
  sanitizeChars: boolean;
  mergePolicy: TagMergePolicy;
  writeId3ToWav: boolean;
  writeCamelotToInitialKey: boolean;
  embedMoodInComment: boolean;
  dedupeKeyBpmInName?: boolean;
  applyMode?: TagApplyMode;
}

export interface NavidromeConfig {
  url: string;
  username: string;
  password: string;
  connected: boolean;
  serverVersion?: string;
  localRootMapping: string; // e.g. /mnt/ssd/music mapped to Navidrome root
}

export interface AppSettings {
  language: 'fr' | 'en';
  serverRoots: string[];
  navidrome: NavidromeConfig;
  scanOptions: ScanOptionsConfig;
  renameConfig: RenameTemplateConfig;
  skipProcessed?: SkipProcessedConfig;
  audiomuseUrl: string;
  rekordboxCompatibility: 'cdj-3000' | 'cdj-2000nxs2' | 'standard';
}
