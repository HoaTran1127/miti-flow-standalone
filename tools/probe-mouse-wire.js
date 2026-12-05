#!/usr/bin/env node
'use strict';
/**
 * probe-mouse-wire.js — Chứng minh phím chuột đi HẾT dây: UI -> IPC -> config -> worker.
 *
 * Với mỗi tổ hợp chuột (0x04/0x05/0x06 + tổ hợp có modifier):
 *   1. Gọi `settings:setShortcuts` qua `window.mitiApi.invoke` (đúng đường UI dùng).
 *   2. Đọc lại `voice:state.shortcuts`  -> IPC đã nhận đúng chưa.
 *   3. Đọc `mic-settings.json` trên đĩa   -> đã ghi bền vững chưa.
 *   4. Đọc `voice:state.micWatch`         -> worker `pin_worker.ps1` đã poll đúng VK chưa.
 *
 * Chỉ đọc/ghi cấu hình phím tắt; tự khôi phục giá trị ban đầu khi xong.
 * Không sửa gì trong thư mục `src\` bản cũ hay dữ liệu cũ.
 */

const path = require('path');
const fs = require('fs');
const http = require('http');

const CDP_PORT = Number(process.env.CDP_PORT || 9333);

function httpJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let buf = '';
      res.on('data', (d) => (buf += d));
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => { req.destroy(new Error('timeout ' + url)); });
  });
}

async function findHubTarget() {
  const deadline = Date.now() + 60000;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const list = await httpJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const t = (list || []).find((x) => /hub[\\/]index\.html/i.test(x.url || ''));
      if (t && t.webSocketDebuggerUrl) return t;
    } catch (e) { lastErr = e; }
    await new Promise((r) => setTimeout(r, 700));
  }
  throw new Error('Không thấy target Hub qua CDP: ' + (lastErr && lastErr.message));
}

function connect(wsUrl) {
  // Dùng WebSocket có sẵn trong Node 22+, fallback ws nếu có.
  let WS = global.WebSocket;
  if (!WS) { try { WS = require('ws'); } catch {} }
  if (!WS) throw new Error('Không có WebSocket (cần Node >= 22 hoặc gói ws)');
  return new Promise((resolve, reject) => {
    const ws = new WS(wsUrl);
    const pending = new Map();
    let seq = 0;
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString()); } catch { return; }
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    });
    ws.addEventListener('error', reject);
    ws.addEventListener('open', () => {
      resolve({
        send(method, params) {
          const id = ++seq;
          return new Promise((res, rej) => {
            pending.set(id, { resolve: res, reject: rej });
            ws.send(JSON.stringify({ id, method, params: params || {} }));
          });
        },
        close() { try { ws.close(); } catch {} },
      });
    });
  });
}

