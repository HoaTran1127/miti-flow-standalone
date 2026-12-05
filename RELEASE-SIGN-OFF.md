# RELEASE SIGN-OFF — MiTi Flow Standalone 1.0.0

> Ngày: 2026-12-05 (Final Polish & Release Sign-off). Build mới toàn bộ bằng `npm run dist:win`,
> không chạy `icacls` tay ở bất kỳ bước nào. Mọi con số dưới đây là đầu ra thật của lệnh ghi kèm.

## 0. Bản phát hành

| Artifact | SHA1 | Kích thước |
|---|---|---|
| `dist\win-unpacked\MiTi Flow.exe` | `0cb54d28c7c920aabba36dc1ef37a07d9801e868` | 239.246.336 bytes |
| `dist\win-unpacked\resources\app.asar` | `ac645e6125485787f032ada9a21bfa977a338eed` | — |
| `dist\MiTi Flow Setup 1.0.0.exe` | `e288880be68e6499264321de40e37a544433ef1e` | 113.971.191 bytes |

Mã nguồn liên quan (SHA1):

| File | SHA1 |
|---|---|
| `src/workers/pin_worker.ps1` | `686f66e4d0449e77714a2776aa9e6523b436bdb7` |
| `src/workers/muse-noise-bridge.js` | `d13675ece8d77eb0d1c6f531c6b1d65d746ec019` |
| `src/main/backend.js` | `fb47e171bd416ea540038c0bc1b72e4926434fc5` |
| `src/renderer/hub/recorder.js` | `6d472ef801735b7e83b8268dfeef41ff53be5185` |
| `tools/after-pack.js` | `288ff2ccb856ef8a4ae61543ea4b2fbf8a1981b2` |
| `tests/unit/mic-hotkey.test.ps1` | `8cf088f120ea4093dfc1e59e10a0e2101c7c3bf0` |
| `tests/unit/muse-noise-bridge.test.js` | `326b796f0383ae8e8e34bae442387cd05de38ba9` |
| `tests/integration-wiring.js` | `4977c5789a3b899437abc4558a458ce2dce987f9` |
| `tests/package-smoke.js` | `a1df48b4a7202169f6c5d082a34d9472fbb714de` |

## 1. Hạng mục 1 — Tự động hoá ACL sandbox Chromium (`tools/after-pack.js`)

- Thêm `ensureAppContainerAcl(appOutDir, phase)` chạy **cuối** `writeIdentity` (sau khi `rcedit` ghi icon +
  VersionInfo), Windows-only: `icacls "<appOutDir>" /grant *S-1-15-2-1:(OI)(CI)(RX) /T`, sau đó **đọc lại**
  ACL của thư mục và **ném lỗi build** nếu không thấy `ALL APPLICATION PACKAGES` hoặc icacls báo
  `Failed processing > 0 files`.
- Vì `identity-hook.js` gọi lại `writeIdentity` sau `signApp`, bước ACL chạy cả 2 lượt (idempotent).

Log thật trong lần build này:

```
[after-pack:afterPack] ACL *S-1-15-2-1:(OI)(CI)(RX) -> processed file: ...\dist\win-unpacked | doc lai: ALL APPLICATION PACKAGES da co quyen RX
[after-pack:afterSignApp] ACL *S-1-15-2-1:(OI)(CI)(RX) -> processed file: ...\dist\win-unpacked | doc lai: ALL APPLICATION PACKAGES da co quyen RX
```

ACE đọc lại bằng `Get-Acl`:

```
IdentityReference : APPLICATION PACKAGE AUTHORITY\ALL APPLICATION PACKAGES
FileSystemRights  : ReadAndExecute, Synchronize
InheritanceFlags  : ContainerInherit, ObjectInherit
```

`package-smoke` xác nhận sau build: `acl: win-unpacked has ALL APPLICATION PACKAGES (from after-pack)`
và `.exe` khởi động bình thường trong smoke (không icacls tay).

## 2. Hạng mục 2 — Phím chuột (nút đơn + tổ hợp có phím bổ trợ)

| Yêu cầu | Kết quả |
|---|---|
| Cấu hình `17+5`: chỉ VK5 xuống **không** kích hoạt | `mouse: bare Mouse4 (VK5 only) does NOT trigger 17+5` — PASS |
| `17+5`: VK17+VK5 kích hoạt | `Ctrl(162)+Mouse4 triggers 17+5`, `generic Ctrl(17)+Mouse4 also triggers 17+5` — PASS |
| Nút đơn Mouse 4 / Mouse 5 / giữa kích hoạt ngay, cả Push-to-Talk lẫn rảnh tay | 18 ca `single <Mouse4|Mouse5|MouseMiddle> down/up/press1/press2 (hold|toggle)` — PASS |
| Worker thật nhận tổ hợp chuột | `ipc: micwatch Ctrl+Mouse4 (17+5) enables and polls VK 5`, `ipc: micwatch single Mouse4 (5) toggle enables and polls VK 5` — PASS |
| Bộ ghi phím Hub: bấm thật Mouse 4 trên ô "Giữ để nói" | `wiring:packaged recorder UI: bam Mouse 4 -> 5 / Mouse4`; nhãn "Mouse 4 (Back)" |

