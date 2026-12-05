'use strict';
// [ACCEPT] Kiem tra tren TIEN TRINH APP THAT (npm start) qua CDP remote-debugging.
// KHONG dung stub preload: ket noi vao cua so Hub cua Electron that, doc DOM that,
// chup anh that.
//
// Usage:
//   node tools/inspect-real.js <cdpPort> <outDir>
// Env:
//   EVAL_EXPR  (optional) bieu thuc JS bo sung, in ra JSON ra stdout.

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
    req.setTimeout(6000, () => { req.destroy(new Error('http timeout')); });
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
        const to = setTimeout(() => {
          if (pending.has(mid)) { pending.delete(mid); rej(new Error(method + ' timeout')); }
        }, 30000);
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

// Doc mot bieu thuc trong trang va tra ve gia tri.
async function evaluate(send, expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r && r.exceptionDetails) {
    throw new Error('eval error: ' + JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
  }
  return r.result && r.result.value;
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const list = await getJSON(`http://127.0.0.1:${PORT}/json/list`);
  const pages = list.filter((t) => t.type === 'page');
  const hub = pages.find((p) => /hub\/index\.html/i.test(p.url));
  if (!hub) {
    process.stderr.write('NO HUB TARGET (targets: ' + pages.map((p) => p.title).join(' / ') + ')\n');
    process.exit(2);
  }
  process.stdout.write('HUB TARGET: ' + hub.url + '\n');
  const { send, close } = await connect(hub.webSocketDebuggerUrl);
  await send('Runtime.enable');
  await send('Page.enable');
  await sleep(600);

  const out = {};

  // --- A. Thong tin tien trinh that ---
  out.runtime = await evaluate(send, `(() => ({
    hasMitiHub: !!window.MitiHub,
    hasMitiRecorder: !!window.MitiRecorder,
    hasMitiApi: !!window.mitiApi,
    preloadStub: !!(window.mitiApi && window.mitiApi.__stub),
    href: location.href,
  }))()`);

  // --- B. Logo: hinh hoc that ---
  out.logo = await evaluate(send, `(() => {
    const rb = document.querySelector('.rail-brand');
    const m  = document.querySelector('.brand-mark');
    const w  = document.querySelector('.brand-wordmark');
    if (!rb || !m || !w) return { err: 'missing brand nodes' };
    const cs = getComputedStyle(rb), cm = getComputedStyle(m), cw = getComputedStyle(w);
    const box = (e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
    const rail = document.querySelector('.rail');
    return {
      flexDirection: cs.flexDirection, gap: cs.gap,
      brand: box(rb), mark: box(m), wordmark: box(w),
      markFit: cm.objectFit, wordFit: cw.objectFit,
      wordAspectRatio: cw.aspectRatio,
      markNatural: m.naturalWidth + 'x' + m.naturalHeight,
      wordNatural: w.naturalWidth + 'x' + w.naturalHeight,
      markSrc: m.getAttribute('src'), wordSrc: w.getAttribute('src'),
      markRatioOk: Math.abs((m.naturalWidth / m.naturalHeight) - 1) < 0.001,
      wordRatioOk: Math.abs((w.naturalWidth / w.naturalHeight) - (93 / 36)) < 0.02,
      sameRow: Math.abs(box(m).y - box(w).y) < 12,
      railWidth: rail ? Math.round(rail.getBoundingClientRect().width) : 0,
    };
  })()`);

  // --- C. Thẻ "Phím tắt đọc giọng nói": KHÔNG có <select> danh sách phím cứng ---
  // LƯU Ý: tab "Giọng nói & Micro" render LAZY — phải bấm tab + chờ card dựng xong
  // rồi mới đọc DOM, nếu không sẽ ra "no hotkey card" (đúng lỗi của lần chạy trước).
  await evaluate(send, `(() => { const b = document.querySelector('.nav-btn[data-tab="voice"]'); if (b) { b.click(); return true; } return false; })()`);
  let hotkeyCardReady = false;
  for (let i = 0; i < 30; i++) {
    await sleep(300);
    const ok = await evaluate(send, `!!document.querySelector('[data-testid="miti-hotkey-card"] [data-testid="miti-hotkey-hold"]')`);
    if (ok) { hotkeyCardReady = true; break; }
  }
  out.hotkeyCardReady = hotkeyCardReady;
  await sleep(400);

  out.hotkey = await evaluate(send, `(() => {
    const c = document.querySelector('[data-testid="miti-hotkey-card"]');
    if (!c) return { err: 'no hotkey card' };
    const selectsInside = Array.from(c.querySelectorAll('select')).map((s) => s.getAttribute('data-testid') || '(no-testid)');
    const optTexts = Array.from(c.querySelectorAll('select option')).map((o) => o.textContent.trim());
    const allPageSelects = Array.from(document.querySelectorAll('select')).map((s) => s.getAttribute('data-testid') || '(no-testid)');
    const hold = c.querySelector('[data-testid="miti-hotkey-hold"]');
    const tog  = c.querySelector('[data-testid="miti-hotkey-toggle"]');
    return {
      selectsInsideCard: selectsInside,
      selectOptionTexts: optTexts,
      allSelectsOnPage: allPageSelects,
      holdTag: hold && hold.tagName,
      holdText: hold && hold.textContent.trim(),
      toggleTag: tog && tog.tagName,
      toggleText: tog && tog.textContent.trim(),
      holdIsButton: !!(hold && hold.tagName === 'BUTTON'),
      toggleIsButton: !!(tog && tog.tagName === 'BUTTON'),
      hasLegacyFixedListText: /Alt phải \\(Right Alt\\)|Right Alt \\(Alt phải\\)/.test(document.body.innerText),
      mentionsRightAltAnywhere: /Right Alt|Alt phải/.test(document.body.innerText),
    };
  })()`);

  // --- D. Recorder: cho phep phim don / to hop bat ky ---
  out.recorder = await evaluate(send, `(() => {
    const R = window.MitiRecorder;
    if (!R) return { err: 'no MitiRecorder' };
    const t = (codes) => { const r = R.check(codes, { existing: [], current: '', allowStandalone: true }); return r.ok ? 'OK ' + r.chord : 'FAIL ' + r.code; };
    return {
      capsLock_single: t([20]),
      rightAlt_single: t([165]),
      f9_single: t([120]),
      printScreen_single: t([44]),
      middleMouse_single: t([4098]),
      ctrl_win: t([162, 91]),
      ctrl_alt_f9: t([162, 164, 120]),
      capslock_ctrl: t([20, 162]),
      label_capslock: R.toLabel('20'),
      label_rightalt: R.toLabel('165'),
      label_ctrl_win: R.toLabel('162+91'),
    };
  })()`);

  // --- E. Cai dat that dang luu ---
  out.settings = await evaluate(send, `(async () => {
    try {
      const cfg = await window.MitiHub.invoke('settings:getShortcuts');
      return cfg;
    } catch (e) { return { err: String(e && e.message || e) }; }
  })()`);

  // --- E2. BAI KIEM TRA CUOI-CUNG (end-to-end, qua IPC that):
  //   ghi mot tổ hợp phím TUỲ Ý (không nằm trong bất kỳ danh sách cứng nào) vào đúng ô
  //   "Giữ phím để nói", rồi đọc lại cấu hình thật để chứng minh chuỗi VK đi nguyên vẹn
  //   từ Recorder -> settings:setShortcuts -> mic-coordinator. Khôi phục lại giá trị cũ.
  out.e2eArbitraryChord = await evaluate(send, `(async () => {
    const before = await window.MitiHub.invoke('settings:getShortcuts');
    const arbitrary = '120+162+164';   // F9 + Ctrl + Alt — KHÔNG có trong danh sách cứng nào
    const label = window.MitiRecorder.toLabel(arbitrary);
    const r = await window.MitiHub.invoke('settings:setShortcuts', { holdChord: arbitrary, mode: 'hold' });
    const after = await window.MitiHub.invoke('settings:getShortcuts');
    // đọc lại text hiển thị trên ô ghi phím sau khi vẽ lại
    await new Promise((res) => setTimeout(res, 1200));
    const hold = document.querySelector('[data-testid="miti-hotkey-hold"]');
    const shown = hold ? hold.textContent.trim() : null;
    // khôi phục ĐÚNG trạng thái trước test — CHỈ qua đường số.
    // Không gán holdKey: parseComboToVk('CapsLock') trả '' -> saveSettings trả
    // 'invalid-shortcut' -> cả patch bị hủy và test để lại tổ hợp tạm trong cài đặt thật.
    const restore = await window.MitiHub.invoke('settings:setShortcuts', {
      holdChord: String(before.holdChord || ''),
      toggleChord: String(before.toggleChord || ''),
      mode: before.mode || 'hold',
    });
    await new Promise((res) => setTimeout(res, 900));
    const restored = await window.MitiHub.invoke('settings:getShortcuts');
    return {
      arbitrarySent: arbitrary,
      labelForArbitrary: label,
      setShortcutsResult: r && r.error ? r.error : 'ok',
      holdChordAfter: after.holdChord,
      holdChordRoundTripOk: after.holdChord === arbitrary,
      holdTextShownInUi: shown,
      uiShowsNotHardcoded: !/Alt phải|Right Alt/.test(String(shown || '')),
      restoreError: restore && restore.error ? restore.error : 'ok',
      restoredHoldChord: restored.holdChord,
      restoredHoldKey: restored.holdKey,
      restoredToggleKey: restored.toggleKey,
      restoredMatchesBefore: restored.holdChord === String(before.holdChord || '')
        && restored.toggleChord === String(before.toggleChord || ''),
    };
  })()`);

  // --- F. Chup anh ---
  async function shoot(file, clip) {
    try {
      const s = await send('Page.captureScreenshot', clip ? { format: 'png', clip } : { format: 'png' });
      fs.writeFileSync(path.join(outDir, file), Buffer.from(s.data, 'base64'));
      process.stdout.write('WROTE ' + file + '\n');
      return true;
    } catch (e) {
      process.stdout.write('SHOT FAIL ' + file + ': ' + e.message + '\n');
      return false;
    }
  }

  // Logo: vùng brand ở sidebar
  const lb = out.logo && out.logo.brand;
  if (lb) {
    await shoot('accept-logo.png', {
      x: Math.max(0, lb.x - 6), y: Math.max(0, lb.y - 6),
      width: Math.min(lb.w + 12, 400), height: Math.min(lb.h + 12, 200), scale: 3,
    });
  }

  // (tab "Giọng nói & Micro" đã được bấm ở phần C rồi — không cần bấm lại)
  await sleep(400);

  const hk = await evaluate(send, `(() => {
    const c = document.querySelector('[data-testid="miti-hotkey-card"]');
    if (!c) return null;
    c.scrollIntoView({ behavior: 'instant', block: 'center' });
    const r = c.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  })()`);
  if (hk) {
    await sleep(700);
    await shoot('accept-hotkey-card.png', {
      x: Math.max(0, hk.x - 4), y: Math.max(0, hk.y - 4),
      width: Math.min(hk.w + 8, 1400), height: Math.min(hk.h + 8, 1400), scale: 1.5,
    });
  }

  // Chụp riêng hai ô ghi phím (PTT + rảnh tay) ở mức phóng lớn
  const recBoxes = await evaluate(send, `(() => {
    const h = document.querySelector('[data-testid="miti-hotkey-hold"]');
    const t = document.querySelector('[data-testid="miti-hotkey-toggle"]');
    const b = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
    return { hold: b(h), toggle: b(t) };
  })()`);
  if (recBoxes && recBoxes.hold && recBoxes.toggle) {
    const x0 = Math.min(recBoxes.hold.x, recBoxes.toggle.x);
    const y0 = Math.min(recBoxes.hold.y, recBoxes.toggle.y);
    const x1 = Math.max(recBoxes.hold.x + recBoxes.hold.w, recBoxes.toggle.x + recBoxes.toggle.w);
    const y1 = Math.max(recBoxes.hold.y + recBoxes.hold.h, recBoxes.toggle.y + recBoxes.toggle.h);
    await shoot('accept-recorders.png', { x: Math.max(0, x0 - 8), y: Math.max(0, y0 - 8), width: Math.min(x1 - x0 + 16, 1400), height: Math.min(y1 - y0 + 16, 400), scale: 3 });
  }

  // Chụp toàn bộ tab Giọng nói
  await evaluate(send, `(() => { window.scrollTo(0, 0); const c = document.querySelector('.page-stack') || document.body; c.scrollTop = 0; return true; })()`);
  await sleep(500);
  await shoot('accept-voice-tab.png');

  close();
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  process.exit(0);
})().catch((e) => { process.stderr.write('ERR ' + e.message + '\n'); process.exit(1); });
