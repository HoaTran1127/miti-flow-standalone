'use strict';
const http = require('http');
const PORT = Number(process.argv[2] || 9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function getJSON(url) {
  return new Promise((res, rej) => {
    const req = http.get(url, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } }); });
    req.on('error', rej); req.setTimeout(5000, () => req.destroy(new Error('timeout')));
  });
}
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl); let id = 0; const pend = new Map();
    const t = setTimeout(() => reject(new Error('open timeout')), 8000);
    ws.addEventListener('open', () => {
      clearTimeout(t);
      const send = (m, p) => new Promise((rs, rj) => {
        const mid = ++id;
        const to = setTimeout(() => { if (pend.has(mid)) { pend.delete(mid); rj(new Error(m + ' timeout')); } }, 15000);
        pend.set(mid, { rs, rj, to });
        ws.send(JSON.stringify({ id: mid, method: m, params: p || {} }));
      });
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id && pend.has(msg.id)) { const p = pend.get(msg.id); pend.delete(msg.id); clearTimeout(p.to); msg.error ? p.rj(new Error(JSON.stringify(msg.error))) : p.rs(msg.result); }
      });
      resolve({ send, close: () => { try { ws.close(); } catch {} } });
    });
    ws.addEventListener('error', () => { clearTimeout(t); reject(new Error('ws error')); });
  });
}
(async () => {
  const list = await getJSON(`http://127.0.0.1:${PORT}/json/list`);
  const hub = list.find((p) => /hub\/index\.html/i.test(p.url));
  if (!hub) { console.log('NO HUB'); process.exit(2); }
  const { send, close } = await connect(hub.webSocketDebuggerUrl);
  await send('Runtime.enable');
  await send('Runtime.evaluate', { expression: `(() => { const b = document.querySelector('.nav-btn[data-tab="voice"]'); if (b) b.click(); return !!b; })()`, returnByValue: true });
  await sleep(1800);
  const r = await send('Runtime.evaluate', {
    expression: `(() => {
      const o = {};
      const bd = document.querySelector('.rail-brand');
      if (bd) {
        const m = document.querySelector('.brand-mark'); const w = document.querySelector('.brand-wordmark');
        const mr = m && m.getBoundingClientRect(); const wr = w && w.getBoundingClientRect();
        o.logo = {
          brand: { w: Math.round(bd.getBoundingClientRect().width), h: Math.round(bd.getBoundingClientRect().height) },
          mark: mr && { w: +mr.width.toFixed(1), h: +mr.height.toFixed(1), ratio: +(mr.width/mr.height).toFixed(3), nat: m.naturalWidth+'x'+m.naturalHeight, fit: getComputedStyle(m).objectFit, src: m.getAttribute('src') },
          wordmark: wr && { w: +wr.width.toFixed(1), h: +wr.height.toFixed(1), ratio: +(wr.width/wr.height).toFixed(3), nat: w.naturalWidth+'x'+w.naturalHeight, src: w.getAttribute('src') },
        };
      } else { o.logo = { err: 'no rail-brand' }; }
      const c = document.querySelector('[data-testid="miti-hotkey-card"]');
      if (c) {
        o.hotkey = {
          selectsInCard: Array.from(c.querySelectorAll('select')).map((s) => s.getAttribute('data-testid') || '(no-testid)'),
          optionTexts: Array.from(c.querySelectorAll('select option')).map((x) => x.textContent.trim()),
          hasHoldRecorder: !!c.querySelector('[data-testid="miti-hotkey-hold"]'),
          holdTag: (c.querySelector('[data-testid="miti-hotkey-hold"]')||{}).tagName,
          holdText: (c.querySelector('[data-testid="miti-hotkey-hold"]')||{}).textContent.trim(),
          toggleText: (c.querySelector('[data-testid="miti-hotkey-toggle"]')||{}).textContent.trim(),
          title: (c.querySelector('.card-title')||{}).textContent,
        };
      } else { o.hotkey = { err: 'no hotkey card' }; }
      o.viewport = { w: innerWidth, h: innerHeight };
      return o;
    })()`, returnByValue: true,
  });
  console.log(JSON.stringify(r.result && r.result.value, null, 2));
  close(); process.exit(0);
})().catch((e) => { console.error('ERR ' + e.message); process.exit(1); });
