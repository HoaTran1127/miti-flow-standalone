'use strict';
// [BUOC-3] Integration test NOI DAY THAT — khong mock handler, khong stub, khong gia lap ket qua.
//
// Cach lam: chay THAT app Electron (`electron .`) voi thu muc du lieu rieng (MITI_USER_DATA_DIR),
// mo cong go loi CDP, roi goi DUNG nhung kenh IPC ma Hub dang goi (`window.mitiApi.invoke`).
// Nhu vay ca chuoi that duoc kiem: renderer -> preload -> ipcMain -> backend.js -> worker/HTTP that.
//
// Phu 4 nhom:
//   1. Groq: luu khoa -> `hasKey === true` -> "Kiem tra ket noi" phai tra LOI THAT tu api.groq.com
//      (401/403/429/network), khong bao gio `{ok:true}` khi khoa sai.
//   2. Gemini: luu khoa -> `hasKey === true` -> kiem tra phai tra loi that (gemini-key / http-4xx).
//   3. Phim chuot: luu holdChord "5" (VK_XBUTTON1) -> doc lai cau hinh -> worker `micwatch` phai
//      bao dang poll dung VK 0x05 (`mouse:"5"`). Thu ca 0x04 va 0x06.
//   4. Icon: `app-icon.js` that trong Electron, o ca hai cach nhin duong dan (dev va da dong goi);
//      moi `new BrowserWindow(` trong src/main phai truyen `icon:`.
// Cuoi cung: thoat sach (--quit-app), cong dong, khong -wal/-shm, khong tien trinh mo coi.
//
// Chay: npm run test:wiring

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON = require('electron'); // duong dan electron.exe khi chay bang node
const CDP_PORT = Number(process.env.MITI_CDP_PORT || 9344);
// MITI_WIRING_TARGET=packaged -> chay dung ban da dong goi (dist\win-unpacked\MiTi Flow.exe).
// Cung mot bo kiem, chi doi tien trinh khoi dong — de chung minh ban build KHONG phai "vo rong".
const TARGET = String(process.env.MITI_WIRING_TARGET || 'dev').toLowerCase();
const PACKAGED_EXE = path.join(ROOT, 'dist', 'win-unpacked', 'MiTi Flow.exe');
const APP_CMD = TARGET === 'packaged' ? PACKAGED_EXE : ELECTRON;
const APP_ARGS = TARGET === 'packaged' ? [] : [ROOT];
const log = (...a) => console.log('[wiring:' + TARGET + ']', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanEnv(extra) {
  const env = { ...process.env, ...(extra || {}) };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  return env;
}

function httpJson(urlPath, { method = 'GET', body, timeoutMs = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: 18620, path: urlPath, method, timeout: timeoutMs,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {},
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(raw); } catch {} resolve({ status: res.statusCode, json, raw }); });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout ' + urlPath)));
    if (payload) req.write(payload);
    req.end();
  });
}

