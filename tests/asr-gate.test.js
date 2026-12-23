'use strict';
// [ASR-GATE-2] / [ASR-HALLUC] Bug B: bam mic khong noi gi (hoac mot tieng "cach") khong duoc de Whisper
// "bia" chu roi dan vao o. Kiem tra:
//   - Cong im lang truoc ASR: dai < 250 ms, RMS < 0.008, dinh < 0.027, it khung co tieng -> "" va KHONG
//     goi dong may nao (asrRun khong duoc goi).
//   - Loc sau ASR: cau quen thuoc (YouTube/phu de), chuoi chi co dau cham, no_speech_prob cao -> "".
//   - Cau that van di qua nguyen ven.
//   - asr_worker.py bat buoc co vad_filter / no_speech_threshold / log_prob_threshold / nguong RMS + do dai.
// Chay: node --test tests/asr-gate.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const backendFile = path.join(ROOT, 'src', 'main', 'backend.js');
const runtimeFile = path.join(ROOT, 'src', 'main', 'local-runtime.js');
const backendSource = fs.readFileSync(backendFile, 'utf8').replace(/\r\n/g, '\n');

function loadBackend(opts = {}) {
  const DIR = path.join(ROOT, '__in_memory_asr_gate_userdata__');
  const files = new Map();
  files.set(path.join(DIR, 'muse-local-store.json'), JSON.stringify({ prefs: { accMode: opts.accMode || 'accurate' } }));

  const fakeFs = {
    existsSync: (p) => p.endsWith('asr_worker.py') || files.has(p),
    readFileSync(p) { if (!files.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files.get(p); },
    writeFileSync(p, d) { files.set(p, String(d)); },
    writeFile(p, d, cb) { files.set(p, String(d)); if (cb) cb(null); },
    renameSync(a, b) { files.set(b, files.get(a)); files.delete(a); },
    appendFileSync() {}, appendFile(_p, _d, cb) { if (cb) cb(null); },
    statSync(p) { if (files.has(p)) return { size: String(files.get(p)).length, mtimeMs: 1 }; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
    mkdirSync() {}, unlinkSync(p) { files.delete(p); },
  };
  const fakeSession = {
    cookies: { async get() { return []; }, async set() {} },
    webRequest: { onBeforeRequest() {}, onCompleted() {} },
    on() {},
  };
  const { EventEmitter } = require('node:events');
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
    app: { commandLine: { appendSwitch() {} }, getPath: () => DIR, whenReady: () => ({ then() {} }), on() {},
      getVersion: () => '1.0.0-test', isPackaged: false, getAppPath: () => DIR },
    BrowserWindow: FakeBrowserWindow,
    session: { fromPartition: () => fakeSession, defaultSession: fakeSession },
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(String(s)), decryptString: (b) => b.toString('utf8') },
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
      if (id.endsWith('muse-noise-bridge')) return { isReady: () => false, busy: () => false, close() {}, async ask() { throw new Error('no'); } };
      throw new Error('Unexpected backend require: ' + id);
    },
    process: { ...process, env: { APPDATA: DIR, LOCALAPPDATA: DIR }, resourcesPath: DIR },
    fetch: async () => { throw new Error('network forbidden in asr-gate test'); },
    Buffer, URL, AbortController, AbortSignal, TextEncoder, TextDecoder, console,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    Promise, Map, Set, Error, Date, Math, JSON, Object, Array, Number, String, Boolean, RegExp,
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(backendSource, ctx, { filename: backendFile, timeout: 5000 });
  return ctx;
}

// PCM16 mono 16 kHz.
function pcm(samples) {
  const b = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), i * 2);
  return b;
}
function zeros(ms) { return pcm(new Array(Math.round(ms * 16)).fill(0)); }
function click(ms) {
  const s = new Array(Math.round(ms * 16)).fill(0);
  s[Math.floor(s.length / 2)] = 30000 / 32767;
  return pcm(s);
}
function tone(ms, amp) {
  const n = Math.round(ms * 16), s = new Array(n);
  for (let i = 0; i < n; i++) s[i] = amp * Math.sin(2 * Math.PI * 220 * i / 16000);
  return pcm(s);
}
const req = (buf) => ({ audio: buf.toString('base64'), lang: 'vi' });

test('cong im lang: 1 s im lang -> "" va KHONG goi dong may nao', async () => {
  const ctx = loadBackend();
  let calls = 0;
  ctx.asrRun = async () => { calls++; return { text: 'bia ra chu', engine: 'small', ms: 5, lang: 'vi' }; };
  const r = await ctx.transcribeAudio(req(zeros(1000)));
  assert.equal(r.text, '', 'im lang khong duoc ra chu');
  assert.equal(r.silent, true);
  assert.equal(r.asr, 'gate');
  assert.equal(calls, 0, 'khong duoc goi ASR khi am cam');
});

