# MiTi Flow Standalone — Architecture & Module Contract

**Project Root:** `<PROJECT_ROOT>\MiTi-Flow-Standalone\`  
**Product Name:** `MiTi Flow` (`name: "miti-flow"`, `appId: "vn.miti.flow"`, Windows x64)  
**Isolation Rule:** The legacy source tree, the legacy packaged app folder, and the two legacy per-user data folders are **strictly read-only** and must never be referenced, imported, spawned, or written at build time or runtime. The new project must contain **zero** case-insensitive occurrences of the four forbidden legacy tokens (previous product name, its vendor domain form, its paid-edition tag, and its crash-reporting vendor) in source, metadata, IPC channels, AppData paths, or packaged resources. The clean-room gate in `tests/clean-room.test.js` enforces this.

---

## 1. Directory & Module Layout

```text
MiTi-Flow-Standalone/
├── ARCHITECTURE.md                     # This contract (Owner: @architect)
├── package.json                        # Electron + electron-builder config (Owner: @core-main)
├── src/
│   ├── main/                           # Electron Main Process (Owner: @core-main)
│   │   ├── index.js                    # Single-instance lock, --quit-app, AppUserModelId, lifecycle, window orchestration, IPCs
│   │   ├── backend.js                  # Loopback HTTP server (127.0.0.1:18620) & AI/ASR/Typing state machine
│   │   ├── db.js                       # miti.sqlite WAL manager (History, Dictionary, UserContext, Polish, UserVoicePreferences, Insights)
│   │   ├── local-runtime.js            # Local profile generator, isLocalApiUrl(), isLocalApiRequest()
│   │   ├── tray.js                     # System Tray icon/menu (Accurate/Private, AI/Telex, Monitor, Muse Login, Hub, Quit)
│   │   └── mic-coordinator.js          # Hotkey -> /warmup -> hidden Mic BrowserWindow -> WAV/PCM16 -> /llm/dictation -> DB History
│   ├── preload/                        # Isolated Preload Bridges (Owner: @core-main)
│   │   ├── hub-preload.js              # contextBridge -> window.mitiApi (Hub, Monitor, Settings)
│   │   ├── mic-preload.js              # contextBridge -> window.micApi (Hidden AudioWorklet capture window)
│   │   └── overlay-preload.js          # Optional minimal bridge for Overlay/Radial/Inline (zero Node exposure)
│   ├── renderer/                       # Standalone Renderer UIs (Owner: @ui-renderer)
│   │   ├── assets/                     # miti-mark.svg, miti-mark.png, miti.ico, miti-wordmark.svg, miti-design.css, miti-design.js
│   │   ├── hub/                        # Hub SPA (index.html, app.js, pages: Home/Insights, History+Verbatim, Dictionary+Swaps, AI & Voice, Shortcuts, Muse Auth/Privacy)
│   │   ├── mic/                        # Hidden AudioWorklet mic window (mic-capture.html, mic-capture.js, recorderWorklet.js)
│   │   ├── overlay/                    # Dictation pill + Compact Review Card + Proof Badge + Inline Prompt window
│   │   ├── radial/                     # Radial Menu + Mini Settings UI
│   │   └── monitor/                    # Muse Monitor UI (served/loaded on 127.0.0.1:18620/muse/monitor)
│   └── workers/                        # OS & Python Workers (Owner: @worker-typing)
│       ├── pin_worker.ps1              # PowerShell 5.1 + C# MitPin.W (WH_KEYBOARD_LL, Telex/Retro, JB, FastPaste, UIA, Shimmer, ClipHost, mic hotkey events)
│       ├── asr_worker.py               # Faster-Whisper (CPU int8 threads=8 / CUDA auto) & Sherpa-ONNX worker
│       ├── muse-noise-bridge.js        # Node <-> Python Noise bridge (FIFO, idle close, EPIPE safe)
│       ├── muse-noise-worker.py        # Muse Hatch/Noise WebSocket client
│       ├── muse-noise-transport.py     # Pure Hatch transport (decoupled from legacy runtime paths)
│       └── hatch_pb2.py                # Protobuf schema for Muse Hatch protocol
└── tests/                              # Automated Verification & Gates (Owner: @verifier)
    ├── clean-room.test.js              # Recursive audit for the four forbidden legacy tokens
    ├── privacy.test.js                 # 0-byte network & 0-spawn verification in private mode & clippw
    ├── safety-pin.test.ps1             # WH_KEYBOARD_LL safety audit + C# compile + pin-latency
    ├── lifecycle.test.js               # Single-instance, --quit-app, worker exit, miti.sqlite integrity
    ├── db.test.js                      # miti.sqlite DDL, CRUD, retention, insights/heatmap
    ├── mic-pipeline.test.js            # 16kHz PCM16 / 40ms frame / WAV header / /llm/dictation contract
    ├── unit/                           # Migrated & adapted core tests (acc-helpers, groq-asr, muse-coldstart, radial-menu, review, inline-writing, etc.)
    └── package-smoke.js                # Builds or inspects dist/win-unpacked/MiTi Flow.exe + NSIS installer