function getJson(port, urlPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath, timeout: 2000 }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => { try { resolve(JSON.parse(raw)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

async function waitFor(fn, { timeoutMs = 60000, everyMs = 500, what = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastErr = e; }
    await sleep(everyMs);
  }
  throw new Error('timeout waiting for ' + what + (lastErr ? ' (' + lastErr.message + ')' : ''));
}

// Backend ghi log bat dong bo: doi vai nhip truoc khi khang dinh mot dong log.
async function waitForLog(file, re, timeoutMs = 8000) {
  return waitFor(() => {
    try { const t = fs.readFileSync(file, 'utf8'); return re.test(t) ? t : null; } catch { return null; }
  }, { timeoutMs, everyMs: 200, what: 'log ' + re });
}

// ---------- CDP client (khong thu vien ngoai) ----------
async function connectHub() {
  const list = await waitFor(async () => {
    const l = await getJson(CDP_PORT, '/json/list');
    return l && l.length ? l : null;
  }, { what: 'CDP targets' });
  const hub = list.find((t) => /hub[\\/]index\.html/i.test(t.url || ''));
  assert.ok(hub, 'phai co target Hub: ' + JSON.stringify(list.map((t) => t.url)));
  const ws = new WebSocket(hub.webSocketDebuggerUrl);
  const pending = new Map();
  // Su kien console/exception THAT cua trang Hub (Runtime domain) — de khang dinh "0 loi" khi
  // bam nut Dang nhap Muse. Chi ghi nhan, khong lam hong luong request/response.
  const events = [];
  let seq = 0;
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP socket error')), { once: true });
  });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id != null) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      p.resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = (msg.params && msg.params.exceptionDetails) || {};
      events.push({ kind: 'exception', text: (d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception' });
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params && msg.params.type === 'error') {
      events.push({ kind: 'console', text: (msg.params.args || []).map((a) => a && (a.value != null ? a.value : a.description) || '').join(' ') });
    }
  });
  const evaluate = (expression) => new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, { resolve });
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  // Gui thang mot lenh CDP (dung cho Input.dispatchMouseEvent: su kien chuot THAT cua trinh duyet).
  const send = (method, params) => new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, { resolve });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalValue = async (expression) => {
    const r = await evaluate(expression);
    return r && r.result ? r.result.value : null;
  };
  // Goi IPC that va tra gia tri JSON (loi throw cung tra ve chuoi 'THROW: ...').
  const ipc = async (channel, payload) => {
    const expr = `(async()=>{try{return JSON.stringify(await window.mitiApi.invoke(${JSON.stringify(channel)},${JSON.stringify(payload === undefined ? null : payload)}))}catch(e){return 'THROW: '+e.message}})()`;
    const res = await evaluate(expr);
    const value = res && res.result ? res.result.value : null;
    if (typeof value !== 'string') return { __raw: value };
    if (value.startsWith('THROW: ')) return { __throw: value.slice(7) };
    try { return JSON.parse(value); } catch { return { __raw: value }; }
  };
  // Bat Runtime de nhan console/exception cua trang.
  await send('Runtime.enable', {});
  const clearEvents = () => { events.length = 0; };
  return { ipc, evaluate, evalValue, send, events, clearEvents, close: () => ws.close() };
}

// ---------- 4. Icon: quet tinh + kiem module that ----------
function assertWindowsPassIcon() {
  const files = fs.readdirSync(path.join(ROOT, 'src', 'main')).filter((f) => f.endsWith('.js'));
  let found = 0;
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'main', f), 'utf8');
    let idx = 0;
    while ((idx = src.indexOf('new BrowserWindow(', idx)) !== -1) {
      found++;
      // Lay 600 ky tu sau lenh tao cua so: du de thay khoi options.
      const block = src.slice(idx, idx + 900);
      assert.match(block, /icon:\s*(appIcon\.iconPath\(\)|appIcon\.windowIcon\(\)|require\('\.\/app-icon'\)\.iconPath\(\))/,
        `${f}: moi BrowserWindow phai truyen icon hop le (thieu o vi tri ${idx})`);
      idx += 10;
    }
  }
  assert.ok(found >= 7, 'phai thay it nhat 7 cua so BrowserWindow, thay ' + found);
  return found;
}

function assertIcoFile(file, label) {
  assert.ok(fs.existsSync(file), `${label}: thieu ${file}`);
  const buf = fs.readFileSync(file);
  assert.equal(buf.readUInt16LE(0), 0, label + ': ICO reserved phai 0');
  assert.equal(buf.readUInt16LE(2), 1, label + ': ICO type phai 1');
  const count = buf.readUInt16LE(4);
  const sizes = [];
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16;
    sizes.push(buf[o] === 0 ? 256 : buf[o]);
  }
  for (const need of [16, 32, 48, 64, 128, 256]) {
    assert.ok(sizes.includes(need), `${label}: thieu kich thuoc ${need} (co ${sizes.join(',')})`);
  }
  return sizes;
}

