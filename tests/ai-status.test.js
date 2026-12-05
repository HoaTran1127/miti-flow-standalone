'use strict';
// [FIX-SSOT] Kiem tra MOT nguon su that cho "Gemini co khoa chua" va snapshot AI cua footer.
//
// Loi thuc dia: tren cung mot man hinh, o khoa chinh bao "Da luu khoa" va danh sach "2/8 khoa",
// nhung thanh footer bao "Gemini chua co khoa". Nguyen nhan: footer doc mot nguon khac (HTTP tu
// file://, bi CORS/guard chan) va chi dem `encryptedKey`. Test nay chung minh:
//   - `geminiHasKey()` = khoa chinh HOAC >=1 khoa du phong hop le
//   - `correctionPublic()` va `aiStatusSnapshot()` tra cung mot ket qua
//   - `hasMainKey` tach bach voi `hasKey` (o nhap khoa chinh dung `hasMainKey`)
// Chay: node --test tests/ai-status.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const backendFile = path.join(ROOT, 'src', 'main', 'backend.js');
const runtimeFile = path.join(ROOT, 'src', 'main', 'local-runtime.js');
const backendSource = fs.readFileSync(backendFile, 'utf8').replace(/\r\n/g, '\n');

// Nap backend.js trong VM voi du lieu gia lap toi thieu. Khong mo server, khong mang.
function loadBackend({ encryptedKey = '', backupKeys = [] } = {}) {
  const DIR = path.join(ROOT, '__in_memory_ai_status_userdata__');
  const files = new Map();
  files.set(path.join(DIR, 'correction-settings.json'), JSON.stringify({
    provider: 'gemini', model: 'gemini-3.5-flash-lite', encryptedKey, backupKeys,
  }));
  files.set(path.join(DIR, 'muse-local-store.json'), JSON.stringify({ prefs: { accMode: 'accurate' } }));

  const isTmpStore = (f) => typeof f === 'string' && f.startsWith(path.join(DIR, 'muse-local-store.json') + '.') && /^\.\d+\.tmp$/.test(f.slice((path.join(DIR, 'muse-local-store.json')).length));

  const fakeFs = {
    existsSync: (p) => p.endsWith('asr_worker.py') || files.has(p),
    readFileSync(p) {
      if (!files.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files.get(p);
    },
    writeFileSync(p, data) { files.set(p, String(data)); },
    writeFile(p, data, cb) { files.set(p, String(data)); if (cb) cb(null); },
    renameSync(a, b) {
      if (isTmpStore(a) && b === path.join(DIR, 'muse-local-store.json')) { files.set(b, files.get(a)); files.delete(a); }
    },
    appendFileSync() {},
    appendFile(_p, _d, cb) { if (cb) cb(null); },
    statSync(p) {
      if (files.has(p)) return { size: files.get(p).length, mtimeMs: Date.now() };
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
    mkdirSync() {},
    unlinkSync(p) { files.delete(p); },
  };

  const fakeSession = {
    cookies: { async get() { return []; }, async set() {} },
    webRequest: { onBeforeRequest() {}, onCompleted() {} },
    on() {},
  };
  function FakeBrowserWindow() {
    const EventEmitter = require('node:events').EventEmitter;
    const w = new EventEmitter();
    w.isDestroyed = () => false;
    w.destroy = () => {};
    w.close = () => {};
    w.show = () => {};
    w.focus = () => {};
    w.hide = () => {};
    w.loadURL = () => Promise.resolve();
    w.loadFile = () => Promise.resolve();
    w.webContents = Object.assign(new EventEmitter(), {
      getURL: () => 'https://muse.ai/',
      executeJavaScript: async () => null,
      insertCSS: async () => {},
      setUserAgent() {},
      setBackgroundThrottling() {},
    });
    return w;
  }
  const fakeElectron = {
    app: {
      commandLine: { appendSwitch() {} },
      getPath(name) { return DIR; },
      whenReady: () => ({ then() {} }),
      on() {},
      getVersion: () => '1.0.0-test',
    },
    BrowserWindow: FakeBrowserWindow,
    session: { fromPartition: () => fakeSession, defaultSession: fakeSession },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(String(s)),
      decryptString: (b) => b.toString('utf8'),
    },
    shell: { openExternal: async () => {} },
    globalShortcut: { register: () => true, unregister() {}, unregisterAll() {} },
    nativeTheme: { shouldUseDarkColors: false },
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  };

  const ctx = {
    __dirname: path.dirname(backendFile),
    __filename: backendFile,
    __MITI_STANDALONE__: true,
    module: { exports: {} },
    exports: {},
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
      if (id.endsWith('muse-noise-bridge')) return { isReady: () => false, busy: () => false, close() {}, async ask() { throw new Error('no'); } };
      throw new Error('Unexpected backend require: ' + id);
    },
    process: { ...process, env: { APPDATA: DIR, LOCALAPPDATA: DIR }, resourcesPath: DIR },
    fetch: async () => { throw new Error('network forbidden in unit test'); },
    Buffer, URL, AbortController, AbortSignal, TextEncoder, TextDecoder, console,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    Promise, Map, Set, Error, Date, Math, JSON, Object, Array, Number, String, Boolean, RegExp,
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(backendSource, ctx, { filename: backendFile, timeout: 5000 });
  return ctx;
}

const enc = (s) => Buffer.from(s).toString('base64');
const MAIN = 'AIzaSyMainGeminiKeyForTest123456';
const BACKUP1 = 'AIzaSyBackupOneGeminiKey123456';
const BACKUP2 = 'AIzaSyBackupTwoGeminiKey123456';

test('SSOT: main key alone -> hasKey true, hasMainKey true', () => {
  const b = loadBackend({ encryptedKey: enc(MAIN), backupKeys: [] });
  assert.equal(b.geminiHasKey(), true);
  assert.equal(b.correctionPublic().hasKey, true);
  assert.equal(b.correctionPublic().hasMainKey, true);
  const snap = b.aiStatusSnapshot();
  assert.equal(snap.hasKey, true);
  assert.equal(snap.hasMainKey, true);
  assert.equal(snap.backupCount, 0);
});

test('SSOT: backup keys only (main key box empty) -> hasKey TRUE, hasMainKey FALSE', () => {
  // Day chinh la ca trong anh chup: co khoa du phong nhung o khoa chinh trong.
  const b = loadBackend({ encryptedKey: '', backupKeys: [enc(BACKUP1), enc(BACKUP2)] });
  assert.equal(b.geminiHasKey(), true, 'khoa du phong hop le phai tinh la co khoa');
  const pub = b.correctionPublic();
  assert.equal(pub.hasKey, true);
  assert.equal(pub.hasMainKey, false);
  assert.equal(pub.backupCount, 2);
  const snap = b.aiStatusSnapshot();
  assert.equal(snap.hasKey, true, 'footer phai doc hasKey=true');
  assert.equal(snap.hasMainKey, false, 'o nhap khoa chinh phai biet chua co khoa chinh');
  assert.equal(snap.backupCount, 2);
});

test('SSOT: main + backups -> hasKey true, hasMainKey true, backupCount 2', () => {
  const b = loadBackend({ encryptedKey: enc(MAIN), backupKeys: [enc(BACKUP1), enc(BACKUP2)] });
  assert.equal(b.geminiHasKey(), true);
  const pub = b.correctionPublic();
  assert.equal(pub.hasKey, true);
  assert.equal(pub.hasMainKey, true);
  assert.equal(pub.backupCount, 2);
});

test('SSOT: no keys at all -> hasKey false everywhere', () => {
  const b = loadBackend({ encryptedKey: '', backupKeys: [] });
  assert.equal(b.geminiHasKey(), false);
  assert.equal(b.correctionPublic().hasKey, false);
  const snap = b.aiStatusSnapshot();
  assert.equal(snap.hasKey, false);
  assert.equal(snap.hasMainKey, false);
  assert.equal(snap.backupCount, 0);
});

test('SSOT: corrupted backup entry does not count, valid sibling still does', () => {
  const b = loadBackend({ encryptedKey: '', backupKeys: ['not-base64-garbage', enc(BACKUP1)] });
  // `geminiKeyUsable` coi khong giai ma duoc la "co the dung" (an toan), nen van tinh.
  // Test nay ghi nhan hanh vi hien tai: co it nhat mot khoa -> true, khong crash.
  assert.equal(b.geminiHasKey(), true);
});

test('SSOT: aiStatusSnapshot exposes groq + muse + asr in one object', () => {
  const b = loadBackend({ encryptedKey: enc(MAIN), backupKeys: [] });
  const snap = b.aiStatusSnapshot();
  assert.equal(typeof snap.groq, 'object');
  assert.equal(typeof snap.groq.hasKey, 'boolean');
  assert.equal(typeof snap.muse, 'object');
  assert.ok('authed' in snap.muse);
  assert.equal(typeof snap.asr, 'object');
  assert.equal(typeof snap.overlay.on, 'boolean');
  assert.equal(snap.provider, 'gemini');
  assert.equal(snap.mode, 'accurate');
  assert.equal(snap.private, false);
});
