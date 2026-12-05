# MiTi Flow Standalone — Báo cáo Chặng 1

**Ngày:** 2026-12-03 · **Máy:** Windows x64 · **Thư mục:** `MiTi-Flow-Standalone\` (ngang cấp `src\`)

## 1. Kết luận nhanh

| Hạng mục | Trạng thái |
|---|---|
| Dự án Electron + electron-builder | ✅ có (`miti-flow`, `vn.miti.flow`, x64, NSIS + dir) |
| Single-instance lock + `--quit-app` | ✅ chạy thật, thoát mã 0 |
| System Tray đóng sạch tiến trình con + `miti.sqlite` | ✅ 0 tiến trình mồ côi, WAL checkpoint |
| `GET /healthz` bản dev | ✅ `{"status":"ok","authed":false}` |
| `pin-compile.ps1` | ✅ `COMPILE OK` |
| `telex-retro.test.ps1` | ✅ **84/84 PASS** (0 FAIL) |
| 0 dấu vết thương hiệu cũ | ✅ quét toàn cây: **0 hit** |
| `%APPDATA%\MiTi Flow\` (`miti.sqlite`, `persist:muse`) | ✅ có, `Partitions\muse` tồn tại |

## 2. Lỗi tìm thấy và đã sửa trong phiên này

Bản dựng trước đó **không khởi động được** (chưa từng tạo `%APPDATA%\MiTi Flow\`). Nguyên nhân gốc và cách sửa:

1. **`ERR_SHIM is not defined`** — hằng `ERR_SHIM` bị mất khi chuyển `muse-backend.js` sang bản độc lập, trong khi `app.on('web-contents-created')` vẫn dùng. Mỗi lần mở cửa sổ là một `uncaughtException` → Electron bật hộp thoại **Error** chặn vòng lặp sự kiện chính → HTTP server *listen* nhưng **không bao giờ trả lời**. Đã khôi phục nguyên văn khối `ERR_SHIM` từ `src/muse-backend.js`.
2. **`WRITING_SETTINGS_SHIM` mồ côi** — nhánh tiêm shim của Hub Muse cũ còn sót, tham chiếu biến không tồn tại. Đã bỏ (bản độc lập không còn Hub Muse cũ).
3. **`inlineWin is not defined`** — `stopBackendGraceful()` duyệt `[win, monWin, overlayWin, radialWin, inlineWin, proofBadgeWin]` nhưng bản độc lập chỉ có 3 cửa sổ đầu. Lỗi này làm **`--quit-app` treo**: ứng dụng không bao giờ thoát. Đã rút gọn còn các cửa sổ có thật.
4. **`The "file" argument must be of type string. Received an instance of Promise`** — `museNoiseDefaults()` gọi `asrPython()` (đã thành async để không chặn main thread) rồi truyền Promise vào `spawn`. Đã: dùng `cachedAsrPython` (đồng bộ) khi dựng config mặc định, và `askMuseNoiseNow()` `await asrPython()` trước khi spawn bridge. Sau sửa, log là `noise warm failed noise-closed` (worker thoát vì chưa đăng nhập Muse) — không còn TypeError.
5. **`typing dict tray missing`** — `typingDictInit()` bọc menu qua hook legacy `globalThis.__mitiAcc` (bản độc lập không set). `src/main/tray.js` đã có sẵn mục `miti-typing-dict`, nên đã cho `typingDictInit()` thoát sớm ở chế độ standalone.
6. **`tests/unit/pin-compile.ps1` thiếu** — đã thêm, trỏ `../../src/workers/pin_worker.ps1`.
7. **3 test harness hỏng do môi trường** (không phải lỗi app):
   - `lifecycle.test.js`: allowlist `require` thiếu `string_decoder`/`stream`/`https`; `spawn(..., {env: {...process}})` truyền object vào env → `TypeError`. Sửa: thêm module, dùng `{...process.env}`, xoá `ELECTRON_RUN_AS_NODE`/`NODE_OPTIONS` kế thừa.
   - `safety-pin.test.ps1`, `pin-latency.test.ps1`, `typing-dict.test.ps1`: `ProcessStartInfo.EnvironmentVariables[...]` ném *"Cannot index into a null array"* trên build PowerShell 5.1 này (đã tái hiện độc lập). Sửa: đặt biến ở tiến trình cha để con kế thừa.

> Lưu ý môi trường: shell của máy đặt `ELECTRON_RUN_AS_NODE=1`, khiến Electron chạy như Node thuần (`app` undefined). Khi chạy tay phải `env -u ELECTRON_RUN_AS_NODE`.

## 3. Công nghệ lõi đã kế thừa (đã kiểm trong mã)

**`src/main/backend.js`** (12 600 dòng, vẫn **một file**, SHA1 `58be1899063c`):
- `GET https://muse.ai/api/session?vm_state=live` pre-renew/wake, áp `Set-Cookie` xoay vòng, `POST /api/hatch/vm/wake`, timer 25 phút.
- `isMuseReady()` = `!accIsPrivate() && museVmState === 'RUNNING' && museNoiseBridge.isReady()`.
- **Không còn Web DOM prewarm**: `warmMuse()` thoát ngay nếu `!win` — chỉ làm ấm khi cửa sổ đã tồn tại.
- Gemini Cold-Start Fast-Lane: `museColdStartRoute` / `coldStartGeminiConfig` / `museColdStartWake`.
- Chế độ riêng tư: `onBeforeRequest` chặn mọi URL ngoài loopback; mọi đường Muse/Gemini/Groq kiểm `accIsPrivate()` ở đầu và sau `await`.

