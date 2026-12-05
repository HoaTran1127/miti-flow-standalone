'use strict';
// [PROBE] Tra loi cau hoi: rule nao THUC SU ap len .rail-brand trong app that?
// Usage: node tools/probe-css.js <cdpPort>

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
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('ws error')); });
      resolve({ send, close: () => { try { ws.close(); } catch {} } });
    });
  });
}

async function evaluate(send, expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r && r.exceptionDetails) {
    throw new Error('eval error: ' + JSON.stringify((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
  }
  return r.result && r.result.value;
}

(async () => {
  const list = await getJSON(`http://127.0.0.1:${PORT}/json/list`);
  const hub = list.filter((t) => t.type === 'page').find((p) => /hub\/index\.html/i.test(p.url));
  if (!hub) { process.stderr.write('NO HUB TARGET\n'); process.exit(2); }
  const { send, close } = await connect(hub.webSocketDebuggerUrl);
  await send('Runtime.enable');

  const out = await evaluate(send, `(() => {
    const el = document.querySelector('.rail-brand');
    const res = { sheets: [], matching: [], inline: null, computed: null, parentDisplay: null, html: '' };

    for (const sh of Array.from(document.styleSheets)) {
      const info = { href: sh.href, rules: 0, err: null, hasRailBrand: false };
      let rules = null;
      try { rules = sh.cssRules; } catch (e) { info.err = String(e.message || e); }
      if (rules) {
        info.rules = rules.length;
        for (const r of Array.from(rules)) {
          const sel = r.selectorText || '';
          if (sel.includes('rail-brand') || sel.includes('brand-mark') || sel.includes('brand-wordmark')) {
            info.hasRailBrand = true;
            res.matching.push({ from: sh.href, selector: sel, css: r.cssText.slice(0, 300) });
          }
        }
      }
      res.sheets.push(info);
    }

    if (el) {
      const cs = getComputedStyle(el);
      res.computed = {
        display: cs.display, flexDirection: cs.flexDirection, gap: cs.gap,
        alignItems: cs.alignItems, flexWrap: cs.flexWrap, width: cs.width,
      };
      res.inline = el.getAttribute('style');
      res.classes = el.className;
      res.parentDisplay = el.parentElement ? getComputedStyle(el.parentElement).display : null;
      res.html = el.outerHTML.slice(0, 400);
      res.childTags = Array.from(el.children).map((c) => ({
        tag: c.tagName, cls: c.className,
        display: getComputedStyle(c).display,
        pos: getComputedStyle(c).position,
        float: getComputedStyle(c).float,
        flex: getComputedStyle(c).flex,
        rect: (() => { const r = c.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })(),
      }));
    }
    return res;
  })()`);

  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  close();
})().catch((e) => { process.stderr.write('FAIL ' + e.message + '\n'); process.exit(1); });
