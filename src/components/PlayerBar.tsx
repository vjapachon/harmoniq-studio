import React, { useEffect, useRef, useState } from 'react';
import {
  BookmarkPlus,
  FastForward,
  Pause,
  Play,
  Rewind,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AudioTrackItem, CuePoint } from '../types/audio';
import {
  decodeTrackAudioBuffer,
  formatDuration,
  getPlaybackCandidates,
  PlaybackCandidate,
} from '../services/trackLoader';
import { analyzeRealtimeBuffer, RealtimeEssentiaFrame } from '../services/essentiaEngine';

function audioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels || 1);
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = length * blockAlign;
  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([out], { type: 'audio/wav' });
}

interface PlayerBarProps {
  track: AudioTrackItem | null;
  suspendTrackId?: string | null;
  onAddCuePoint: (trackId: string, cue: CuePoint) => void;
  onRealtimeFrame: (frame: RealtimeEssentiaFrame | null) => void;
  micActive: boolean;
  isFr: boolean;
}

export const PlayerBar: React.FC<PlayerBarProps> = ({
  track,
  suspendTrackId,
  onAddCuePoint,
  onRealtimeFrame,
  micActive,
  isFr,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const fluxRef = useRef<{ value: number }>({ value: 0 });

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const candidatesRef = useRef<PlaybackCandidate[]>([]);
  const candidateIdxRef = useRef(0);
  const wavFallbackTriedRef = useRef(false);
  const revokableUrlsRef = useRef<string[]>([]);
  const activeLoadSeqRef = useRef(0);

  const isSuspendedForWrite = Boolean(track && suspendTrackId && track.id === suspendTrackId);

  // Load track URL into <audio> using RAM-buffered blobs for local files so disk files are never locked
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const mySeq = ++activeLoadSeqRef.current;
    let cancelled = false;
    setPlaybackError(null);
    if (!isSuspendedForWrite) {
      setCurrentTime(0);
    }
    wavFallbackTriedRef.current = false;
    candidateIdxRef.current = 0;

    const cleanupUrls = () => {
      for (const u of revokableUrlsRef.current) {
        URL.revokeObjectURL(u);
      }
      revokableUrlsRef.current = [];
    };

    if (!track || isSuspendedForWrite) {
      cleanupUrls();
      candidatesRef.current = [];
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      setIsPlaying(false);
      if (!track) setDuration(0);
      return;
    }

    const startPlayback = async () => {
      cleanupUrls();
      const candidates: PlaybackCandidate[] = [];

      // Copy local file bytes into an in-memory Blob so <audio> never locks or caches disk handle state
      if (track.fileHandle) {
        try {
          const freshFile = await track.fileHandle.getFile();
          const buf = await freshFile.arrayBuffer();
          if (cancelled || activeLoadSeqRef.current !== mySeq) return;
          const memBlob = new Blob([buf], { type: freshFile.type || 'audio/mpeg' });
          const url = URL.createObjectURL(memBlob);
          revokableUrlsRef.current.push(url);
          candidates.push({ url, revoke: true, label: 'ram-handle' });
        } catch {
          // Fall back to fileObject / server streams below
        }
      }

      if (candidates.length === 0 && track.fileObject) {
        try {
          const buf = await track.fileObject.arrayBuffer();
          if (cancelled || activeLoadSeqRef.current !== mySeq) return;
          const memBlob = new Blob([buf], { type: track.fileObject.type || 'audio/mpeg' });
          const url = URL.createObjectURL(memBlob);
          revokableUrlsRef.current.push(url);
          candidates.push({ url, revoke: true, label: 'ram-file' });
        } catch {
          // Skip stale fileObject and fall through to server streams
        }
      }

      const fallbackCandidates = getPlaybackCandidates(track);
      for (const c of fallbackCandidates) {
        if (c.label === 'local-blob') {
          if (c.revoke) URL.revokeObjectURL(c.url);
          continue;
        }
        if (c.revoke) revokableUrlsRef.current.push(c.url);
        candidates.push(c);
      }

      if (cancelled || activeLoadSeqRef.current !== mySeq) {
        cleanupUrls();
        return;
      }

      if (candidates.length === 0) {
        setPlaybackError(isFr ? 'Aucune source audio disponible' : 'No audio stream available');
        return;
      }

      candidatesRef.current = candidates;
      candidateIdxRef.current = 0;
      audio.src = candidates[0].url;
      audio.volume = muted ? 0 : volume;
      audio.load();
      audio.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
    };

    void startPlayback();

    return () => {
      cancelled = true;
      cleanupUrls();
    };
  }, [track?.id, track?.filePath, track?.originalFilename, track?.fileObject, reloadNonce, isSuspendedForWrite]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = muted ? 0 : volume;
    }
  }, [volume, muted]);

  // Setup Web Audio AnalyserNode for real-time Essentia loop during playback
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !isPlaying || micActive) {
      if (!micActive && rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
        if (!isPlaying) onRealtimeFrame(null);
      }
      return;
    }

    if (!audioCtxRef.current) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtxRef.current = new AudioCtx();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    if (!sourceNodeRef.current) {
      sourceNodeRef.current = ctx.createMediaElementSource(audio);
      analyserRef.current = ctx.createAnalyser();
      analyserRef.current.fftSize = 2048;
      sourceNodeRef.current.connect(analyserRef.current);
      analyserRef.current.connect(ctx.destination);
    }

    const analyser = analyserRef.current!;
    const buffer = new Float32Array(analyser.fftSize);
    let lastTick = 0;

    const tick = (ts: number) => {
      rafRef.current = requestAnimationFrame(tick);
      if (ts - lastTick < 55) return; // ~18 fps for smooth RT Essentia WASM
      lastTick = ts;
      analyser.getFloatTimeDomainData(buffer);
      void analyzeRealtimeBuffer(buffer, ctx.sampleRate, fluxRef.current)
        .then((frame) => onRealtimeFrame(frame))
        .catch(() => undefined);
    };
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isPlaying, micActive, onRealtimeFrame]);

  // Render interactive waveform + playhead + cue markers
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#080B10';
    ctx.fillRect(0, 0, w, h);

    const totalDur = duration || track?.duration || track?.analysis?.duration || 1;
    const progressRatio = Math.min(1, Math.max(0, currentTime / totalDur));
    const peaks = track?.analysis?.waveformPeaks;

    if (peaks && peaks.length > 0) {
      const barW = w / peaks.length;
      const mid = h / 2;
      peaks.forEach((p, idx) => {
        const x = idx * barW;
        const barH = Math.max(2, p * (h * 0.78));
        ctx.fillStyle = x / w <= progressRatio ? '#F59E0B' : '#334155';
        ctx.fillRect(x, mid - barH / 2, Math.max(1, barW - 1), barH);
      });
    } else {
      // Flat centerline + played progress bar when track hasn't been scanned yet
      ctx.fillStyle = '#1E293B';
      ctx.fillRect(0, h / 2 - 2, w, 4);
      ctx.fillStyle = '#F59E0B';
      ctx.fillRect(0, h / 2 - 2, w * progressRatio, 4);
    }

    // Cue markers
    (track?.analysis?.cues || []).forEach((cue) => {
      const x = (cue.time / totalDur) * w;
      ctx.strokeStyle = cue.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();

      ctx.fillStyle = cue.color;
      ctx.beginPath();
      ctx.moveTo(x - 4, 0);
      ctx.lineTo(x + 4, 0);
      ctx.lineTo(x, 6);
      ctx.closePath();
      ctx.fill();
    });

    // Playhead
    const px = progressRatio * w;
    ctx.strokeStyle = '#F8FAFC';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.stroke();
  }, [track, currentTime, duration]);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio || !track) return;
    if (playbackError) {
      setReloadNonce((n) => n + 1);
      return;
    }
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      audio.play().then(() => setIsPlaying(true)).catch(() => {
        setPlaybackError(isFr ? 'Lecture bloquée — cliquez pour réessayer' : 'Playback blocked');
      });
    }
  };

  const handleAudioError = async () => {
    const audio = audioRef.current;
    if (!audio || !track || !audio.getAttribute('src')) return;
    const mySeq = activeLoadSeqRef.current;

    // Try next direct playback URL candidate (e.g. server-fs <-> navidrome)
    const nextIdx = candidateIdxRef.current + 1;
    if (nextIdx < candidatesRef.current.length) {
      candidateIdxRef.current = nextIdx;
      audio.src = candidatesRef.current[nextIdx].url;
      audio.load();
      audio.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
      return;
    }

    // Fallback for formats unsupported natively by <audio> (e.g. AIFF, 32-bit WAV, or modified blobs)
    if (!wavFallbackTriedRef.current) {
      wavFallbackTriedRef.current = true;
      try {
        setPlaybackError(isFr ? 'Décodage audio de secours...' : 'Decoding fallback...');
        const decoded = await decodeTrackAudioBuffer(track);
        if (activeLoadSeqRef.current !== mySeq) return;
        const wavBlob = audioBufferToWavBlob(decoded);
        const wavUrl = URL.createObjectURL(wavBlob);
        revokableUrlsRef.current.push(wavUrl);
        setPlaybackError(null);
        audio.src = wavUrl;
        audio.load();
        await audio.play();
        setIsPlaying(true);
        return;
      } catch (err) {
        if (activeLoadSeqRef.current !== mySeq) return;
        const msg = err instanceof Error ? err.message : 'Unable to decode stream';
        setIsPlaying(false);
        setPlaybackError(msg);
        return;
      }
    }

    const code = audio.error?.code;
    const reason =
      code === 1
        ? isFr ? 'Lecture interrompue' : 'Playback aborted'
        : code === 2
        ? isFr ? 'Erreur réseau sur le flux audio' : 'Network error loading stream'
        : code === 3
        ? isFr ? 'Erreur de décodage du fichier audio' : 'Audio decode error'
        : code === 4
        ? isFr ? 'Format audio non supporté ou fichier déplacé' : 'Format not supported or file missing'
        : 'Unable to decode stream';
    setIsPlaying(false);
    setPlaybackError(reason);
  };

  const seekTo = (sec: number) => {
    const audio = audioRef.current;
    if (!audio || !track) return;
    const total = duration || track.duration || track.analysis?.duration || 1;
    const clamped = Math.max(0, Math.min(total, sec));
    audio.currentTime = clamped;
    setCurrentTime(clamped);
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!track || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    const total = duration || track.duration || track.analysis?.duration || 1;
    seekTo(ratio * total);
  };

  const handleAddCue = () => {
    if (!track) return;
    const idx = (track.analysis?.cues?.length || 0) + 1;
    onAddCuePoint(track.id, {
      id: `cue-hot-${Date.now()}`,
      label: `Hot ${idx}`,
      time: Number(currentTime.toFixed(2)),
      type: 'hot',
      color: '#F59E0B',
    });
  };

  const cues = track?.analysis?.cues || [];

  return (
    <footer className="fixed bottom-0 inset-x-0 z-40 bg-[#0E121B]/95 backdrop-blur border-t border-slate-800 px-4 lg:px-6 py-2.5">
      <audio
        ref={audioRef}
        crossOrigin="anonymous"
        onTimeUpdate={() => setCurrentTime(audioRef.current?.currentTime || 0)}
        onLoadedMetadata={() => setDuration(audioRef.current?.duration || track?.duration || 0)}
        onEnded={() => setIsPlaying(false)}
        onError={() => void handleAudioError()}
      />

      <div className="max-w-[1440px] mx-auto flex flex-col md:flex-row items-center gap-3 md:gap-5">
        {/* Track Info + Transport */}
        <div className="flex items-center gap-3 w-full md:w-80 shrink-0">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!track}
              onClick={() => seekTo(currentTime - 15)}
              className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-30"
              title="-15s"
            >
              <Rewind className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!track}
              onClick={togglePlay}
              className="w-9 h-9 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-35 text-slate-950 flex items-center justify-center transition-colors shrink-0"
              title={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>
            <button
              type="button"
              disabled={!track}
              onClick={() => seekTo(currentTime + 30)}
              className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-30"
              title="+30s Preview Jump"
            >
              <FastForward className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-slate-100 truncate">
              {track
                ? track.existingTags.title || track.originalFilename
                : isFr
                ? 'Sélectionnez un track pour pré-écouter'
                : 'Select any track to preview'}
            </div>
            <div className="text-[11px] font-mono text-slate-400 truncate tabular-nums">
              {playbackError ? (
                <span className="text-rose-400">{playbackError}</span>
              ) : track ? (
                <>
                  {track.existingTags.artist || 'Unknown'} ·{' '}
                  <span className="text-amber-400">
                    {track.analysis?.bpm || track.existingTags.bpm || '--'} BPM
                  </span>{' '}
                  ·{' '}
                  <span className="text-sky-400">
                    {track.analysis?.camelot || track.existingTags.camelotKey || '--'}
                  </span>
                </>
              ) : (
                '0:00 / 0:00'
              )}
            </div>
          </div>
        </div>

        {/* Waveform + Visual Cue Scrubber */}
        <div className="flex-1 w-full flex flex-col gap-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-mono text-slate-400 tabular-nums w-10 text-right shrink-0">
              {formatDuration(currentTime)}
            </span>
            <canvas
              ref={canvasRef}
              width={640}
              height={34}
              onClick={handleCanvasClick}
              className="w-full h-[34px] rounded border border-slate-800 cursor-pointer"
            />
            <span className="text-[11px] font-mono text-slate-400 tabular-nums w-10 shrink-0">
              {formatDuration(duration || track?.duration || 0)}
            </span>
          </div>

          {/* Cue Jump Row */}
          {track && (
            <div className="flex items-center gap-2 overflow-x-auto text-[11px]">
              <button
                type="button"
                onClick={handleAddCue}
                className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 whitespace-nowrap shrink-0 flex items-center gap-1"
              >
                <BookmarkPlus className="w-3 h-3 text-amber-400" />
                <span>{isFr ? '+ Cue' : '+ Cue'}</span>
              </button>
              {cues.map((cue) => (
                <button
                  key={cue.id}
                  type="button"
                  onClick={() => seekTo(cue.time)}
                  className="px-2 py-0.5 rounded bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-slate-300 font-mono whitespace-nowrap shrink-0 flex items-center gap-1.5"
                >
                  <span
                    className="w-2 h-2 rounded-xs inline-block"
                    style={{ backgroundColor: cue.color }}
                  />
                  <span>{cue.label}</span>
                  <span className="text-slate-500">{formatDuration(cue.time)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Volume */}
        <div className="hidden md:flex items-center gap-2 shrink-0 w-32">
          <button
            type="button"
            onClick={() => setMuted(!muted)}
            className="p-1.5 rounded text-slate-400 hover:text-white"
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={muted ? 0 : volume}
            onChange={(e) => {
              setMuted(false);
              setVolume(Number(e.target.value));
            }}
            className="w-full accent-amber-500"
          />
        </div>
      </div>
    </footer>
  );
};
