'use strict';
// [AI-SHIMMER] Hiệu ứng chờ AI sửa câu + một nhịp shimmer khi bản sửa được dán:
//   - Pill trong lúc chờ: "Đang sửa… <provider>" + vệt sáng chạy (CSS pha 'muse').
//   - Worker: sau khi reviewreplace dán bản AI, ShimmerFlash chạy đúng 400 ms quanh đoạn mới.
//   - Không dán lần hai, không hiện khi shimmer tắt hoặc chỉ có bản nghe thô.
// Chạy: node --test tests/ai-shimmer.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

test('overlay that: pha muse co vet sang chay va nhan "Dang sua..."', () => {
  const html = read('src/renderer/overlay/overlay.html');
  assert.match(html, /#card\.p-muse\s*\{[^}]*overflow:\s*hidden/);
  assert.match(html, /#card\.p-muse::before\s*\{[\s\S]{0,500}linear-gradient/);
  assert.match(html, /@keyframes miti-shimmer\s*\{[\s\S]{0,200}background-position/);
  assert.match(html, /animation:\s*miti-shimmer\s+1\.35s\s+linear\s+infinite/);
  assert.match(html, /prefers-reduced-motion:\s*reduce\)\s*\{\s*#card\s*\{\s*transition:\s*none;?\s*\}\s*#card\.p-muse::before\s*\{\s*animation:\s*none/);

  const js = read('src/renderer/overlay/overlay.js');
  assert.match(js, /muse:\s*'Đang sửa…'/);
  assert.match(js, /ph === 'muse'[\s\S]{0,120}'Đang sửa… '\s*\+\s*engine/);
});

test('overlay du phong trong backend: cung vet sang va tieu de', () => {
  const src = read('src/main/backend.js');
  assert.match(src, /#card\.p-muse::before\{[\s\S]{0,400}miti-shimmer/);
  assert.match(src, /@keyframes miti-shimmer/);
  assert.match(src, /ph==='muse'\?'Đang sửa… '\+engine/);
  assert.match(src, /Đang sửa bằng ' \+ s\.review\.entry\.engine/);
  // Giữ màu chấm cũ, không đổi nhận diện pha muse.
  assert.match(src, /#card\.p-muse #h::after,#card\.p-typing #h::after\{background:#a550a7\}/);
});

test('worker: ShimmerFlash ~400 ms, mot luot quet, khong go/dan lan hai', () => {
  const src = read('src/workers/pin_worker.ps1');
  assert.match(src, /const int ShimmerFlashMs = 400;/);
  assert.match(src, /static void ShimmerFlash\(long top, long focus, string rid, System\.Windows\.Rect box, string value, int segAt, string segment\)/);
  assert.match(src, /shot\.oneShotMs = ShimmerFlashMs;/);
  // Không đụng clipboard / SendInput trong helper.
  const flash = src.slice(src.indexOf('static void ShimmerFlash('));
  const body = flash.slice(0, flash.indexOf('\n        }') + 12);
  assert.doesNotMatch(body, /Clipboard|SendInput|SetForeground|typeall/i);

  // TickFrame: one-shot ket thuc theo oneShotMs, bo qua kiem lai vung da cu.
  assert.match(src, /shot\.preview \? 2000 : shot\.oneShotMs > 0 \? shot\.oneShotMs : 65000/);
  assert.match(src, /if \(shot\.oneShotMs <= 0 && clock\.ElapsedMilliseconds >= checkAt\)/);
  // RenderFrame: mot luot quet trong ca nhịp.
  assert.match(src, /float phase = shot\.oneShotMs > 0\s*\?\s*\(float\)Math\.Min\(1\.0, elapsed \* 1000\.0 \/ shot\.oneShotMs\)/);
});

test('worker: chi flash khi reviewreplace da xac nhan thanh cong', () => {
  const src = read('src/workers/pin_worker.ps1');
  // Nhanh native: sau ok, dung rect cua so.
  assert.match(src, /if \(\(bool\)r\["ok"\]\) \{[\s\S]{0,600}ShimmerFlash\(a\.top, a\.focus, null, fb, expected, pos, text\)/);
  // Nhanh UIA: chi khi confirmed.
  assert.match(src, /if \(confirmed\) \{[\s\S]{0,500}ShimmerFlash\(a\.top, a\.focus, a\.rid, box, expected, pos, text\)/);
  // Khong co loi goi nao khac (khong flash khi only-changed punctuation bi bo qua hay khi that bai).
  assert.equal((src.match(/ShimmerFlash\(/g) || []).length, 3, '1 dinh nghia + 2 loi goi');
});

test('overlay.js: pha review van ghi ten ben sua, khong lan voi pha muse', () => {
  const js = read('src/renderer/overlay/overlay.js');
  assert.match(js, /'Bản sửa của ' \+ engine/);
  assert.match(js, /s\.engineNote/);
});
