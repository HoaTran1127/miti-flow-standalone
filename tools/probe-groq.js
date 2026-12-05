'use strict';
// [FIX-GROQ] Do duong di khoa Groq tren TIEN TRINH THAT qua CDP (khong stub).
// Chay: node tools/probe-groq.js [cdpPort] [--write]
//   khong --write : chi doc trang thai (correction-groq-status) va danh sach model.
//   co --write    : luu mot khoa GIA (khong goi mang duoc vi khoa sai) de kiem hasKey -> radio ->
//                   chon model, roi XOA va khoi phuc file groq-settings.json cu.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.argv[2] || 9333);
const WRITE = process.argv.includes('--write');

function getJSON(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy(new Error('http timeout')));
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const timer = setTimeout(() => reject(new Error('ws open timeout')), 10000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      const send = (method, params) => new Promise((res, rej) => {
        const mid = ++id;
        const to = setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); rej(new Error(method + ' timeout')); } }, 60000);
        pending.set(mid, { res, rej, to });
        ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
      });
      ws.addEventListener('message', (ev) => {
        const m = JSON.parse(ev.data);
        if (m.id && pending.has(m.id)) {
          const p = pending.get(m.id); pending.delete(m.id);
          clearTimeout(p.to);
          if (m.error) p.rej(new Error(JSON.stringify(m.error))); else p.res(m.result);
        }
      });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('ws error')); });
      resolve({ send, close: () => { try { ws.close(); } catch {} } });
    });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('ws connect failed')); });
  });
}

(async () => {
  const list = await getJSON('http://127.0.0.1:' + PORT + '/json/list');
  const hub = (list || []).find((t) => /hub[\\/]index\.html/i.test(String(t.url || '')));
  if (!hub) throw new Error('khong thay target Hub tren CDP ' + PORT);
  const cdp = await connect(hub.webSocketDebuggerUrl);

  const js = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails));
    return r.result && r.result.value;
  };

  const op = (name, fields) => js('window.mitiApi.invoke("miti:muse", ' + JSON.stringify(Object.assign({ op: name }, fields || {})) + ')');

  const out = { runtime: await js('({ stub: !!window.__MITI_STUB__, hasMitiApi: !!window.mitiApi })') };

  out.before = await op('correction-groq-status');
  out.modelsBefore = await op('correction-asr-models');

  if (!WRITE) {
    out.hint = 'chay lai voi --write de thu luu khoa gia';
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    cdp.close();
    return;
  }

  // Sao luu file that truoc khi ghi (de khoi phuc nguyen trang).
  const file = path.join(process.env.APPDATA || '', 'MiTi Flow', 'groq-settings.json');
  let backup = null;
  try { backup = fs.readFileSync(file); } catch {}

  const FAKE = 'gsk_' + 'FIXGROQ'.repeat(6).slice(0, 40);
  out.fakeKeyLen = FAKE.length;

  out.save = await op('correction-groq-save', { key: FAKE, model: 'whisper-large-v3' });
  out.afterSave = await op('correction-groq-status');
  out.modelsAfter = await op('correction-asr-models');
  const groqModel = ((out.modelsAfter && out.modelsAfter.models) || []).find((m) => m.engine === 'groq');
  out.groqModel = groqModel ? { id: groqModel.id, installed: groqModel.installed, active: groqModel.active } : null;

  // Chon radio "Groq Whisper (dam may)".
  out.select = await op('correction-asr-select', { id: 'groq-whisper' });
  out.afterSelect = (await op('correction-asr-models') || {}).active;

  // Kiem tra ket noi voi khoa gia: phai ra loi ro rang (401/403/network), khong duoc im lang.
  out.test = await op('correction-groq-test', {});

  // Don sach: xoa khoa va khoi phuc file cu.
  out.remove = await op('correction-groq-save', { model: 'whisper-large-v3', remove: true });
  out.afterRemove = await op('correction-groq-status');
  await op('correction-asr-select', { id: 'whisper-small' });
  if (backup) { try { fs.writeFileSync(file, backup); } catch {} }
  else { try { fs.unlinkSync(file); } catch {} }
  out.restoredFile = !!backup;

  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  cdp.close();
})().catch((e) => { console.error('PROBE FAIL', e && e.stack || e); process.exit(1); });