`tests/unit/mic-hotkey.test.ps1` → **55/55 passed** (trước là 12 ca).

Sửa kèm phát hiện khi mở rộng test (`src/renderer/hub/recorder.js`): mã VK **chung** `17/16/18/91`
(do `micwatch`/backend lưu dạng "17+5") từng bị coi là "phím ký tự" (`check` trả `mouse-with-key`)
và nhãn đọc sai thứ tự ("Mouse 4 (Back) + 17"). Nay `isModifier` nhận cả mã chung, `LABEL_RANK`
+ `vkToLabel` đọc đúng → "Ctrl + Mouse 4 (Back)", `check([17,5])` = `"5+17"`. `tools/check-recorder.js`
có thêm 9 ca (gồm bấm chuột thật qua `MouseEvent button:3`).

## 3. Hạng mục 3 — Đường gọi thật (Groq / Muse Noise / Gemini Cold-Start / Hub)

- **Groq**: `groqFetch` là cửa duy nhất của `listModels` (`/models`), `testConnection` và `transcribeAudio`
  (`/audio/transcriptions`) — mọi request đều mang `User-Agent: <CHROME_UA>` + `Accept: application/json`
  (backend.js:4438). Lỗi đọc thẳng HTTP thật (`groq-http-4xx`), 429 → cooldown ≥ 60 s, 401/403 → cooldown khóa,
  thiếu khóa/`groq-key`/Riêng tư → rơi về `whisper-small` máy (`asrEngineId`).
  Kiểm trên bản đóng gói: `groq test -> groq-http-401` (khoa gia, lỗi thật từ api.groq.com, **không** 403 Cloudflare).
- **Gemini**: `gemini test -> gemini-key` (400 `API_KEY_INVALID` được map đúng, không phải `http-400` thô).
- **Muse Noise / Cold-Start**: đọc lại mã — VM ngủ (`vm-not-running`/`not-assigned`) → `NOISE_PRE:<code>`,
  **không** mở web DOM, đánh thức nền (gap 30 s); `pre`/`rejected` → web trần 12 s (`MUSE_WEB_FALLBACK_MS`);
  `museOutcome()` ghi `muse outcome <loại> connect … ack … first … total … path … via …` (NOISE_TIMEOUT /
  NOISE_FAIL / DOM_FALLBACK / MUSE_REFUSAL / PARSE_FALLBACK), `museColdSegRecord` lưu `connectMs`/`firstMs`/`via`;
  Fast-Lane ghi `correction route=gemini-coldstart` / `correction route=muse-coldstart-fallback` (rơi về Noise,
  `noWebFallback: true`, ngân sách 45 s).
- **Hub renderer**: `check:hub` (bấm thật 6 tab, đọc DOM/tiêu đề/thẻ) **PASS, 0 console error**;
  `wiring:packaged` đọc DOM thật của footer (`#light-gemini-note`: "chưa có khóa" → "Fast-Lane" → "chưa có khóa"),
  cửa sổ Muse login `https://muse.ai/thread/new` **0 console error**, `ai:museCheck` với cookie gia →
  `http_401` (không báo đăng nhập giả), không gọi `/api/user|me|account`.
- **Riêng tư**: `ai:museCheck` → `{ok:false, error:'private'}`; `correction-groq-test`/`correction-test` →
  `error:'private'`; log sau mốc đánh dấu **0 dòng** outbound (Groq/Gemini/Muse/hatch).

## 4. Hạng mục 4 — Nghiệm thu trên bản đóng gói mới

### 4.1 `node --test "tests/*.test.js"` (gồm clean-room trên `resources\` + `app.asar` giải nén)

```
ℹ tests 34
ℹ pass 34
ℹ fail 0
EXIT=0
```

### 4.2 `node tests/integration-wiring.js` với `MITI_WIRING_TARGET=packaged`

```
[wiring:packaged] icon dev: 16/32/48/64/128/256
[wiring:packaged] icon packaged: ...\dist\win-unpacked\resources\assets\miti.ico
[wiring:packaged] BrowserWindow co icon: 8
[wiring:packaged] ai:state: hasKey = false | noise available = true
[wiring:packaged] groq: saved key, hasKey = true
[wiring:packaged] groq test -> groq-http-401
[wiring:packaged] gemini test -> gemini-key
[wiring:packaged] DOM footer (no key): chưa có khóa
[wiring:packaged] DOM footer (main key): Fast-Lane
[wiring:packaged] DOM main-key placeholder: Đã lưu khóa (nhập mới để thay)…
[wiring:packaged] DOM footer (main+backup): Fast-Lane | backupCount 1
[wiring:packaged] DOM footer (after remove all): chưa có khóa
[wiring:packaged] mouse 5 (Mouse4) -> worker poll VK 5
[wiring:packaged] mouse 4 (MouseMiddle) -> worker poll VK 4
[wiring:packaged] mouse 6 (Mouse5) -> worker poll VK 6
[wiring:packaged] mouse 17+5 (Ctrl+Mouse4) -> worker poll VK 5
[wiring:packaged] recorder UI: bam Mouse 4 -> 5 / Mouse4
[wiring:packaged] Muse window -> https://muse.ai/thread/new | console errors: 0
[wiring:packaged] ai:museCheck (fake cookie) -> status http_401 | authed false | footer: chưa đăng nhập
[wiring:packaged] private mode: 0 outbound Groq/Gemini
[wiring:packaged] PASS
```

