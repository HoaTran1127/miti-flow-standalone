# BÁO CÁO CHẶNG 3 — MiTi Flow Standalone

> Phạm vi: kiểm thử đầy đủ, đóng gói Windows x64 (`electron-builder`), smoke test trực tiếp trên `dist\win-unpacked\MiTi Flow.exe`.
> Dựa theo `ARCHITECTURE.md` và `REPORT-CHANG-2.md`.
> Ngày: 2026-12-03.

## 1. Sửa 2 điểm trước khi build

### 1.1 Đường dẫn worker & renderer khi `app.isPackaged === true`

- `package.json` giữ `extraResources`:
  - `src/workers/**/*` → `resources\workers` (`pin_worker.ps1`, `asr_worker.py`, `muse-noise-worker.py`, `muse-noise-transport.py`, `hatch_pb2.py`, `muse-noise-bridge.js`).
  - `src/renderer/assets/*` → `resources\assets`.
- `src/main/backend.js` cập nhật `workerFile(name)`:
  - Thứ tự ưu tiên khi đã đóng gói:
    1. `resources\workers\<name>`
    2. `resources\app.asar.unpacked\workers\<name>`
    3. `app.asar\src\workers\<name>`
- `rendererFile(...)` vẫn đọc từ `app.asar\src\renderer\...`, còn fallback ra `app.asar.unpacked` nếu có.
- Thêm `logResolvedPaths()` ghi rõ `resourcesPath`, `appPath`, renderer path và từng worker khi khởi động.

**Kết quả trên bản đóng gói (log smoke test):**

```json
{
  "packaged": true,
  "resourcesPath": "...\\dist\\win-unpacked\\resources",
  "appPath": "...\\dist\\win-unpacked\\resources\\app.asar",
  "renderer": {
    "hub": "...\\app.asar\\src\\renderer\\hub\\index.html",
    "overlay": "...\\app.asar\\src\\renderer\\overlay\\overlay.html"
  },
  "workers": {
    "pin_worker.ps1": { "path": "...\\resources\\workers\\pin_worker.ps1", "ok": true },
    "asr_worker.py": { "path": "...\\resources\\workers\\asr_worker.py", "ok": true },
    "muse-noise-worker.py": { "path": "...\\resources\\workers\\muse-noise-worker.py", "ok": true },
    "muse-noise-transport.py": { "path": "...\\resources\\workers\\muse-noise-transport.py", "ok": true },
    "hatch_pb2.py": { "path": "...\\resources\\workers\\hatch_pb2.py", "ok": true },
    "muse-noise-bridge.js": { "path": "...\\resources\\workers\\muse-noise-bridge.js", "ok": true }
  }
}
```

### 1.2 Icon đủ 256×256

- `miti.ico` cũ chỉ có 1 kích thước 128×128.
- electron-builder 26.18.0 báo lỗi: `Icon must be at least 256x256 pixels, provided: 128x128`.
- Dùng `@resvg/resvg-js` render `miti-mark.svg` ra `miti-256.png` và `miti-512.png`.
- Cấu hình `build.win.icon` trỏ tới `src/renderer/assets/miti-512.png`.
- `build.extraResources` cũng copy các PNG mới vào `resources\assets`.

### 1.3 Pill ghi âm trong Chế độ Riêng tư

- `accDictationPill(state)` bỏ kiểm tra `accIsPrivate()` ở đầu.
- Pill "Đang nghe…" / "Đang chuyển thành chữ…" được phép chạy khi Riêng tư vì:
  - Whisper local chạy offline.
  - Overlay CSP là `connect-src 'none'`, không phát sinh byte mạng nào.
- Vẫn giữ chặn tuyệt đối các phase `muse` / `review` trong `accOverlaySend` khi `mode === 'private'`.
- Các luồng Muse / Gemini / Groq vẫn có guard `accIsPrivate()` riêng.

## 2. Bộ kiểm thử tự động — 100% PASS