```

---

## 2. Data Paths & Storage (`%APPDATA%\MiTi Flow\` & `%LOCALAPPDATA%\MiTiFlow\`)

Set in `src/main/index.js` **before** `app.whenReady()`:
- `app.setName('MiTi Flow')`
- `app.setAppUserModelId('vn.miti.flow')`
- `userData` resolves to `%APPDATA%\MiTi Flow\`:
  - `miti.sqlite` (+ `-wal`, `-shm`)
  - `Partitions\muse\` (`partition: 'persist:muse'`) — holds Muse web login & rotated session cookies
  - `muse-local-store.json` — dictionary mirror, `asrSwaps`, `swapSuggest`, `prefs`, `profile`, `hotWords`, `context`, `skills` (written via atomic `storeWriteSeq` + `<path>.<seq>.tmp` rename)
  - `correction-settings.json` — `{ provider: 'muse'|'gemini', model, encryptedKey, backupKeys[] }` (`safeStorage` encrypted)
  - `groq-settings.json` — `{ model, encryptedKey, backupKeys[], models[], modelsAt }` (`safeStorage` encrypted)
  - `typing-ai.json` — `{ telexRetro, fastPaste, typingDict, engine, imeShortcut, manualShortcut }`
  - `radial-menu-settings.json` — `{ enabled, trigger, theme, autoEnterAll, shimmer, cards[] }`
  - `noise-experiment.json` — `{ enabled, route: 'all', idleMs, python, worker }` (optional local override; defaults resolved cleanly inside `process.resourcesPath` / standalone workers)
  - `muse-seed.json`, `muse-logo.json`, `muse-out\`, `asr-fixtures\`, `backups\`, `muse-backend.log` (5 MB rotation to `.1`)
- `%LOCALAPPDATA%\MiTiFlow\`:
  - `pin-cache\` — SHA1-cached C# `MitPin.W` compiled DLLs
  - `asr-models\` — Downloaded Sherpa-ONNX models (`gipformer68m`, `zipformer30m`)
  - `asr-runtime\sherpa\` — Optional isolated Python venv for Sherpa-ONNX
  - `noise-runtime\packages\` — Optional standalone Python deps for Noise transport (if not installed in system Python)
  - `asr-train\corpus\` — Verbatim user-corrected training WAV+JSON pairs (`<transcriptEntityId>.{wav,json}`, holdout ~20% via SHA1)

---

## 3. `miti.sqlite` Schema (`src/main/db.js`)

Use Electron's built-in `node:sqlite` (`DatabaseSync`) if available in the installed Electron binary; otherwise `better-sqlite3` compiled for Electron. **Do not use `sequelize` or `sqlite3`.**  
Open with `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;`.

```sql
CREATE TABLE IF NOT EXISTS History (
  transcriptEntityId TEXT PRIMARY KEY NOT NULL,
  asrText TEXT,
  formattedText TEXT,
  editedText TEXT,
  pastedText TEXT,
  timestamp TEXT NOT NULL,
  audio BLOB,
  status TEXT NOT NULL DEFAULT 'raw_transcript',
  app TEXT,
  url TEXT,
  e2eLatency REAL,
  duration REAL,
  speechDuration REAL,
  numWords INTEGER DEFAULT 0,
  numWordsCorrected INTEGER DEFAULT 0,
  numDictionaryReplacements INTEGER DEFAULT 0,
  language TEXT,
  detectedLanguage TEXT,
  micDevice TEXT,
  transcriptCommand TEXT,
  personalizationStyleSettings TEXT,
  isArchived INTEGER NOT NULL DEFAULT 0,
  usedFallbackAsr INTEGER NOT NULL DEFAULT 0,
  needsUploading INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_history_timestamp ON History(timestamp DESC, isArchived, status);
CREATE INDEX IF NOT EXISTS idx_history_app_stats ON History(app, numWords, timestamp) WHERE status != 'no_audio' AND numWords > 0;

CREATE TABLE IF NOT EXISTS Dictionary (
  id TEXT PRIMARY KEY NOT NULL,
  phrase TEXT NOT NULL,
  replacement TEXT,
  teamDictionaryId TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  lastUsed TEXT,
  frequencyUsed INTEGER NOT NULL DEFAULT 0,
  manualEntry INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT NOT NULL,
  modifiedAt TEXT NOT NULL,
  isDeleted INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  isSnippet INTEGER NOT NULL DEFAULT 0,
  isStarred INTEGER NOT NULL DEFAULT 0,
  UNIQUE (phrase, teamDictionaryId)
);
CREATE INDEX IF NOT EXISTS idx_dictionary_active ON Dictionary(isDeleted, isSnippet, modifiedAt DESC);

CREATE TABLE IF NOT EXISTS UserContext (
  id INTEGER PRIMARY KEY,
  writingSamples TEXT,
  polishPrompts TEXT,
  modifiedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS Polish (
  id TEXT PRIMARY KEY NOT NULL,
  polishInitialText TEXT,
  polishedText TEXT,
  polishInitialWordCount INTEGER,
  polishedWordCount INTEGER,
  app TEXT,
  processingTime REAL,
  status TEXT,
  polishUndone INTEGER DEFAULT 0,
  instruction TEXT,
  usedProvider TEXT,
  promptName TEXT,
  shortcutKey TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS UserVoicePreferences (
  id TEXT PRIMARY KEY NOT NULL,
  preference TEXT NOT NULL,
  filter TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS AppMeta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);
```

- **Audio Retention:** On startup (and daily), purge `History.audio` BLOBs older than `14` days (`UPDATE History SET audio = NULL WHERE timestamp < ...`) while preserving text rows and never touching `%LOCALAPPDATA%\MiTiFlow\asr-train\corpus\`.
- **Deferred Correction Sync:** When deferred Muse/Gemini replacement completes, update `History` (`status='formatted'`, `formattedText`, `pastedText`, `numWordsCorrected`) and emit `history:needsUpdate` + updated `insightsStats` to the Hub.

---

## 4. Electron Main, Preload, Single-Instance, Tray & Graceful Shutdown

### 4.1 Single-Instance & `--quit-app`
- Parse `process.argv.includes('--quit-app')` early.
- Call `app.requestSingleInstanceLock({ quitRequested })`.
  - If `!gotLock`: exit `0` immediately (second instance passes `{ quitRequested }` via Chromium single-instance payload to the primary instance and exits).
  - On `second-instance` in primary instance: if `additionalData?.quitRequested`, invoke `gracefulQuit('cli-quit-app')`; otherwise focus/restore Hub window (`hubWin.show(); hubWin.focus()`).
  - If primary instance itself was launched with `--quit-app` (no existing instance running), exit `0` cleanly without creating windows/workers.

### 4.2 BrowserWindow Security Defaults
- All UI windows (`Hub`, `Mic Capture`, `Monitor`, `Overlay`, `Radial`, `Inline`):
  - `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, `allowRunningInsecureContent: false`.
  - Preloads expose only explicit `contextBridge` APIs (`window.mitiApi` / `window.micApi`).
  - Hidden Muse BrowserWindow (`ensureWin`): `partition: 'persist:muse'`, `contextIsolation: true`, `nodeIntegration: false`, Chrome UA, no preload.
- `app.on('window-all-closed', () => {})` keeps the tray app resident until explicit Quit.

### 4.3 System Tray (`src/main/tray.js`)
- Uses `miti-mark.png` / `miti.ico`. Left click opens/focuses Hub.
- Context menu items:
  1. `Mở MiTi Flow` (focus Hub)
  2. Radio: `Chế độ chính xác (AI sửa câu)` / `Chế độ riêng tư (0 byte ra ngoài)`
  3. Status/action: `Muse: Đã đăng nhập | Chưa đăng nhập | Đang khởi động...` -> opens Muse login (`showMuse()`)
  4. `Theo dõi Muse (Monitor)` (`Ctrl+Alt+L`)
  5. Submenu `Kiểu giao chữ`: `Xem lại (Review)` / `Đợi sửa xong (Defer)` / `Đồng bộ nhanh (Sync)`, `Overlay`, `Prompt Markdown`
  6. Submenu `Bộ gõ tiếng Việt`: `Bật Telex`, `Bỏ dấu ngược (Retro)`, `Dán nhanh đoạn dài`, `Tự sửa theo từ điển`, `Sửa đoạn: Gemini / Muse`, `Viết prompt (Ctrl+Alt+F10)`
  7. `Thoát MiTi Flow` -> `gracefulQuit('tray')`

### 4.4 Graceful Shutdown (`gracefulQuit`)
Triggered by Tray Quit, `--quit-app`, or `app.quit()`:
1. Guard with `quitting` boolean (`monQuitting = true`).
2. `globalShortcut.unregisterAll()`.
3. Cancel all in-flight Gemini (`cancelGeminiRequests()`) and Groq (`cancelGroqRequests()`) `AbortController`s.
4. Close/destroy all Electron `BrowserWindow`s (`hub`, `mic`, `overlay`, `radial`, `monitor`, `muse`).
5. Cleanly stop child workers (NO abrupt `taskkill /F` on app):
   - `pin_worker.ps1`: send `{"id":"bye","cmd":"bye"}`, wait up to `3000ms` (`InputDrain(3000)`) for stdout/exit; only `.kill()` if hung past timeout.
   - Whisper (`asr_worker.py`) & Sherpa workers: `stdin.end()`, wait up to `2500ms` for exit; only `.kill()` if hung past timeout.
   - Noise worker (`muse-noise-bridge.close()`): `stdin.end()`, wait up to `1500ms`, then `.kill()` if needed.
6. `flushStore(true)` (synchronous atomic JSON write) & `flushLog(false)`.
7. `db.closeGracefully()`: `PRAGMA wal_checkpoint(TRUNCATE); db.close();`.
8. `server.close()` (stop `127.0.0.1:18620`), then `app.exit(0)`.

---

## 5. IPC & HTTP (`127.0.0.1:18620`) Contract

### 5.1 Preload `window.mitiApi` (Hub / Monitor)
- `invoke(channel, payload)` allowlisted channels:
  - `miti:muse` — all `correction-*` ops (`correction-status`, `correction-save`, `correction-models`, `correction-test`, `correction-backup-add/remove`, `correction-asr-models/install/delete/select/lang/idle`, `correction-groq-status/save/models/backup-add/backup-remove/test`, `correction-swaps-list/act`, `correction-muse-options/save`, `correction-corpus-get/save`, `correction-writing-status/save`, `correction-shimmer-preview`, `correction-typing-status/save`, `correction-radial-status/save`). Frame origin check verifies loaded file is standalone `renderer/hub/index.html`.
  - `history:list`, `history:search`, `history:getAudio`, `history:archive`, `history:delete`, `history:retry`, `history:export`
  - `dictionary:list`, `dictionary:upsert`, `dictionary:delete`, `dictionary:star`
  - `insights:get`, `insights:heatmap`, `insights:stats`
  - `settings:getMainState`, `settings:setPrefs`, `settings:getShortcuts`, `settings:setShortcuts`, `settings:getAudioDevices`, `settings:setAudioDevice`
  - `app:openMuse`, `app:toggleMonitor`, `app:openExternal`, `app:quit`, `app:windowAction` (`minimize|maximize|close`)
  - `overlay:action` (`{ id, action: 'apply'|'copy'|'dismiss'|'next' }`), `overlay:uiEvent` (`{ type: 'height'|'transparency'|'hover', value }`)
  - `radial:uiEvent` (`{ type: 'hover'|'pick'|'close'|'settings'|'op', payload }`)
- `on(channel, cb)` allowlisted push events (returns unsubscribe fn):
  - `history:needsUpdate`, `dictionary:needsUpdate`, `miti:writing-sync`, `miti:mode-changed`, `miti:dictation-state` (`idle|recording|transcribing|polishing`)

### 5.2 Preload `window.micApi` (Hidden Mic Capture Window)
- `onStart(cb)` <- main sends `{ sessionId, deviceId, sampleRate: 16000 }`
- `onStop(cb)` <- main sends `{ sessionId }`
- `sendChunk(payload)` -> `{ sessionId, index, pcm16: ArrayBuffer, volume, durationMs: 40, sampleRate: 16000 }`
- `sendDone(payload)` -> `{ sessionId, totalSamples, sampleRate: 16000, error? }`
- `playCue(kind)` -> `'start'|'stop'` local chime inside mic window (no external audio URLs)

### 5.3 Loopback HTTP API (`http://127.0.0.1:18620`)
- Enforces `isLocalApiRequest(req.headers)` (`Host` & `Origin` loopback only, `Sec-Fetch-Site !== 'cross-site'`).
- Retired diagnostic routes (`/app/windows`, `/app/reload`, `/app/eval`, `/app/cdp`, `/muse/forge`, `/muse/dom`, `/admin/accounts`, `/muse/probe`, `/muse/lab-ask`, `/hub/probe`) continue returning `410`.
- Active routes preserved from `src/muse-backend.js`:
  - `GET /healthz` -> `{ status: 'ok', authed }`
  - `GET /warmup` -> prewarms Whisper/Sherpa (unless Groq primary), `warmMuse()`, `warmMuseNoise()`, `pinSnapNow('warm')`, `accOverlayWarm()`
  - `POST /llm/dictation` & `POST /llm/asr_audio_chunks`
  - `POST /llm/completion`, `POST /llm/check_sensibility`, `GET|POST /llm/voice_profile*`
  - `GET /muse/show`, `GET /muse/status`, `GET|POST /muse/acc/review`, `GET /muse/usage`, `GET /muse/acc/status`, `GET /muse/acc/identprobe`, `GET|POST /muse/prefs`, `POST /muse/job`, `GET|POST /muse/monitor*`
  - `GET|POST /miti/radial/settings`, `GET|POST /miti/shimmer/settings`
  - `GET|POST|DELETE /api/v1/dictionary/*`, `GET /api/v1/insights*`, `GET /history/stats`, `GET /history/context-stats`, `POST /history/upload`, `GET|PUT|POST /api/v1/user_context`, `POST /api/v1/memory/context`, `GET|PUT /api/v1/user/profile`, `GET|POST|PUT /api/v1/user/preferences`, `GET /geo`

---

## 6. Mic Capture & ASR Pipeline (Replacing Legacy Helper)

### 6.1 Dictation Hotkey & `pin_worker.ps1` Protocol
- `pin_worker.ps1` adds **optional** non-blocking mic hotkey observation (`cmd: "micwatch"`, `key: "<vkCombo>"`, `text: "hold|toggle|0"`):
  - **SAFETY INVARIANT:** Inside `WH_KEYBOARD_LL` (`RunLocalKey`), inspect virtual key state purely in memory; **NEVER** acquire `inputGate` lock and **NEVER** call synchronous UIA. Emit `{"event":"mic-down","ts":...}` / `{"event":"mic-up","ts":...}` over `stdout`.
  - Electron `globalShortcut` provides a backup toggle shortcut (`Ctrl+Alt+Space` default if configured).
- Default dictation shortcut: configurable in Shortcuts page (e.g. `Ctrl+Win` hold / `Ctrl+Alt+Space` toggle).

### 6.2 AudioWorklet Capture (`src/renderer/mic/`)
- Hidden `BrowserWindow` (`show: false`, `autoplay-policy=no-user-gesture-required`) opens at startup and stays idle (`micStream` opened on demand or kept ready per mic latency preference; stream tracks stopped cleanly when idle).
- `AudioContext({ sampleRate: 16000 })` + `getUserMedia({ audio: { deviceId, channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } })`.
- `AudioWorkletNode('recorder-processor')`:
  - If browser/hardware `sampleRate !== 16000`, linear-resamples Float32 samples to `16000 Hz` inside the worklet.
  - Accumulates `640` samples (`40 ms`) per frame -> converts `Float32 [-1, 1]` to signed `Int16` little-endian (`1280` bytes) + computes RMS/dBFS volume -> posts transferable `ArrayBuffer` to `mic-preload.js` -> `main`.
- `src/main/mic-coordinator.js`:
  1. On `mic-down`: calls `backend.handleWarmup()` (`GET /warmup` equivalent) + starts capture (`dictation:audioStart`).
  2. Collects PCM16 chunks in memory (`Buffer[]`), capped at max duration safety limit (e.g. 10 min / 19.2 MB PCM).
  3. On `mic-up`: calls `dictation:audioStop` -> waits for `dictation:recordingDone` (max `600ms` flush timeout) -> concatenates raw PCM16 buffer -> builds 44-byte RIFF `audio/wav` (`16000 Hz`, `1` ch, `16-bit`) -> submits to `backend.processDictation({ audioBase64, wavBuffer, micDevice, appContext })` -> writes `History` row in `miti.sqlite` (with `audio` WAV BLOB when non-empty).

### 6.3 ASR Engines (`src/workers/asr_worker.py` & Groq)
- **Whisper Local (`asr_worker.py`)**:
  - CPU-only `int8`, `cpu_threads = physical_cores` (8 on target machine), or CUDA `float16` if `ctranslate2.get_cuda_device_count() > 0`.
  - Default `asrModel = 'small'`, `asrLang = 'vi'` (`--no-tiny` + `det: false` when locked to `vi`), `asrIdleMin = 60` (`[0, 15, 30, 60, 120]`, `0` = keep loaded).
  - `audio_gate(frame=320)` (`PEAK_MIN=0.027`, `FRAME_DB=-45.0`, `FRAME_MIN=0.10`), `NORM_PEAK=0.6`, `BEAM=1`, `NO_REPEAT_NGRAM=3`, `degenerate()`/`collapse()`.
- **Groq ASR (`api.groq.com`)**:
  - Only when user selects `groq-whisper` AND `!accIsPrivate()` AND key configured. Never sends Dictionary prompt (audio-only multipart WAV).
  - 8s timeout, up to 8 backup keys with 429/401/403 cooldowns; any failure or silent gate falls back cleanly to local Whisper. When Groq is primary and not cooling down, `/warmup` skips loading Whisper into RAM.
- **Sherpa-ONNX**: optional `gipformer68m` / `zipformer30m` downloaded on user click to `%LOCALAPPDATA%\MiTiFlow\asr-models\`.

---

## 7. Muse connection and Gemini fallback

1. **`museHttpRenewAndWake({ wake, force })`**:
   - Guarded immediately by `if (accIsPrivate()) return { ok: false, reason: 'private' }` and `provider === 'muse'`.
   - Reads cookies from `session.fromPartition('persist:muse')` (`https://muse.ai`, requires `hatch_sess`).
   - Sends `GET https://muse.ai/api/session?vm_state=live` with Chrome headers; applies any rotated `Set-Cookie` headers back into `persist:muse` (`museApplyRotatedCookies`).
   - Parses `vm_state` and `vm_id`. If `wake && status === 'assigned' && vm_id && vmState !== 'RUNNING' && vmState !== 'DISABLED'`, sends `POST https://muse.ai/api/hatch/vm/wake` (rotating cookies again) and re-polls `GET /api/session?vm_state=live`.
   - Every five minutes, the timer checks whether typing was active within ten minutes. With Muse selected outside private mode, it warms a disconnected session or renews the active session. Idle renewal runs at most once per 25 minutes.
2. **`isMuseReady()`**:
   - Returns `true` **ONLY** when `!accIsPrivate() && museVmState === 'RUNNING' && !!museNoiseBridge?.isReady?.()`.
   - Warm turns go straight through `museNoiseBridge` (`muse-noise-worker.py`), skipping the hidden Muse Web DOM window completely.
3. **Muse priority and Gemini fallback (`museColdStartRoute`)**:
   - Active when `provider === 'muse' && !accIsPrivate() && !isMuseReady() && museNoiseEnabled() && hasColdStartGeminiKey(config)`.
   - Typing, microphone startup and the first correction share one warm-up. A cold correction waits up to 3.5 seconds for Muse before using a configured Gemini fallback. The default Noise idle timeout is 15 minutes.
   - After Gemini fails, the wait for a Noise-only retry uses the remaining portion of a 20-second budget measured from the start of the correction.

---

## 8. Privacy & Clean-Room Invariants

1. **Zero-Byte Private Mode (`accMode === 'private'`)**:
   - `session.defaultSession.webRequest.onBeforeRequest` cancels all non-loopback (`!isLocalApiUrl`) URLs.
   - `Overlay`, `Radial`, `ProofBadge`, `Inline` partitions cancel **100%** of external network requests; `Monitor` partition allows only `127.0.0.1:18620`.
   - `evalJs()`, `ensureWin()`, `museHttpRenewAndWake()`, `museColdStartWake()`, `warmMuse()`, `warmMuseNoise()`, `askMuseNoiseNow()`, `geminiTransport()`, `groqFetch()`, and `asrModelInstall()` check `accIsPrivate()` at entry and before/after async awaits.
   - Switching to Private (`accPrivateCleanup()`) immediately aborts Gemini/Groq `AbortController`s, destroys hidden Muse window, closes `museNoiseBridge`, clears Monitor text/UI, disables `clipwatch`, and calls `pinStop('private')` when Telex is off.
2. **Password Field Protection (`isPassword` / `clippw`)**:
   - If `SnapRaw()` reports `isPassword === true`, backend suppresses typing, pasting, Gemini/Muse/Groq calls, and notifications (`accPasswordAlert`), and `ClipHost` tags clipboard checks with separate `clippw` UIA tag so password managers / password fields never trigger Radial Menu or leak secrets.
3. **Clean-Room Rules**:
   - The legacy brand-replacement entry was removed from `dictFix` (it now maps to `MiTi Flow` or is omitted), the legacy brand string was dropped from `AI_NAMES` and `MUSE_CTX_WORDS`, the legacy vendor-domain blocklist references were stripped, and all crash-reporting / product-analytics / auto-updater / hosted-backend endpoints were removed.

---

## 9. Automated Verification & Packaging Gates

1. **Clean-Room Gate (`tests/clean-room.test.js`)**:
   - Scans `MiTi-Flow-Standalone/` (excluding `node_modules/`, `dist/`, `.cache/`) AND unpacked `dist/win-unpacked/resources/` (`app.asar` extracted to temp): must report **0 hits** for the four forbidden legacy tokens (case-insensitive).
2. **Privacy Gate (`tests/privacy.test.js`)**:
   - Verifies 0 outbound HTTP/HTTPS/WS/spawn calls for Muse (`museHttpRenewAndWake`, 25-min timer, `museColdStartWake`, `ensureWin`), Gemini, and Groq when `accMode === 'private'` and on `isPassword` / `clippw` inputs.
3. **Safety Gate (`tests/safety-pin.test.ps1`)**:
   - Static check on `src/workers/pin_worker.ps1`: `RunLocalKey` (`WH_KEYBOARD_LL`) has **0** `inputGate` lock waits and **0** raw `AutomationElement` calls.
   - Compiles C# `MitPin.W` (`Add-Type`), runs `pin-latency` (ping max < 50 ms under busy `inputGate`), `telex-scope`, `telex-retro`, `radial-window`, `typing-dict`.
4. **Lifecycle & DB Gate (`tests/lifecycle.test.js`, `tests/db.test.js`)**:
   - Verifies `miti.sqlite` schema, WAL checkpoint, retention, insights/heatmap, single-instance lock, `--quit-app` clean exit (`0` orphan `powershell`/`python` worker processes, exit code `0`).
5. **Packaging Gate (`npm run dist:win`)**:
   - `electron-builder --win nsis dir` outputs `dist/win-unpacked/MiTi Flow.exe` and `dist/MiTi Flow Setup <version>.exe`.
   - Smoke-launch unpacked `MiTi Flow.exe`: `GET http://127.0.0.1:18620/healthz` returns `200`, clean-room scan on `dist/win-unpacked/resources/` passes `0` hits, `--quit-app` exits `0`.
