'use strict';
// [DOIT1] Kiem tra bo ghi phim THAT (src/renderer/hub/recorder.js) tren Hub dang nap.
// Khong chi "khong loi console": bam vao o ghi bang su kien ban phim THAT
// (webContents.sendInputEvent: keyDown/char/keyUp theo `code`), roi doc lai chuoi to hop va
// cac lenh IPC ma trang da gui.
// Chay: npm run check:recorder   (hoac node tools/dev-start.js tools/check-recorder.js)
//
// Vi sao phai "cho": `go()` la async (await window.MitiPages[key](root)) va cac the con ve theo
// chuoi await rieng. Doi co dinh bang sleep() la doan mo -> phai poll DOM den khi on dinh.

const path = require('path');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
const failures = [];
const check = (ok, label, detail) => { if (!ok) failures.push(label + (detail ? ': ' + detail : '')); return ok; };
const js = (w, expr) => w.webContents.executeJavaScript(expr, true);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// `keyCode` phai la TEN PHIM KIEU ELECTRON, va Electron chi nhan ten TRAN ("Control", "Shift",
// "Alt", "Meta", "A", "Space") — khong nhan 'ControlLeft'/'ShiftLeft'. Ten tran van sinh ra
// `KeyboardEvent.code` dung la "ControlLeft"/"ShiftLeft"... nen bo ghi phan biet duoc trai/phai.
const KEYS = {
  ctrlL: 'Control',
  shiftL: 'Shift',
  altL: 'Alt',
  winL: 'Meta',
  space: 'Space',
  a: 'A',
  esc: 'Escape',
};

function key(w, name, type) {
  w.webContents.sendInputEvent({ type, keyCode: KEYS[name], modifiers: [] });
}

async function chord(w, names) {
  for (const n of names) { key(w, n, 'keyDown'); await sleep(20); }
  for (const n of [...names].reverse()) { key(w, n, 'keyUp'); await sleep(20); }
  await sleep(160);
}

// Cho dieu kien trong trang dung, toi da `ms`. Tra ve true neu kip.
async function waitFor(w, expr, ms = 3000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const ok = await js(w, `!!(${expr})`).catch(() => false);
    if (ok) return true;
    await sleep(60);
  }
  return false;
}

