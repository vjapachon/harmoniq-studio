# Harmoniq Studio — Essentia.js & Navidrome DJ Workbench

Harmoniq Studio is a browser-based audio analysis, tagging, and file-renaming workstation designed for the DJ workflow:

`SSD / Local Drive -> Navidrome -> Essentia.js -> AudioMuse-AI -> Rekordbox -> CDJ & Live Mix`

## Features

### 1. Import & Library Management (`Page 1`)
- **Navidrome (Subsonic API)**: Browse playlists, music folders, albums, or search tracks directly from your Navidrome server via a secure server-side proxy.
- **Local SSD & External Drives**: Mount local folders with read/write disk access (`File System Access API`), upload folders/files, or drag and drop `.mp3`, `.flac`, `.wav`, `.aiff`, `.m4a`, `.ogg`, and `.opus` files.
- **Mounted Server / NAS Folders**: Browse host filesystem directories configured in `MUSIC_LIBRARY_ROOTS` or Options.
- **Reference WAV Generator**: Synthesize 3 playable WAV test tracks directly in the browser to test Essentia DSP immediately.
- Select tracks and click **Traitement des tracks** to transfer them into the processing queue.

### 2. Essentia.js Audio Processing & Demo Visualizers (`Page 2`)
- **Batch or Single-Track Scanning**: Real-time percentage progress per track and overall batch progress.
- **Configurable DSP Modules**:
  - **BPM & Rhythm**: `PercivalBpmEstimator` + `Danceability`
  - **Key & Camelot Wheel**: `KeyExtractor` (`edma`, `krumhansl`, `temperley` profiles) mapped to Camelot (`1A`–`12B`) and OpenKey
  - **Onsets & DJ Cue Points**: Transient detection with automatic `Intro`, `Drop 1`, `Breakdown`, `Drop 2`, and `Outro` cue markers
  - **Audio Metering**: RMS, Peak dBFS, ReplayGain, Integrated Loudness estimate, Dynamic Complexity, Zero-Crossing Rate
  - **HPCP Chroma & PitchYinFFT**: 12-bin harmonic pitch class profile + fundamental F0 frequency and MIDI note
  - **Mel-Spectrogram**: 40-band HTK Mel-Spectrogram thermal canvas
  - **Mood & Discogs Auto-Tagging**: Valence/arousal mood probabilities and Discogs-style genre/sub-genre classification
- **Live Real-Time Mode**: Audio playback and optional Microphone input stream live through Essentia WASM for real-time metering, spectrum, HPCP, and pitch displays.

### 3. ID3 / FLAC / WAV Tagging & Auto-Rename (`Page 3`)
- **Multi-Format Support**: Writes native tags across MP3 (ID3v2.3/v2.4), FLAC (Vorbis Comments), WAV (RIFF INFO + ID3v2), AIFF, M4A, and OGG via `node-taglib-sharp`.
- **Fill Missing Only (Default)**: Preserves all existing non-empty tags and only fills missing fields (Camelot/Key, BPM, Genre, Mood, Comment, Track#, etc.). Switchable to **Overwrite All**.
- **Custom Filename Template**: Default `{camelot} - {bpm} - {track} - {id} - {artist} - {album} - {year} - {title}` with clickable token chips.
- **Idempotent Rename**: Tracks that already match both tags and filename format are marked compliant and left untouched; others are tagged and renamed directly in their original directory.
- **Rekordbox XML & Navidrome Rescan**: Export `rekordbox_harmoniq.xml` with BPM, Camelot tonality, and Essentia-detected Hot Cues, or trigger a Navidrome library rescan.

### 4. Persistent Player & Options (`Bottom Deck` & `Page 4`)
- **Persistent Audio & Cue Player**: Available across all 4 pages with clickable waveform, visual cue markers, `+ Cue` hot-cue marking at playhead, and `-15s` / `+30s` preview jumps.
- **Options**: Configure Navidrome connection, Navidrome-to-local SSD path mapping, mounted server roots, AudioMuse-AI endpoint, Rekordbox/CDJ target profile, and French/English UI language.

---

## Quick Start (Windows)

1. **Install dependencies and build** (run once):
   Double-click **`install.bat`**
2. **Configure port, Navidrome, and music folders**:
   Double-click **`setup.bat`** (defaults to port `4545` so it will not conflict with services on port `3000`)
3. **Launch the app**:
   Double-click **`launch.bat`** (or pass a custom port from terminal: `launch.bat 5050`)

## Manual Start (macOS / Linux / Terminal)

```bash
cp .env.example .env
npm install
npm run build
PORT=4545 npm run start
```

Open `http://localhost:4545` in Chrome or Edge.
