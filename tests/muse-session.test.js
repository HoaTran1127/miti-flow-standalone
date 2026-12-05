'use strict';
// [FIX-MUSE-PROBE] Kiem tra CO CHE KIEM PHIEN MUSE that, 1:1 voi ban goc
// `museHttpRenewAndWake` (cookie `hatch_sess` + GET /api/session?vm_state=live).
//
// Muc dich: chung minh khong con "thanh cong gia" va khong con phu thuoc cua so an:
//   - Khong co cookie `hatch_sess` -> ket luan `no-cookie`, KHONG gui request nao.
//   - Co cookie + /api/session tra `status:'assigned'` -> `authed === true` (footer thoi ket).
//   - Co cookie + /api/session tra `status:'unassigned'` -> `authed === false`.
//   - Loi mang -> `known:false`, `authed:false` (khong bao "da dang nhap" gia).
//   - Che do Rieng tu -> `private`, 0 request.
//   - Endpoint dung `/api/session?vm_state=live` (khong bia `/api/user`, `/api/me`).
// Chay: node --test tests/muse-session.test.js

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

// opts.cookies: mang cookie tra ve cho partition persist:muse
// opts.sessionReply: { http, body } hoac ham tra { http, body } cho fetch /api/session
function loadBackend(opts = {}) {
  const cookies = opts.cookies || [];
  const fetchCalls = [];
  const DIR = path.join(ROOT, '__in_memory_muse_session_userdata__');
  const files = new Map();
  files.set(path.join(DIR, 'correction-settings.json'), JSON.stringify({
    provider: 'muse', model: 'gemini-3.5-flash-lite', encryptedKey: '', backupKeys: [],
  }));
  files.set(path.join(DIR, 'muse-local-store.json'), JSON.stringify({
    prefs: { accMode: opts.accMode || 'accurate' },
  }));

  const STORE = path.join(DIR, 'muse-local-store.json');
  const isTmpStore = (f) => typeof f === 'string' && f.startsWith(STORE + '.') && /^\.\d+\.tmp$/.test(f.slice(STORE.length));

  const fakeFs = {
    existsSync: (p) => p.endsWith('asr_worker.py') || files.has(p),
    readFileSync(p) { if (!files.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files.get(p); },
    writeFileSync(p, d) { files.set(p, String(d)); },
    writeFile(p, d, cb) { files.set(p, String(d)); if (cb) cb(null); },
    renameSync(a, b) { if (isTmpStore(a) && b === STORE) { files.set(b, files.get(a)); files.delete(a); } },
    appendFileSync() {}, appendFile(_p, _d, cb) { if (cb) cb(null); },
    statSync(p) { if (files.has(p)) return { size: files.get(p).length, mtimeMs: Date.now() }; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
    mkdirSync() {}, unlinkSync(p) { files.delete(p); },
  };

  const fakeSession = {
    cookies: { async get() { return cookies; }, async set() {} },
    webRequest: { onBeforeRequest() {}, onCompleted() {} },
    on() {},
  };

  function FakeBrowserWindow() {
    const w = new EventEmitter();
    Object.assign(w, {
      isDestroyed: () => false, destroy() {}, close() {}, show() {}, focus() {}, hide() {},
      loadURL: () => Promise.resolve(), loadFile: () => Promise.resolve(),
    });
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
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(String(s)), decryptString: (b) => b.toString('utf8') },
    shell: { openExternal: async () => {} },
    globalShortcut: { register: () => true, unregister() {}, unregisterAll() {} },
    nativeTheme: { shouldUseDarkColors: false },
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  };

  const fakeFetch = async (url, init) => {
    fetchCalls.push({ url: String(url), headers: (init && init.headers) || {} });
    const reply = typeof opts.sessionReply === 'function' ? opts.sessionReply(url) : opts.sessionReply;
    if (!reply) throw new Error('network forbidden unless sessionReply provided');
    if (reply.throw) throw new Error('boom');
    const http = reply.http || 200;
    const body = reply.body === undefined ? {} : reply.body;
    return {
      ok: http >= 200 && http < 300,
      status: http,
      headers: { getSetCookie: () => [], raw: () => ({}) },
      async json() { return body; },
      async text() { return JSON.stringify(body); },
    };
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
      if (id.endsWith('muse-noise-bridge')) return { isReady: () => false, busy: () => false, close() {}, async ask() { throw new Error('no'); } };
      throw new Error('Unexpected backend require: ' + id);
    },
    process: { ...process, env: { APPDATA: DIR, LOCALAPPDATA: DIR }, resourcesPath: DIR },
    fetch: fakeFetch,
    Buffer, URL, AbortController, AbortSignal, TextEncoder, TextDecoder, console,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    Promise, Map, Set, Error, Date, Math, JSON, Object, Array, Number, String, Boolean, RegExp,
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(backendSource, ctx, { filename: backendFile, timeout: 5000 });
  return { ctx, fetchCalls };
}

test('khong co cookie hatch_sess -> no-cookie, 0 request', async () => {
  const { ctx, fetchCalls } = loadBackend({ cookies: [] });
  const p = await ctx.museProbeSession();
  assert.equal(p.authed, false);
  assert.equal(p.known, true);
  assert.equal(p.status, 'no-cookie');
  assert.equal(p.reason, 'muse-no-session');
  assert.equal(fetchCalls.length, 0, 'khong duoc gui request nao khi thieu cookie');
});

test('cookie + status assigned -> authed true, dung endpoint /api/session?vm_state=live', async () => {
  const { ctx, fetchCalls } = loadBackend({
    cookies: [{ name: 'hatch_sess', value: 's3cr3t' }],
    sessionReply: { http: 200, body: { status: 'assigned', vm_state: 'running' } },
  });
  const p = await ctx.museProbeSession();
  assert.equal(p.authed, true);
  assert.equal(p.known, true);
  assert.equal(p.status, 'assigned');
  assert.equal(p.vmState, 'RUNNING');
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'https://muse.ai/api/session?vm_state=live');
  // secret-guard:allow fake test fixture
  assert.match(String(fetchCalls[0].headers.Cookie || ''), /hatch_sess=s3cr3t/, 'phai gui cookie that trong header');
  // Khong duoc bia cac endpoint khac.
  assert.doesNotMatch(fetchCalls[0].url, /\/api\/(user|me|account)\b/);
});

