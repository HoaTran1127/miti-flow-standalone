# MiTi Flow Standalone

Ứng dụng Windows để gõ Telex, đọc chính tả và chỉnh văn bản. Đây là mã nguồn của bản Standalone đang được duy trì.

## Chạy và đóng gói

Yêu cầu Node.js, npm và Windows x64. Chạy `npm ci`, sau đó `npm run pack` để tạo bản chạy tại `dist/win-unpacked/MiTi Flow.exe`. Bản đang chạy cần được đóng trước khi thay thư mục `dist/win-unpacked`.

## Dữ liệu trên máy

Lịch sử, từ điển, cài đặt và phiên đăng nhập được lưu ở `%APPDATA%\MiTi Flow`. Model và thư viện tùy chọn nằm ở `%LOCALAPPDATA%\MiTiFlow`. Các thư mục này không thuộc mã nguồn hay gói phát hành. Khóa dịch vụ được nhập qua phần Cài đặt của ứng dụng.

## Kiểm thử

Chạy `node --test tests/*.test.js tests/unit/*.test.js`, `powershell.exe -NoProfile -File tests/safety-pin.test.ps1` và `npm run check:secrets` trước khi phát hành. Xem [RELEASE.md](RELEASE.md) để biết các tính năng và lưu ý triển khai.
