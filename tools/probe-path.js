'use strict';
// [FIX-GROQ] Doc duong dan that tu main process qua CDP cua trang hub (chi doc).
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

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () => {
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
      resolve({ send, close: () => { try { ws.close(); } catch {} } });
    });
    ws.addEventListener('error', () => reject(new Error('ws connect failed')));
  });
}

(async () => {
  const list = await getJSON('http://127.0.0.1:' + PORT + '/json/list');
  const hub = (list || []).find((t) => /hub[\\/]index\.html/i.test(String(t.url || '')));
  const cdp = await connect(hub.webSocketDebuggerUrl);
  const js = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) return { __err: String(JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails)).slice(0, 300) };
    return r.result && r.result.value;
  };
  const out = {};
  // main process: khong truy cap truc tiep duoc tu renderer; doc qua handler chan doan neu co.
  out.backend = await js('window.mitiApi.invoke("miti:muse", { op: "correction-groq-status" })');
  // Thu doc file qua fetch file:// (bi chan boi CSP) -> dung dieu nay chi de xac nhan khong doc duoc.
  out.userAgent = await js('navigator.userAgent');
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  cdp.close();
})().catch((e) => { console.error('FAIL', e && e.stack || e); process.exit(1); });
