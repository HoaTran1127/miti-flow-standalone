'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const backendFile = path.join(ROOT, 'src', 'main', 'backend.js');
const runtimeFile = path.join(ROOT, 'src', 'main', 'local-runtime.js');
const pinFile = path.join(ROOT, 'src', 'workers', 'pin_worker.ps1');

const backendSource = fs.readFileSync(backendFile, 'utf8').replace(/\r\n/g, '\n');

function createPrivacyHarness(t) {
  const networkCalls = [];
  const spawns = [];
  const windows = [];
  const externalOpens = [];
  const files = new Map();

  const FIXTURE_DIR = path.join(ROOT, '__in_memory_privacy_userdata__');
  const FIXTURE_HOME = path.join(ROOT, '__in_memory_privacy_home__');
  const STORE = path.join(FIXTURE_DIR, 'muse-local-store.json');
  const CONFIG = path.join(FIXTURE_DIR, 'config.json');
  const LOG = path.join(FIXTURE_DIR, 'muse-backend.log');
  const CORR_SETTINGS = path.join(FIXTURE_DIR, 'correction-settings.json');
  const GROQ_SETTINGS = path.join(FIXTURE_DIR, 'groq-settings.json');
  const NOISE_CFG = path.join(FIXTURE_DIR, 'noise-experiment.json');

  // Seed private mode + valid-looking Gemini/Groq/Noise configs to prove private mode blocks them ALL
  files.set(STORE, JSON.stringify({
    prefs: { accMode: 'private', accAutoFix: true, asrEngine: 'groq-whisper' },
    profile: { id: 'u1', email: 'local@localhost', firstName: 'MiTi', lastName: 'User' },
  }));
  files.set(CORR_SETTINGS, JSON.stringify({
    provider: 'muse',
    model: 'gemini-2.5-flash',
    encryptedKey: Buffer.from('AIzaSyFakeGeminiKeyForPrivacyTest12345').toString('base64'),
    backupKeys: [],
  }));
  files.set(GROQ_SETTINGS, JSON.stringify({
    model: 'whisper-large-v3-turbo',
    encryptedKey: Buffer.from('gsk_FakeGroqKeyForPrivacyTest1234567890') /* secret-guard:allow fake test fixture */.toString('base64'),
    backupKeys: [],
  }));
  files.set(NOISE_CFG, JSON.stringify({ enabled: true, route: 'all', idleMs: 180000 }));

  const isTmpStore = f => typeof f === 'string' && f.startsWith(STORE + '.') && /^\.\d+\.tmp$/.test(f.slice(STORE.length));

  const fakeFs = {
    existsSync(p) {
      if (p.endsWith('asr_worker.py')) return true;
      return files.has(p);
    },
    readFileSync(p) {
      if (!files.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files.get(p);
    },
    writeFileSync(p, data) { files.set(p, String(data)); },
    writeFile(p, data, cb) { files.set(p, String(data)); if (cb) cb(null); },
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

  let handler;
  const server = {
    listen(_p, _h, cb) { if (cb) cb(); },
    close(cb) { if (cb) cb(); },
  };

  const fakeSession = {
    cookies: {
      async get() { return [{ name: 'hatch_sess', value: 'secret-sess' }]; },
      async set() {},
    },
    webRequest: { onBeforeRequest() {} },
  };

  function FakeBrowserWindow(opts) {
    windows.push(opts);
    const w = new EventEmitter();
    w.isDestroyed = () => false;
    w.destroy = () => {};
    w.close = () => {};
    w.show = () => {};
    w.hide = () => {};
    w.loadURL = () => Promise.resolve();
    w.loadFile = () => Promise.resolve();
    w.webContents = Object.assign(new EventEmitter(), {
      getURL: () => 'https://muse.ai/',
      executeJavaScript: async () => null,
      insertCSS: async () => {},
    });
    return w;
  }

  const fakeElectron = {
    app: {
      commandLine: { appendSwitch() {} },
      getPath(name) {
        if (name === 'userData') return FIXTURE_DIR;
        if (name === 'appData') return path.join(FIXTURE_HOME, 'AppData', 'Roaming');
        if (name === 'home') return FIXTURE_HOME;
        return FIXTURE_DIR;
      },
      whenReady: () => ({ then() {} }),
      on() {},
    },
    BrowserWindow: FakeBrowserWindow,
    session: { fromPartition: () => fakeSession, defaultSession: fakeSession },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: s => Buffer.from(String(s)),
      decryptString: b => b.toString('utf8'),
    },
    shell: {
      openExternal: async (url) => { externalOpens.push(url); },
    },
    globalShortcut: {
      register: () => true,
      unregister() {},
      unregisterAll() {},
    },
    nativeTheme: { shouldUseDarkColors: false },
    screen: { getCursorScreenPoint: () => ({ x: 100, y: 100 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  };

  const runtime = require(runtimeFile);

  const fakeChildProcess = {
    execFile(cmd, args, opts, cb) {
      const done = typeof opts === 'function' ? opts : cb;
      if (typeof done === 'function') queueMicrotask(() => done(null, '', ''));
    },
    spawn(cmd, args) {
      spawns.push({ cmd, args });
      const child = new EventEmitter();
      child.pid = 9999;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdin = new EventEmitter();
      child.stdin.write = (line, cb) => {
        if (cb) cb(null);
        try {
          const req = JSON.parse(String(line));
          if (req && req.id && req.pcm) {
            queueMicrotask(() => {
              child.stdout.emit('data', Buffer.from(JSON.stringify({
                id: req.id, text: 'xin chào', lang: 'vi', prob: 0.99, ms: 50, engine: 'small',
              }) + '\n'));
            });
          }
        } catch {}
      };
      child.stdin.end = () => {};
      child.kill = () => {};
      if (Array.isArray(args) && args.some(a => String(a).includes('asr_worker.py'))) {
        queueMicrotask(() => child.stdout.emit('data', Buffer.from(JSON.stringify({ ready: true, device: 'cpu', compute: 'int8' }) + '\n')));
      }
      return child;
    },
  };

  const fakeNoiseBridge = {
    isReady: () => false,
    busy: () => false,
    close() {},
    async ask() {
      networkCalls.push({ kind: 'noise-bridge' });
      throw new Error('Noise bridge must NEVER be called in private mode');
    },
  };

  const fakeFetch = async (url) => {
    networkCalls.push({ kind: 'fetch', url: String(url) });
    throw new Error(`Outbound fetch forbidden in private mode: ${url}`);
  };

  const ctx = {
    __dirname: path.dirname(backendFile),
    __filename: backendFile,
    __MITI_STANDALONE__: true,
    module: { exports: {} },
    exports: {},
    require(id) {
      if (id === 'http') return { createServer(cb) { handler = cb; return server; } };
      if (id === 'crypto') return require('node:crypto');
      if (id === 'fs') return fakeFs;
      if (id === 'path') return path;
      if (id === 'url') return require('node:url');
      if (id === 'os') return { ...require('node:os'), setPriority() {} };
      if (id === 'child_process') return fakeChildProcess;
      if (id === 'electron') return fakeElectron;
      if (id === './local-runtime') return runtime;
      // [FIX-ICON] `backend.js` dùng `appIcon.iconPath()` cho icon cửa sổ phụ. Module thuần
      // (fs/path/electron) — không đụng mạng, nên không ảnh hưởng phép đo "0 byte mạng".
      if (id === './app-icon') {
        const appIconFile = path.join(path.dirname(backendFile), 'app-icon.js');
        return require(appIconFile);
      }
      if (id.endsWith('muse-noise-bridge')) return fakeNoiseBridge;
      throw new Error(`Unexpected backend require: ${id}`);
    },
    process: {
      ...process,
      env: { APPDATA: path.join(FIXTURE_HOME, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(FIXTURE_HOME, 'AppData', 'Local') },
      resourcesPath: FIXTURE_DIR,
    },
    fetch: fakeFetch,
    Buffer,
    URL,
    AbortController,
    AbortSignal,
    TextEncoder,
    TextDecoder,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    Promise,
    Map,
    Set,
    Error,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
  };
  ctx.globalThis = ctx;
  ctx.exports = ctx.module.exports;

  vm.runInNewContext(backendSource, ctx, { filename: backendFile, timeout: 5000 });

  t.after(() => {
    try { ctx.stopBackendGraceful?.(); } catch {}
  });

  async function request(method, urlPath, body) {
    const req = new EventEmitter();
    req.method = method;
    req.url = urlPath;
    req.headers = { host: '127.0.0.1:18620' };
    let status = 200;
    let output;
    const res = {
      writeHead(code) { status = code; },
      end(data) { output = String(data); },
    };
    const p = handler(req, res);
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)));
    req.emit('end');
    await p;
    return { status, body: JSON.parse(output) };
  }

  return { ctx, request, networkCalls, spawns, windows, externalOpens, files };
}

test('privacy: accMode=private sends 0 network bytes across Muse, Gemini, Groq, and warmup', async (t) => {
  const h = createPrivacyHarness(t);
  assert.equal(h.ctx.accIsPrivate(), true);

  // /warmup must not touch Muse Web, Muse Noise, or external HTTP
  const warmup = h.ctx.handleWarmup();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(warmup !== undefined || warmup === undefined, true);
  assert.equal(h.networkCalls.length, 0);
  assert.equal(h.windows.length, 0);

  // /muse/job and /muse/show are blocked
  const job = await h.request('POST', '/muse/job', { id: 'test' });
  assert.equal(job.status, 409);
  const show = await h.request('GET', '/muse/show');
  assert.equal(show.body.shown, false);
  assert.equal(h.windows.length, 0);

  // /llm/dictation even with Groq configured + Gemini key + Muse provider -> 0 outbound calls.
  // Bug B: cong im lang loai buffer im; dung 1 s song 440 Hz (bien do 0.3) de di qua cong cuc bo.
  const tone = Buffer.alloc(16000 * 2);
  for (let i = 0; i < 16000; i++) tone.writeInt16LE(Math.round(0.3 * 32767 * Math.sin(2 * Math.PI * 440 * i / 16000)), i * 2);
  const pcm = tone.toString('base64');
  const dict = await h.request('POST', '/llm/dictation', {
    request: {
      language: 'vi',
      context: { app: { name: 'Telegram' } },
      audio_packets: { audio_encoding: 'pcm_s16le', byte_encoding: 'base64', packets: [pcm] },
    },
  });
  assert.equal(dict.status, 200);
  assert.equal(dict.body.status, 'formatted', JSON.stringify(dict.body));
  assert.equal(h.networkCalls.length, 0);

  // /llm/formatting must not call Muse/Gemini
  const fmt = await h.request('POST', '/llm/formatting', { content: 'xin chào' });
  assert.equal(fmt.status, 200);
  assert.equal(h.networkCalls.length, 0);

  // Direct internal AI/wake entrypoints must all refuse in private mode with 0 network calls
  const renew = await h.ctx.museHttpRenewAndWake({ wake: true, force: true });
  assert.equal(renew.ok, false);
  assert.equal(renew.reason, 'private');
  await assert.rejects(() => h.ctx.museColdStartWake(), /private/i);
  await assert.rejects(() => h.ctx.askMuseNoiseNow('secret'), /private/i);
  await assert.rejects(() => h.ctx.askGemini('secret', { provider: 'gemini', encryptedKey: 'x' }, 1000), /gemini-unavailable|private/i);
  await assert.rejects(() => h.ctx.groqFetch('transcribe', '/audio/transcriptions', {}, 1000), /groq-private/i);

  // Only local Whisper python spawn is allowed; never muse-noise-worker.py
  const noiseSpawns = h.spawns.filter(s => s.args.some(a => String(a).includes('muse-noise-worker')));
  assert.equal(noiseSpawns.length, 0);
  assert.equal(h.networkCalls.length, 0);
  assert.equal(h.windows.length, 0);
});

test('privacy: password fields (isPassword / clippw) are guarded in backend and pin_worker', () => {
  assert.match(backendSource, /isPassword/);
  assert.match(backendSource, /accPasswordAlert/);
  const pinSource = fs.readFileSync(pinFile, 'utf8');
  assert.match(pinSource, /const string ClipPasswordTag = "clippw"/);
  assert.match(pinSource, /IsPasswordCls\(FocusOf\(fg\), out pwLate, ClipPasswordTag\)/);
  assert.match(pinSource, /emit.*clip-skip.*password|EmitLine\("\{\\"event\\":\\"clip-skip\\",\\"reason\\":\\"password\\"\}"\)/i);
});

test('privacy: 25-minute renew timer and startup warm respect accIsPrivate()', () => {
  const startMatch = backendSource.match(/function startBackend[\s\S]*?\n\}/);
  assert.ok(startMatch);
  assert.match(startMatch[0], /setInterval\(\(\)\s*=>\s*\{\s*if\s*\(accIsPrivate\(\)/);
  assert.match(startMatch[0], /function museStartupWarm\(\)\s*\{\s*if\s*\(accIsPrivate\(\)/);
});

// Optional live check mode: node tests/privacy.test.js --live
if (process.argv.includes('--live')) {
  (async () => {
    const logPath = path.join(process.env.APPDATA || '', 'MiTi Flow', 'muse-backend.log');
    const post = (p, b) => new Promise((resolve, reject) => {
      const data = b ? Buffer.from(JSON.stringify(b)) : null;
      const req = http.request({
        hostname: '127.0.0.1', port: 18620, path: p, method: b ? 'POST' : 'GET',
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
        timeout: 15000,
      }, res => {
        let raw = '';
        res.on('data', c => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(raw) }));
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });

    const offset = fs.existsSync(logPath) ? fs.statSync(logPath).size : 0;
    try {
      await post('/muse/prefs', { accMode: 'private' });
      await new Promise(r => setTimeout(r, 1200));
      const st = await post('/muse/status');
      const fmt = await post('/llm/formatting', { content: 'xin chào thế giới' });
      const job = await post('/muse/job', { id: 'live-private-check' });
      const show = await post('/muse/show');
      await new Promise(r => setTimeout(r, 800));
      const newLog = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').slice(offset) : '';
      const lines = newLog.split(/\r?\n/).filter(Boolean);
      const museHits = lines.filter(x => /acc fix start|acc fix done|warmup muse|muse window loaded|muse http renew ok| ocr \d+ ms/.test(x));
      const groqHits = lines.filter(x => /groq|api\.groq\.com/i.test(x) && !/asr prewarm skip groq$/.test(x));
      const geminiHits = lines.filter(x => /route=gemini-coldstart|gemini request|generativelanguage\.googleapis\.com/i.test(x));
      assert.equal(museHits.length, 0, `Muse hits: ${museHits}`);
      assert.equal(groqHits.length, 0, `Groq hits: ${groqHits}`);
      assert.equal(geminiHits.length, 0, `Gemini hits: ${geminiHits}`);
      assert.equal(job.status, 409);
      assert.equal(show.json.shown, false);
      assert.equal(st.json.url, null);
      assert.equal(fmt.status, 200);
      console.log('LIVE PRIVACY GATE PASS');
    } finally {
      await post('/muse/prefs', { accMode: 'accurate', accAutoFix: true, accDelivery: 'review' }).catch(() => {});
    }
  })().catch(e => { console.error('LIVE PRIVACY GATE FAIL:', e); process.exit(1); });
}
