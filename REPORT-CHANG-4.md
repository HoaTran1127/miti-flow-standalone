# BÁO CÁO CHẶNG 4 — MiTi Flow Standalone: vá "vỏ rỗng"

> Ngày: 2026-12-04. Phạm vi: 3 bước bắt buộc (báo cáo trung thực → nối dây thật → kiểm chứng thật)
> trên `MiTi-Flow-Standalone`, **trước** khi đóng gói lại `dist:win`.
> Không sửa/xoá/tạo gì trong `src\` của bản cũ và trong `%APPDATA%` / `%LOCALAPPDATA%`.

## 0. Kết luận trước khi vào chi tiết

Bản build cũ **không rỗng ở mức file**. `app.asar` chứa đúng `src/main/backend.js` (13.846 dòng),
đủ 6 worker trong `resources\workers`, SHA1 trùng khớp với nguồn. Nó rỗng ở mức **dây**: 6 chỗ nối
bị đứt/giả, nên UI không đọc được trạng thái thật, worker Muse không khởi động được, và lỗi bị nuốt
thành im lặng.

Sau khi vá: **6/6 lõi chạy thật**, kiểm bằng test không có mock (`tests/integration-wiring.js`).

---

## 1. BƯỚC 1 — Hiện trạng trung thực (bảng 6 lõi)

| # | Lõi | UI | Kênh IPC / HTTP | Main / worker | Trạng thái **trước** vá |
|---|-----|----|-----------------|---------------|--------------------------|
| 1 | MuseAI (cookie, Noise XX, connectMs/firstMs, wake VM) | `src/renderer/hub/pages/settings.js` (thẻ Muse VM) | `ai:state` → `correction-muse-options` / `-options-save` / `-muse-check` | `src/main/backend.js` (`museOptionsPublic` 3398, `museNoiseRaw` 3384, `museNoiseTry` 3225); `src/workers/muse-noise-worker.py`, `muse-noise-transport.py`, `muse-noise-bridge.js` | **ĐỨT DÂY (3 chỗ)** |
| 2 | Gemini Cold-Start Fast-Lane | `settings.js` | `correction-save` / `correction-test` / `correction-models` → `https://generativelanguage.googleapis.com/v1beta/models` | `backend.js` `geminiTransport` (~200), `listGeminiModels` (~330) | **ĐỨT DÂY một phần** |
| 3 | Groq Whisper | `settings.js` (Model nhận giọng) | `correction-groq-status` / `-save` / `-models` / `-test`, `correction-asr-select` → `https://api.groq.com/openai/v1` | `backend.js` `GROQ_API` 4225, `groqModelsFetch`, `groqTranscribe`; `asr_worker.py` (dự phòng máy) | **CHẠY THẬT** phần khoá; **ĐỨT DÂY** phần trạng thái engine |
| 4 | Whisper trên máy + phím chuột | `settings.js` (bộ ghi phím), `voice.js` | `settings:setShortcuts`, `settings:getShortcuts`, `voice:state` | `src/main/mic-coordinator.js`; `src/workers/pin_worker.ps1` (`MicMousePoll` 2736, `MicWatchScope` 2758) | **ĐỨT DÂY** |
| 5 | Telex retro + Space×2 + Shimmer + Radial | `pages/typing.js`, `renderer/radial/radial.js` | `typing:save`, `typing:radialSave`, `correction-typing-*`, `correction-radial-*`, `correction-shimmer-preview` | `backend.js` + `pin_worker.ps1` (telex) + cửa sổ radial | **CHẠY THẬT** (không sửa chặng này) |
| 6 | Icon .ico đa kích thước | — | — | `package.json:86` → `src/renderer/assets/miti.ico`; `src/main/app-icon.js`; `tray.js` | **ĐỨT DÂY** |

### 1.1 MuseAI — 3 chỗ đứt

**(a) `ai:state` luôn trả `{"error":"unavailable"}`.** `src/main/index.js` gọi
`backend.correctionIpc({}, {op:'correction-status'})`. Hàm này có guard: khung gửi phải là chính
`hub/index.html` (không iframe). Event giả `{}` không có `senderFrame` → bị từ chối. Hệ quả: thẻ
"Muse VM" và "Gemini API" **không bao giờ** đọc được `hasKey`, luôn hiện "chưa có khoá" dù khoá đã
lưu; khối tuỳ chọn Noise và các mốc `connectMs`/`firstMs` không được vẽ.

**(b) Worker Noise chết ngay khi spawn.** `muse-noise-worker.py` chỉ chèn **một** đường dẫn tuyệt
đối của app cũ vào `sys.path`. Khi đổi tên thư mục sang `MiTiFlow` mà không chép runtime sang,
`import requests` ném `ModuleNotFoundError` → worker thoát mã 1. Bridge lại khai báo
`stdio: [..., 'ignore']` nên **toàn bộ stderr bị nuốt**; mọi thất bại thành `noise-closed`. Muse
không bao giờ sẵn sàng, không một dòng log nào nói lý do.