**`src/workers/pin_worker.ps1`** (6 191 dòng, một file, SHA1 `7fcab2c49d31`):
- So với `src/pin_worker.ps1` chỉ lệch **176 dòng**: bỏ 1 chú thích nhắc thương hiệu cũ + thêm `cmd:"micwatch"` và lớp `MicHotkeyWatcher`.
- Telex + `RetroWord`, FastPaste lô **64 ký tự**, ack **1200 ms**, `typing-dict-autofix` xác nhận bằng Space, Radial Menu: tất cả còn nguyên (chứng minh bằng test bên dưới).
- `RetroWebVeto` vẫn tồn tại trong mã nguồn gốc — **không sửa**, vì yêu cầu là kế thừa nguyên vẹn.

**ASR cục bộ:** `asr_worker.py` (SHA1 `6d52a3b1a358`) — log thật: `asr worker ready 1868 ms cpu int8 threads 8`, model `small`, `asrLang=vi`.

**Mic mới:** `src/renderer/mic/` (`mic-capture.html/js`, `recorderWorklet.js`) dùng `AudioWorkletNode('recorder-processor')` + `getUserMedia`, resample về 16 kHz, frame 40 ms PCM16. **0 tham chiếu** tới helper cũ.

**`miti.sqlite`:** `src/main/db.js` (659 dòng) — 6 bảng, WAL, `purgeOldAudio(14)`. Thêm mới `importLegacyHistory()` + `findLegacyFlowDb()`: mở `flow.sqlite` cũ bằng `{ readOnly: true }`, idempotent, **không ghi vào file nguồn** (đã kiểm: kích thước file không đổi). Không hard-code tên thư mục cũ trong mã (giữ clean-room). Dùng qua CLI:
```
electron . --import-legacy-history="<đường dẫn flow.sqlite>"
# hoặc đặt MITI_LEGACY_DB, hoặc để trống -> tự quét 1 cấp trong %APPDATA%
```
Kết quả thật: `{"ok":true,"read":2,"inserted":2,"skipped":0}` rồi chạy lại `{"inserted":0,"skipped":2}`.

## 4. Kết quả kiểm thử

| Bộ test | Kết quả |
|---|---|
| `telex-retro.test.ps1` | **84/84** |
| `telex-scope.test.ps1` | **69/69** |
| `radial-window.test.ps1` | **65/65** |
| `pin-latency.test.ps1` | **20/20** |
| `typing-dict.test.ps1` | **4701 PASS / 0 FAIL** |
| `ime-chord.test.ps1` | 16/16 |
| `draft-window.test.ps1` | 11/11 |
| `manual-segment.test.ps1` | 35/35 |
| `safety-pin.test.ps1` | **14/14** — hook `WH_KEYBOARD_LL` **0** lần lấy `inputGate`, **0** lần gọi `AutomationElement`, **0** `Sleep/Wait`; ping max **2,9 ms** khi `inputGate` bận |
| `clean-room.test.js` | 3/3 |
| `db` / `privacy` / `preload-security` / `mic-pipeline` | 4/4 · 3/3 · 3/3 · 4/4 |
| `lifecycle.test.js` | 2/2 (gồm spawn Electron thật: single-instance, `/healthz`, `--quit-app`, toàn vẹn sqlite) |

## 5. Vòng đời đã đo thật

- Khởi động: `listening on 18620` → `pin worker ready 56 ms` → `asr worker ready 1868 ms` → hotkey `Ctrl+Alt+X/M/L`.
- `--quit-app`: mã thoát **0**, cổng 18620 đóng, **0** tiến trình electron/powershell/python mồ côi, `miti.sqlite` còn **65 536 B** và **không còn** `-wal`/`-shm` (đã checkpoint).

## 6. Chưa làm / bước tiếp theo

- **Chưa chạy `electron-builder`** (mới cấu hình). Cần: `npm run dist:win` rồi chạy `tests/package-smoke.js` trên `dist\win-unpacked`.
- **Chưa kiểm bằng tay**: UI Hub/Radial/Monitor (Chặng 1 chưa yêu cầu), thu âm micro thật, đăng nhập Muse thật, dán/Enter thật ra app đích.
- `noise warm` hiện dừng ở `noise-closed` vì máy chưa đăng nhập Muse — cần đăng nhập để đo đường Noise.
- Tray: `/muse/acc/status` báo `tray.loaded=false` (thống kê của hook legacy); tray thật do `src/main/tray.js` tạo, chưa kiểm bằng mắt vì taskbar đang ẩn.
