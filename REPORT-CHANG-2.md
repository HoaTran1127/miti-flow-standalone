# BÁO CÁO CHẶNG 2 — MiTi Flow Standalone

> Phạm vi: vá 3 điểm tồn đọng Chặng 1, hoàn thiện Hub 2 tab, nối dây 3 cửa sổ phụ (Overlay / Radial / Monitor),
> đăng ký đầy đủ biến cửa sổ cho đường thoát. Không sửa `src\`, không đụng dữ liệu bản cũ trong `%APPDATA%`.
> Ngày: 2026-12-03.

---

## 1. Vá 3 điểm tồn đọng từ Chặng 1

### 1a. `RetroUia()` và `RetroWebVeto`

**Kết quả kiểm tra: đã đúng sẵn, không phải sửa.**

`RetroWebVeto` chỉ còn **định nghĩa** trong `src/workers/pin_worker.ps1` (dòng 3205) và một nhánh
`web-rich` nội bộ (3207). **Không còn một lời gọi nào** trong luồng chạy. `RetroUia()` chỉ gọi
`RetroVeto` (dòng 3278) — tức vẫn giữ chống placeholder / ô trống, đã bỏ chặn `contenteditable`.

Bằng chứng chạy thật (`tests/unit/telex-retro.test.ps1`, 84/84 PASS):

```
OK   Veto Edge contenteditable trống đo live (lọt RetroVeto) -> null
OK   WebVeto contenteditable Group (không Value, có con) -> web-rich
OK   Veto Zalo ô trống: chữ ô = Name (placeholder) -> name
OK   Veto chữ thật liền con trỏ -> null
```

→ Ô `contenteditable` trên web/Electron **không còn bị chặn oan**; ô placeholder/ô trống vẫn bị veto.

### 1b. `tray.loaded` thật vào `/muse/acc/status`

`src/main/tray.js` có thêm `status()` xuất ra ngoài, trả trạng thái **thật** của tray:

```js
{ loaded, mode, items, radio, labels, err }
```

`backend.js` ưu tiên hook này thay cho đường `__mitiAcc` cũ:

```js
if (typeof standaloneHooks.onTrayStatus === 'function') tray = standaloneHooks.onTrayStatus();
```

`index.js` nối: `onTrayStatus: () => tray.status()`.

Kiểm chứng bằng HTTP thật trên app đang chạy:

```json
"tray": { "loaded": true, "mode": "accurate", "items": 10, "radio": 1,
  "labels": ["Mở MiTi Flow","-","Chế độ chính xác (Muse sửa cả câu)",
             "Chế độ riêng tư (0 byte ra ngoài)","Mở Muse / Đăng nhập…",
             "Theo dõi Muse (Ctrl+Alt+L)","Kiểu giao chữ & Muse",
             "Bộ gõ tiếng Việt","-","Thoát MiTi Flow"],
  "err": null }