async function main() {
  const target = await findHubTarget();
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');

  const evaluate = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r && r.exceptionDetails) {
      throw new Error('Eval lỗi: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails));
    }
    return r && r.result ? r.result.value : undefined;
  };

  const userData = await evaluate(`(async () => {
    const s = await window.mitiApi.invoke('app:info', {}).catch(() => null);
    return s && (s.userData || s.userDataPath) || null;
  })()`);

  const settingsFile = userData
    ? path.join(userData, 'mic-settings.json')
    : path.join(process.env.APPDATA || '', 'MiTi Flow', 'mic-settings.json');

  const readDisk = () => {
    try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { return null; }
  };

  const before = readDisk();
  const beforeShortcuts = await evaluate(`window.mitiApi.invoke('voice:state', {})`);
  console.log('settingsFile :', settingsFile);
  console.log('disk trước   :', JSON.stringify(before && {
    mode: before.mode, holdChord: before.holdChord, holdKey: before.holdKey,
    toggleChord: before.toggleChord, toggleKey: before.toggleKey,
  }));
  console.log('ipc  trước   :', JSON.stringify(beforeShortcuts && beforeShortcuts.shortcuts));
  console.log('micWatch trước:', JSON.stringify(beforeShortcuts && beforeShortcuts.micWatch));
  console.log('');

  // `payload` = ĐÚNG thứ UI gửi (`voice.js:250` chỉ gửi `{ holdChord, mode }`).
  // `staleKey` = mô phỏng gói patch có kèm nhãn cũ để chứng minh chord thắng nhãn.
  const cases = [
    { name: 'Mouse4 (0x05 / VK_XBUTTON1)', mode: 'hold', holdChord: '5', wantKey: 'Mouse4', wantMouse: '5' },
    { name: 'MouseMiddle (0x04 / VK_MBUTTON)', mode: 'hold', holdChord: '4', wantKey: 'MouseMiddle', wantMouse: '4' },
    { name: 'Mouse5 (0x06 / VK_XBUTTON2)', mode: 'hold', holdChord: '6', wantKey: 'Mouse5', wantMouse: '6' },
    { name: 'Ctrl + Mouse4 (17+5)', mode: 'hold', holdChord: '17+5', wantKey: 'Ctrl+Mouse4', wantMouse: '5' },
    { name: 'Alt + MouseMiddle (18+4)', mode: 'hold', holdChord: '18+4', wantKey: 'Alt+MouseMiddle', wantMouse: '4' },
    { name: 'CapsLock (20) — phím đơn không có trong bảng cũ', mode: 'hold', holdChord: '20', wantKey: 'CapsLock', wantMouse: '' },
    {
      name: 'Gói patch có nhãn CŨ + chord chuột MỚI (chord phải thắng)',
      mode: 'hold', holdChord: '5', staleKey: 'CapsLock', wantKey: 'Mouse4', wantMouse: '5',
    },
  ];

  const results = [];
  for (const c of cases) {
    const payload = { mode: c.mode, holdChord: c.holdChord };
    if (c.staleKey) payload.holdKey = c.staleKey;
    const setRes = await evaluate(`window.mitiApi.invoke('settings:setShortcuts', ${JSON.stringify(payload)})`);
    // Cho worker kịp nhận `micwatch` (hot-reload, không cần restart).
    await new Promise((r) => setTimeout(r, 900));
    const state = await evaluate(`window.mitiApi.invoke('voice:state', {})`);
    const disk = readDisk() || {};
    const ipc = (state && state.shortcuts) || {};
    const mw = (state && state.micWatch) || null;
    const row = {
      case: c.name,
      wantChord: c.holdChord,
      wantKey: c.wantKey,
      wantMouse: c.wantMouse,
      ipcHoldChord: ipc.holdChord,
      ipcHoldKey: ipc.holdKey,
      diskHoldChord: disk.holdChord,
      diskHoldKey: disk.holdKey,
      micWatch: mw,
      workerMouse: mw ? mw.mouse : undefined,
      workerOk: mw ? mw.ok : undefined,
      setOk: !!(setRes && !setRes.error),
      setErr: setRes && setRes.error,
    };
    row.pass = row.setOk
      && row.ipcHoldChord === c.holdChord
      && row.diskHoldChord === c.holdChord
      && row.diskHoldKey === c.wantKey
      && !!mw && String(row.workerMouse || '') === c.wantMouse;
    results.push(row);
    console.log(`--- ${c.name}`);
    console.log('    setShortcuts     :', row.setOk ? 'ok' : 'ERROR ' + row.setErr);
    console.log('    IPC  holdChord   :', JSON.stringify(row.ipcHoldChord), ' holdKey:', JSON.stringify(row.ipcHoldKey));
    console.log('    DISK holdChord   :', JSON.stringify(row.diskHoldChord), ' holdKey:', JSON.stringify(row.diskHoldKey));
    console.log('    worker poll VK   :', JSON.stringify(row.workerMouse), '(micWatch ok=' + row.workerOk + ')', row.pass ? '=> PASS' : '=> FAIL');
    console.log('');
  }

  // Khôi phục cấu hình ban đầu.
  if (beforeShortcuts && beforeShortcuts.shortcuts) {
    const s = beforeShortcuts.shortcuts;
    await evaluate(`window.mitiApi.invoke('settings:setShortcuts', ${JSON.stringify({
      mode: s.mode, holdChord: s.holdChord, holdKey: s.holdKey,
      toggleChord: s.toggleChord, toggleKey: s.toggleKey,
    })})`);
  }
  const after = await evaluate(`window.mitiApi.invoke('voice:state', {})`);
  console.log('=== KHÔI PHỤC ===');
  console.log('ipc sau      :', JSON.stringify(after && after.shortcuts));
  console.log('');

  const pass = results.filter((r) => r.pass).length;
  console.log(`=== KẾT QUẢ: ${pass}/${results.length} PASS ===`);
  for (const r of results) if (!r.pass) console.log('  FAIL:', r.case, JSON.stringify(r));
  cdp.close();
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.error('LỖI:', e.message); process.exit(2); });