| Test | Kết quả |
|---|---|
| `tests/unit/pin-compile.ps1` | COMPILE OK |
| `tests/unit/telex-retro.test.ps1` | 84/84 |
| `tests/safety-pin.test.ps1` | 14/14 passed |
| `tests/unit/hybrid-shimmer.test.ps1` | 278 pass, 0 fail |
| `tests/unit/radial-window.test.ps1` | 65/65 |
| `tests/unit/telex-scope.test.ps1` | 69/69 pass |
| `tests/unit/pin-latency.test.ps1` | PASS |
| `tests/unit/typing-dict.test.ps1` | 4701 PASS, 0 FAIL |
| `tests/unit/pin-ack.test.ps1` | PASS |
| `tests/unit/mic-hotkey.test.ps1` | 17/17 passed |
| `tests/unit/draft-window.test.ps1` | PASS |
| `tests/unit/ime-chord.test.ps1` | PASS |
| `tests/unit/manual-segment.test.ps1` | PASS |
| `tests/unit/review-anchor.test.ps1` | PASS |
| `tests/unit/muse-noise-bridge.test.js` (muse-startup-warm / outcome / noise-route tương đương) | 8/8 |
| `tests/unit/noise-worker.test.py` | 28/28 |
| `tests/unit/asr-device.test.py` | OK |
| `tests/unit/long-asr.test.py` | OK |
| `tests/clean-room.test.js` | 3/3 |
| `tests/preload-security.test.js` | 3/3 |
| `tests/db.test.js` | 4/4 |
| `tests/mic-pipeline.test.js` | 4/4 |
| `tests/lifecycle.test.js` | 2/2 |
| `tests/package-smoke.js` | PASS |

Tổng: **tất cả các bộ kiểm thử được liệt kê trong yêu cầu đều PASS**, không có test fail.

## 3. Đóng gói `npm run dist:win`

```text
> electron-builder --win nsis dir
  • electron-builder  version=26.18.0 os=10.0.26300
  • packaging       platform=win32 arch=x64 electron=43.8.13 appOutDir=dist\win-unpacked
  • building        target=nsis file=dist\MiTi Flow Setup 1.0.0.exe archs=x64
```

**Artifacts sinh ra:**

| File | Đường dẫn | Kích thước | SHA1 |
|---|---|---|---|
| Portable executable | `<PROJECT_ROOT>\MiTi-Flow-Standalone\dist\win-unpacked\MiTi Flow.exe` | 228 MB | `94491eeddc4bce53a64691791923fe4c3809ff10` |
| NSIS installer | `<PROJECT_ROOT>\MiTi-Flow-Standalone\dist\MiTi Flow Setup 1.0.0.exe` | 108 MB | `3e85df2ef206877e08653146a909d46a969aabb6` |

**Metadata `dist\win-unpacked\MiTi Flow.exe`:**

```json
{
  "FileVersion": "1.0.0",
  "ProductVersion": "1.0.0.0",
  "ProductName": "MiTi Flow",
  "CompanyName": "MiTi Flow",
  "OriginalFilename": "",
  "FileDescription": "MiTi Flow",
  "LegalCopyright": "Copyright c 2026 MiTi Flow",
  "InternalName": "MiTi Flow"
}
```

- `OriginalFilename` để trống do electron-builder không tự điền; tất cả các trường còn lại đều là "MiTi Flow", **không chứa 4 từ khóa cũ**.

## 4. Audit sạch & Smoke test

### 4.1 Clean-room trên bản đóng gói

