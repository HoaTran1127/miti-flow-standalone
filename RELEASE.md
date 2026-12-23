# MiTi Flow Standalone

Đây là bản chính thức duy nhất trên máy, cập nhật ngày 19/12/2026. Chạy bằng lối tắt MiTi Flow hoặc `dist/win-unpacked/MiTi Flow.exe`. Đây là bản chạy trực tiếp. Bộ cài 1.0.0 trước đây không chứa các bản sửa mới.

## Thành phần đã giữ lại

- Bộ gõ có tự học theo từng từ, gợi ý sau 180 ms và hoàn tác. Xem số liệu phiên ở trang Từ điển.
- Muse được ưu tiên. Khi Muse đang khởi động, chương trình chờ tối đa 3,5 giây trước khi dùng Gemini nếu đủ điều kiện.
- Thư viện Noise nằm ở `%LOCALAPPDATA%\MiTiFlow\noise-runtime\packages`. Worker cũng hỗ trợ thư viện kèm gói trong `resources\workers\noise-runtime\packages`.
- Hai model tùy chọn gipformer68m và zipformer30m nằm ở `%LOCALAPPDATA%\MiTiFlow\asr-models`. Zipformer 30M chỉ dùng cá nhân theo giấy phép ghi trong danh mục. Không đóng gói model này để phân phối.
- Giữ nguyên nhà cung cấp, engine nhận giọng, phím tắt và thư mục dữ liệu `%APPDATA%\MiTi Flow`. Sao lưu riêng dữ liệu người dùng khi chuyển máy.

## Kiểm tra

- `node --test tests/privacy.test.js tests/clean-room.test.js tests/muse-fast-path.test.js`
- `node --test "tests/unit/*.test.js"`
- `python -B tests/unit/noise-worker.test.py`
- Chạy các kiểm thử PowerShell trong `tests/unit` cho typing-dict và manual-segment. Bản này xét trọn đoạn ở con trỏ với trần 1.800 ký tự, tối đa 240 ký tự ngữ cảnh.
- Kiểm tra `http://127.0.0.1:18620/healthz`, `/muse/acc/status` và đường dẫn tiến trình. Không dùng bài kiểm thử mở ứng dụng thật trong khi người dùng đang làm việc.

## WorkBuddy AI và thoát ứng dụng ngày 23/12/2026

- Mở WorkBuddy từ **WorkBuddy AI - MiTi Telex** trên Desktop cá nhân. Lối tắt dùng `%LOCALAPPDATA%\MiTiFlow\WorkBuddy\WorkBuddyTelex.exe`, biên dịch x64 dạng Windows Application từ `src/workers/WorkBuddyTelex.cs`. Khi WorkBuddy đang chạy, cần thoát hẳn trước khi đổi lối tắt.
- Trình mở đọc phiên bản đang hoạt động từ `activation.record` trong thư mục cài đặt. Nếu định dạng đổi hoặc WorkBuddy đang khôi phục, trình mở chuyển về launcher của hãng. Khi đó cần kiểm tra lại tham số trợ năng.
- Nếu UI Automation chỉ báo cửa sổ, tài liệu hoặc khung, worker kiểm tra vai trò và trạng thái ô nhập qua MSAA. Trạng thái `workbuddy-telex` chỉ bật Telex cục bộ. Đường này không đọc giá trị ô nhập, không bật sửa AI hay dán qua clipboard.
- Khi thoát, worker yêu cầu các vòng lặp giao diện dừng trên luồng sở hữu, gỡ hook và đợi dọn dẹp trước khi PowerShell kết thúc.
- Kiểm tra bằng Windows PowerShell với `tests/unit/workbuddy-telex.test.ps1`, `tests/unit/worker-shutdown.test.ps1` và `tests/safety-pin.test.ps1`. Bài kiểm thử thoát dùng hook giả.

## SHA-256 của bản chạy ngày 19/12/2026

```text
911A7B3D44F9D6557511B74A5207B0B14A9C08175891B80F7248F708C0948A0B  MiTi Flow.exe
3274023BB722CE05E77B9B3FDC02A0D1D0BBE0D841FAE142C21767A7123028A2  app.asar
F88668752211F9116EA20B02B4724831E1C61C7D3EEE2205E6C5EEA24946A135  muse-noise-worker.py
56725C0AA079E4C6F39387CF9C7ED7594AD78216FD70F29E1AB2B3901B27FCEE  pin_worker.ps1
```
