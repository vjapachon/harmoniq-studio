# Folder Structure — Harmoniq Studio

```text
.
├── install.bat                 # Windows Step 1: Checks Node.js, installs npm packages, repairs esbuild, builds dist/
├── setup.bat                   # Windows Step 2: Interactive wizard to configure .env (port, Navidrome, SSD roots)
├── launch.bat                  # Windows Step 3: Starts Express + Vite server on configured port and opens browser
├── .env.example                # Template for PORT, NAVIDROME_*, and MUSIC_LIBRARY_ROOTS
├── .gitignore                  # Git ignore rules (node_modules, dist, .env)
├── index.html                  # HTML entry point with Google Fonts (Bricolage Grotesque, DM Sans, JetBrains Mono)
├── metadata.json               # Application manifest and microphone permission declaration
├── package.json                # Dependencies and npm scripts
├── tsconfig.json               # TypeScript compiler configuration
├── vite.config.ts              # Vite bundler configuration
├── server.ts                   # Express backend: Navidrome Subsonic proxy, secure FS browser, TagLib# tagger & renamer
├── REQUIREMENTS.md             # System, browser, audio format, and dependency requirements
├── FOLDER_STRUCTURE.md         # Annotated project layout (this file)
├── README.md                   # User guide and workflow documentation
└── src/
    ├── main.tsx                # React root mount
    ├── index.css               # Tailwind CSS v4 entry and custom studio scrollbar styles
    ├── App.tsx                 # Top-level 4-page shell, state orchestration, live microphone RT loop, persistent player
    ├── types/
    │   ├── audio.ts            # Core TypeScript models (AudioTrackItem, EssentiaAnalysisResult, CuePoint, AppSettings)
    │   └── essentia.d.ts       # Module declarations for essentia.js ES/WASM bundles
    ├── services/
    │   ├── essentiaEngine.ts   # Essentia.js WASM initialization, offline track analyzer, and live RT frame analyzer
    │   └── trackLoader.ts      # Local/Navidrome/Server decoding, metadata parsing, and multi-format tag/rename execution
    ├── utils/
    │   ├── camelot.ts          # Musical Key/Scale to Camelot Wheel (1A-12B) & OpenKey mapping, Hz-to-MIDI note helper
    │   ├── renamer.ts          # Fill-missing metadata merger, token filename formatter, and idempotent compliance checker
    │   ├── rekordboxXml.ts     # Pioneer Rekordbox DJ_PLAYLISTS XML exporter with BPM, Tonality, and Hot Cues
    │   └── referenceAudio.ts   # Web Audio OfflineAudioContext WAV synthesizer for DSP testing
    └── components/
        ├── ImportPage.tsx      # Page 1: Navidrome browser, Local SSD R/W picker, Server/NAS browser, Staged Queue
        ├── ProcessPage.tsx     # Page 2: Scan options, single/batch Essentia analysis with progress, queue manager
        ├── EssentiaVisualizer.tsx # Essentia demo visualizers (Metering, Mel-Spectrogram, HPCP, PitchYinFFT, Onsets, Mood, Discogs)
        ├── TaggerPage.tsx      # Page 3: Merge policy, token rename builder, diff preview, apply/rename, Rekordbox XML
        ├── OptionsPage.tsx     # Page 4: Navidrome Subsonic setup, SSD path mapping, server roots, CDJ/AudioMuse options
        └── PlayerBar.tsx       # Persistent bottom audio player with interactive waveform canvas and cue markers
```
