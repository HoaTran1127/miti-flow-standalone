'use strict';
// Chup anh tu CU'A SO THAT cua app dang chay qua CDP (remote debugging).
// Khong dung stub preload: ket noi vao Electron that, tim cua so Hub, chuyen tab, cuon, chup.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.argv[2] || 9333);
const outDir = process.argv[3] || path.join(process.cwd(), 'shots-real');

function getJSON(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => { req.destroy(new Error('http timeout')); });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const timer = setTimeout(() => reject(new Error('ws open timeout')), 8000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      const send = (method, params) => new Promise((res, rej) => {
        const mid = ++id;
        const to = setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); rej(new Error(method + ' timeout')); } }, 20000);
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
      resolve({ send, close: () => { try { ws.close(); } catch {} } });
    });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('ws error')); });
  });
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const list = await getJSON(`http://127.0.0.1:${PORT}/json/list`);
  const pages = list.filter((t) => t.type === 'page');
  process.stdout.write('TARGETS: ' + pages.map((p) => p.title).join(' / ') + '\n');
  const hub = pages.find((p) => /hub\/index\.html/i.test(p.url));
  if (!hub) { process.stdout.write('NO HUB TARGET\n'); process.exit(2); }

  const { send, close } = await connect(hub.webSocketDebuggerUrl);
  await send('Page.enable');
  await sleep(400);

  const out = {};

  // Chuyen sang tab Giong noi & Micro
  await send('Runtime.evaluate', { expression: `(() => { const b = document.querySelector('.nav-btn[data-tab="voice"]'); if (b) b.click(); return !!b; })()`, returnByValue: true });
  await sleep(1500);

  // 1) Do hop logo that
  const logo = await send('Runtime.evaluate', {
    expression: `(() => {
      const b = document.querySelector('.rail-brand');
      if (!b) return { err: 'no rail-brand' };
      const r = b.getBoundingClientRect();
      const m = document.querySelector('.brand-mark');
      const w = document.querySelector('.brand-wordmark');
      const mr = m && m.getBoundingClientRect();
      const wr = w && w.getBoundingClientRect();
      const cs = m ? getComputedStyle(m) : null;
      return {
        brand: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        mark: mr && { w: Math.round(mr.width), h: Math.round(mr.height), nat: m.naturalWidth + 'x' + m.naturalHeight, ratio: +(mr.width / mr.height).toFixed(3), fit: cs.objectFit, src: m.getAttribute('src') },
        wordmark: wr && { w: Math.round(wr.width), h: Math.round(wr.height), nat: w.naturalWidth + 'x' + w.naturalHeight, ratio: +(wr.width / wr.height).toFixed(3), src: w.getAttribute('src') },
      };
    })()`, returnByValue: true,
  });
  out.logo = logo.result && logo.result.value;

  const shotLogo = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 250, height: 110, scale: 3 } });
  fs.writeFileSync(path.join(outDir, 'real-logo.png'), Buffer.from(shotLogo.data, 'base64'));
  process.stdout.write('WROTE real-logo.png\n');

  // 2) The "Phim tat doc giong noi"
  const hk = await send('Runtime.evaluate', {
    expression: `(() => {
      const c = document.querySelector('[data-testid="miti-hotkey-card"]');
      if (!c) return { err: 'no hotkey card' };
      c.scrollIntoView({ behavior: 'instant', block: 'start' });
      const sels = Array.from(c.querySelectorAll('select')).map((s) => s.getAttribute('data-testid') || '(no-testid)');
      const opts = Array.from(c.querySelectorAll('select option')).map((o) => o.textContent.trim());
      const hold = c.querySelector('[data-testid="miti-hotkey-hold"]');
      const tog = c.querySelector('[data-testid="miti-hotkey-toggle"]');
      const r = c.getBoundingClientRect();
      return { selectsInsideCard: sels, selectOptions: opts,
        hasHold: !!hold, hasToggle: !!tog,
        holdTag: hold && hold.tagName, holdText: hold && hold.textContent.trim(),
        toggleText: tog && tog.textContent.trim(),
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } };
    })()`, returnByValue: true,
  });
  out.hotkey = hk.result && hk.result.value;
  await sleep(700);

  const rect = out.hotkey && out.hotkey.rect;
  if (rect) {
    const shotHk = await send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: Math.max(0, rect.x), y: Math.max(0, rect.y), width: Math.min(rect.w, 1400), height: Math.min(rect.h + 20, 1400), scale: 1.5 },
    });
    fs.writeFileSync(path.join(outDir, 'real-hotkey-card.png'), Buffer.from(shotHk.data, 'base64'));
    process.stdout.write('WROTE real-hotkey-card.png\n');
  }

  const shotFull = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(outDir, 'real-voice-full.png'), Buffer.from(shotFull.data, 'base64'));
  process.stdout.write('WROTE real-voice-full.png\n');

  close();
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  process.exit(0);
})().catch((e) => { process.stderr.write('ERR ' + e.message + '\n'); process.exit(1); });