async function openTab(w, tab) {
  await js(w, `window.MitiHubRouter.go(${JSON.stringify(tab)})`);
  await waitFor(w, `document.querySelector('#page-root .card')`, 4000);
  // Cho het cac lan ve the con (phim tat, ASR...) dien vao DOM.
  await js(w, `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  await sleep(120);
}

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const errors = [];
  const w = new BrowserWindow({
    show: true,
    width: 1180,
    height: 860,
    webPreferences: {
      preload: path.join(__dirname, 'hub-stub-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      partition: 'miti-check-recorder',
    },
  });
  w.webContents.on('console-message', (_ev, level, message) => { if (level >= 2) errors.push(String(message).slice(0, 300)); });
  w.webContents.on('render-process-gone', (_ev, d) => errors.push('render-gone:' + ((d && d.reason) || '?')));
  // Su kien ban phim chi den khi cua so co focus that.
  w.focus();
  w.webContents.focus();

  const report = {};
  try {
    await w.loadFile(path.join(root, 'src', 'renderer', 'hub', 'index.html'));
    await waitFor(w, `window.MitiHub && window.MitiHubRouter && window.MitiRecorder`, 6000);

    // ---------- 0. Module co mat, bang ma dung dinh dang backend ----------
    report.module = await js(w, `JSON.stringify({
      hasRecorder: !!window.MitiRecorder,
      vk: window.MitiRecorder ? window.MitiRecorder.VK : null,
      label: window.MitiRecorder ? window.MitiRecorder.toLabel('162+91') : '',
    })`);
    const mod = JSON.parse(report.module);
    check(mod.hasRecorder, 'recorder module missing');
    check(mod.vk && mod.vk.ctrl === 162 && mod.vk.shift === 160 && mod.vk.win === 91 && mod.vk.alt === 164 && mod.vk.space === 32,
      'recorder VK table must match pin_worker/normalizeTypingShortcut', report.module);
    check(mod.label === 'Ctrl + Win', 'recorder label for 162+91 wrong', mod.label);

    // [FIX-MOUSE] Luat ghi to hop chuot: nut don (chuot giua / Mouse 4 / Mouse 5) PHAI duoc nhan
    // cho micro (allowStandalone), nhung to hop co them phim bo tro phai giu dung quy tac.
    report.mouseCheck = await js(w, `(function(){
      const R = window.MitiRecorder;
      if (!R) return 'no-recorder';
      const c = (codes, opts) => { const r = R.check(codes, opts || {}); return r.ok ? r.chord : r.code; };
      return JSON.stringify({
        vk: [R.VK.mouse4, R.VK.mouse5, R.VK.mouse_middle],
        standaloneMouse4: c([5], { allowStandalone: true }),
        standaloneMiddle: c([4], { allowStandalone: true }),
        ctrlMouse4: c([17, 5], { allowStandalone: true }),
        mouseWithKey: c([5, 65], { allowStandalone: true }),
        twoMouse: c([5, 6], { allowStandalone: true }),
        label: R.toLabel('5'),
        labelCtrl: R.toLabel('17+5'),
      });
    })()`);
    const mc = JSON.parse(String(report.mouseCheck).startsWith('{') ? report.mouseCheck : '{}');
    check(JSON.stringify(mc.vk) === '[5,6,4]', 'recorder: mouse VK table must be [5,6,4]', report.mouseCheck);
    check(mc.standaloneMouse4 === '5', 'recorder: single Mouse4 must be accepted for mic', report.mouseCheck);
    check(mc.standaloneMiddle === '4', 'recorder: single Middle must be accepted for mic', report.mouseCheck);
    check(mc.ctrlMouse4 === '5+17', 'recorder: Ctrl+Mouse4 must save as 5+17', report.mouseCheck);
    check(mc.mouseWithKey === 'mouse-with-key', 'recorder: mouse + character key must be rejected', report.mouseCheck);
    check(mc.twoMouse === 'too-many-keys', 'recorder: two mouse buttons must be rejected', report.mouseCheck);
    check(mc.label === 'Mouse 4 (Back)', 'recorder: label for VK5 wrong', report.mouseCheck);
    check(mc.labelCtrl === 'Ctrl + Mouse 4 (Back)', 'recorder: label for 17+5 wrong', report.mouseCheck);

    // Bam THAT nut chuot 4 tren o PTT: trinh duyet khong sinh keydown, chi mousedown/mouseup
    // voi `button: 3` (mousedown tren noi KHAC roi mouseup tren o — dung nhu nguoi dung bam nut
    // chuot o bat ky dau; mousedown tren chinh o se chi la click bat/tat ghi).
    await openTab(w, 'voice');
    await waitFor(w, `document.querySelector('[data-testid="miti-hotkey-hold"]')`, 4000);
    await js(w, `window.mitiStub.take()`);
    await js(w, `document.querySelector('[data-testid="miti-hotkey-hold"]').click()`);
    await sleep(80);
    await js(w, `(function(){
      const b = document.querySelector('[data-testid="miti-hotkey-hold"]');
      const target = document.querySelector('#page-root .card') || document.body;
      const down = { bubbles: true, cancelable: true, button: 3 };
      target.dispatchEvent(new MouseEvent('mousedown', down));
      b.dispatchEvent(new MouseEvent('mouseup', down));
      return true;
    })()`);
    await sleep(400);
    report.mousePtt = await js(w, `JSON.stringify(window.mitiStub.take())`);
    const mp = JSON.parse(report.mousePtt).filter((c) => c.channel === 'settings:setShortcuts').pop();
    check(!!mp && mp.payload && mp.payload.holdChord === '5',
      'voice: real Mouse4 click on PTT recorder must save holdChord "5"', report.mousePtt);
    report.mousePttLabel = await js(w, `document.querySelector('[data-testid="miti-hotkey-hold"]').textContent`);
    check(/Mouse 4/.test(report.mousePttLabel), 'voice: PTT box must show "Mouse 4 (Back)"', report.mousePttLabel);

    // ---------- 1. Tab Go chu: ghi to hop that cho phim sua doan ----------
    await openTab(w, 'typing');
    const hasKeysCard = await waitFor(w, `document.querySelector('[data-testid="miti-typing-keys-card"]')`, 4000);
    check(hasKeysCard, 'typing: keys card missing');
    const typingRecs = await waitFor(w, `document.querySelectorAll('[data-testid="miti-typing-keys-card"] .mt-rec').length >= 2`, 3000);
    report.typingHasRecorder = await js(w, `document.querySelectorAll('[data-testid="miti-typing-keys-card"] .mt-rec').length`);
    check(typingRecs, 'typing: expected recorder boxes (list + ime)', String(report.typingHasRecorder));
    report.noSelect = await js(w, `document.querySelectorAll('[data-testid="miti-typing-keys-card"] select').length`);
    check(report.noSelect === 0, 'typing: key card must not use static <select>', String(report.noSelect));

    // preset "Them phim Copilot" -> phai gui dung ma 134+160+91
    await js(w, `window.mitiStub.take()`);
    const clickedCopilot = await js(w, `(function(){
      const b = document.querySelector('[data-testid="miti-proofread-copilot"]');
      if (!b) return false;
      b.click();
      return true;
    })()`);
    check(clickedCopilot, 'typing: Copilot preset button missing');
    await sleep(500);
    report.copilotCall = await js(w, `JSON.stringify(window.mitiStub.take())`);
    const copilot = JSON.parse(report.copilotCall).find((c) => c.channel === 'typing:save');
    check(!!copilot, 'typing: preset Copilot did not call typing:save', report.copilotCall);
    check(copilot && JSON.stringify(copilot.payload.patch.shortcuts).includes('134+160+91'),
      'typing: preset Copilot must send 134+160+91', JSON.stringify(copilot && copilot.payload));
    // Nut preset bien mat sau khi backend gia nhan cai dat va the duoc ve lai.
    report.copilotBtnGone = await waitFor(w, `!document.querySelector('[data-testid="miti-proofread-copilot"]')`, 3000);
    check(report.copilotBtnGone, 'typing: Copilot preset must disappear once assigned');

    // ghi to hop that vao o "them to hop"
    await js(w, `window.mitiStub.take()`);
    await js(w, `document.querySelector('[data-testid="miti-proofread-add"]').click()`);
    await sleep(80);
    report.recording = await js(w, `!!document.querySelector('[data-testid="miti-proofread-add"]') && document.querySelector('[data-testid="miti-proofread-add"]').classList.contains('is-recording')`);
    check(report.recording, 'typing: clicking recorder must enter recording state');
    await chord(w, ['ctrlL', 'shiftL', 'a']);
    await sleep(400);
    report.recordedCall = await js(w, `JSON.stringify(window.mitiStub.take())`);
    const rec = JSON.parse(report.recordedCall).find((c) => c.channel === 'typing:save');
    check(!!rec, 'typing: recorded chord did not call typing:save', report.recordedCall);
    if (rec) {
      const sent = rec.payload.patch.shortcuts;
      check(Array.isArray(sent) && sent.includes('65+160+162'),
        'typing: Ctrl+Shift+A must be sent as 65+160+162 (sorted, Windows VK)', JSON.stringify(sent));
    }

    // Phim Bo go: ghi Ctrl+Alt. Khong dung Ctrl+Shift vi no DA la gia tri hien tai — bo ghi se
    // dung han (khong gui lenh thua), dung y do, nhung khong chung minh duoc duong ghi.
    // Ctrl+Alt chi gom phim bo tro -> dung yeu cau `ime-modifiers-only` cua backend.
    report.imeBox = await js(w, `!!document.querySelector('[data-testid="miti-ime-shortcut"]')`);
    check(report.imeBox, 'typing: ime recorder missing');
    await js(w, `window.mitiStub.take()`);
    await js(w, `document.querySelector('[data-testid="miti-ime-shortcut"]').click()`);
    await sleep(80);
    await chord(w, ['ctrlL', 'altL']);
    // Poll ngay trong trang (calls la mang song), roi moi `take()` mot lan — `take()` xoa sach
    // nen khong duoc goi trong vong lap cho.
    await waitFor(w, `window.mitiStub.calls.some((c) => c.payload && c.payload.patch && c.payload.patch.imeShortcut)`, 3000);
    report.imeCall = await js(w, `JSON.stringify(window.mitiStub.take())`);
    const imeCall = JSON.parse(report.imeCall).find((c) => c.channel === 'typing:save');
    check(!!imeCall && imeCall.payload.patch.imeShortcut === '162+164',
      'typing: ime chord Ctrl+Alt must save as 162+164', report.imeCall);
    // Sau khi luu, o phim Bo go phai hien nhan moi (khong con "Ctrl + Shift" cu).
    report.imeLabel = await js(w, `document.querySelector('[data-testid="miti-ime-shortcut"]').textContent`);
    check(/Ctrl/.test(report.imeLabel) && /Alt/.test(report.imeLabel),
      'typing: ime recorder must show the newly recorded chord', report.imeLabel);

    // ---------- 2. Tab Giong noi: PTT + Ranh tay bang bo ghi that ----------
    await openTab(w, 'voice');
    const hasHotkeyCard = await waitFor(w, `document.querySelector('[data-testid="miti-hotkey-card"]')`, 4000);
    check(hasHotkeyCard, 'voice: hotkey card missing');
    const voiceRecs = await waitFor(w, `document.querySelectorAll('[data-testid="miti-hotkey-card"] .mt-rec').length === 2`, 3000);
    report.voiceSelect = await js(w, `document.querySelectorAll('[data-testid="miti-hotkey-card"] select').length`);
    check(report.voiceSelect === 0, 'voice: hotkey card must not use <select>', String(report.voiceSelect));
    report.voiceRecorders = await js(w, `document.querySelectorAll('[data-testid="miti-hotkey-card"] .mt-rec').length`);
    check(voiceRecs, 'voice: expected 2 recorders (PTT + ranh tay)', String(report.voiceRecorders));

    // ghi PTT that: Ctrl + Win
    await js(w, `window.mitiStub.take()`);
    await js(w, `document.querySelector('[data-testid="miti-hotkey-hold"]').click()`);
    await sleep(80);
    await chord(w, ['ctrlL', 'winL']);
    await sleep(400);
    report.pttCall = await js(w, `JSON.stringify(window.mitiStub.take())`);
    const ptt = JSON.parse(report.pttCall).filter((c) => c.channel === 'settings:setShortcuts').pop();
    check(!!ptt, 'voice: PTT recorder did not save', report.pttCall);
    check(ptt && ptt.payload.holdChord === '91+162', 'voice: PTT Ctrl+Win must save as 91+162 (numeric)', JSON.stringify(ptt && ptt.payload));

    // ghi Ranh tay that: Ctrl + Alt + Space -> 32+162+164
    await js(w, `window.mitiStub.take()`);
    await js(w, `document.querySelector('[data-testid="miti-hotkey-toggle"]').click()`);
    await sleep(80);
    await chord(w, ['ctrlL', 'altL', 'space']);
    await sleep(400);
    report.toggleCall = await js(w, `JSON.stringify(window.mitiStub.take())`);
    const tg = JSON.parse(report.toggleCall).filter((c) => c.channel === 'settings:setShortcuts').pop();
    check(!!tg, 'voice: toggle recorder did not save', report.toggleCall);
    check(tg && tg.payload.toggleChord === '32+162+164', 'voice: Ctrl+Alt+Space must save as 32+162+164', JSON.stringify(tg && tg.payload));

    // [DOIT3] PHIM LE cho micro: Đợt 2 đã duyệt cho phép phím đơn (CapsLock/RightAlt/F9/…)
    // vì bộ ghi của thẻ "Phím tắt đọc giọng nói" chạy với `allowStandalone: true`.
    // Vì vậy khẳng định cũ ("phải chặn phím lẻ, phải giải thích cần phím bổ trợ") đã NGƯỢC
    // với hành vi được duyệt — nay kiểm đúng chiều: phím lẻ PHẢI lưu được, và UI KHÔNG còn
    // câu "phím bổ trợ" nào.
    await js(w, `window.mitiStub.take()`);
    await js(w, `document.querySelector('[data-testid="miti-hotkey-hold"]').click()`);
    await sleep(80);
    await chord(w, ['a']);
    await sleep(400);
    report.loneKey = await js(w, `JSON.stringify(window.mitiStub.take())`);
    const lone = JSON.parse(report.loneKey).filter((c) => c.channel === 'settings:setShortcuts').pop();
    check(!!lone && lone.payload && lone.payload.holdChord === '65',
      'voice: lone key must be ACCEPTED and saved as 65', report.loneKey);
    report.loneKeyMsg = await js(w, `!document.querySelector('[data-testid="miti-hotkey-card"]').textContent.includes('phím bổ trợ')`);
    check(report.loneKeyMsg, 'voice: must NOT force a modifier for the mic hotkey');

    // Esc huy ghi, khong luu: bam Esc khi chua hinh thanh to hop nao.
    await js(w, `window.mitiStub.take()`);
    await js(w, `document.querySelector('[data-testid="miti-hotkey-hold"]').click()`);
    await sleep(80);
    await chord(w, ['esc']);
    await sleep(400);
    report.escCancel = await js(w, `JSON.stringify(window.mitiStub.take())`);
    check(JSON.parse(report.escCancel).filter((c) => c.channel === 'settings:setShortcuts').length === 0,
      'voice: Esc must cancel without saving', report.escCancel);

    // nut "Ve mac dinh"
    await js(w, `window.mitiStub.take()`);
    await js(w, `document.querySelector('[data-testid="miti-hotkey-reset"]').click()`);
    await sleep(500);
    report.resetCall = await js(w, `JSON.stringify(window.mitiStub.take())`);
    const rs = JSON.parse(report.resetCall).filter((c) => c.channel === 'settings:setShortcuts').pop();
    check(rs && rs.payload.holdChord === '162+91', 'voice: reset must restore 162+91', JSON.stringify(rs && rs.payload));

    // ---------- 3. Key-required chan that o UI (tab Go chu) ----------
    await openTab(w, 'typing');
    const hasAuto = await waitFor(w, `[...document.querySelectorAll('[data-testid="miti-space-card"] .opt-card')].some(b => /Tự sửa/.test(b.textContent))`, 4000);
    check(hasAuto, 'typing: Auto button missing in space card');
    report.keyRequired = await js(w, `(function(){
      const btns = [...document.querySelectorAll('[data-testid="miti-space-card"] .opt-card')];
      const auto = btns.find(b => /Tự sửa/.test(b.textContent));
      if (!auto) return 'no-auto-btn';
      const disabled = auto.disabled;
      window.mitiStub.take();
      auto.click();
      return JSON.stringify({ disabled, calls: window.mitiStub.take().length,
        text: document.querySelector('[data-testid="miti-space-card"]').textContent.includes('trước khi bật tự động') });
    })()`);
    const kr = JSON.parse(String(report.keyRequired).startsWith('{') ? report.keyRequired : '{"disabled":false,"calls":1,"text":false}');
    check(kr.disabled === true, 'typing: Auto must be disabled without Gemini key', report.keyRequired);
    check(kr.calls === 0, 'typing: Auto click must not be sent without key', report.keyRequired);
    check(kr.text === true, 'typing: must explain key-required in Vietnamese', report.keyRequired);
  } catch (e) {
    failures.push('unexpected: ' + String((e && e.stack) || e));
  }

  report.errors = errors;
  check(errors.length === 0, 'recorder: console errors', errors.join(' | '));

  const ok = failures.length === 0;
  process.stdout.write(JSON.stringify({ ok, failures, report }, null, 2) + '\n');
  try { w.destroy(); } catch {}
  app.exit(ok ? 0 : 1);
});