test('cong im lang: mot tieng click 300 ms -> "" (RMS thap, khong phai cau noi)', async () => {
  const ctx = loadBackend();
  let calls = 0;
  ctx.asrRun = async () => { calls++; return { text: 'Cam on cac ban', engine: 'small', ms: 5, lang: 'vi' }; };
  const r = await ctx.transcribeAudio(req(click(300)));
  assert.equal(r.text, '');
  assert.equal(r.silent, true);
  assert.ok(r.gate === 'rms' || r.gate === 'voiced', 'mot tieng click khong phai cau noi: ' + r.gate);
  assert.equal(calls, 0);
});

test('cong im lang: am qua ngan (< 250 ms) du to -> "" too-short', async () => {
  const ctx = loadBackend();
  let calls = 0;
  ctx.asrRun = async () => { calls++; return { text: 'x', engine: 'small', ms: 5, lang: 'vi' }; };
  const r = await ctx.transcribeAudio(req(tone(200, 0.3)));
  assert.equal(r.text, '');
  assert.equal(r.gate, 'too-short');
  assert.equal(calls, 0);
});

test('loc ao giac: cau YouTube quen thuoc -> "" du am thanh hop le', async () => {
  const ctx = loadBackend();
  ctx.asrRun = async () => ({ text: 'Cảm ơn các bạn đã xem video', engine: 'small', ms: 7, lang: 'vi', nsp: 0.1 });
  const r = await ctx.transcribeAudio(req(tone(1200, 0.12)));
  assert.equal(r.text, '');
  assert.equal(r.asr, 'small');
});

test('loc ao giac: chuoi chi co dau cham / phu de tieng Anh -> ""', async () => {
  const ctx = loadBackend();
  const dots = await (async () => { ctx.asrRun = async () => ({ text: '...', engine: 'small', ms: 3, lang: 'vi' }); return ctx.transcribeAudio(req(tone(1000, 0.1))); })();
  assert.equal(dots.text, '');
  const subs = await (async () => { ctx.asrRun = async () => ({ text: 'Subtitles by the Amara.org community', engine: 'small', ms: 3, lang: 'en' }); return ctx.transcribeAudio(req(tone(1000, 0.12))); })();
  assert.equal(subs.text, '');
});

test('loc ao giac: no_speech_prob cao tren doan ngan -> ""', async () => {
  const ctx = loadBackend();
  ctx.asrRun = async () => ({ text: 'Hôm nay trời đẹp quá', engine: 'small', ms: 4, lang: 'vi', nsp: 0.92 });
  const r = await ctx.transcribeAudio(req(tone(1000, 0.12)));
  assert.equal(r.text, '', 'no_speech_prob 0.92 + doan ngan la dau hieu doan bia');
});

test('cau that van di qua nguyen ven', async () => {
  const ctx = loadBackend();
  ctx.asrRun = async () => ({ text: 'Hôm nay trời đẹp quá, mình đi uống cà phê nhé.', engine: 'small', ms: 9, lang: 'vi', nsp: 0.05 });
  const r = await ctx.transcribeAudio(req(tone(1500, 0.12)));
  assert.equal(r.text, 'Hôm nay trời đẹp quá, mình đi uống cà phê nhé.');
  assert.equal(r.asr, 'small');
});

test('asrSilenceGate/asrHallucinated: nguong dung nhu dac ta', () => {
  const ctx = loadBackend();
  const g = ctx.asrSilenceGate(tone(500, 0.2));
  assert.equal(g.silent, false);
  assert.equal(ctx.asrSilenceGate(zeros(500)).why, 'rms');
  const cg = ctx.asrSilenceGate(click(300));
  assert.equal(cg.silent, true, 'mot tieng click khong qua cong: ' + cg.why);
  assert.equal(ctx.asrSilenceGate(tone(200, 0.3)).why, 'too-short');
  assert.equal(ctx.asrHallucinated('...', {}), 'dots');
  assert.equal(ctx.asrHallucinated('Hãy đăng ký kênh để ủng hộ mình nhé', {}), 'stock');
  assert.equal(ctx.asrHallucinated('Thank you for watching!', {}), 'stock');
  assert.equal(ctx.asrHallucinated('Mình đang viết báo cáo cho thầy.', {}), null);
  assert.equal(ctx.asrHallucinated('Có chuyện gì vậy?', { noSpeechProb: 0.8, durSec: 1 }), 'no-speech');
  assert.equal(ctx.asrHallucinated('Có chuyện gì vậy?', { noSpeechProb: 0.2, durSec: 1 }), null);
});

test('asr_worker.py: bat buoc VAD + nguong no_speech/log_prob + cong do dai/RMS', () => {
  const py = fs.readFileSync(path.join(ROOT, 'src', 'workers', 'asr_worker.py'), 'utf8');
  assert.match(py, /vad_filter=True/);
  assert.match(py, /no_speech_threshold=0\.6/);
  assert.match(py, /log_prob_threshold=-1\.0/);
  assert.match(py, /condition_on_previous_text=False/);
  assert.match(py, /MIN_SECS\s*=\s*0\.25/);
  assert.match(py, /RMS_MIN\s*=\s*0\.008/);
  assert.match(py, /len\(audio\)\s*>=\s*int\(MIN_SECS\s*\*\s*16000\)/);
  assert.match(py, /rms\s*>=\s*RMS_MIN/);
});
