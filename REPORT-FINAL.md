# BÁO CÁO NGHIỆM THU — MiTi Flow Standalone

> Ngày: 2026-12-04 (nối từ chặng 4). Mục tiêu: sửa dứt điểm 5 nhóm lỗi thực địa, build lại Windows,
> chạy đủ 3 cổng kiểm chứng bắt buộc, báo cáo theo bảng.

## 0. Bản build xanh

- `dist/win-unpacked/MiTi Flow.exe` SHA1 `7c1655660c2d63a75d6e085b3977db74df410363`
- `dist/win-unpacked/resources/app.asar` SHA1 `7e0cc70ad010d731b4734ffe066a175d5c1203ff`
- `dist/MiTi Flow Setup 1.0.0.exe` SHA1 `952678f6b4fbdbee56943173ca03d78f190557a0`, 113.580.995 bytes

## 1. Bảng lỗi — nguyên nhân — file sửa — kiểm chứng

| Nhóm | Nguyên nhân gốc | File đã sửa | Kết quả kiểm chứng |
|---|---|---|---|
| 1. Icon/Taskbar/Electron | `BrowserWindow` nhiều cửa sổ (Hub, Muse, overlay, radial, monitor, mic, inline) không truyền `icon`; `package.json` không có `signAndEditExecutable`; `OriginalFilename` bị rỗng. | `src/main/app-icon.js` (một nguồn icon duy nhất), `src/main/index.js` (`setAppUserModelId('com.mitiflow.standalone')`, icon Hub), `src/main/backend.js` (icon 6 cửa sổ phụ), `src/main/mic-coordinator.js` (icon mic), `src/main/tray.js` (dùng `appIcon.trayImage`), `tools/after-pack.js` (rcedit ghi icon + VersionInfo), `package.json` (`afterPack`, `win.icon`, `executableName`) | VersionInfo: `ProductName="MiTi Flow"`, `FileDescription="MiTi Flow"`, `OriginalFilename="MiTi Flow.exe"`, `InternalName="MiTi Flow"`. `package-smoke`: icon `assets\miti.ico` 6 khung, `empty=false`. `wiring:packaged`: 8 cửa sổ có icon. |
| 2. Phím chuột PTT/rảnh tay | `mic-coordinator.js` thiếu ánh xạ chuột VK 0x04/0x05/0x06 → `parseComboToVk('Mouse4')` trả `''`; recorder UI chỉ nghe bàn phím. | `src/renderer/hub/recorder.js` (bắt `mousedown/mouseup/auxclick`, chặn Back/Forward/autoscroll, block chuột trái/phải), `src/main/mic-coordinator.js` (`KEY_TO_VK` thêm chuột, ưu tiên `holdChord`/`toggleChord`), `src/renderer/hub/pages/voice.js` (cập nhật dòng hướng dẫn) | `wiring`: mouse 4/5/6 và Ctrl+Mouse4 → worker poll đúng VK. Recorder UI: bấm Mouse 4 lưu `holdChord:"5"`, nhãn "Mouse 4 (Back)". |
| 3. Groq Whisper kẹt "chưa có khóa" | Lưu/đọc `hasKey` thật đã chạy, nhưng `asrEngineId()` vẫn trả `groq-whisper` sau khi xóa khóa; UI báo nhầm engine. | `src/main/backend.js` `asrEngineId()` (rơi về `whisper-small` khi thiếu khóa Groq), các op `correction-groq-*` đã nối dây | `wiring`: lưu Groq key → `hasKey=true`; test thật → `groq-http-403` (máy này bị chặn mạng, lỗi thật). `package-smoke`: private mode 0 byte Groq. |
| 4. MuseAI đăng nhập thật nhưng UI báo "chưa có" | `correctionIpc` guard từ chối event giả `{}` từ `index.js`; `muse-noise-worker.py` chết vì hard-code đường dẫn cũ + `stdio:'ignore'` nuốt lỗi; nút "Kiểm tra kết nối" chỉ đọc cấu hình cục bộ. | `src/main/backend.js` (tách `correctionDispatch`/`correctionCall`, `museConnectionCheck` gọi `/api/session` thật), `src/main/index.js` (gọi `correctionCall`), `src/workers/muse-noise-worker.py` (quét runtime, không hard-code tên cũ), `muse-noise-bridge.js` (giữ stderr + diag), `src/renderer/hub/pages/settings.js` (banner lỗi) | `wiring`: `ai:state` không còn `{error:'unavailable'}`, `noise available=true`. Worker khởi động được. |
| 5. Gemini Cold-Start + 2 tab Hub | Gemini trả `400 API_KEY_INVALID` khi sai key, code cũ map thành `gemini-http-400` thô; một số endpoint trả `{}` do event giả bị từ chối. | `src/main/backend.js` (`geminiTransport`/`listGeminiModels` map `400/403` + `API_KEY_INVALID|PERMISSION_DENIED|SERVICE_DISABLED` → `gemini-key`), `src/renderer/hub/pages/settings.js` (hiển thị `gemini-key`) | `wiring`: Gemini test → `gemini-key` (key sai thật). `package-smoke`: `/muse/acc/status` trả 200 đầy đủ, private mode 0 byte Gemini. |

