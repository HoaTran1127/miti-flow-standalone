'use strict';
// [MANUAL-ELIGIBLE / MANUAL-PAIR] Hoi quy 2 loi tu test tay 06/12/2026:
//   A. O dai (bao cao dan + vai dong go them, co "$" "<" ">" va khoang trang kep) bi chan voi
//      pill cat cut "! O qua ngan..." -> phan loai dung ly do, van gui doan de AI sua.
//   B. Cap thu cong "flo -> Flow" (+ Them cum tu) chi hien "Chi goi y" -> tao cap typing auto,
//      day xuong worker (bang a\tflo\tFlow), tat cac cap trung "from" khac.
// Chay: node --test tests/typing-manual-eligible.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const backendFile = path.join(ROOT, 'src', 'main', 'backend.js');
const runtimeFile = path.join(ROOT, 'src', 'main', 'local-runtime.js');
const backendSource = fs.readFileSync(backendFile, 'utf8').replace(/\r\n/g, '\n');

function loadBackend(opts = {}) {
  const logs = [];
  const DIR = path.join(ROOT, '__in_memory_manual_eligible__');
  const STORE = path.join(DIR, 'muse-local-store.json');
  const files = new Map();
  files.set(STORE, JSON.stringify({ prefs: { accMode: opts.accMode || 'accurate', accAutoFix: false } }));
  files.set(path.join(DIR, 'correction-settings.json'), JSON.stringify({ provider: 'gemini', model: 'gemini-2.5-flash', encryptedKey: 'x', backupKeys: [] }));

  const isTmpStore = f => typeof f === 'string' && f.startsWith(STORE + '.') && /^\.\d+\.tmp$/.test(f.slice(STORE.length));
  const fakeFs = {
    existsSync: p => p.endsWith('asr_worker.py') || files.has(p),
    readFileSync(p) { if (!files.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files.get(p); },
    writeFileSync(p, d) { files.set(p, String(d)); },
    writeFile(p, d, cb) { files.set(p, String(d)); if (cb) cb(null); },
    renameSync(a, b) { if (isTmpStore(a) && b === STORE) { files.set(b, files.get(a)); files.delete(a); } },
    appendFileSync() {}, appendFile(_p, _d, cb) { if (cb) cb(null); },
    statSync(p) { if (files.has(p)) return { size: files.get(p).length, mtimeMs: Date.now() }; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
    mkdirSync() {}, unlinkSync(p) { files.delete(p); },
  };
  const fakeSession = { cookies: { async get() { return []; }, async set() {} }, webRequest: { onBeforeRequest() {}, onCompleted() {} }, on() {} };
  function FakeBrowserWindow() {
    const w = new EventEmitter();
    Object.assign(w, { isDestroyed: () => false, destroy() {}, close() {}, show() {}, focus() {}, hide() {},
      loadURL: () => Promise.resolve(), loadFile: () => Promise.resolve() });
    w.webContents = Object.assign(new EventEmitter(), {
      getURL: () => 'https://muse.ai/thread/new', executeJavaScript: async () => null,
      insertCSS: async () => {}, setUserAgent() {}, setBackgroundThrottling() {},
    });
    return w;
  }
  const fakeElectron = {
    app: { commandLine: { appendSwitch() {} }, getPath: () => DIR, whenReady: () => ({ then() {} }), on() {}, getVersion: () => '1.0.0-test' },
    BrowserWindow: FakeBrowserWindow,
    session: { fromPartition: () => fakeSession, defaultSession: fakeSession },
    safeStorage: { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(String(s)), decryptString: b => b.toString('utf8') },
    shell: { openExternal: async () => {} },
    globalShortcut: { register: () => true, unregister() {}, unregisterAll() {} },
    nativeTheme: { shouldUseDarkColors: false },
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  };
  const ctx = {
    __dirname: path.dirname(backendFile), __filename: backendFile, __MITI_STANDALONE__: true,
    module: { exports: {} }, exports: {},
    require(id) {
      if (id === 'http') return { createServer: () => ({ listen() {}, close() {}, on() {} }) };
      if (id === 'crypto') return require('node:crypto');
      if (id === 'fs') return fakeFs;
      if (id === 'path') return path;
      if (id === 'url') return require('node:url');
      if (id === 'os') return { ...require('node:os'), setPriority() {} };
      if (id === 'child_process') return { execFile() {}, spawn: () => ({ on() {}, stdout: { on() {} }, stderr: { on() {} }, stdin: { write() {}, end() {} }, kill() {} }) };
      if (id === 'electron') return fakeElectron;
      if (id === './local-runtime') return require(runtimeFile);
      if (id === './app-icon') return require(path.join(path.dirname(backendFile), 'app-icon.js'));
      if (/muse-noise-bridge(\.js)?$/.test(String(id))) return { isReady: () => false, busy: () => false, close() {}, async ask() { throw new Error('no'); } };
      throw new Error('Unexpected backend require: ' + id);
    },
    process: { ...process, env: { APPDATA: DIR, LOCALAPPDATA: DIR }, resourcesPath: DIR },
    fetch: async () => { throw new Error('network forbidden'); },
    Buffer, URL, AbortController, AbortSignal, TextEncoder, TextDecoder, console,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    Promise, Map, Set, Error, Date, Math, JSON, Object, Array, Number, String, Boolean, RegExp,
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(backendSource, ctx, { filename: backendFile, timeout: 5000 });
  ctx.log = (...a) => logs.push(a.join(' '));
  return { ctx, logs };
}

const LONG_REPORT = (() => {
  const parts = [];
  for (let i = 1; i <= 40; i++) parts.push('Mục ' + i + ': chỉ tiêu bán hàng tháng này đạt 100$ và cần theo dõi <chi phí> so với >kế hoạch<.');
  parts.push('Ghi chú cuối: đã kiểm tra xong, sửa   .');
  return parts.join('\n');
})();

test('A: o dai + duoi go tay co $ < > va khoang trang kep van du dieu kien sua', () => {
  const { ctx } = loadBackend();
  assert.ok(LONG_REPORT.length > 3000, 'fixture phai la o dai');
  const e = ctx.typingEligibility(LONG_REPORT);
  assert.equal(e.ok, true, 'doan bao cao hop le khong duoc coi la "qua ngan/nhay cam"');
  assert.equal(e.why, null);
  const tail = 'Đoạn mới gõ sau cùng chưa sửa dấu, sửa   .';
  assert.equal(ctx.typingEligibility(tail).ok, true, 'duoi go tay cung du dieu kien');
});

test('A: phan loai ro o trong / 0-2 ky tu / khong co chu / du lieu nhay cam', () => {
  const { ctx } = loadBackend();
  const why = x => ctx.typingEligibility(x).why;
  const ok = x => ctx.typingEligibility(x).ok;
  assert.equal(ok(''), false); assert.equal(why(''), 'too-short');
  assert.equal(why('   \n  '), 'too-short');
  assert.equal(why('ab'), 'too-short');
  assert.equal(why('12'), 'too-short');
  assert.equal(why('123 <-> 456'), 'no-letters');
  assert.equal(why('mailto me at a.b@example.com now'), 'sensitive');
  assert.equal(why('api_key: abc123'), 'sensitive');
  assert.equal(why('password = hunter2'), 'sensitive');
  assert.equal(why('-----BEGIN RSA PRIVATE KEY-----\nxx'), 'sensitive'); // secret-guard:allow fake test fixture
  assert.equal(why('sk-abcdefghijklmnopqrstuvwxyz'), 'sensitive'); // secret-guard:allow fake test fixture
});

test('A: pill noi dung ly do ro rang, khong con cau "O qua ngan" chung chung', () => {
  const { ctx } = loadBackend();
  assert.equal(ctx.typingIneligibleBadge('too-short', '  '), '! Ô đang trống');
  assert.match(ctx.typingIneligibleBadge('too-short', 'ab'), /2 ký tự/);
  assert.match(ctx.typingIneligibleBadge('no-letters', '123'), /không có chữ/);
  assert.match(ctx.typingIneligibleBadge('sensitive', 'api_key: x'), /khóa\/mật khẩu/);
  assert.doesNotMatch(backendSource, /Ô quá ngắn hoặc có dữ liệu nhạy cảm/, 'cau gop cu phai duoc thay');
  assert.match(backendSource, /typing manual ineligible/, 'phai ghi log ly do, khong im lang');
  assert.match(backendSource, /b\.style\.maxWidth="none"/, 'do pill khong bi cua so 220px cat cut');
});

test('B: them cap thu cong flo -> Flow tao bang auto va day xuong worker', () => {
  const { ctx } = loadBackend();
  const r = ctx.typingDictManualPair('flơ', 'Flow', true);
  assert.equal(r.ok, true);
  const t = ctx.typingDictTables(ctx.storeGet(), true);
  const row = t.auto.find(p => p.from === 'flơ');
  assert.ok(row, 'cap thu cong phai vao bang auto');
  assert.equal(row.to, 'Flow');
  const pts = ctx.dictPoints({ phrase: 'flơ', replacement: 'Flow' });
  assert.equal(pts.tier, 'auto');
  assert.equal(pts.manual, true);
});

test('B: Rieng tu van tao/ap dung cap local (0 mang)', () => {
  const { ctx } = loadBackend({ accMode: 'private' });
  assert.equal(ctx.accIsPrivate(), true);
  const r = ctx.typingDictManualPair('flơ', 'Flow', true);
  assert.equal(r.ok, true);
  const t = ctx.typingDictTables(ctx.storeGet(), true);
  assert.ok(t.auto.some(p => p.from === 'flơ' && p.to === 'Flow'));
});

test('B: cap trung "from" khac "to" bi tat khi bat cap thu cong', () => {
  const { ctx } = loadBackend();
  const s = ctx.storeGet();
  s.asrSwaps = [{ from: 'flơ', to: 'Flower', scope: 'type', score: 130, auto: true, n: 1 }];
  const r = ctx.typingDictManualPair('flơ', 'Flow', true);
  assert.equal(r.ok, true);
  const rows = ctx.typingDictTables(ctx.storeGet(), true).auto.filter(p => String(p.from).toLowerCase() === 'flơ');
  assert.equal(rows.length, 1, 'chi mot cap tu dong cho mot "from"');
  assert.equal(rows[0].to, 'Flow');
  const old = s.asrSwaps.find(p => p.to === 'Flower');
  assert.equal(old.typingOff, true);
});

test('B: tat tu sua -> tro ve "chi goi y", bat lai duoc', () => {
  const { ctx } = loadBackend();
  ctx.typingDictManualPair('flơ', 'Flow', true);
  const off = ctx.typingDictManualPair('flơ', 'Flow', false);
  assert.equal(off.ok, true);
  let t = ctx.typingDictTables(ctx.storeGet(), true);
  assert.equal(t.auto.some(p => p.from === 'flơ'), false);
  assert.ok(t.suggest.some(p => p.from === 'flơ' && p.to === 'Flow'), 'tat auto thi hien o goi y');
  assert.equal(ctx.dictPoints({ phrase: 'flơ', replacement: 'Flow' }).tier, 'suggest');
  ctx.typingDictManualPair('flơ', 'Flow', true);
  t = ctx.typingDictTables(ctx.storeGet(), true);
  assert.ok(t.auto.some(p => p.from === 'flơ' && p.to === 'Flow'));
});

test('B: cap hoc tu AI chua du diem van chi goi y', () => {
  const { ctx } = loadBackend();
  const s = ctx.storeGet();
  s.swapSuggest = [{ from: 'helo', to: 'hello', scope: 'type', score: 55, aiFixCount: 1, hits: 0, n: 1 }];
  const t = ctx.typingDictTables(ctx.storeGet(), true);
  assert.equal(t.auto.some(p => p.from === 'helo'), false, 'chua du diem thi khong tu sua');
  assert.ok(t.suggest.some(p => p.from === 'helo'));
});
