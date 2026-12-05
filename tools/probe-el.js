'use strict';
// [FIX-GROQ] Kiem tra truc tiep DOM + helper el() tren app that (khong stub).
const http = require('http');

const PORT = Number(process.argv[2] || 9333);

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
  const cdp = await connect(hub.webSocketDebuggerUrl);
  const js = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) return { __err: JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails).slice(0, 400) };
    return r.result && r.result.value;
  };

  await js('(async () => { if (window.MitiHubRouter && window.MitiHubRouter.go) await window.MitiHubRouter.go("voice"); return 1; })()');
  await sleep(1200);

  const out = {};
  // 1. el() da nap ban moi chua? Tao thu mot nut disabled:false va xem attribute.
  out.elProbe = await js(`(() => {
    const n = window.MitiHub.el('button', { disabled: false, className: 'btn' }, 'x');
    return { hasAttr: n.hasAttribute('disabled'), prop: n.disabled, outer: n.outerHTML.slice(0, 120) };
  })()`);
  // 2. el() source co chua FIX khong (ham .toString()).
  out.elHasFix = await js('window.MitiHub.el.toString().indexOf("BOOL_ATTRS") >= 0');
  // 3. Trang thai DOM that cua o khoa.
  out.dom = await js(`(() => {
    const k = document.querySelector('[data-testid="miti-asr-groq-key"]');
    const s = document.querySelector('[data-testid="miti-asr-groq-save"]');
    return {
      key: k ? { disabledProp: k.disabled, hasAttr: k.hasAttribute('disabled'), ro: k.readOnly, cls: k.className } : null,
      save: s ? { disabledProp: s.disabled, hasAttr: s.hasAttribute('disabled'), cls: s.className } : null,
    };
  })()`);
  // 4. Sau khi go gia tri, save con disabled khong (khong can click).
  out.afterInput = await js(`(() => {
    const k = document.querySelector('[data-testid="miti-asr-groq-key"]');
    const s = document.querySelector('[data-testid="miti-asr-groq-save"]');
    if (!k || !s) return { err: 'missing' };
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(k, 'gsk_TESTKEY0000000000000000000000000000'); // secret-guard:allow fake probe value
    k.dispatchEvent(new Event('input', { bubbles: true }));
    return { disabledProp: s.disabled, hasAttr: s.hasAttribute('disabled'), keyVal: k.value.length };
  })()`);
  await sleep(300);
  out.afterInputRepaint = await js(`(() => {
    const s = document.querySelector('[data-testid="miti-asr-groq-save"]');
    return s ? { disabledProp: s.disabled, hasAttr: s.hasAttribute('disabled') } : null;
  })()`);

  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  cdp.close();
})().catch((e) => { console.error('PROBE FAIL', e && e.stack || e); process.exit(1); });