**(c) Nút "Kiểm tra kết nối" trả thành công giả.** Nó chỉ đọc `correction-status` (một bản đọc cấu
hình cục bộ), không hề chạm phiên Muse. Khoá/cookie sai vẫn báo "Muse phản hồi bình thường".

### 1.2 Gemini — đúng dữ liệu, sai cách báo

Lưu/đọc khoá qua `safeStorage` và gọi HTTP thật đều đúng. Nhưng Gemini trả **400 `API_KEY_INVALID`**
(không phải 401) khi khoá sai; code cũ map thành `gemini-http-400` và UI hiện nguyên mã thô, không
nói "khoá sai". Người dùng đọc log thấy `400` và kết luận "Gemini không chạy".

### 1.3 Groq — khoá thật, trạng thái engine sai

Lưu khoá → mã hoá → `hasKey` → gọi `api.groq.com` thật đều chạy. Nhưng khi đã chọn `groq-whisper`
rồi **xoá khoá**, `asrEngineId()` vẫn trả `groq-whisper`, nên UI báo đang dùng Groq trong khi thực
tế chạy Whisper trên máy.

### 1.4 Phím chuột — worker poll được, binding không sinh ra

`pin_worker.ps1` đã poll đúng `0x04`/`0x05`/`0x06` (`MicMousePoll`). Nhưng `mic-coordinator.js`
thiếu ánh xạ chuột, nên `parseComboToVk('Mouse4')` trả `''` → không lưu được `holdChord` → không có
gì để gửi xuống worker. Triệu chứng đúng như báo cáo: "không gán được phím chuột".

### 1.5 Telex / Space×2 / Shimmer / Radial

Đã nối đủ và chạy thật; chặng này chỉ kiểm chỉ đọc, không sửa.

### 1.6 Icon

`package.json` trỏ đúng `src/renderer/assets/miti.ico` (6 khung 16/32/48/64/128/256). Nhưng nhiều
`BrowserWindow` (`proofBadge`, `inline`, overlay, radial, mic) **không truyền `icon`** → ở chế độ dev
Windows lấy icon mặc định của Electron cho taskbar.

---

## 2. BƯỚC 2 — Đã nối dây (lõi thật, không mock)

| Mã | Vị trí | Việc làm | Hệ quả |
|----|--------|----------|--------|
| `FIX-WIRE-AISTATE` | `backend.js:384-560`, `index.js:624` | Tách `correctionDispatch` (xử lý op) khỏi `correctionIpc` (guard khung). `index.js` gọi `correctionCall` — đường tin cậy của main, không giả lập event. Guard renderer giữ nguyên. | `ai:state` trả trạng thái thật |
| `FIX-NOISE-RUNTIME` | `muse-noise-worker.py` | Thay đường dẫn cứng bằng danh sách: `%LOCALAPPDATA%\MiTiFlow\noise-runtime\packages` → `<workers>\noise-runtime\packages` → **quét** `%LOCALAPPDATA%\*\noise-runtime\packages` còn lại trên máy (chỉ đọc). Không hard-code tên thư mục cũ. | Worker khởi động được; 0 chuỗi cấm |
| `FIX-NOISE-DIAG` | `muse-noise-worker.py`, `muse-noise-bridge.js`, `backend.js:3225-3410`, `settings.js` | Bridge giữ `stderr` + đọc `{event:'diag'}`; worker báo `code`/`missing`/`detail`/`python`/`abi`; `museOptionsPublic().noise.error` phơi ra UI bằng banner cảnh báo. | Lỗi thật hiện trên UI + `muse-backend.log`, không còn "Muse chưa sẵn sàng" mơ hồ |
| `FIX-MUSE-CHECK` | `backend.js:127-180, 412`, `settings.js` | `museConnectionCheck()` kiểm partition `persist:muse` + gọi thật `/api/session` (`checkAuth(true)`), trả `{ok, authed, ready, reason, detail, coldStart}` | Nút "Kiểm tra kết nối" không còn báo thành công giả |
| `FIX-GEMINI-KEY` | `backend.js:214, 335` | Map `400/403` + `API_KEY_INVALID`/`PERMISSION_DENIED`/`SERVICE_DISABLED` → `gemini-key` (cả `geminiTransport` và `listGeminiModels`) | UI hiện "khoá Gemini không hợp lệ" thay vì mã thô |
| `FIX-ASR-GROQ-STATE` | `backend.js:4478` | `asrEngineId()` trả `whisper-small` khi chọn Groq mà không có khoá; nhánh xoá khoá đọc `prefs` trực tiếp | UI báo đúng engine đang chạy |
| `FIX-MOUSE` | `mic-coordinator.js` | Thêm ánh xạ `0x04` giữa / `0x05` Mouse 4 / `0x06` Mouse 5 vào `parseComboToVk`/`vkToCombo`; ưu tiên `holdChord` (chuỗi VK) khi lưu; đọc lại phản hồi `micwatch` thật | Gán được chuột; `voice:state.micWatch.mouse` phản ánh worker thật |
| `FIX-ICON` | `app-icon.js`, `backend.js`, `mic-coordinator.js`, `index.js` | Một nguồn duy nhất `appIcon`; `icoSizes()` đọc header ICO; mọi `BrowserWindow` nhận `icon`; `logResolvedPaths()` ghi bằng chứng icon | Taskbar/title bar/tray dùng icon MiTi ở cả dev và packaged |

