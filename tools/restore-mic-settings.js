'use strict';
// [RESTORE] Đặt lại đúng trạng thái cài đặt micro gốc của người dùng.
// Dùng ĐƯỜNG SỐ (holdChord="20") vì `parseComboToVk("CapsLock")` trả '' -> invalid-shortcut.
// Usage: node tools/restore-mic-settings.js <cdpPort>

const http = require('http');

const PORT = Number(process.argv[2] || 9333);

const TARGET = {
  mode: 'hold',
  holdChord: '20',          // CapsLock
  toggleChord: '',          // rảnh tay: chưa gán chord (giữ toggleKey="Ctrl+Alt+Space")
  holdKey: 'CapsLock',
  toggleKey: 'Ctrl+Alt+Space',
  deviceId: 'default',
};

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

  const res = await evaluate(send, `(async () => {
    const before = await window.MitiHub.invoke('settings:getShortcuts');
    // chỉ gán holdChord (đường số) — KHÔNG gán holdKey vì parseComboToVk('CapsLock') = ''
    const r1 = await window.MitiHub.invoke('settings:setShortcuts', { holdChord: ${JSON.stringify(TARGET.holdChord)}, mode: 'hold' });
    const r2 = await window.MitiHub.invoke('settings:setShortcuts', { toggleKey: ${JSON.stringify(TARGET.toggleKey)} });
    const r3 = await window.MitiHub.invoke('settings:setShortcuts', { toggleChord: ${JSON.stringify(TARGET.toggleChord)}, deviceId: ${JSON.stringify(TARGET.deviceId)} });
    const after = await window.MitiHub.invoke('settings:getShortcuts');
    return { before, r1, r2, r3, after };
  })()`);

  process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  close();
})().catch((e) => { process.stderr.write('FAIL ' + e.message + '\n'); process.exit(1); });