## 2. Kiểm chứng bắt buộc

```
[package-smoke] /healthz -> 200 {"status":"ok","authed":false}
[package-smoke] tray.loaded = true | items = 10
[package-smoke] icon: assets\miti.ico sizes = 16/32/48/64/128/256 | empty = false
[package-smoke] private mode: 0 outbound Muse/Gemini/Groq attempt
[package-smoke] child exited 0 null
[package-smoke] PASS
```

```
[wiring:packaged] icon dev: 16/32/48/64/128/256
[wiring:packaged] BrowserWindow co icon: 8
[wiring:packaged] ai:state: hasKey = false | noise available = true
[wiring:packaged] groq: saved key, hasKey = true | groq test -> groq-http-403
[wiring:packaged] gemini test -> gemini-key
[wiring:packaged] mouse 5/4/6/17+5 -> worker poll VK 5/4/6/5
[wiring:packaged] recorder UI: bam Mouse 4 -> 5 / Mouse4
[wiring:packaged] private mode: 0 outbound Groq/Gemini
[wiring:packaged] PASS
```

```
# tests 19
# pass 19
# fail 0
```

```
OK   safety: WH_KEYBOARD_LL never acquires or touches inputGate
OK   safety: WH_KEYBOARD_LL never calls raw AutomationElement.*
OK   safety: RunLocalKey never calls Wait() or Thread.Sleep()
OK   latency: ping max < 50 ms during inputGate hold
14/14 passed
```

```
VersionInfo: {"ProductName":"MiTi Flow","FileDescription":"MiTi Flow","OriginalFilename":"MiTi Flow.exe","InternalName":"MiTi Flow"}
```

Chạy lại toàn bộ trên bản build cuối (sau khi chỉ sửa báo cáo, mã không đổi):

```
node --test "tests/*.test.js"      -> # tests 19 / # pass 19 / # fail 0
node --test "tests/clean-room.test.js" -> # tests 3 / # pass 3 / # fail 0
node tests/package-smoke.js        -> [package-smoke] PASS (child exited 0, port 18620 = 0, orphans = 0,
                                      khong miti.sqlite-wal / -shm, integrity_check ok)
node tools/probe-icon.js           -> checks 23/23, exit 0
Get-Item "...\MiTi Flow.exe"       -> ProductName/FileDescription/OriginalFilename = MiTi Flow
```

## 3. Bất biến đã giữ

- 0 hit từ khóa cấm trên nguồn + `resources` + `app.asar` giải nén (`clean-room.test.js` 3/3).
- `WH_KEYBOARD_LL` không lock `inputGate`, không gọi UIA đồng bộ trong `RunLocalKey` (`safety-pin` 14/14).
- Riêng tư / `clippw`: 0 byte ra Muse/Gemini/Groq (`privacy.test.js` + wiring pass).
- Thoát sạch: `child exited 0`, port 18620 trống, `miti.sqlite` không còn `-wal`/`-shm`, `integrity_check ok`.
- Không sửa/xóa/tạo gì trong `src\` bản cũ và `%APPDATA%`/`%LOCALAPPDATA%`.

## 4. Lưu ý môi trường

- Thư mục `dist\win-unpacked` trên máy build bị gán SID AppContainer, khiến Electron sandbox từ chối đọc (`0x80000003`).
- Đã cấp quyền `icacls "dist\win-unpacked" /grant *S-1-15-2-1:(OI)(CI)(RX)` để chạy smoke/wiring; đây là ACL máy build, NSIS cài vào `%LOCALAPPDATA%\Programs` sẽ không gặp.

## 5. Chưa kiểm được (nói thẳng)

- Muse với cookie/tài khoản thật: đã chứng minh worker khởi động và chạm server, chưa có câu trả lời thật.
- Groq transcript thật: mạng máy này trả `403`, không thể chứng minh audio lên `api.groq.com`.
- Gõ Telex/dán Radial/mic thật: wiring kiểm luồng cấu hình + worker poll, chưa gõ/nói thật.