```

### 1c. Script `start` an toàn

`package.json`:

```json
"start": "node tools/dev-start.js",
"start:raw": "electron ."
```

`tools/dev-start.js` xóa `ELECTRON_RUN_AS_NODE` và `NODE_OPTIONS` trước khi spawn Electron, nên
`npm start` luôn mở app thật kể cả khi shell/IDE đang bật `ELECTRON_RUN_AS_NODE=1`.

---

## 2. Hub — đúng 2 tab, 100% tiếng Việt

### Cấu trúc

| Tab | Nội dung | Số thẻ |
|---|---|---|
| **Đọc & Sửa giọng nói** (`data-tab="voice"`) | Micrô & mức âm · Phím tắt đọc · Whisper cục bộ · Bộ sửa AI · Lịch sử đọc | 5 |
| **Viết & Sửa chữ** (`data-tab="type"`) | Bộ gõ Telex & sửa dấu lùi · Space×2 & Hybrid Shimmer · Từ điển & cặp sửa · Radial Menu | 4 |

Đã xóa 7 trang cũ không còn được tham chiếu (`home.js`, `history.js`, `dictionary.js`,
`ai-voice.js`, `writing.js`, `shortcuts.js`, `account-privacy.js`). Chỉ còn `pages/voice.js`,
`pages/type.js`.

### Thanh trạng thái cố định

- Nút **Chế độ Riêng tư** nổi bật (công tắc trượt, đổi sang màu hổ phách khi bật) → `POST /muse/prefs {accMode}`.
- 3 đèn trạng thái trực tiếp: **Whisper** / **Muse VM** / **Gemini**, có nhãn phụ đổi theo dữ liệu thật.
- Nút **Đăng nhập Muse** (`persist:muse`).
- Nút **Cài đặt** gọn. **Không có** nút Trợ giúp, **không có** link ra ngoài.

### Hợp đồng preload

Hub chỉ dùng `window.mitiApi` (`invoke` / `on`) do `src/preload/hub-preload.js` mở qua
`contextBridge`, `contextIsolation: true`, `nodeIntegration: false`. Renderer **không** chạm Node.

### Đồng bộ 2 chiều

- Đọc: `correction-writing-status`, `correction-radial-status`, `correction-status`,
  `correction-asr-*`, `settings:getShortcuts`, `history:list`, `insights:stats`.
- Ghi: `correction-writing-save`, `correction-radial-save`, `correction-save`,
  `settings:setShortcuts`, `settings:setAudioDevice`, `dictionary:*`.
- Backend đẩy ngược: `onWritingSync → 'miti:writing-sync'`, `onDictationState → 'miti:dictation-state'`,
  `'history:needsUpdate'`.

### 4 hàm backend bị thiếu (đã bổ sung)

`writingSettingsPublic()`, `writingSettingsSave(patch)`, `writingSettingsBroadcast()`,
`writingSettingsOpen()` — trước đây **được gọi nhưng chưa hề định nghĩa**, sẽ làm Hub chết ngay khi
mở tab Viết. Nay đã cài đặt đầy đủ (gộp `typingSettingsPublic` + `radialGet().shimmer`).

---

## 3. Cửa sổ phụ: Overlay / Radial / Monitor

### 3.1 Nạp giao diện thật từ `src/renderer/*`

Trước Chặng 2, cả ba cửa sổ đều nạp **bản HTML inline** nhúng trong `backend.js`; các thư mục
`src/renderer/overlay|radial|monitor` là bản chết. Nay:

| Cửa sổ | Cách nạp | Dự phòng |
|---|---|---|
| Overlay | `loadFile(src/renderer/overlay/overlay.html)` + tiêm logo qua `window.__setOverlayLogo` | `OVERLAY_HTML` inline |
| Radial | `loadFile(src/renderer/radial/radial.html)` | `RADIAL_HTML` inline |
| Monitor | Route `/muse/monitor` đọc `src/renderer/monitor/monitor.html`, `/muse/monitor.js` đọc `monitor.js` | `MON_HTML` inline |

Cả ba trang đều khai báo `connect-src 'none'` (overlay/radial) hoặc chỉ `127.0.0.1:18620` (monitor),
nên **vẫn 0 byte mạng** như trước.

### 3.2 Không cướp focus

- Overlay: `focusable: false`, `setIgnoreMouseEvents(true)` (chỉ mở chuột ở thẻ review), `showInactive()`.
- Radial: `focusable: false`, `setIgnoreMouseEvents(true, { forward: true })`, `showInactive()`.
- Monitor: `showInactive()`, neo cạnh work area.
- Pill ghi âm: `focusable: false`, không bao giờ `show()`.

### 3.3 Pill ghi âm (mới)

Trước đây bấm mic **không có gì hiện trên màn hình** cho tới khi ASR trả chữ. Nay `micCoordinator`
phát `recording` / `transcribing` / `idle`, `index.js` gọi `backend.accDictationPill(state)`:

- `recording` → pill "Đang nghe…" + ghi chú "Nhả phím để chuyển thành chữ · Ctrl+Alt+X để huỷ", giữ 120 s.
- `transcribing` → "Đang chuyển thành chữ…".
- `idle` → chỉ dọn pill **do chính nó** vẽ, không đụng thẻ review / kết quả của lượt khác.
- Ở chế độ Riêng tư: không vẽ gì.

### 3.4 Hybrid Shimmer phủ dòng, ẩn pill "đang sửa…"

Luồng Space×2 (`typingManualRun`) đã đúng theo yêu cầu:

```js
const shimmerOn = !!(radialGet().shimmer && radialGet().shimmer.enabled !== false);
if (!shimmerOn) { proofBadge('✎ … đang sửa…', 'busy', busyMs, box); }   // pill CHỈ hiện khi Shimmer tắt
await pinCall('shimmerstart', { key: armed });
… await typingCorrectField(…)
finally { await pinCall('shimmerstop', { key: armed }); }                 // Shimmer tắt TRƯỚC khi dán
…
void proofBadge('✓ … đã sửa', 'ok', 1800);                               // pill kết quả hiện SAU
```

Kiểm chứng bằng `tests/unit/hybrid-shimmer.test.ps1`: **278 pass, 0 fail** — gồm "buffer tightly bounds
lines + 4px", "every pixel outside actual lines alpha=0", "sweep visibly changes glyph pixels",
"1000 rendered + ULW frames: zero GDI handle growth".

### 3.5 Radial Menu nhắm cửa sổ nền

`tests/unit/radial-window.test.ps1`: **65/65 PASS** — loại tiến trình Electron main / worker,
`WS_EX_TOOLWINDOW`, cửa sổ có owner, tiêu đề rỗng, cửa sổ ẩn; chọn theo Z-order; `ClipSkip` chặn
vòng tự copy.

### 3.6 Đăng ký đầy đủ biến cửa sổ

`stopBackendGraceful()` (`backend.js`) nay đóng **tất cả** cửa sổ do backend sở hữu:

```js
for (const w of [win, monWin, overlayWin, radialWin, proofBadgeWindow, inlineWindow]) {
  try { if (w && !w.isDestroyed()) w.destroy(); } catch {}
}
win = null; monWin = null; overlayWin = null; overlayLoading = null; overlayShown = false;
radialWin = null; radialLoading = null; radialShown = false; radialCur = null;
proofBadgeWindow = null; proofBadgeLoaded = null; inlineWindow = null; inlineLoaded = null;
```

`gracefulQuit()` (`index.js`) đóng phần do main process sở hữu: `hubWin` (destroy + `= null`) và
`micWin` (qua `micCoordinator.destroy()`). Mọi biến đều khởi tạo `null` từ đầu.

Trước khi sửa, `radialWin` **không hề được đóng** khi thoát — rò cửa sổ và có thể treo tiến trình.

---

## 4. Lỗi thật phát hiện thêm trong Chặng 2 (đã sửa)

| # | Lỗi | Tác động | Sửa |
|---|---|---|---|
| 1 | `writingSettingsPublic/Save/Broadcast/Open` **chưa từng được định nghĩa** | Hub chết ngay khi mở tab Viết | Cài đặt đủ 4 hàm |
| 2 | `httpJson()` gọi `fetch` **không có timeout** | Nếu backend chưa lên, `fetch` tới loopback treo hàng chục giây → **cả trang Hub không vẽ được** (đo được: kẹt tại `refreshStatusQuiet`, thẻ Lịch sử trống) | Thêm `AbortSignal.timeout(4000)`; tách `refreshStatusQuiet` thành fire-and-forget |
| 3 | Một thẻ lỗi làm chết cả trang | `Promise.all` không có `.catch` | Bọc `.catch` từng thẻ |
| 4 | Route `/muse/monitor.js` thiếu | Monitor mở nhưng **không nạp được JS** (log: `unhandled GET /muse/monitor.js`) — trình duyệt giải `./monitor.js` tương đối với `/muse/monitor` | Nhận cả `/muse/monitor.js` và `/muse/monitor/monitor.js` |

Lỗi #2 và #4 **chỉ lộ ra khi chạy thật**, không thể thấy bằng đọc code.

---

## 5. Kiểm tra kết thúc Chặng 2

### 5.1 Khởi động dev (đã gỡ `ELECTRON_RUN_AS_NODE`)

```
listening on 18620
pin worker ready 153 ms
typing telex retro on true
asr worker ready 3734 ms cpu int8 threads 8
acc hotkey on always Ctrl+Alt+X / M / L
```

`GET /healthz` → `{"status":"ok","authed":false}`

Log **không có** dòng `QERR`, `renderer`, `preload error`, `unhandled GET`, `uncaughtException`.
Mở cửa sổ Monitor từ app thật → `{"ok":true,"open":true}`, `GET /muse/monitor.js` → **200**,
log sạch.

### 5.2 Kiểm tra DOM Hub (`npm run check:hub`)

```
navTabs: 2
tabLabels: "Đọc & Sửa giọng nói | Viết & Sửa chữ"
statusbar: {privacy:true, lights:3, login:true, settings:true, help:false}
voiceCards: 5   (có nút "Nhập lịch sử từ bản cũ (chỉ đọc)")
typeCards: 4
title sau khi đổi tab: "Viết & Sửa chữ"
settingsOpen: true   externalLinks: 0
errors: []
→ ok: true
```

### 5.3 Kiểm tra 3 cửa sổ phụ (`npm run check:renderer`)

```
overlay: height=123 (pill "Đang nghe…"), review=165, cardClass="on review has-diff",
         diff="Đổi: toi di hoc → tôi đi học"
radial : api=function,function,function; show=1; hide=0
monitor: DOM ids đủ; title="MiTi Flow · Theo dõi Muse"
errors: [] ở cả ba
→ ok: true
```

### 5.4 Thoát sạch

```
node tools/dev-start.js --quit-app  →  QUIT_EXIT=0
pin worker exit 0
asr worker exit 0
electron procs: 0
LISTEN 18620: 0
miti.sqlite: 65536 B (không còn -wal / -shm)
```

### 5.5 Bộ test bắt buộc

| Test | Kết quả |
|---|---|
| `tests/clean-room.test.js` | **3/3 PASS** (0 dấu vết 4 từ khóa cũ) |
| `tests/preload-security.test.js` | **3/3 PASS** |
| `tests/lifecycle.test.js` | **2/2 PASS** |
| `tests/privacy.test.js` | **3/3 PASS** |
| `tests/safety-pin.test.ps1` | **14/14 PASS** |
| `tests/unit/telex-retro.test.ps1` | **84/84 PASS** |

Chạy thêm ngoài danh sách bắt buộc:

| Test | Kết quả |
|---|---|
| `tests/unit/hybrid-shimmer.test.ps1` | **278 pass, 0 fail** |
| `tests/unit/radial-window.test.ps1` | **65/65 PASS** |
| `tests/db.test.js` | **4/4 PASS** |
| `tests/mic-pipeline.test.js` | **4/4 PASS** |

### 5.6 Ràng buộc cứng

- `git status --porcelain -- src app` → chỉ `?? src/` `?? app/` (chưa track, **không sửa**).
- `%APPDATA%\<tên bản cũ>\flow.sqlite` — mtime `Dec 1 16:19`, **không đổi**.
- Quét toàn bộ cây standalone (`*.js|html|css|json|md|ps1`): **0 hit** cả 4 từ khóa cấm.
- `WH_KEYBOARD_LL`: `safety-pin.test.ps1` xác nhận không lock `inputGate`, không gọi `AutomationElement.*`
  đồng bộ, không `Wait()/Thread.Sleep()`; ping max **4.4 ms** trong lúc giữ `inputGate`.
- 0 byte mạng khi Riêng tư: `privacy.test.js` 3/3; overlay/radial CSP `connect-src 'none'`.

---

## 6. Việc chưa làm (để Chặng 3)

1. **Đóng gói `electron-builder`** và smoke test `.exe` — chưa chạy.
   `build.files` đã gồm `src/renderer/**/*` nên 3 thư mục renderer sẽ vào asar; cần xác nhận
   `loadFile` + `fs.readFileSync` đọc được trong asar.
2. **Kiểm thử bằng mic thật**: pill "Đang nghe…", Shimmer phủ dòng, Radial chọn cửa sổ đích —
   mới kiểm bằng harness và unit test, chưa bấm phím thật.
3. **Muse đăng nhập thật**: `persist:muse` mới kiểm đường dẫn, chưa đăng nhập tài khoản thật.
4. `tests/package-smoke.js` chưa chạy (phụ thuộc `dist/` của Chặng 3).

---

## 7. Tệp thay đổi chính

```
src/main/backend.js          + accDictationPill, monitor route từ đĩa, đóng đủ cửa sổ,
                             writingSettings*, asr/correction trong /muse/acc/status
src/main/index.js            onState → accDictationPill; onTrayStatus; onWritingSync
src/main/tray.js             status() xuất ra ngoài
src/preload/hub-preload.js   + 'history:importLegacy'
src/renderer/hub/index.html  2 tab + thanh trạng thái cố định
src/renderer/hub/hub.css     thẻ kim loại sáng, kính mờ, light-sweep
src/renderer/hub/app.js      routing 2 tab, 3 đèn, privacy, login, Cài đặt
src/renderer/hub/api.js      httpJson có timeout 4 s
src/renderer/hub/pages/voice.js  5 thẻ (mới)
src/renderer/hub/pages/type.js   4 thẻ (mới)
tools/dev-start.js           xóa ELECTRON_RUN_AS_NODE, chạy được file .js làm entry
tools/check-hub.js           kiểm DOM Hub (mới)
tools/check-renderer.js      kiểm 3 cửa sổ phụ (mới)
tools/hub-stub-preload.js    cầu nối mitiApi giả cho harness (mới)
package.json                 start / check:hub / check:renderer
```