Báo cáo JSON: `private = {groq:"private", gemini:"private", muse:"private", outbound:0}`.
Thoát `--quit-app` mã 0, cổng 18620 đóng, `miti.sqlite` không `-wal`/`-shm`, `integrity_check = ok`.

### 4.3 `node tests/package-smoke.js` trên `.exe` thật

```
[package-smoke] exe metadata: {"FileVersion":"1.0.0","ProductVersion":"1.0.0","ProductName":"MiTi Flow",
  "CompanyName":"MiTi Flow","OriginalFilename":"MiTi Flow.exe","FileDescription":"MiTi Flow",
  "LegalCopyright":"Copyright (c) 2026 MiTi Flow","InternalName":"MiTi Flow"}
[package-smoke] /healthz -> 200 {"status":"ok","authed":false}
[package-smoke] tray.loaded = true | items = 10
[package-smoke] workers resolved under resources\workers (packaged = true )
[package-smoke] icon: assets\miti.ico sizes = 16/32/48/64/128/256 | empty = false
[package-smoke] acl: win-unpacked has ALL APPLICATION PACKAGES (from after-pack)
[package-smoke] private mode: 0 outbound Muse/Gemini/Groq attempt
[package-smoke] restored mode = accurate
[package-smoke] child exited 0 null
[package-smoke] PASS
```

(clean-room trong smoke: 3/3 PASS; không orphan; cổng 18620 = 0; `miti.sqlite` nguyên vẹn.)

### 4.4 Icon + VersionInfo

```
node tools/probe-icon.js -> "ok": true, "total": 23, "passed": 23, EXIT=0
(Get-Item "dist\win-unpacked\MiTi Flow.exe").VersionInfo:
ProductName      : MiTi Flow
FileDescription  : MiTi Flow
OriginalFilename : MiTi Flow.exe
InternalName     : MiTi Flow
FileVersion      : 1.0.0
ProductVersion   : 1.0.0
```

### 4.5 Bất biến `WH_KEYBOARD_LL` — `tests/safety-pin.test.ps1`

```
OK   clean-room: 0 legacy brand/telemetry strings in pin_worker.ps1
OK   safety: WH_KEYBOARD_LL never acquires or touches inputGate
OK   safety: WH_KEYBOARD_LL never calls raw AutomationElement.*
OK   safety: WH_KEYBOARD_LL never uses 1000ms UiaCmdMs
OK   safety: RunLocalKey never calls Wait() or Thread.Sleep()
OK   safety: micwatch never uses inputGate or AutomationElement
OK   compile: C# MitPin.W builds cleanly
OK   smoke: pin_worker ready=true
OK   latency: ping max < 50 ms during inputGate hold (n=15, max=9.8 ms)
OK   lifecycle: pin_worker exits cleanly after bye <= 8s
14/14 passed
```

`tests/unit/mic-hotkey.test.ps1` → **55/55 passed**.
`node --test tests/unit/muse-noise-bridge.test.js` → **8/8 pass** (harness cũ dừng ở 1/7 vì bridge mở 2
interface readline + gọi `stdin.write(line, cb)` — đã sửa harness, không đổi sản phẩm).

## 5. Ràng buộc bất biến đã giữ

- Không sửa/xoá/tạo gì trong `src\` bản cũ hay dữ liệu `%APPDATA%`/`%LOCALAPPDATA%` (mọi harness chạy với
  `MITI_USER_DATA_DIR`/`APPDATA` tạm).
- Clean-room: 0 hit trên nguồn, `resources\` và `app.asar` giải nén; metadata `.exe` sạch (smoke PASS).
- `WH_KEYBOARD_LL` không lock `inputGate`, không UIA đồng bộ trong `RunLocalKey` (14/14).
- Riêng tư / `clippw`: 0 byte ra Muse/Gemini/Groq (wiring + smoke + privacy tests).
- Thoát sạch: exit 0, cổng 18620 trống, 0 orphan, `miti.sqlite` không `-wal`/`-shm`, `integrity_check ok`;
  mọi harness/`dev-start` đều xoá `ELECTRON_RUN_AS_NODE`/`NODE_OPTIONS`.
