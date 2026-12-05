# MiTi Flow Standalone — Release v1.0.0

> Nghiệm thu: 2026-12-05. Build toàn bộ bằng `npm run dist:win`, không chạy `icacls` tay.
> Mọi SHA1 dưới đây đã được đọc lại từ artifact thật trên máy (`Get-FileHash -Algorithm SHA1`).

## 1. Artifact phát hành

| Artifact | SHA1 | Kích thước |
|---|---|---|
| `dist\win-unpacked\MiTi Flow.exe` | `0cb54d28c7c920aabba36dc1ef37a07d9801e868` | 239.246.336 bytes |
| `dist\win-unpacked\resources\app.asar` | `ac645e6125485787f032ada9a21bfa977a338eed` | — |
| `dist\MiTi Flow Setup 1.0.0.exe` | `e288880be68e6499264321de40e37a544433ef1e` | 113.971.191 bytes |

Metadata `.exe` (VersionInfo): ProductName/FileDescription/OriginalFilename/InternalName = `MiTi Flow`,
CompanyName = `MiTi Flow`, FileVersion/ProductVersion = `1.0.0`, LegalCopyright = `Copyright (c) 2026 MiTi Flow`.

Mã nguồn tương ứng (SHA1): `pin_worker.ps1` `686f66e4…`, `muse-noise-bridge.js` `d13675ec…`,
`backend.js` `fb47e171…`, `recorder.js` `6d472ef8…`, `after-pack.js` `288ff2cc…`.

## 2. Cổng test đã PASS

| Cổng | Kết quả |
|---|---|
| `node --test tests/clean-room.test.js` | 3/3 PASS, 0 hit thương hiệu cũ (nguồn + `resources\` + `app.asar` giải nén) |
| `node --test "tests/*.test.js"` | 34/34 PASS |
| `tests/safety-pin.test.ps1` | 14/14 PASS — `WH_KEYBOARD_LL` không chạm `inputGate`, `RunLocalKey` không UIA đồng bộ, ping max < 50 ms |
| `tests/unit/mic-hotkey.test.ps1` | 55/55 PASS (chuột đơn + tổ hợp 17+5, Push-to-Talk + rảnh tay) |
| `tests/unit/muse-noise-bridge.test.js` | 8/8 PASS |
| `node tests/package-smoke.js` (`.exe` thật) | PASS — `/healthz` 200, tray 10 mục, workers packaged, ACL ALL APPLICATION PACKAGES, Riêng tư 0 outbound |
| `node tests/integration-wiring.js` (`MITI_WIRING_TARGET=packaged`) | PASS — 6 tab Hub 0 console error, Muse `http_401` với cookie giả, Riêng tư 0 outbound |
| `node tools/probe-icon.js` | 23/23 PASS (16/32/48/64/128/256) |

## 3. Bất biến đã giữ

- **Riêng tư** (`accMode === 'private'`) và ô mật khẩu (`clippw`): 0 byte ra Muse/Gemini/Groq (wiring + smoke + privacy tests).
- **Thoát sạch**: `--quit-app` exit 0, cổng 18620 đóng, 0 orphan, `miti.sqlite` không `-wal`/`-shm`, `integrity_check ok`.
- **`WH_KEYBOARD_LL`** không lock `inputGate`, không gọi UIA đồng bộ trong `RunLocalKey`.
- Không sửa/xoá gì trong `src\` bản cũ hay `%APPDATA%`/`%LOCALAPPDATA%`; harness chạy với user-data tạm.

## 4. Mã hoá dữ liệu (Groq / Gemini / Muse)

- **Groq**: một cửa `groqFetch` mang `User-Agent` Chrome + `Accept: application/json`; 429 → cooldown ≥ 60 s,
  401/403 → cooldown khóa, thiếu khóa/Riêng tư → rơi về `whisper-small` máy.
- **Gemini**: `API_KEY_INVALID` map thành `gemini-key` (không phải `http-400` thô).
- **Muse Noise**: VM ngủ (`vm-not-running`/`not-assigned`) → `NOISE_PRE`, không mở web DOM, đánh thức nền gap 30 s;
  `pre`/`rejected` → web trần 12 s.
- **Hub**: footer `#light-gemini-note` phản ánh khóa thật; `ai:museCheck` không gọi `/api/user|me|account`.