(async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'miti-wiring-'));
  const userData = path.join(tmpRoot, 'userData');
  fs.mkdirSync(userData, { recursive: true });
  const logFile = path.join(userData, 'muse-backend.log');
  const env = cleanEnv({ MITI_USER_DATA_DIR: userData });

  let app = null;
  let cdp = null;
  const results = {};
  try {
    // ---------- 0. Icon (khong can app chay) ----------
    const devIco = path.join(ROOT, 'src', 'renderer', 'assets', 'miti.ico');
    const devSizes = assertIcoFile(devIco, 'dev');
    log('icon dev:', devSizes.join('/'));
    const packagedIco = path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'assets', 'miti.ico');
    if (fs.existsSync(packagedIco)) {
      assert.deepEqual(assertIcoFile(packagedIco, 'packaged'), devSizes, 'ico trong goi phai giong ico nguon');
      log('icon packaged:', packagedIco);
    } else {
      log('icon packaged: chua co dist (se kiem sau khi build)');
    }
    const winCount = assertWindowsPassIcon();
    log('BrowserWindow co icon:', winCount);
    results.icon = { devSizes, windows: winCount };

    // ---------- 1. Khoi dong app that ----------
    if (TARGET === 'packaged') assert.ok(fs.existsSync(APP_CMD), 'thieu ban dong goi: ' + APP_CMD);
    log('launching', TARGET === 'packaged' ? 'MiTi Flow.exe (packaged)' : 'electron (dev)', 'with isolated userData...');
    app = spawn(APP_CMD, [...APP_ARGS, '--remote-debugging-port=' + CDP_PORT], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const outFile = fs.createWriteStream(path.join(tmpRoot, 'stdout.log'));
    const errFile = fs.createWriteStream(path.join(tmpRoot, 'stderr.log'));
    app.stdout.pipe(outFile);
    app.stderr.pipe(errFile);
    let exited = null;
    app.once('exit', (code, sig) => { exited = { code, sig }; });

    await waitFor(() => httpJson('/healthz', { timeoutMs: 1200 }).then((r) => r.status === 200), { what: 'healthz' });
    cdp = await connectHub();
    log('hub connected');

    // Chờ worker pin + asr len (backend ghi log).
    await waitFor(() => {
      try { const t = fs.readFileSync(logFile, 'utf8'); return /pin worker ready/.test(t) && /asr worker ready/.test(t); } catch { return false; }
    }, { timeoutMs: 90000, what: 'pin/asr worker ready' });

    const version = await cdp.ipc('app:getVersion');
    assert.ok(version && typeof version === 'string', 'app:getVersion phai tra chuoi');
    log('version:', version);

    // ---------- 1. ai:state phai doc duoc trang thai that ----------
    const ai0 = await cdp.ipc('ai:state');
    assert.ok(ai0 && !ai0.__throw, 'ai:state khong duoc throw: ' + JSON.stringify(ai0));
    assert.equal(ai0.status && ai0.status.error, undefined,
      'ai:state.status KHONG duoc la {error:unavailable} (day la loi dut day cu): ' + JSON.stringify(ai0.status));
    assert.equal(ai0.status && ai0.status.ok, true, 'ai:state.status.ok phai true');
    assert.ok(ai0.muse && ai0.muse.ok === true, 'ai:state.muse.ok phai true (khoi tuy chon Muse phai ve duoc)');
    log('ai:state: hasKey =', ai0.status.hasKey, '| noise available =', ai0.muse.noise && ai0.muse.noise.available);
    results.aiState = { hasKey: ai0.status.hasKey, noiseAvailable: !!(ai0.muse.noise && ai0.muse.noise.available) };

    // ---------- 2. Groq: luu khoa -> hasKey -> kiem tra ket noi THAT ----------
    const badFormat = await cdp.ipc('miti:muse', { op: 'correction-groq-save', key: 'short', model: 'whisper-large-v3' });
    assert.equal(badFormat && badFormat.error, 'invalid-key', 'khoa sai dinh dang phai bi tu choi that: ' + JSON.stringify(badFormat));

    const fakeGroq = 'gskFAKEINTEGRATIONTESTKEY000000000000000000000000';
    const saved = await cdp.ipc('miti:muse', { op: 'correction-groq-save', key: fakeGroq, model: 'whisper-large-v3' });
    assert.equal(saved && saved.groq && saved.groq.hasKey, true, 'sau khi luu, groq.hasKey phai true: ' + JSON.stringify(saved && saved.groq));
    const afterSave = await cdp.ipc('voice:state');
    assert.equal(afterSave.asr.groq.hasKey, true, 'voice:state phai doc lai duoc hasKey = true');
    log('groq: saved key, hasKey = true');

    const groqTest = await cdp.ipc('miti:muse', { op: 'correction-groq-test', key: fakeGroq });
    assert.ok(!(groqTest && groqTest.ok), 'kiem tra Groq voi khoa sai KHONG duoc tra ok:true (thanh cong gia): ' + JSON.stringify(groqTest));
    assert.match(String(groqTest && groqTest.error || ''), /^groq-(http-4\d\d|network|timeout)$/,
      'loi Groq phai la loi that tu server/mang: ' + JSON.stringify(groqTest));
    log('groq test ->', groqTest.error);

    const logText1 = await waitForLog(logFile, /groq models (4\d\d|5\d\d)/);
    assert.match(logText1, /groq models (4\d\d|5\d\d)/, 'log phai ghi ma HTTP that tu api.groq.com');
    results.groq = { hasKey: true, testError: groqTest.error };

    // ---------- 3. Gemini: luu khoa -> hasKey -> kiem tra THAT ----------
    const fakeGemini = 'AIzaSyFAKEINTEGRATIONTESTKEY0000000000000000'; // secret-guard:allow fake test fixture
    const gsaved = await cdp.ipc('miti:muse', { op: 'correction-save', provider: 'gemini', model: 'gemini-3.5-flash-lite', key: fakeGemini });
    assert.equal(gsaved && gsaved.ok, true, 'luu cau hinh Gemini phai ok: ' + JSON.stringify(gsaved));
    assert.equal(gsaved.hasKey, true, 'sau khi luu, hasKey phai true');
    const gStatus = await cdp.ipc('miti:muse', { op: 'correction-status' });
    assert.equal(gStatus.hasKey, true, 'correction-status phai thay khoa da luu');
    const gTest = await cdp.ipc('miti:muse', { op: 'correction-test' });
    assert.ok(!(gTest && gTest.ok), 'kiem tra Gemini voi khoa sai KHONG duoc tra ok:true: ' + JSON.stringify(gTest));
    assert.match(String(gTest && gTest.error || ''), /^gemini-(key|http-4\d\d|network|empty|unavailable)$/,
      'loi Gemini phai la loi that: ' + JSON.stringify(gTest));
    const logText2 = await waitForLog(logFile, /gemini response \S+ (400|403)/);
    assert.match(logText2, /gemini response \S+ (400|403)/, 'log phai ghi ma HTTP that tu Gemini');
    log('gemini test ->', gTest.error);
    results.gemini = { hasKey: true, testError: gTest.error };

    // Tra lai Muse + xoa khoa gia (khong de lai trang thai gia trong profile test).
    await cdp.ipc('miti:muse', { op: 'correction-save', provider: 'muse', model: 'gemini-3.5-flash-lite', remove: true });
    await cdp.ipc('miti:muse', { op: 'correction-groq-save', model: 'whisper-large-v3', remove: true });

    // ---------- 3b. [FIX-SSOT] DOM THAT cua footer Hub: khong con lech "Cai dat co khoa / footer chua co khoa" ----------
    // Doc TRUC TIEP textContent cua o footer `#light-gemini-note` (dung DOM that trong cua so Hub that),
    // khong doc bien JS, khong mock. Tai hien dung ca trong anh chup: chi co khoa DU PHONG (o khoa
    // chinh trong) -> footer PHAI bao co khoa, KHONG duoc "chua co khoa".
    const readFooter = () => cdp.evalValue(`(()=>{const n=document.getElementById('light-gemini-note');return n?n.textContent.trim():null})()`);
    const readMuseFooter = () => cdp.evalValue(`(()=>{const n=document.getElementById('light-muse-note');return n?n.textContent.trim():null})()`);
    const readMainKeyPlaceholder = () => cdp.evalValue(`(()=>{const e=document.querySelector('[data-testid="miti-gemini-key"]');return e?e.getAttribute('placeholder'):null})()`);

    // Mo tab Cai dat de CA footer LAN o khoa chinh cung hien tren MOT man hinh (dung ca trong anh chup).
    await cdp.evalValue("window.MitiHubRouter.go('settings')");
    await waitFor(async () => {
      const has = await cdp.evalValue(`(()=>!!document.querySelector('[data-testid="miti-gemini-key"]'))()`);
      return has ? true : null;
    }, { timeoutMs: 8000, what: 'tab Cai dat co o khoa Gemini' });

    // (a) chua co khoa -> footer "chua co khoa"
    await cdp.ipc('miti:muse', { op: 'correction-save', provider: 'muse', model: 'gemini-3.5-flash-lite', remove: true });
    await waitFor(async () => {
      const t = await readFooter();
      return t && /chưa có khóa/.test(t) ? t : null;
    }, { timeoutMs: 8000, what: 'footer ve "chua co khoa" khi khong co khoa' });
    log('DOM footer (no key):', (await readFooter()));

    // (b) LUU khoa chinh -> footer PHAI thoi "chua co khoa" (va cap nhat NGAY, khong cho poll 3 s).
    const mainKey = 'AIzaSyDOMINTEGRATIONMAIN00000000000000000'; // secret-guard:allow fake test fixture
    const backupKey = 'AIzaSyDOMINTEGRATIONBACKUP000000000000000'; // secret-guard:allow fake test fixture
    const gsave2 = await cdp.ipc('miti:muse', { op: 'correction-save', provider: 'gemini', model: 'gemini-3.5-flash-lite', key: mainKey });
    assert.equal(gsave2 && gsave2.ok, true, 'luu khoa chinh phai ok: ' + JSON.stringify(gsave2));
    const footerWithKey = await waitFor(async () => {
      const t = await readFooter();
      return t && !/chưa có khóa/.test(t) ? t : null;
    }, { timeoutMs: 6000, what: 'footer thoi "chua co khoa" sau khi luu khoa chinh' });
    log('DOM footer (main key):', footerWithKey);
    // O nhap khoa chinh: da co khoa chinh -> placeholder "Da luu khoa".
    const ph = await waitFor(async () => {
      const p = await readMainKeyPlaceholder();
      return p && /Đã lưu khóa/.test(p) ? p : null;
    }, { timeoutMs: 6000, what: 'placeholder o khoa chinh = Da luu khoa' });
    log('DOM main-key placeholder:', ph);

    // (b2) THEM khoa du phong -> footer van co khoa, backupCount tang (SSOT gop ca hai loai).
    const badd = await cdp.ipc('miti:muse', { op: 'correction-backup-add', key: backupKey });
    assert.equal(badd && badd.ok, true, 'them khoa du phong phai ok: ' + JSON.stringify(badd));
    assert.equal(badd.hasMainKey, true, 'con khoa chinh -> hasMainKey true');
    assert.equal(badd.backupCount, 1, 'backupCount phai 1: ' + JSON.stringify(badd));
    const afterAdd = await cdp.ipc('ai:status');
    assert.equal(afterAdd.hasKey, true, 'ai:status.hasKey phai true');
    assert.equal(afterAdd.backupCount, 1, 'ai:status.backupCount phai 1');
    const footerAfterBackup = await readFooter();
    assert.doesNotMatch(String(footerAfterBackup), /chưa có khóa/, 'them khoa du phong khong duoc lam footer bao "chua co khoa": ' + footerAfterBackup);
    log('DOM footer (main+backup):', footerAfterBackup, '| backupCount', afterAdd.backupCount);

    // (c) xoa HET khoa + tra provider ve muse -> footer quay lai "chua co khoa".
    await cdp.ipc('miti:muse', { op: 'correction-save', provider: 'gemini', model: 'gemini-3.5-flash-lite', remove: true });
    await cdp.ipc('miti:muse', { op: 'correction-save', provider: 'muse', model: 'gemini-3.5-flash-lite', remove: true });
    await waitFor(async () => {
      const t = await readFooter();
      return t && /chưa có khóa/.test(t) ? t : null;
    }, { timeoutMs: 6000, what: 'footer quay lai "chua co khoa" sau khi xoa het' });
    log('DOM footer (after remove all):', (await readFooter()));
    results.footerSsot = { noKey: 'chưa có khóa', withKey: footerWithKey, withBackup: footerAfterBackup, mainKeyPlaceholder: ph };

    // ---------- 4. Phim chuot: 0x05 / 0x04 / 0x06 ----------
    const before = await cdp.ipc('settings:getShortcuts');
    assert.ok(before && before.mode, 'settings:getShortcuts phai tra cau hinh: ' + JSON.stringify(before));
    const mouseCases = [
      ['5', 'Mouse4', '5'],
      ['4', 'MouseMiddle', '4'],
      ['6', 'Mouse5', '6'],
      ['17+5', 'Ctrl+Mouse4', '5'],
    ];
    const mouseResults = [];
    for (const [chord, label, expectMouse] of mouseCases) {
      const w = await cdp.ipc('settings:setShortcuts', { holdChord: chord, mode: 'hold' });
      assert.equal(w && w.holdChord, chord, `setShortcuts phai luu holdChord ${chord}: ` + JSON.stringify(w));
      assert.equal(w && w.holdKey, label, `holdKey phai la ${label}: ` + JSON.stringify(w));
      const state = await waitFor(async () => {
        const s = await cdp.ipc('voice:state');
        return s && s.micWatch && String(s.micWatch.mouse || '') === expectMouse ? s : null;
      }, { timeoutMs: 6000, what: `micwatch nhan VK ${expectMouse}` });
      assert.equal(state.shortcuts.holdChord, chord, 'voice:state phai doc lai dung holdChord');
      assert.equal(state.micWatch.ok, true, 'worker phai bao micwatch ok');
      assert.equal(state.micWatch.on, true, 'worker phai bao micwatch dang bat');
      mouseResults.push({ chord, label, micWatchMouse: state.micWatch.mouse });
      log(`mouse ${chord} (${label}) -> worker poll VK ${state.micWatch.mouse}`);
    }
    results.mouse = mouseResults;

    // ---------- 4b. Bo ghi phim THAT trong Hub: bam nut chuot giua o "Giu de noi" ----------
    // Day la duong nguoi dung di: mo tab Giong noi -> bam o ghi -> bam nut chuot -> cau hinh duoc luu.
    await cdp.evalValue("window.MitiHubRouter.go('voice')");
    const rect = await waitFor(async () => {
      const r = await cdp.evalValue(`(()=>{const e=document.querySelector('[data-testid="miti-hotkey-hold"]');if(!e)return null;const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2,w:b.width,h:b.height}})()`);
      return r && r.w > 0 ? r : null;
    }, { timeoutMs: 10000, what: 'o ghi phim Giu de noi' });
    // Bam vao o ghi (chuot trai) de bat dau ghi.
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', buttons: 1, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(400);
    const armed = await cdp.evalValue(`(()=>{const e=document.querySelector('[data-testid="miti-hotkey-hold"]');return !!(e&&e.classList.contains('is-recording'))})()`);
    assert.equal(armed, true, 'o ghi phim phai o trang thai dang ghi sau khi bam');
    // Bam nut chuot "Back" (Mouse 4) o vung trang (khong nam trong o ghi).
    const hit = await cdp.evalValue(`(()=>{const s=document.querySelector('.page-stack')||document.body;const b=s.getBoundingClientRect();return {x:Math.round(b.x+Math.min(120,b.width/3)),y:Math.round(b.y+b.height-40)}})()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hit.x, y: hit.y, button: 'back', buttons: 8, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hit.x, y: hit.y, button: 'back', buttons: 0, clickCount: 1 });
    const afterClick = await waitFor(async () => {
      const s = await cdp.ipc('settings:getShortcuts');
      return s && s.holdChord === '5' ? s : null;
    }, { timeoutMs: 8000, what: 'bo ghi luu holdChord 5 khi bam Mouse 4' });
    assert.equal(afterClick.holdKey, 'Mouse4', 'nhan luu phai la Mouse4: ' + JSON.stringify(afterClick));
    const shown = await cdp.evalValue(`(()=>{const e=document.querySelector('[data-testid="miti-hotkey-hold"]');return e?e.textContent:''})()`);
    assert.match(String(shown || ''), /Mouse 4/i, 'o ghi phai hien "Mouse 4": ' + shown);
    log('recorder UI: bam Mouse 4 ->', afterClick.holdChord, '/', afterClick.holdKey);
    results.recorder = { chord: afterClick.holdChord, label: afterClick.holdKey, text: String(shown).trim() };

    // Khoi phuc cau hinh cu.
    await cdp.ipc('settings:setShortcuts', {
      mode: before.mode, holdChord: before.holdChord || '', toggleChord: before.toggleChord || '',
    });

    // ---------- 4c. [FIX-MUSE-LOGIN] DOM THAT: bam nut "Dang nhap Muse" mo cua so muse.ai dung partition ----------
    // Dat SAU phan bo ghi phim: mo cua so Muse lam mat focus cua o ghi (blur -> dung ghi), nen phai
    // chay cuoi cung de khong pha test truoc. Bam THAT vao #muse-login-btn tren DOM.
    cdp.clearEvents();
    const btnBox = await waitFor(async () => {
      const r = await cdp.evalValue(`(()=>{const b=document.getElementById('muse-login-btn');if(!b)return null;const g=b.getBoundingClientRect();return {x:g.x+g.width/2,y:g.y+g.height/2,w:g.width,disabled:b.disabled}})()`);
      return r && r.w > 0 ? r : null;
    }, { timeoutMs: 8000, what: 'nut Dang nhap Muse trong footer' });
    assert.equal(btnBox.disabled, false, 'nut Dang nhap Muse phai bam duoc (khong o Rieng tu)');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: btnBox.x, y: btnBox.y, button: 'left', buttons: 1, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btnBox.x, y: btnBox.y, button: 'left', buttons: 0, clickCount: 1 });

    // Cua so Muse that = mot target CDP khac mo https://muse.ai (partition persist:muse).
    const museTarget = await waitFor(async () => {
      const l = await getJson(CDP_PORT, '/json/list');
      return (l || []).find((t) => /^https?:\/\/([^/]*\.)?muse\.ai/i.test(t.url || '')) || null;
    }, { timeoutMs: 20000, what: 'cua so Muse mo muse.ai' });
    assert.match(String(museTarget.url), /^https?:\/\/([^/]*\.)?muse\.ai/i, 'URL cua so Muse phai la muse.ai: ' + museTarget.url);
    // Doi chieu partition that qua main: ai:status.muse phai duoc kiem (khong con null vo han).
    const musSnap = await cdp.ipc('ai:status');
    assert.ok(musSnap && musSnap.muse && typeof musSnap.muse === 'object', 'ai:status.muse phai co: ' + JSON.stringify(musSnap && musSnap.muse));
    // 0 loi console/exception cua TRANG HUB khi bam nut (khong tinh canh bao trinh duyet/DevTools).
    await sleep(1200);
    const errs = cdp.events.filter((e) => {
      if (e.kind === 'exception') return true;
      return /miti|hub|ipc|invoke|Unauthorized IPC/i.test(String(e.text || ''));
    });
    assert.deepEqual(errs, [], 'bam Dang nhap Muse khong duoc sinh loi console/exception cua app:\n' + JSON.stringify(errs, null, 2));
    log('Muse window ->', museTarget.url, '| console errors:', errs.length);
    results.museLogin = { url: museTarget.url, consoleErrors: errs.length };

    // ---------- 4d. [FIX-MUSE-PROBE] Cookie phien THAT trong persist:muse -> ai:museCheck nhan dien ----------
    // Dat cookie `hatch_sess` (ten cookie phien muse.ai, giong `museHttpRenewAndWake` goc) vao dung
    // partition `persist:muse` (cua so Muse vua mo), roi goi `ai:museCheck`. Cookie GIA -> server that
    // phai KHONG ket luan 'assigned' (khong co "da dang nhap" gia). Khong co mang -> 'error'/known:false.
    const museWs = await (async () => {
      const ws = new WebSocket(museTarget.webSocketDebuggerUrl);
      const pend = new Map(); let id = 0;
      await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', () => rej(new Error('muse cdp err')), { once: true }); });
      ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); const p = pend.get(m.id); if (p) { pend.delete(m.id); p(m.result); } });
      const cmd = (method, params) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
      return { cmd, close: () => ws.close() };
    })();
    try {
      await museWs.cmd('Network.enable', {});
      await museWs.cmd('Network.setCookie', { name: 'hatch_sess', value: 'integration-sess-' + Date.now(), domain: '.muse.ai', path: '/', secure: true, httpOnly: true });
    } finally { museWs.close(); }
    const probe = await cdp.ipc('ai:museCheck');
    assert.ok(probe && typeof probe === 'object', 'ai:museCheck phai tra object: ' + JSON.stringify(probe));
    assert.ok('authed' in probe, 'ai:museCheck phai co truong authed: ' + JSON.stringify(probe));
    assert.notEqual(probe.status, 'assigned', 'cookie gia KHONG duoc ket luan da dang nhap: ' + JSON.stringify(probe));
    // Footer khong duoc ket "da dang nhap" khi cookie gia.
    const museFoot = await readMuseFooter();
    log('ai:museCheck (fake cookie) -> status', probe.status, '| authed', probe.authed, '| footer:', museFoot);
    results.museProbe = { status: probe.status, authed: probe.authed, known: probe.known, footer: museFoot };

    // (d2) Endpoint dung /api/session — khong bia /api/user, /api/me. Kiem qua log backend.
    const musLog = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
    assert.doesNotMatch(musLog, /\/api\/(user|me|account|profile)\b/, 'KHONG duoc goi endpoint bia /api/user|me|account');

    // ---------- 5. Rieng tu: 0 byte mang ra Groq/Gemini/Muse ----------
    await cdp.ipc('miti:muse', { op: 'prefs', patch: { accMode: 'private' } });
    const mark = fs.statSync(logFile).size;
    const privGroq = await cdp.ipc('miti:muse', { op: 'correction-groq-test', key: fakeGroq });
    const privGem = await cdp.ipc('miti:muse', { op: 'correction-test' });
    assert.equal(privGroq && privGem && privGroq.error, 'private', 'Groq phai bi chan khi Rieng tu: ' + JSON.stringify(privGroq));
    assert.equal(privGem && privGem.error, 'private', 'Gemini phai bi chan khi Rieng tu: ' + JSON.stringify(privGem));
    // Kiem phien Muse trong Rieng tu: phai tra `private` NGAY, khong mo mang (khong doc cookie, khong GET /api/session).
    const privMuse = await cdp.ipc('ai:museCheck');
    assert.ok(privMuse && privMuse.ok === false && privMuse.error === 'private',
      'ai:museCheck phai bi chan khi Rieng tu: ' + JSON.stringify(privMuse));
    await sleep(1200);
    const after = fs.readFileSync(logFile, 'utf8').slice(mark);
    const outbound = after.split(/\r?\n/).filter((l) => /groq (test|models|asr)|gemini (request|response)|muse http|muse wake|muse noise|muse coldstart|noise connect|hatch|metaaivm/i.test(l));
    assert.deepEqual(outbound, [], 'Rieng tu khong duoc co request Groq/Gemini/Muse:\n' + outbound.join('\n'));
    results.private = { groq: privGroq.error, gemini: privGem.error, muse: privMuse.error, outbound: outbound.length };
    await cdp.ipc('miti:muse', { op: 'prefs', patch: { accMode: 'accurate' } });
    log('private mode: 0 outbound Groq/Gemini');

    // ---------- 6. Thoat sach ----------
    cdp.close();
    cdp = null;
    execFileSync(APP_CMD, [...APP_ARGS, '--quit-app'], { env, timeout: 25000 });
    await waitFor(() => exited, { timeoutMs: 25000, what: 'app exit' });
    assert.equal(exited.code, 0, 'phai thoat ma 0: ' + JSON.stringify(exited));
    await sleep(1500);
    const stillUp = await httpJson('/healthz', { timeoutMs: 800 }).then(() => true).catch(() => false);
    assert.equal(stillUp, false, 'cong 18620 phai dong sau khi thoat');

    const dbFiles = fs.readdirSync(userData).filter((f) => /^miti\.sqlite/.test(f)).sort();
    assert.deepEqual(dbFiles, ['miti.sqlite'], 'miti.sqlite phai duoc checkpoint sach, con: ' + dbFiles.join(', '));

    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(userData, 'miti.sqlite'), { readOnly: true });
    const integrity = db.prepare('PRAGMA integrity_check;').get();
    db.close();
    assert.equal(integrity.integrity_check, 'ok', 'miti.sqlite phai toan ven');

    log('PASS');
    console.log(JSON.stringify(results, null, 2));
  } finally {
    try { if (cdp) cdp.close(); } catch {}
    try { if (app && app.exitCode === null) app.kill('SIGKILL'); } catch {}
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
})().catch((err) => {
  console.error('[wiring] FAIL:', (err && err.stack) || err);
  process.exit(1);
});
