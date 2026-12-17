# Requirements — Harmoniq Studio

## System & Runtime Requirements

- **Node.js**: `v20.0.0` or newer (tested on Node.js v22–v24 LTS) with `npm`
- **Operating System**: Windows 10/11 (via `install.bat`, `setup.bat`, `launch.bat`), macOS, or Linux
- **Web Browser**:
  - **Recommended**: Google Chrome or Microsoft Edge (desktop) for full **File System Access API** (`showDirectoryPicker`) direct read/write SSD folder tagging and in-place file renaming
  - **Supported**: Firefox or Safari (via folder/file upload + server-mounted library roots or tagged file export)
  - Requires **WebAssembly (WASM)** and **Web Audio API** support (standard in all modern browsers)

## Optional External Services

- **Navidrome Server** (Subsonic API v1.16.1+): for browsing playlists, albums, folders, search, streaming audio, and triggering library rescans
- **AudioMuse-AI** (optional companion endpoint configured in Options)
- **Pioneer Rekordbox / CDJ** (imports exported `rekordbox_harmoniq.xml` with BPM, Camelot tonality, and Hot Cue / Memory Cue markers)

## Supported Audio Formats

- **Lossless**: `.flac` (Xiph Vorbis Comments), `.wav` (RIFF INFO + ID3v2), `.aiff` / `.aif`
- **Lossy**: `.mp3` (ID3v2.3 / ID3v2.4), `.m4a` (MPEG-4 Apple ILST), `.ogg`, `.opus`

## Node.js Dependencies (`package.json`)

### Production Dependencies

| Package | Version | Purpose |
| --- | --- | --- |
| `essentia.js` | `^0.1.3` | WebAssembly DSP engine (BPM, Key/Camelot, HPCP, MelBands, PitchYinFFT, Onsets, Loudness/ReplayGain, RMS, Dynamic Complexity) |
| `node-taglib-sharp` | `^6.0.3` | Server-side multi-format tag reader/writer (MP3, FLAC, WAV, AIFF, M4A, OGG) |
| `music-metadata` | `^13.5.1` | Browser and Node.js audio metadata parser |
| `browser-id3-writer` | `^6.4.0` | Client-side ID3v2 tag writer for MP3 files |
| `express` | `^4.21.2` | Backend HTTP server, Navidrome Subsonic proxy, and local filesystem API |
| `dotenv` | `^17.2.3` | Environment variable loading from `.env` |
| `react` / `react-dom` | `^19.0.1` | Frontend UI runtime |
| `lucide-react` | `^0.546.0` | UI iconography |
| `motion` | `^12.23.24` | UI transitions |
| `@tailwindcss/vite` | `^4.3.3` | Tailwind CSS v4 Vite integration |
| `@vitejs/plugin-react` | `^6.1.1` | React JSX transform |
| `vite` | `^8.3.0` | Frontend bundler and dev middleware |

### Development & Build Dependencies

| Package | Version | Purpose |
| --- | --- | --- |
| `tsx` | `^4.21.0` | TypeScript runtime for executing `server.ts` |
| `typescript` | `^7.0.2` | Type checking (`tsc --noEmit`) |
| `esbuild` | `^0.27.0` | Bundler binary required by Vite 8 and `tsx` |
| `tailwindcss` | `^4.3.3` | CSS utility framework |
| `autoprefixer` | `^10.4.21` | CSS vendor prefixing |
| `@types/express` | `^4.17.21` | Express TypeScript definitions |
| `@types/node` | `^22.14.0` | Node.js TypeScript definitions |
| `@types/react` / `@types/react-dom` | `^19.3.0` | React TypeScript definitions |