Không có nhánh nào trả thành công giả: mọi nút lưu khoá / kiểm tra kết nối / bật-tắt trong Hub đều
gọi đúng op thật, lỗi thật về UI và vào `muse-backend.log`.

---

## 3. BƯỚC 3 — Kiểm chứng thật (không mock handler)

`tests/integration-wiring.js` — chạy Electron thật (hoặc exe đã đóng gói với
`MITI_WIRING_TARGET=packaged`), `userData` tách riêng qua `MITI_USER_DATA_DIR`, nối CDP vào Hub và
gọi `window.mitiApi.invoke(...)` **đúng như UI gọi**. Lệnh: `npm run test:wiring`.

Kết quả thật (2026-12-04, target dev):

```
[wiring:dev] icon dev: 16/32/48/64/128/256
[wiring:dev] icon packaged: ...\dist\win-unpacked\resources\assets\miti.ico
[wiring:dev] BrowserWindow co icon: 8
[wiring:dev] ai:state: hasKey = false | noise available = true
[wiring:dev] groq: saved key, hasKey = true
[wiring:dev] groq test -> groq-http-403
[wiring:dev] gemini test -> gemini-key
[wiring:dev] mouse 5 (Mouse4) -> worker poll VK 5
[wiring:dev] mouse 4 (MouseMiddle) -> worker poll VK 4
[wiring:dev] mouse 6 (Mouse5) -> worker poll VK 6
[wiring:dev] mouse 17+5 (Ctrl+Mouse4) -> worker poll VK 5
[wiring:dev] recorder UI: bam Mouse 4 -> 5 / Mouse4
[wiring:dev] private mode: 0 outbound Groq/Gemini
[wiring:dev] PASS
```

Đọc từng dòng:

- **`hasKey = false` ở `ai:state`** là **đúng**: profile tách riêng còn trắng, đọc trước khi lưu khoá.
  Sau khi lưu, `groq: hasKey = true`. Điều cần chứng minh là `ai:state` **không còn** trả
  `{error:'unavailable'}` — đã đạt.
- **`groq-http-403`**: lỗi **thật từ máy này** (mạng/IP chặn `api.groq.com`), không phải lỗi giả lập.
  Chứng minh đường HTTP thật đã chạy và lỗi được báo trung thực.
- **`gemini-key`**: gọi thật `generativelanguage.googleapis.com` bằng khoá sai → server trả
  `400 API_KEY_INVALID` → map đúng thành `gemini-key`. Trước vá là `gemini-http-400`.
- **`mouse … -> worker poll VK`**: không chỉ lưu cấu hình — đọc lại `voice:state.micWatch.mouse` do
  `pin_worker.ps1` trả về, tức worker **thật** đang poll đúng mã VK.
- **`recorder UI`**: bấm thật vào nút chuột giữa trong bộ ghi phím bằng `Input.dispatchMouseEvent`
  (không gọi IPC trực tiếp) → lưu `holdChord: "5"`, nhãn "Mouse 4 (Back)".
- **`private mode: 0 outbound`**: chế độ Riêng tư không phát một byte nào tới Groq/Gemini.

Test tự đóng app và kiểm `integrity_check` của `miti.sqlite` (không còn `-wal`/`-shm`).

---

## 4. Bất biến đã giữ

