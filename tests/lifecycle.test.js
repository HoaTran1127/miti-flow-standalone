'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const backendFile = path.join(ROOT, 'src', 'main', 'backend.js');
const runtimeFile = path.join(ROOT, 'src', 'main', 'local-runtime.js');
const backendSource = fs.readFileSync(backendFile, 'utf8').replace(/\r\n/g, '\n');

function createLifecycleHarness() {
  const files = new Map();
  const FIXTURE_DIR = path.join(ROOT, '__in_memory_lifecycle__');
  const STORE = path.join(FIXTURE_DIR, 'muse-local-store.json');
  const LOG = path.join(FIXTURE_DIR, 'muse-backend.log');
  files.set(STORE, JSON.stringify({ prefs: { accMode: 'accurate', typingTelex: true } }));
  const isTmpStore = f => typeof f === 'string' && f.startsWith(STORE + '.') && /^\.\d+\.tmp$/.test(f.slice(STORE.length));

  const workerEvents = [];
  const fakeSpawns = [];
  let serverClosed = false;
  let shortcutUnregistered = false;

  const fakeFs = {
    existsSync(p) {
      if (p.endsWith('asr_worker.py') || p.endsWith('pin_worker.ps1')) return true;
      return files.has(p);
    },
    readFileSync(p) {
      if (!files.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files.get(p);
    },
    writeFileSync(p, d) { files.set(p, String(d)); },
    writeFile(p, d, cb) { files.set(p, String(d)); if (cb) cb(null); },
    renameSync(a, b) {
      if (isTmpStore(a) && b === STORE) { files.set(b, files.get(a)); files.delete(a); }
    },
    appendFileSync() {},
    appendFile(_p, _d, cb) { if (cb) cb(null); },
    statSync(p) {
      if (p === LOG) return { size: 0 };
      if (files.has(p)) return { size: files.get(p).length, mtimeMs: Date.now() };
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
    mkdirSync() {},
    unlinkSync(p) { files.delete(p); },
  };

  const server = {
    listen(_p, _h, cb) { if (cb) cb(); },
    close(cb) { serverClosed = true; if (cb) cb(); },
  };

  const fakeSession = {
    cookies: { async get() { return []; }, async set() {} },
    webRequest: { onBeforeRequest() {} },
  };

  const fakeElectron = {
    app: {
      commandLine: { appendSwitch() {} },
      getPath: () => FIXTURE_DIR,
      whenReady: () => ({ then() {} }),
      on() {},
    },
    BrowserWindow: function () {},
    session: { fromPartition: () => fakeSession, defaultSession: fakeSession },
    safeStorage: { isEncryptionAvailable: () => false },
    shell: { openExternal: async () => {} },
    globalShortcut: {
      register: () => true,
      unregister() {},
      unregisterAll() { shortcutUnregistered = true; },
    },
    nativeTheme: { shouldUseDarkColors: false },
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  };

  const fakeChildProcess = {
    execFile(_c, _a, opts, cb) {
      const done = typeof opts === 'function' ? opts : cb;
      if (typeof done === 'function') queueMicrotask(() => done(null, '', ''));
    },
    spawn(cmd, args) {
      const kind = args.some(a => String(a).includes('pin_worker')) ? 'pin'
        : args.some(a => String(a).includes('asr_worker')) ? 'asr' : 'other';
      const child = new EventEmitter();
      child.pid = 7000 + fakeSpawns.length;
      child.exitCode = null;
      child.killed = false;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdin = new EventEmitter();
      child.stdin.write = (line, cb) => {
        workerEvents.push({ kind, op: 'write', line: String(line).trim() });
        if (cb) cb(null);
        if (kind === 'pin' && String(line).includes('"bye"')) {
          queueMicrotask(() => { child.exitCode = 0; child.emit('exit', 0); });
        }
      };
      child.stdin.end = () => {
        workerEvents.push({ kind, op: 'end' });
        if (kind === 'asr') {
          queueMicrotask(() => { child.exitCode = 0; child.emit('exit', 0); });
        }
      };
      child.kill = () => {
        workerEvents.push({ kind, op: 'kill' });
        child.killed = true;
        child.exitCode = 1;
      };
      fakeSpawns.push(child);
      if (kind === 'pin') {
        queueMicrotask(() => child.stdout.emit('data', Buffer.from(JSON.stringify({ ready: true, hooks: true }) + '\n')));
      } else if (kind === 'asr') {
        queueMicrotask(() => child.stdout.emit('data', Buffer.from(JSON.stringify({ ready: true, device: 'cpu', compute: 'int8' }) + '\n')));
      }
      return child;
    },
  };

  const ctx = {
    __dirname: path.dirname(backendFile),
    __filename: backendFile,
    __MITI_STANDALONE__: true,
    module: { exports: {} },
    exports: {},
    require(id) {
      if (id === 'http') return { createServer: () => server };
      if (id === 'crypto') return require('node:crypto');
      if (id === 'fs') return fakeFs;
      if (id === 'path') return path;
      if (id === 'url') return require('node:url');
      if (id === 'os') return { ...require('node:os'), setPriority() {} };
      if (id === 'child_process') return fakeChildProcess;
      if (id === 'string_decoder') return require('node:string_decoder');
      if (id === 'stream') return require('node:stream');
      if (id === 'https') return { request: () => { throw new Error('network disabled in lifecycle harness'); } };
      if (id === 'electron') return fakeElectron;
      if (id === './local-runtime') return require(runtimeFile);
      // [FIX-ICON] `backend.js` dùng `appIcon.iconPath()` cho icon cửa sổ phụ. Module này
      // thuần (chỉ fs/path/electron) nên nạp thẳng được trong harness.
      if (id === './app-icon') {
        const appIconFile = path.join(path.dirname(backendFile), 'app-icon.js');
        return require(appIconFile);
      }
      if (id.endsWith('muse-noise-bridge')) return { close() {}, isReady: () => false, busy: () => false };
      throw new Error(`Unexpected require: ${id}`);
    },
    process: { ...process, env: { APPDATA: FIXTURE_DIR, LOCALAPPDATA: FIXTURE_DIR }, resourcesPath: FIXTURE_DIR },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    Buffer, URL, AbortController, AbortSignal, TextEncoder, TextDecoder, console,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    Promise, Map, Set, Error, Date, Math, JSON, Object, Array, Number, String, Boolean, RegExp,
  };
  ctx.globalThis = ctx;
  ctx.exports = ctx.module.exports;
  vm.runInNewContext(backendSource, ctx, { filename: backendFile, timeout: 5000 });

  return {
    ctx,
    workerEvents,
    get serverClosed() { return serverClosed; },
    get shortcutUnregistered() { return shortcutUnregistered; },
    files,
    STORE,
  };
}

test('lifecycle: stopBackendGraceful stops pin & asr without force-kill, flushes store, closes server', async () => {
  const h = createLifecycleHarness();
  // Start pin worker via pinStart() and mutate store so flushStore(true) has pending state
  await h.ctx.pinStart();
  h.ctx.storeGet().prefs.accMode = 'accurate';
  h.ctx.storeSave();

  await h.ctx.stopBackendGraceful();

  assert.equal(h.shortcutUnregistered, true);
  assert.equal(h.serverClosed, true);
  const pinBye = h.workerEvents.find(e => e.kind === 'pin' && e.op === 'write' && e.line.includes('"bye"'));
  assert.ok(pinBye, 'pin_worker must receive bye command before exit');
  const kills = h.workerEvents.filter(e => e.op === 'kill');
  assert.deepEqual(kills, [], `Workers should exit cleanly without .kill(): ${JSON.stringify(kills)}`);
  assert.ok(h.files.has(h.STORE), 'Store must be flushed synchronously on shutdown');
});

test('lifecycle: Electron app single-instance, /healthz, --quit-app clean exit & miti.sqlite integrity', async (t) => {
  const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const mainEntry = path.join(ROOT, 'src', 'main', 'index.js');
  if (!fs.existsSync(electronExe) || !fs.existsSync(mainEntry)) {
    t.skip('Electron or src/main/index.js missing');
    return;
  }

  // Only run live Electron spawn if port 18620 is currently free
  const portBusy = await new Promise(resolve => {
    const req = http.get('http://127.0.0.1:18620/healthz', { timeout: 600 }, () => resolve(true));
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
  if (portBusy) {
    t.skip('Port 18620 is already occupied by another running app instance');
    return;
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'miti-lifecycle-e2e-'));
  const appData = path.join(tmpRoot, 'AppData', 'Roaming');
  const localAppData = path.join(tmpRoot, 'AppData', 'Local');
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  // env phai la chuoi->chuoi (spread `process` se dua object vao spawn -> TypeError).
  // Bo ELECTRON_RUN_AS_NODE: neu ke thua tu shell, Electron chay nhu Node va khong mo /healthz.
  const env = { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData, USERPROFILE: tmpRoot };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;

  let proc;
  t.after(() => {
    if (proc && proc.exitCode === null) { try { proc.kill('SIGKILL'); } catch {} }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  proc = spawn(electronExe, [ROOT], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const exitP = new Promise(resolve => proc.once('exit', (code, sig) => resolve({ code, sig })));

  // Wait up to 20s for /healthz
  const deadline = Date.now() + 20000;
  let hzOk = false;
  while (Date.now() < deadline) {
    try {
      const ok = await new Promise((resolve, reject) => {
        const req = http.get('http://127.0.0.1:18620/healthz', { timeout: 1000 }, res => {
          let raw = '';
          res.on('data', c => { raw += c; });
          res.on('end', () => resolve(res.statusCode === 200 && JSON.parse(raw).status === 'ok'));
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(new Error('timeout')); });
      });
      if (ok) { hzOk = true; break; }
    } catch {}
    if (proc.exitCode !== null) break;
    await new Promise(r => setTimeout(r, 400));
  }
  assert.equal(hzOk, true, 'Standalone Electron app must respond 200 on /healthz');

  // Verify second instance with --quit-app triggers clean exit 0
  execFileSync(electronExe, [ROOT, '--quit-app'], { env, windowsHide: true, timeout: 15000 });
  const exited = await Promise.race([
    exitP,
    new Promise((_, rej) => setTimeout(() => rej(new Error('Electron did not exit within 15s after --quit-app')), 15000)),
  ]);
  assert.equal(exited.code, 0, `Expected exit code 0, got ${JSON.stringify(exited)}`);

  const dbPath = path.join(appData, 'MiTi Flow', 'miti.sqlite');
  assert.ok(fs.existsSync(dbPath), 'miti.sqlite must exist in %APPDATA%\\MiTi Flow');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const check = db.prepare('PRAGMA integrity_check;').get();
  db.close();
  assert.equal(check.integrity_check, 'ok');
});