test('cookie + status unassigned -> authed false', async () => {
  const { ctx } = loadBackend({
    cookies: [{ name: 'hatch_sess', value: 's3cr3t' }],
    sessionReply: { http: 200, body: { status: 'unassigned', vm_state: 'idle' } },
  });
  const p = await ctx.museProbeSession();
  assert.equal(p.authed, false);
  assert.equal(p.known, true);
  assert.equal(p.status, 'unassigned');
});

test('cookie + http 401 -> authed false, status http_401', async () => {
  const { ctx } = loadBackend({
    cookies: [{ name: 'hatch_sess', value: 's3cr3t' }],
    sessionReply: { http: 401, body: { status: 'nope' } },
  });
  const p = await ctx.museProbeSession();
  assert.equal(p.authed, false);
  assert.equal(p.known, true);
  assert.equal(p.status, 'http_401');
});

test('cookie + loi mang -> known false (khong bao da dang nhap gia)', async () => {
  const { ctx } = loadBackend({
    cookies: [{ name: 'hatch_sess', value: 's3cr3t' }],
    sessionReply: { throw: true },
  });
  const p = await ctx.museProbeSession();
  assert.equal(p.authed, false);
  assert.equal(p.known, false);
  assert.equal(p.status, 'error');
  assert.equal(p.reason, 'muse-network');
});

test('che do Rieng tu -> private, 0 request du co cookie', async () => {
  const { ctx, fetchCalls } = loadBackend({
    accMode: 'private',
    cookies: [{ name: 'hatch_sess', value: 's3cr3t' }],
    sessionReply: { http: 200, body: { status: 'assigned' } },
  });
  const p = await ctx.museProbeSession();
  assert.equal(p.authed, false);
  assert.equal(p.status, 'private');
  assert.equal(fetchCalls.length, 0, 'Rieng tu: 0 request');
});

test('museConnectionCheck: no-cookie tra ok:false + reason muse-no-session', async () => {
  const { ctx } = loadBackend({ cookies: [] });
  const r = await ctx.museConnectionCheck();
  assert.equal(r.ok, false);
  assert.equal(r.authed, false);
  assert.equal(r.reason, 'muse-no-session');
});

test('museConnectionCheck: assigned -> ok:true authed:true', async () => {
  const { ctx } = loadBackend({
    cookies: [{ name: 'hatch_sess', value: 's3cr3t' }],
    sessionReply: { http: 200, body: { status: 'assigned', vm_state: 'running' } },
  });
  const r = await ctx.museConnectionCheck();
  assert.equal(r.ok, true);
  assert.equal(r.authed, true);
});

test('aiStatusSnapshot.muse phan anh phien that sau probe', async () => {
  const { ctx } = loadBackend({
    cookies: [{ name: 'hatch_sess', value: 's3cr3t' }],
    sessionReply: { http: 200, body: { status: 'assigned', vm_state: 'running' } },
  });
  const before = ctx.aiStatusSnapshot();
  assert.equal(before.muse.authed, null, 'truoc khi probe: authed null (chua kiem)');
  await ctx.museProbeSession();
  const after = ctx.aiStatusSnapshot();
  assert.equal(after.muse.authed, true, 'sau probe assigned: footer phai thay authed true');
});
