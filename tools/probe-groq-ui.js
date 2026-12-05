'use strict';
// [FIX-GROQ] Do UI that cua khoa Groq tren TIEN TRINH THAT qua CDP (khong stub preload).
// Chay: node tools/probe-groq-ui.js [cdpPort] [--click]
//   khong --click : chi doc trang thai cac phan tu (disabled, placeholder, text).
//   co --click    : go khoa GIA vao o nhap, bam "Luu khoa" bang dung chuot/DOM event, doc
//                   thong bao, roi XOA khoa va khoi phuc file groq-settings.json cu.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.argv[2] || 9333);
const CLICK = process.argv.includes('--click');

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

  const out = { runtime: await js('({ stub: !!window.__MITI_STUB__, hasMitiApi: !!window.mitiApi })') };

  // Di toi tab "Doc & Sua giong noi" (id = 'voice').
  await js('(async () => { if (window.MitiHubRouter && window.MitiHubRouter.go) await window.MitiHubRouter.go("voice"); return 1; })()');
  await sleep(1200);

  const SNAP = `(() => {
    const q = (s) => document.querySelector(s);
    const box = q('[data-testid="miti-asr-groq"]');
    const keyIn = q('[data-testid="miti-asr-groq-key"]');
    const saveB = q('[data-testid="miti-asr-groq-save"]');
    const testB = q('[data-testid="miti-asr-groq-test"]');
    const reloadB = q('[data-testid="miti-asr-groq-models-src"] button');
    const groqCard = box ? (box.parentElement || {}).textContent || '' : '';
    const radio = Array.from(document.querySelectorAll('input[type="radio"], button[role="radio"]'))
      .map((n) => ({ id: n.value || n.getAttribute('data-testid') || '', disabled: !!n.disabled, checked: !!n.checked }));
    return {
      hasBox: !!box,
      keyPlaceholder: keyIn ? keyIn.getAttribute('placeholder') : '',
      saveDisabled: saveB ? !!saveB.disabled : null,
      testDisabled: testB ? !!testB.disabled : null,
      reloadDisabled: reloadB ? !!reloadB.disabled : null,
      cardText: groqCard.replace(/\\s+/g, ' ').slice(0, 400),
      radios: radio,
      lastText: (q('[data-testid="miti-asr-groq-last"]') || {}).textContent || '',
      msgText: (box && box.querySelector('.groq-msg') ? box.querySelector('.groq-msg').textContent : ''),
    };
  })()`;

  out.ui = await js(SNAP);

  if (!CLICK) {
    out.hint = 'chay lai voi --click de thu bam "Luu khoa" bang UI that';
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    cdp.close();
    return;
  }

  const file = path.join(process.env.APPDATA || '', 'MiTi Flow', 'groq-settings.json');
  let backup = null;
  try { backup = fs.readFileSync(file); } catch {}

  const FAKE = 'gsk_' + 'UIWIRE'.repeat(7).slice(0, 40);
  // Go khoa bang su kien input that (React/vanilla deu nhan), roi bam nut Luu khoa bang click().
  out.type = await js(`(() => {
    const keyIn = document.querySelector('[data-testid="miti-asr-groq-key"]');
    const saveB = document.querySelector('[data-testid="miti-asr-groq-save"]');
    if (!keyIn || !saveB) return { ok: false, why: 'thieu phan tu' };
    keyIn.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(keyIn, ${JSON.stringify(FAKE)});
    keyIn.dispatchEvent(new Event('input', { bubbles: true }));
    const before = { saveDisabled: !!saveB.disabled, value: keyIn.value.length };
    saveB.click();
    return { ok: true, before };
  })()`);
  await sleep(2500);
  out.afterClick = await js(SNAP);

  // Doc trang thai backend that (khong qua UI) de doi chieu.
  out.backendAfterClick = await js('window.mitiApi.invoke("miti:muse", { op: "correction-groq-status" })');

  // Don sach.
  await js('window.mitiApi.invoke("miti:muse", { op: "correction-groq-save", model: "whisper-large-v3", remove: true })');
  await js('window.mitiApi.invoke("miti:muse", { op: "correction-asr-select", id: "whisper-small" })');
  if (backup) { try { fs.writeFileSync(file, backup); } catch {} } else { try { fs.unlinkSync(file); } catch {} }
  out.restoredFile = !!backup;

  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  cdp.close();
})().catch((e) => { console.error('PROBE FAIL', e && e.stack || e); process.exit(1); });
