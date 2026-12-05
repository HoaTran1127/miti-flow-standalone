'use strict';
// [FIX-GROQ] Kiem chung day noi Groq tren TIEN TRINH THAT qua UI that (go chu, click nut).
// Khong stub preload. Moi buoc doi chieu ca DOM lan backend.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.argv[2] || 9333);
const getJSON = (u) => new Promise((res, rej) => {
  http.get(u, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res(JSON.parse(d))); }).on('error', rej);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const list = await getJSON('http://127.0.0.1:' + PORT + '/json/list');
  const hub = list.find((t) => /hub[\\/]index\.html/i.test(t.url));
  if (!hub) throw new Error('khong thay Hub tren CDP ' + PORT);
  const ws = new WebSocket(hub.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  await new Promise((r) => ws.addEventListener('open', r));
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } });
  const js = (expr) => new Promise((r) => {
    const mid = ++id; pend.set(mid, (res) => r(res && res.result && res.result.value)); 
    ws.send(JSON.stringify({ id: mid, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  });
  const call = async (obj) => js('window.mitiApi.invoke("miti:muse", ' + JSON.stringify(obj) + ')');

  const FILE = path.join(process.env.APPDATA || '', 'MiTi Flow', 'groq-settings.json');
  let backup = null;
  try { backup = fs.readFileSync(FILE); } catch {}

  const SNAP = `(() => {
    const q = (t) => document.querySelector('[data-testid="' + t + '"]');
    const keyIn = q('miti-asr-groq-key'), saveB = q('miti-asr-groq-save');
    const testB = q('miti-asr-groq-test'), rmB = q('miti-asr-groq-remove');
    const srcWrap = q('miti-asr-groq-models-src');
    const reloadB = srcWrap ? srcWrap.querySelector('button') : null;
    const card = q('miti-asr-model-groq-whisper');
    const radio = card ? card.querySelector('input[type=radio]') : null;
    const box = q('miti-asr-groq');
    return {
      keyEditable: keyIn ? !keyIn.disabled : null,
      keyPlaceholder: keyIn ? keyIn.getAttribute('placeholder') : '',
      saveEnabled: saveB ? !saveB.disabled : null,
      testEnabled: testB ? !testB.disabled : null,
      reloadEnabled: reloadB ? !reloadB.disabled : null,
      removeExists: !!rmB,
      radioEnabled: radio ? !radio.disabled : null,
      radioChecked: radio ? radio.checked : null,
      msg: box && box.querySelector('.groq-msg') ? box.querySelector('.groq-msg').textContent : '',
      statusLine: (q('miti-asr-groq-last') || {}).textContent || '',
    };
  })()`;

  const out = { steps: [] };
  const snap = async (tag) => {
    const ui = await js(SNAP);
    const be = await call({ op: 'correction-groq-status' });
    out.steps.push({ tag, ui, backend: { hasKey: be && be.hasKey, model: be && be.model } });
  };

  await js('(async () => { if (window.MitiHubRouter && window.MitiHubRouter.go) await window.MitiHubRouter.go("voice"); return 1; })()');
  await sleep(1400);
  await snap('0-before');

  // 1) Go khoa GIA bang su kien input that roi bam "Luu khoa".
  const FAKE = 'gsk_' + 'UIWIRETEST'.repeat(4).slice(0, 30);
  out.typed = await js(`(() => {
    const k = document.querySelector('[data-testid="miti-asr-groq-key"]');
    const s = document.querySelector('[data-testid="miti-asr-groq-save"]');
    if (!k || !s) return { ok: false, why: 'thieu phan tu' };
    if (k.disabled) return { ok: false, why: 'o khoa bi khoa' };
    if (s.disabled) return { ok: false, why: 'nut luu bi khoa' };
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(k, ${JSON.stringify(FAKE)});
    k.dispatchEvent(new Event('input', { bubbles: true }));
    s.click();
    return { ok: true };
  })()`);
  await sleep(3200);
  await snap('1-saved-key');

  // 2) Bam radio "Groq Whisper (dam may)".
  out.pickRadio = await js(`(() => {
    const card = document.querySelector('[data-testid="miti-asr-model-groq-whisper"]');
    const r = card ? card.querySelector('input[type=radio]') : null;
    if (!r) return { ok: false, why: 'khong thay radio' };
    if (r.disabled) return { ok: false, why: 'radio bi khoa' };
    r.click();
    return { ok: true };
  })()`);
  await sleep(2600);
  await snap('2-groq-active');
  out.activeAfterRadio = (await call({ op: 'correction-asr-models' })).active;

  // 3) Bam "Kiem tra ket noi" voi khoa gia -> phai ra 401 ro rang, khong im lang.
  out.pickTest = await js(`(() => {
    const b = document.querySelector('[data-testid="miti-asr-groq-test"]');
    if (!b) return { ok: false, why: 'khong thay nut' };
    if (b.disabled) return { ok: false, why: 'nut bi khoa' };
    b.click();
    return { ok: true };
  })()`);
  await sleep(3800);
  await snap('3-tested');

  // 4) Bam "Tai lai danh sach model" -> 401 ro rang.
  out.pickReload = await js(`(() => {
    const w = document.querySelector('[data-testid="miti-asr-groq-models-src"]');
    const b = w ? w.querySelector('button') : null;
    if (!b) return { ok: false, why: 'khong thay nut' };
    if (b.disabled) return { ok: false, why: 'nut bi khoa' };
    b.click();
    return { ok: true };
  })()`);
  await sleep(3200);
  await snap('4-reloaded');

  // 5) Bam "Xoa khoa Groq" -> hasKey=false.
  out.pickRemove = await js(`(() => {
    const b = document.querySelector('[data-testid="miti-asr-groq-remove"]');
    if (!b) return { ok: false, why: 'khong thay nut xoa' };
    b.click();
    return { ok: true };
  })()`);
  await sleep(2400);
  await snap('5-removed');

  await call({ op: 'correction-asr-select', id: 'whisper-small' });
  await sleep(600);
  await snap('6-restored-engine');

  if (backup) { try { fs.writeFileSync(FILE, backup); } catch {} }
  out.restoredFile = !!backup;

  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  ws.close();
})().catch((e) => { console.error('PROBE FAIL', e && e.stack || e); process.exit(1); });