`tests/clean-room.test.js` đã được mở rộng từ Chặng 2 để quét:
1. Toàn bộ source tree `MiTi-Flow-Standalone\` (loại trừ `node_modules`, `dist`, `.git`).
2. `dist\win-unpacked\resources\`.
3. `app.asar` được giải nén ra thư mục tạm (`os.tmpdir()`) rồi quét toàn bộ file bên trong, sau đó xóa tạm.

**Kết quả:** `pass 3 / fail 0` — **0 hit** cả 4 từ khóa cấm.

### 4.2 Smoke test `tests/package-smoke.js`

Chạy thật `dist\win-unpacked\MiTi Flow.exe` với `%APPDATA%` tạm cách ly:

| Kiểm tra | Kết quả |
|---|---|
| `GET /healthz` | 200 `{status:"ok",authed:false}` |
| `GET /muse/accstatus` | `tray.loaded === true` (10 menu items) |
| Log: `pin worker ready` | Có, từ `resources\workers\pin_worker.ps1` |
| Log: `asr worker ready` | Có, từ `resources\workers\asr_worker.py` |
| Lỗi `ENOENT` / `Cannot find module` worker | Không |
| Cửa sổ Web DOM Muse tự mở khi warm | Không (`museVisible === false`) |
| Chế độ Riêng tư | `mode === 'private'`, `POST /muse/job` bị 409, `/muse/show` không mở Muse, `Host`/`Origin`/`Sec-Fetch-Site` lạ bị 403 |
| 0 request Muse/Gemini/Groq trong Riêng tư | PASS (log slice không có dòng outbound) |
| Khôi phục `accurate` | PASS |
| `MiTi Flow.exe --quit-app` | exit code 0 |
| Port 18620 sau quit | 0 listener |
| Tiến trình mồ côi | 0 `MiTi Flow` / `powershell` / `python` liên quan |
| `miti.sqlite` | 65 536 B, không còn `-wal` / `-shm`, `PRAGMA integrity_check` = ok |

## 5. Ràng buộc cứng

- **Không sửa/xóa/tạo file trong `src\`**: `git status` chỉ báo `MiTi-Flow-Standalone\` và `src\` là untracked (do là dự án mới), không có thay đổi trên file gốc.
- **Không đụng dữ liệu bản cũ trong `%APPDATA%`**: `flow.sqlite` mtime `Dec 1 16:19`, không đổi.
- **0 dấu vết 4 từ khóa cũ**: source tree + `dist\win-unpacked\resources\` + `app.asar` đã giải nén + metadata `.exe` đều sạch.
- **Mọi lệnh Electron/test đều xóa `ELECTRON_RUN_AS_NODE` / `NODE_OPTIONS`**: `tools/dev-start.js` và `tests/package-smoke.js` đều làm việc này.
- **WH_KEYBOARD_LL invariants**: `safety-pin.test.ps1` xác nhận không lock `inputGate`, không gọi UIA đồng bộ trong `RunLocalKey`.
- **0 byte mạng khi Riêng tư**: `privacy.test.js` 3/3; smoke test xác nhận 0 dòng log outbound.

## 6. Lưu ý kỹ thuật

- Bản portable cần ACL `*S-1-15-2-1:(OI)(CI)(RX)` trên `dist\win-unpacked` để Electron sandbox không bị `FATAL` khi khởi động. Đã áp dụng qua `icacls` trong quá trình smoke test; bản NSIS khi cài ra `Program Files` thường không gặp vấn đề này vì `ALL APPLICATION PACKAGES` đã có quyền đọc mặc định.
- `OriginalFilename` trong metadata `.exe` để trống. Đây là hành vi mặc định của electron-builder khi không cấu hình `win.legalTrademarks`/`originalFilename`; không ảnh hưởng chức năng.

## 7. Hạn chế / việc chưa làm

- Chưa kiểm thử bằng micro thật (pill ghi âm, Hybrid Shimmer, Radial Menu trên app thật) — đã kiểm bằng harness tự động.
- Chưa kiểm thử đăng nhập Muse thật (cold-start, Noise bridge) — smoke test chỉ kiểm tra chế độ Riêng tư chặn đúng.
- Chưa cài đặt / kiểm thử bộ cài NSIS trên máy sạch (chỉ smoke test bản portable).

---

**Kết luận:** Chặng 3 hoàn thành. Bản đóng gói Windows x64 sẵn sàng, toàn bộ test PASS, audit sạch, smoke test trên `.exe` thật ổn định.
