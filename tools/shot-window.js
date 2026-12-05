'use strict';
// [SHOT] Chụp CỬA SỔ APP THẬT (toàn bộ viewport) để thấy sidebar logo + thẻ phím tắt
// cùng lúc — không stub, không headless.
// Usage: node tools/shot-window.js <cdpPort> <outDir>

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.argv[2] || 9333);
const outDir = process.argv[3] || path.join(process.cwd(), 'shots-accept');

function getJSON(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(6000, () => req.destroy(new Error('http timeout')));
  });
}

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
        const to = setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); rej(new Error(method + ' timeout')); } }, 30000);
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
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evaluate(send, expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r && r.exceptionDetails) {
    throw new Error('eval error: ' + JSON.stringify((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
  }
  return r.result && r.result.value;
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const list = await getJSON(`http://127.0.0.1:${PORT}/json/list`);
  const hub = list.filter((t) => t.type === 'page').find((p) => /hub\/index\.html/i.test(p.url));
  if (!hub) { process.stderr.write('NO HUB TARGET\n'); process.exit(2); }
  process.stdout.write('TARGET: ' + hub.url + '\n');
  const { send, close } = await connect(hub.webSocketDebuggerUrl);
  await send('Runtime.enable');
  await send('Page.enable');

  async function shoot(file, clip) {
    const params = { format: 'png', captureBeyondViewport: false, optimizeForSpeed: true };
    if (clip) params.clip = clip;
    const s = await send('Page.captureScreenshot', params);
    fs.writeFileSync(path.join(outDir, file), Buffer.from(s.data, 'base64'));
    process.stdout.write('WROTE ' + file + '\n');
  }

  // 1) Chuyển sang tab Giọng nói & Micro, chờ card dựng xong
  await evaluate(send, `(() => { const b = document.querySelector('.nav-btn[data-tab="voice"]'); if (b) b.click(); return true; })()`);
  for (let i = 0; i < 30; i++) {
    await sleep(300);
    const ok = await evaluate(send, `!!document.querySelector('[data-testid="miti-hotkey-card"] [data-testid="miti-hotkey-hold"]')`);
    if (ok) break;
  }
  await sleep(800);

  // 2) Cuộn thẻ phím tắt vào giữa khung nhìn để logo sidebar + thẻ cùng lúc
  await evaluate(send, `(() => {
    const c = document.querySelector('[data-testid="miti-hotkey-card"]');
    if (c) c.scrollIntoView({ behavior: 'instant', block: 'center' });
    return true;
  })()`);
  await sleep(700);

  const vp = await evaluate(send, `({ w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio })`);
  process.stdout.write('VIEWPORT ' + JSON.stringify(vp) + '\n');

  // Cửa sổ Hub được tạo với kích thước 1120x760 nhưng lúc chạy headless-ish có thể bị
  // thu nhỏ. Ép về đúng kích thước thiết kế (1120x760) để ảnh phản ánh bố cục thật,
  // rồi đợi layout ổn định rồi mới chụp.
  if (vp.w < 900 || vp.h < 600) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: 1120, height: 760, deviceScaleFactor: 1, mobile: false,
    });
    await sleep(1200);
    await evaluate(send, `(() => { window.dispatchEvent(new Event('resize')); return true; })()`);
    await sleep(800);
    const vp2 = await evaluate(send, `({ w: window.innerWidth, h: window.innerHeight })`);
    process.stdout.write('VIEWPORT(forced) ' + JSON.stringify(vp2) + '\n');
  }

  // 3) Chụp toàn bộ cửa sổ
  await shoot('real-window-full.png');

  // 4) Chụp cột sidebar (logo) ở mức phóng lớn
  const rail = await evaluate(send, `(() => {
    const r = document.querySelector('.rail').getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  })()`);
  await shoot('real-sidebar-logo.png', {
    x: rail.x, y: rail.y, width: rail.w, height: Math.min(rail.h, 300), scale: 2,
  });

  // 5) Chụp thẻ phím tắt đầy đủ — retry vì Page.captureScreenshot đôi khi timeout
  //    khi clip quá lớn trên cửa sổ bị ẩn.
  const card = await evaluate(send, `(() => {
    const c = document.querySelector('[data-testid="miti-hotkey-card"]');
    if (!c) return null;
    const r = c.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  })()`);
  if (card) {
    let done = false;
    for (let attempt = 0; attempt < 3 && !done; attempt++) {
      try {
        await shoot('real-hotkey-card.png', {
          x: Math.max(0, card.x - 6), y: Math.max(0, card.y - 6),
          width: Math.min(card.w + 12, vp.w), height: Math.min(card.h + 12, vp.h), scale: 1.5,
        });
        done = true;
      } catch (e) {
        process.stdout.write('retry shot-window card: ' + e.message + '\n');
        await sleep(1500);
      }
    }
    if (!done) {
      // fallback: chụp toàn viewport (nhanh, ổn định hơn clip lớn)
      await shoot('real-hotkey-card.png');
    }
  }

  close();
  process.exit(0);
})().catch((e) => { process.stderr.write('ERR ' + e.message + '\n'); process.exit(1); });
