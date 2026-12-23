'use strict';
// [ASR-SPEED] Test offline khối ASR_IDLE của src/main/backend.js: giữ Whisper trong RAM theo Hub (mặc định 60 phút,
// 0 = luôn giữ), Groq là ASR chính thì Whisper dự phòng tự gỡ sau 60 phút; /warmup + prewarm không nạp Whisper khi Groq chính.
// Chạy: node --test --test-isolation=none --test-reporter=tap tests/unit/asr-idle.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'src/main/backend.js'), 'utf8');
const cut = (a, b) => {
  const i = SRC.indexOf(a), j = SRC.indexOf(b, i + 1);
  assert.ok(i >= 0 && j > i, 'không cắt được ' + a);
  return SRC.slice(i, j);
};
const BLOCK = cut('// >>> ASR_IDLE', '// <<< ASR_IDLE');

function load({ idleMin = 60, groq = false, proc = true } = {}) {
  const h = { timers: [], cleared: 0, logs: [], idleMin, groq };
  const ctx = {
    Buffer,
    asrProc: proc ? { stdin: { end() {} }, exitCode: null, kill() {} } : null,
    asrReadyP: null, asrBuf: Buffer.alloc(0), asrWaits: new Map(),
    ASR_IDLE_DEFAULT_MIN: 60,
    asrIdleMin: () => h.idleMin,
    asrGroqPrimary: () => h.groq,
    log: (...a) => h.logs.push(a.join(' ')),
    setTimeout: (fn, ms) => { const t = { fn, ms, unref() {} }; h.timers.push(t); return t; },
    clearTimeout: () => { h.cleared++; },
  };
  vm.createContext(ctx);
  vm.runInContext(BLOCK + '\n;this.X={asrIdleMs,asrTouch,asrIdleRearm,asrIdleUnload};', ctx);
  return { X: ctx.X, h, ctx };
}

test('mặc định 60 phút: timer 3 600 000 ms gọi asrIdleUnload', () => {
  const { X, h } = load();
  X.asrTouch();
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].ms, 3600000);
  assert.equal(h.timers[0].fn.name, 'asrIdleUnload');
});

test('0 = luôn giữ: không đặt timer; 15 phút = 900 000 ms', () => {
  const a = load({ idleMin: 0 });
  a.X.asrTouch();
  assert.equal(a.h.timers.length, 0);
  assert.equal(a.X.asrIdleMs(), 0);
  const b = load({ idleMin: 15 });
  b.X.asrTouch();
  assert.equal(b.h.timers[0].ms, 900000);
});

test('Groq là ASR chính: Whisper dự phòng luôn tự gỡ sau 60 phút, kể cả khi chọn 0', () => {
  const { X, h } = load({ idleMin: 0, groq: true });
  X.asrTouch();
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].ms, 3600000);
});

test('asrIdleRearm: chưa có worker thì không đặt timer; có worker thì đặt lại theo thiết lập mới', () => {
  const a = load({ proc: false });
  a.X.asrIdleRearm();
  assert.equal(a.h.timers.length, 0);
  const b = load({ idleMin: 60 });
  b.X.asrTouch();
  b.h.idleMin = 0;
  b.X.asrIdleRearm();
  assert.equal(b.h.timers.length, 1, 'đổi sang luôn giữ: không đặt timer mới');
  assert.ok(b.h.cleared >= 2, 'timer cũ bị huỷ');
  b.h.idleMin = 120;
  b.X.asrIdleRearm();
  assert.equal(b.h.timers.at(-1).ms, 7200000);
});

test('asrIdleUnload gỡ worker rảnh, còn request thì hẹn lại', () => {
  const { X, h, ctx } = load();
  ctx.asrWaits.set(1, {});
  X.asrIdleUnload();
  assert.ok(ctx.asrProc, 'đang có request: không gỡ');
  assert.equal(h.timers.at(-1).ms, 3600000);
  ctx.asrWaits.clear();
  X.asrIdleUnload();
  assert.equal(ctx.asrProc, null);
  assert.ok(h.logs.includes('asr worker idle unload'));
});

test('nguồn: /warmup + prewarm bỏ Whisper khi Groq chính; IPC correction-asr-idle; --no-tiny và det:', () => {
  const warm = cut("if (p === '/warmup')", 'warmMuseNoise();');
  assert.match(warm, /if \(!asrGroqPrimary\(\)\) asrStart\(\)/);
  const pre = cut('server.listen(PORT', 'sherpa prewarm fail');
  assert.match(pre, /if \(asrGroqPrimary\(\)\) return log\('asr prewarm skip groq'\);\s*asrStart\(\)/);
  const ipc = cut('async function correctionDispatch', 'module.exports.correctionIpc');
  assert.match(ipc, /message\.op === 'correction-asr-idle'\) return asrIdleSet\(Number\(message\.min\)\)/);
  const start = cut('function asrStart()', 'function asrIdleMs');
  assert.match(start, /asrLangLocked\(\) \? \['--no-tiny'\] : \[\]/);
  assert.match(start, /asrDeviceInfo = \{ device: o\.device/);
  const run = cut('function asrRun(', '// >>> ASR_MODELS');
  assert.match(run, /det: !asrLangLocked\(\)/);
  assert.doesNotMatch(SRC, /ASR_IDLE_UNLOAD_MS/);
});