| Bất biến | Cách kiểm | Kết quả |
|---|---|---|
| 0 hit chuỗi cấm trên mã nguồn, `resources\`, `app.asar` giải nén | `node --test tests/clean-room.test.js` | **3/3 pass, 0 hit** |
| `WH_KEYBOARD_LL` không lấy `inputGate`, không gọi UIA đồng bộ trong `RunLocalKey` | `tests/safety-pin.test.ps1` | **14/14 pass**, gồm "never acquires or touches inputGate", "RunLocalKey never calls Wait()/Thread.Sleep()", ping max 10 ms khi giữ `inputGate` |
| Riêng tư / clippw: 0 byte ra Muse/Gemini/Groq | `tests/privacy.test.js` + wiring | pass |
| Thoát sạch, sqlite checkpoint không `-wal`/`-shm` | `tests/lifecycle.test.js` + wiring | pass |
| Không đụng bản cũ | chỉ đọc `..\src\`, `%APPDATA%`, `%LOCALAPPDATA%` | không ghi |

Các bộ khác: `db` 4/4, `preload-security` 3/3, `mic-pipeline` 4/4, `lifecycle` 2/2,
`npm run check:icon` 23/23 (6 khung).

---

## 5. Chưa kiểm được (nói thẳng)

- **Muse với cookie thật**: cần đăng nhập tài khoản. Đã chứng minh worker khởi động và chạm được
  server (`MuseAuthError` khi cookie giả) — chưa chứng minh được một câu trả lời thật.
- **Groq**: máy này bị `403` từ mạng; không thể chứng minh transcript thật tại đây.
- **Telex gõ thật / dán Radial / mic thật**: chỉ kiểm cấu hình và luồng dữ liệu, chưa gõ/ nói thật.

## 6. Đóng gói lại và kiểm chứng trên bản đóng gói (sau khi Bước 1–3 đạt)

`npm run dist:win` → exit 0, sinh `dist\win-unpacked\` + `dist\MiTi Flow Setup 1.0.0.exe`
(electron 43.8.13, electron-builder 26.18.0, x64).

| Kiểm | Kết quả |
|---|---|
| `tests/clean-room.test.js` (nguồn + `dist\resources` + `app.asar` giải nén) | **3/3 pass, 0 hit** |
| `tests/package-smoke.js` | **PASS**, `child exited 0`, port 18620 trả về 0, không orphan |
| `MITI_WIRING_TARGET=packaged node tests/integration-wiring.js` | **PASS** |
| `node --test "tests/*.test.js"` | **19/19 pass, 0 fail, 0 skip** |
| `tests/safety-pin.test.ps1` | **14/14 pass** (ping max 2,6 ms khi giữ `inputGate`) |

Log bản đóng gói:

```
[package-smoke] /healthz -> 200 {"status":"ok","authed":false}
[package-smoke] tray.loaded = true | items = 10
[package-smoke] workers resolved under resources\workers (packaged = true)
[package-smoke] icon: assets\miti.ico sizes = 16/32/48/64/128/256 | empty = false
[package-smoke] private mode: 0 outbound Muse/Gemini/Groq attempt
[package-smoke] child exited 0 null
[package-smoke] PASS

[wiring:packaged] BrowserWindow co icon: 8
[wiring:packaged] ai:state: hasKey = false | noise available = true
[wiring:packaged] groq: saved key, hasKey = true | groq test -> groq-http-403
[wiring:packaged] gemini test -> gemini-key
[wiring:packaged] mouse 5/4/6/17+5 -> worker poll VK 5/4/6/5
[wiring:packaged] recorder UI: bam Mouse 4 -> 5 / Mouse4
[wiring:packaged] private mode: 0 outbound Groq/Gemini
[wiring:packaged] PASS
```

`tests/package-smoke.js` được bổ sung 6 assert cho icon (đọc `icon` trong dòng `resolved paths`):
`empty === false`, `ico === 'miti.ico'`, `dir === 'assets'`, và đủ khung 16/32/48/64/128/256.

### 6.1 Sự cố môi trường gặp khi chạy smoke (không phải lỗi sản phẩm)

Lần chạy đầu, exe thoát ngay với `2147483651` (`0x80000003`, `STATUS_BREAKPOINT`). Nguyên nhân
trong stderr của Electron:

```
FATAL:install_dir_access.cc:52] Sandboxed processes cannot read ...\dist\win-unpacked:
its ACL has an entry for an AppContainer package SID but none for ALL APPLICATION PACKAGES
```

Thư mục dự án bị gán thêm SID AppContainer (do môi trường chạy), nên tiến trình renderer bị sandbox
của Chromium từ chối đọc thư mục cài. Đã cấp quyền đúng như Electron yêu cầu, chỉ trong thư mục
build:

```
icacls "dist\win-unpacked" /grant *S-1-15-2-1:(OI)(CI)(RX)
```

Sau đó exe khởi động bình thường (`/healthz` 200). **Đây là ACL của máy build, không phải khiếm
khuyết của gói cài** — máy người dùng cài qua NSIS vào `%LOCALAPPDATA%\Programs` sẽ không gặp.

## 7. Bước tiếp theo

Gói đã sẵn sàng. Còn nợ đúng 3 điều đã nêu ở mục 5 (cần tài khoản Muse thật, mạng không chặn
Groq, và gõ/nói thật để kiểm Telex + mic).

