'use strict';
// Bug C: Muse phai di duong nhanh nhat.
//   - Phien da warm (Noise bridge ready + VM RUNNING) -> askMuse KHONG await /api/session tren duong gang
//     (0 request phu), bridge.ask tra `reused:true`, log co `route noise`.
//   - Phien nguoi -> renew dung mot lan roi moi goi Noise, log `muse http renew ok`.
//   - Roi ve web ghi `route web`; khong task phu (analytics/pixel/promotion) chen duong gang.
//   - Prompt Space×2 van gon (NGU CANH <= 240 ky tu + khoi CAN SUA).
// Chay: node --test tests/muse-fast-path.test.js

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
  const cookies = opts.cookies || [];
  const fetchCalls = [];
  const logs = [];
  const bridgeAsks = [];
  const DIR = path.join(ROOT, '__in_memory_muse_fast__');
  const files = new Map();
  files.set(path.join(DIR, 'correction-settings.json'), JSON.stringify({
    provider: 'muse', model: 'gemini-3.5-flash-lite', encryptedKey: '', backupKeys: [],
  }));
  files.set(path.join(DIR, 'muse-local-store.json'), JSON.stringify({
    prefs: { accMode: opts.accMode || 'accurate' },
  }));
  files.set(path.join(DIR, 'noise-experiment.json'), JSON.stringify({
    enabled: true, route: 'all', idleMs: 180000, python: 'python', worker: path.join(DIR, 'muse-noise-worker.py'),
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

  const fakeFetch = async (url) => {
    fetchCalls.push(String(url));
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

  const bridge = opts.bridge || { isReady: () => false, busy: () => false, close() {}, async ask() { throw new Error('no'); } };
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
      if (/muse-noise-bridge(\.js)?$/.test(String(id))) return bridge;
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
  ctx.log = (...a) => logs.push(a.join(' '));
  const wrappedAsk = bridge.ask;
  bridge.ask = async (arg) => {
    bridgeAsks.push(arg);
    if (opts.askImpl) return opts.askImpl(arg);
    return wrappedAsk(arg);
  };
  return { ctx, fetchCalls, logs, bridgeAsks };
}

function extractFn(source, name) {
  const idx = source.indexOf('function ' + name + '(');
  if (idx < 0) return '';
  // Ham top-level: ket thuc o dong chi co '}' (cot 0). Dem ngoac tho bi sai vi chuoi/regex cung co ngoac.
  const end = source.slice(idx).match(/\n\}\n/);
  return end ? source.slice(idx, idx + end.index + 3) : source.slice(idx);
}

test('warm: 0 request /api/session tren duong gang, Noise tra reused:true + log route noise', async () => {
  const { ctx, fetchCalls, logs, bridgeAsks } = loadBackend({
    cookies: [{ name: 'hatch_sess', value: 's3cr3t' }],
    sessionReply: { http: 200, body: { status: 'assigned', vm_state: 'running' } },
    bridge: { isReady: () => true, busy: () => false, close() {} },
    askImpl: async () => ({ text: 'Xin chào các bạn.', ms: 120, reused: true, connectMs: null, ackMs: 3, firstMs: 44, events: 2 }),
  });
  const probe = await ctx.museProbeSession();
  assert.equal(probe.authed, true);
  const before = fetchCalls.length;
  const out = await ctx.askMuse('xin chào các bạn', { transport: 'noise', noCache: true });
  assert.equal(out, 'Xin chào các bạn.');
  assert.equal(fetchCalls.length, before, 'phien da warm: khong duoc goi /api/session/cac request phu tren duong gang');
  assert.equal(bridgeAsks.length, 1, 'Noise bridge phai nhan prompt');
  const all = logs.join('\n');
  assert.match(all, /muse noise done route noise .*reused true/, 'log phai ghi route noise + reused');
  assert.match(all, /muse noise done route noise .*connect .*ack .*first/, 'log phai co connect/first/ack');
  assert.match(all, /askMuse noise /);
});

test('cold: renew dung mot lan roi moi goi Noise', async () => {
  const { ctx, fetchCalls, logs, bridgeAsks } = loadBackend({
    cookies: [{ name: 'hatch_sess', value: 's3cr3t' }],
    sessionReply: { http: 200, body: { status: 'assigned', vm_state: 'running' } },
    bridge: { isReady: () => false, busy: () => false, close() {} },
    askImpl: async () => ({ text: 'Xin chào.', ms: 2100, reused: false, connectMs: 38, ackMs: 40, firstMs: 90, events: 3 }),
  });
  const probe = await ctx.museProbeSession();
  assert.equal(probe.authed, true);
  const before = fetchCalls.length;
  const out = await ctx.askMuse('xin chào', { transport: 'noise', noCache: true });
  assert.equal(out, 'Xin chào.');
  assert.equal(fetchCalls.length, before + 1, 'phien chua san sang: renew dung MOT lan truoc khi goi Noise');
  assert.equal(fetchCalls[before], 'https://muse.ai/api/session?vm_state=live');
  assert.equal(bridgeAsks.length, 1);
  const all = logs.join('\n');
  assert.match(all, /muse http renew ok/);
  assert.match(all, /muse noise done route noise .*reused false/);
});

test('nguon: roi ve web ghi route web; duong gang Muse khong co task phu; bo cong 5 phut', () => {
  const noiseNow = extractFn(backendSource, 'askMuseNoiseNow');
  const noiseTry = extractFn(backendSource, 'museNoiseTry');
  const ask = extractFn(backendSource, 'askMuse');
  assert.ok(noiseNow && noiseTry && ask);
  // Khong con nguong 5 phut chan renew tren duong gang.
  assert.doesNotMatch(noiseNow, /5 \* 60000/, 'da bo cong 5 phut: chi renew khi chua san sang');
  assert.match(noiseNow, /!isMuseReady\(\)\) \{\s*await museHttpRenewAndWake\(\{ wake: true \}\)/, 'warm: khong await renew');
  // Task phu khong duoc chen vao duong gang.
  for (const body of [noiseNow, noiseTry, ask]) {
    assert.doesNotMatch(body, /analytics|promotion|pixel|insights/i, 'duong gang Muse khong duoc goi task phu');
  }
  // Roi ve web co log route web.
  assert.match(noiseTry, /'muse noise fallback web','route web'/);
  assert.match(ask, /log\('askMuse route web'/);
});

test('prompt Space×2 van gon: ngu canh <= 240 ky tu + khoi CAN SUA', () => {
  const src = extractFn(backendSource, 'typingMusePrompt');
  assert.ok(src);
  assert.match(src, /slice\(-240\)/, 'ngu canh gioi han 240 ky tu');
  assert.match(src, /NGỮ CẢNH/, 'co khoi NGU CANH');
  assert.match(src, /CẦN SỬA/, 'co khoi CAN SUA');
});

// [NOISE-FIRST-WATCHDOG] Regression that log 06/12 14:04-14:08: kenh Noise tai dung tra ack 327-356 ms
// roi im -> treo ~12,5 s -> NOISE_TIMEOUT. Backend phai recycle MOT lan tren ket noi moi va tra loi trong
// ngan sach; khong duoc gui lan 2 khi loi khong phai "ack nhanh roi im", va khong recycle khi caller da cat.
function noiseError(fields) {
  return Object.assign(new Error(fields.message || 'reply timeout (noise ack: noise reused first token timeout 2000 ms after ack)'), fields);
}
test('[NOISE-FIRST-WATCHDOG] reused ack-then-silence -> recycle once on a fresh channel, answer inside budget', async () => {
  let call = 0;
  const asks = [];
  const { ctx, logs, bridgeAsks } = loadBackend({
    cookies: [{ name: 'hatch_sess', value: 's3cr3t' }],
    sessionReply: { http: 200, body: { status: 'assigned', vm_state: 'running' } },
    bridge: { isReady: () => true, busy: () => false, close() {} },
    askImpl: async (arg) => {
      asks.push(arg);
      call++;
      if (call === 1) {
        const e = noiseError({ noiseStage: 'ack', noiseCode: 'timeout', ackMs: 340, reused: true, events: 0 });
        // askMuseNoiseNow ghi `muse noise done` khi bridge.ask tra, nen loi that di qua bridge la Error
        // co noiseCode; bridge dat `message` = `noise-<code> (noise <stage>)` — mo phong dung dang do.
        e.message = 'noise-timeout (noise ack)';
        throw e;
      }
      return { text: 'Bản sửa đúng.', ms: 1500, reused: false, connectMs: 300, ackMs: 310, firstMs: 900, events: 5 };
    },
  });
  await ctx.museProbeSession();
  const stats = {};
  const out = await ctx.askMuse('sửa câu này', { transport: 'noise', noCache: true, stats, timeout: 30000, noiseFastRetry: true });  assert.equal(out, 'Bản sửa đúng.');
  assert.equal(asks.length, 2, 'dung MOT lan thu lai');
  assert.equal(bridgeAsks.length, 2);
  assert.equal(bridgeAsks[1].fresh, undefined, 'fresh do bridge tu quyet (dirty), backend khong doi hop dong');
  assert.equal(stats.noiseRecycle, true);
  const all = logs.join('\n');
  assert.match(all, /muse noise recycle ack 340 ms left \d+ ms/);
  assert.doesNotMatch(all, /muse noise fallback web/, 'khong roi ve web sau khi recycle thanh cong');
});

test('[NOISE-FIRST-WATCHDOG] recycle only for a fast ack with zero events; a slow stall goes to NOISE_TIMEOUT once', async () => {
  let call = 0;
  const { ctx, logs } = loadBackend({
    cookies: [{ name: 'hatch_sess', value: 's3cr3t' }],
    sessionReply: { http: 200, body: { status: 'assigned', vm_state: 'running' } },
    bridge: { isReady: () => true, busy: () => false, close() {} },
    askImpl: async () => {
      call++;
      throw noiseError({ message: 'reply timeout (noise ack: noise stalled 12000 ms)', noiseStage: 'ack', noiseCode: 'timeout', ackMs: 9000, reused: true, events: 0 });
    },
  });
  await ctx.museProbeSession();
  await assert.rejects(ctx.askMuse('sửa câu này', { transport: 'noise', noCache: true, timeout: 30000 }), /reply timeout/);
  assert.equal(call, 1, 'ack cham (khong phai kenh chet) -> khong gui lan 2');
  assert.match(logs.join('\n'), /NOISE_TIMEOUT|muse noise/);
});

test('[NOISE-FIRST-WATCHDOG] the Space×2 / Gemini-fallback path opts into the recycle; cold-start keeps one shot', () => {
  const noiseTry = extractFn(backendSource, 'museNoiseTry');
  assert.match(noiseTry, /const fastRetry = !!\(\(opts\.noiseFastRetry \|\| opts\.expectedJson\) && opts\.transport !== 'web'\)/,
    'JSON Space×2 tu bat recycle ca khi askMuse tu chon transport noise');
  assert.match(backendSource, /noiseFastRetry: !config\.coldStartNoiseOnly/, 'duong gang du phong bat recycle');
});

test('[NOISE-FIRST-WATCHDOG] no recycle when the caller budget is already spent', () => {
  const noiseTry = extractFn(backendSource, 'museNoiseTry');
  assert.match(noiseTry, /left >= 3000/, 'chi thu lai khi con >= 3 s');
  assert.match(noiseTry, /if \(!left\) throw e;/, 'het ngan sach thi giu loi goc');
  assert.match(noiseTry, /noiseCode === 'timeout'[\s\S]*?reused === true/, 'chi kenh tai dung bi coi la chet');
  assert.match(noiseTry, /stats\.noiseRecycle = true/);
  assert.match(noiseTry, /muse noise recycle/);
});

test('Muse gets priority after a single background connection shared by typing and Space x2', async () => {
  let ready = false;
  const {ctx,fetchCalls,bridgeAsks} = loadBackend({
    cookies:[{name:'hatch_sess',value:'fake'}], sessionReply:{body:{status:'assigned',vm_state:'running'}},
    bridge:{isReady:()=>ready,busy:()=>false,close(){}},
    askImpl:async arg => { assert.equal(arg.prompt,null); ready=true; return {text:'',ms:10}; }
  });
  ctx.hasColdStartGeminiKey=()=>true;
  ctx.museTypingWarm(Date.now());
  ctx.museTypingWarm(Date.now()+1);
  const result=await ctx.museColdStartRoute({config:{provider:'muse'},muse:()=> 'Muse',gemini:()=> 'Gemini'});
  assert.equal(result,'Muse');
  assert.equal(fetchCalls.length,1);
  assert.equal(bridgeAsks.length,1);
});

test('failed HTTP renewal is not repeated on same wake, auth retries warm only', async () => {
  for(const auth of [false,true]) {
    let ready=false, tries=0;
    const {ctx,fetchCalls,bridgeAsks}=loadBackend({
      cookies:[{name:'hatch_sess',value:'fake'}],
      sessionReply:auth?{body:{status:'assigned',vm_state:'running'}}:{throw:true},
      bridge:{isReady:()=>ready,busy:()=>false,close(){}},
      askImpl:async arg=>{
        assert.equal(arg.prompt,null);
        if(auth && !tries++) throw Object.assign(new Error('auth'),{noiseCode:'auth'});
        ready=true;return {text:'',ms:10};
      }
    });
    await ctx.museColdStartWake();
    assert.equal(fetchCalls.length,auth?2:1);
    assert.equal(bridgeAsks.length,auth?2:1);
  }
});

test('manual typo: learn, suggest, promote on confirmation, undo, no text in diagnostics',()=>{
  const {ctx,logs}=loadBackend();
  const edit={event:'typing-dict-edit',v:0,from:'bạnn',to:'bạn'};
  ctx.typingDictOnEvent(edit);
  assert.equal(ctx.typingDictStatus().manualLearned,1);
  const tables=()=>ctx.typingDictTables(ctx.storeGet(),true);
  assert.ok(tables().suggest.some(x=>x.from===edit.from));
  ctx.typingDictScoreAndLearn('accept',[edit]);
  assert.ok(tables().auto.some(x=>x.from===edit.from));
  ctx.typingDictScoreAndLearn('undo',[edit]);
  assert.ok(!tables().auto.some(x=>x.from===edit.from));
  assert.ok(!logs.join('').includes(edit.from));
});

test('AI and local edits reinforce the same pair, ignore unrelated valid words',()=>{
  const {ctx}=loadBackend();
  assert.equal(ctx.typingDictLearnAiFix('xin bạnn nhé','xin bạn nhé'),1);
  ctx.typingDictOnEvent({event:'typing-dict-edit',v:0,from:'bạnn',to:'bạn'});
  assert.equal(ctx.typingDictStatus().aiLearned,1);
  assert.equal(ctx.typingDictStatus().auto,1);
  assert.equal(ctx.typingDictLearnAiFix('xin bàn nhé','xin bạn nhé'),0);
});

test('private: no warm-up, no AI or manual learning', async()=>{
  const {ctx,bridgeAsks,fetchCalls}=loadBackend({accMode:'private'});
  ctx.museTypingWarm(Date.now());
  await assert.rejects(ctx.museColdStartRoute({config:{provider:'muse'},muse:()=> 'oops'}));
  ctx.typingDictOnEvent({event:'typing-dict-edit',v:0,from:'bạnn',to:'bạn'});
  assert.equal(ctx.typingDictLearnAiFix('bạnn','bạn'),0);
  assert.equal(ctx.typingDictStatus().manualLearned,0);
  assert.equal(bridgeAsks.length+fetchCalls.length,0);
});

test('a high score cannot immediately override Backspace, explicit acceptance can restore it',()=>{
  const {ctx}=loadBackend();
  const pair={from:'bạnn',to:'bạn'};
  for(let n=0;n<4;n++) ctx.typingDictScoreAndLearn('ai-fix',[pair]);
  assert.equal(ctx.dictPoints({phrase:pair.from}).tier,'auto');
  ctx.typingDictScoreAndLearn('undo',[pair]);
  assert.equal(ctx.typingDictStatus().auto,0);
  assert.equal(ctx.dictPoints({phrase:pair.from}).tier,'suggest');
  ctx.typingDictScoreAndLearn('accept',[pair]);
  assert.equal(ctx.typingDictStatus().auto,1);
});

test('Gemini remains available if Muse cannot establish a session',async()=>{
  const {ctx,bridgeAsks}=loadBackend();
  ctx.hasColdStartGeminiKey=()=>true;
  const answer=await ctx.museColdStartRoute({config:{provider:'muse'},gemini:()=> 'Gemini',muse:()=> 'Muse'});
  assert.equal(answer,'Gemini');
  assert.equal(bridgeAsks.length,0);
});
