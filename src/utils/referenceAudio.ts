function audioBufferToWav(buffer: AudioBuffer): ArrayBuffer {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const format = 1; // PCM
  const bitDepth = 16;
  const length = buffer.length * numChannels * 2;
  const arrayBuffer = new ArrayBuffer(44 + length);
  const view = new DataView(arrayBuffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + length, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, format, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * (bitDepth / 8), true);
  view.setUint16(32, numChannels * (bitDepth / 8), true);
  view.setUint16(34, bitDepth, true);
  writeString(36, 'data');
  view.setUint32(40, length, true);

  const channels = [];
  for (let i = 0; i < numChannels; i++) {
    channels.push(buffer.getChannelData(i));
  }

  let offset = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return arrayBuffer;
}

export interface ReferenceSignalPreset {
  filename: string;
  title: string;
  artist: string;
  album: string;
  year: string;
  trackNumber: string;
  bpm: number;
  rootHz: number;
  chordIntervals: number[];
  durationSec: number;
}

export const REFERENCE_PRESETS: ReferenceSignalPreset[] = [
  {
    filename: '01_Deep_Pulse_Reference.wav',
    title: 'Deep Pulse Reference',
    artist: 'Studio Oscillator',
    album: 'Calibration Session 01',
    year: '2026',
    trackNumber: '1',
    bpm: 124,
    rootHz: 220, // A3 -> A minor (8A)
    chordIntervals: [1, 1.1892, 1.4983], // minor triad
    durationSec: 24,
  },
  {
    filename: '02_Peak_Transients_138.wav',
    title: 'Peak Transients 138',
    artist: 'Studio Oscillator',
    album: 'Calibration Session 01',
    year: '2026',
    trackNumber: '2',
    bpm: 138,
    rootHz: 164.81, // E3 -> E minor (9A)
    chordIntervals: [1, 1.1892, 1.4983],
    durationSec: 22,
  },
  {
    filename: '03_Harmonic_Major_172.wav',
    title: 'Harmonic Major 172',
    artist: 'Studio Oscillator',
    album: 'Calibration Session 01',
    year: '2026',
    trackNumber: '3',
    bpm: 172,
    rootHz: 261.63, // C4 -> C major (8B)
    chordIntervals: [1, 1.2599, 1.4983], // major triad
    durationSec: 20,
  },
];

export async function synthesizeReferenceWavFile(preset: ReferenceSignalPreset): Promise<File> {
  const sampleRate = 44100;
  const totalSamples = Math.floor(sampleRate * preset.durationSec);
  const offline = new OfflineAudioContext(2, totalSamples, sampleRate);

  const beatSec = 60 / preset.bpm;
  const totalBeats = Math.floor(preset.durationSec / beatSec);

  // Kick + hihat + harmonic bass/pad structure with Intro -> Drop -> Breakdown -> Drop2
  for (let b = 0; b < totalBeats; b++) {
    const t = b * beatSec;
    const progress = t / preset.durationSec;
    const isBreakdown = progress >= 0.45 && progress <= 0.65;

    if (!isBreakdown) {
      // Kick transient
      const osc = offline.createOscillator();
      const gain = offline.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(135, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.09);
      gain.gain.setValueAtTime(0.85, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      osc.connect(gain).connect(offline.destination);
      osc.start(t);
      osc.stop(t + 0.26);
    }

    // Off-beat hi-hat noise burst
    const hatTime = t + beatSec * 0.5;
    if (hatTime < preset.durationSec - 0.1) {
      const noiseLen = Math.floor(sampleRate * 0.045);
      const noiseBuf = offline.createBuffer(1, noiseLen, sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < noiseLen; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (noiseLen * 0.28));
      }
      const noiseSrc = offline.createBufferSource();
      noiseSrc.buffer = noiseBuf;
      const filter = offline.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.value = 6500;
      const hGain = offline.createGain();
      hGain.gain.value = isBreakdown ? 0.12 : 0.28;
      noiseSrc.connect(filter).connect(hGain).connect(offline.destination);
      noiseSrc.start(hatTime);
    }

    // Harmonic synth stab every 2 beats
    if (b % 2 === 0) {
      preset.chordIntervals.forEach((ratio) => {
        const chordOsc = offline.createOscillator();
        const chordGain = offline.createGain();
        chordOsc.type = 'sawtooth';
        chordOsc.frequency.setValueAtTime(preset.rootHz * ratio, t);
        const lpf = offline.createBiquadFilter();
        lpf.type = 'lowpass';
        lpf.frequency.setValueAtTime(isBreakdown ? 900 : 2400, t);
        chordGain.gain.setValueAtTime(0.001, t);
        chordGain.gain.linearRampToValueAtTime(isBreakdown ? 0.09 : 0.12, t + 0.02);
        chordGain.gain.exponentialRampToValueAtTime(0.001, t + beatSec * 1.4);
        chordOsc.connect(lpf).connect(chordGain).connect(offline.destination);
        chordOsc.start(t);
        chordOsc.stop(t + beatSec * 1.5);
      });
    }
  }

  const rendered = await offline.startRendering();
  const wavBuffer = audioBufferToWav(rendered);
  return new File([wavBuffer], preset.filename, { type: 'audio/wav' });
}
