'use strict';
// [DOIT3] Kiem tra o muc THANH PHAN cho Dot 3 (muc 3.5, 4.6, 5.5, 7.4).
//
// Vi sao khong do tren tien trinh `npm start` that: may nay dang co 0 cap sua da hoc va 0 dong
// Lich su, nen tab "Cap sua da hoc" rong va nut "Nghe lai" khong ton tai — khong the dung du
// lieu that de chung minh. Bai nay nap DUNG file HTML/JS that cua Hub
// (`src/renderer/hub/index.html`) trong mot cua so Electron that, chi thay lop IPC bang cau noi
// gia co ghi lai moi lan goi. No KHONG phai nghiem thu giao dien tren app that.
//
// Chay: npm run check:doit3
//
// Kiem tra:
//   [3.5] ngu canh `(sau "...", truoc "...")` dung nguyen van ban goc, ke ca khi thieu mot ve
//         (in dau "…"), va khong in ngoac khi ca hai ve deu rong; thu tu/nhan nut Duyet-Bo-Go;
//         thong diep loi tieng Viet cho `private` / `bad-request` / `not-found`.
//   [4.6] keo thanh trat: 0 lan goi `typing:save` o 250 ms, dung 1 lan sau 400 ms, va roi tab
//         giua luc dang cho thi chot dung 1 lan roi huy timer (khong con lan nao sau do).
//   [5.5] bon ma loi Radial deu ra cau tieng Viet, khong lo ma tho; tu lam moi 3000 ms co goi
//         `typing:state`, va roi tab thi interval duoc don (khong con lan goi nao).
//   [7.4] hop thoai "Nghe lai & ghi nguyen van": co vung nguyen van, co ghi chu bat buoc,
//         co <audio>, va bam Luu nhan thi goi `corpus:save` dung id + text.

const path = require('path');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
const failures = [];
const checks = [];

function check(ok, label, detail) {
  checks.push({ ok: !!ok, label });
  if (!ok) failures.push(label + (detail ? ': ' + detail : ''));
  return ok;
}

const js = (w, expr) => w.webContents.executeJavaScript(expr, true);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => JSON.stringify(s);

// Fixture: 4 kieu ngu canh khac nhau de chung minh ham `swapCtx` xu ly du ca 4 nhanh.
const SWAPS = {
  items: [],
  swaps: {
    suggest: [{ from: 'vệnh', to: 'việc', n: 3 }],
    active: [
      { from: 'vệnh', to: 'việc', before: 'lúc', after: 'thì' },
      { from: 'telex', to: 'Telex', before: '', after: 'hôm' },
      { from: 'vẽ', to: 'vẽ', before: 'vẽ', after: '' },
      { from: 'abc', to: 'abc', before: '', after: '' },
    ],
  },
  private: false,
  typingDict: true,
  telexRetro: true,
};

const WANT_ACTIVE = [
  'vệnh → việc (sau “lúc”, trước “thì”)',
  'telex → Telex (sau “…”, trước “hôm”)',
  'vẽ → vẽ (sau “vẽ”, trước “…”)',
  'abc → abc',
];
const WANT_SUGGEST = 'vệnh → việc (3 lần)';

// Cau tieng Viet goc cho tung ma loi (xem `SWAP_ERR` / `RADIAL_ERR` trong pages).
const SWAP_ERR_VI = {
  private: 'Đang ở Riêng tư: không đổi cặp sửa.',
  'bad-request': 'Yêu cầu không hợp lệ.',
  'not-found': 'Không còn thấy luật này, danh sách đã được tải lại.',
};
const RADIAL_ERR_VI = {
  'too-many-cards': 'Tối đa 8 app.',
  'invalid-name': 'Tên hiển thị cần 1–24 ký tự.',
  'invalid-match': 'Tên .exe chỉ gồm chữ, số, dấu . _ - ; hoặc nhập từ khóa tiêu đề.',
  'invalid-launch': 'Đường dẫn mở app phải là tệp .exe có thật hoặc địa chỉ https:// hợp lệ.',
};

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const errors = [];
  const w = new BrowserWindow({
    show: false,
    width: 1120,
    height: 760,
    webPreferences: {
      preload: path.join(__dirname, 'hub-stub-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      partition: 'miti-check-doit3',
    },
  });
  w.webContents.on('console-message', (_ev, level, message) => {
    if (level >= 2) errors.push(String(message).slice(0, 300));
  });
  w.webContents.on('did-fail-load', (_ev, code, desc, url, isMain) => {
    if (isMain) errors.push('fail-load:' + code + ' ' + desc);
  });

  const report = {};

  try {
    await w.loadFile(path.join(root, 'src', 'renderer', 'hub', 'index.html'));
    await sleep(1000);

    // ================= [7.4] Hop thoai "Nghe lai & ghi nguyen van" =================
    // Tab mac dinh la "Doc chinh ta & Nhat ky" voi 2 dong Lich su tu cau noi gia.
    report.v_histRows = await js(w, 'document.querySelectorAll("#page-root .list-item").length');
    report.v_clicked = await js(w, `(function(){
      const b = [...document.querySelectorAll('#page-root button')].find((x) => x.textContent.trim() === 'Nghe lại');
      if (!b) return 'no-btn';
      b.click();
      return 'ok';
    })()`);
    check(report.v_clicked === 'ok', '[7.4] phải có nút "Nghe lại" trên dòng Lịch sử', String(report.v_clicked));
    await sleep(450);

    report.v = JSON.parse(await js(w, `JSON.stringify({
      dialog: !!document.querySelector('[data-testid="miti-verbatim-dialog"]'),
      title: (document.querySelector('[data-testid="miti-verbatim-dialog"] .card-title') || {}).textContent || '',
      label: (function () {
        const t = document.querySelector('[data-testid="miti-verbatim-text"]');
        return t ? t.getAttribute('aria-label') : '';
      })(),
      initText: (function () {
        const t = document.querySelector('[data-testid="miti-verbatim-text"]');
        return t ? t.value : '';
      })(),
      audio: !!document.querySelector('[data-testid="miti-verbatim-audio"]'),
      note: (document.querySelector('[data-testid="miti-verbatim-dialog"]') || {}).textContent || '',
      saveDisabled: (document.querySelector('[data-testid="miti-verbatim-save"]') || {}).disabled,
      stats: document.querySelector('[data-testid="miti-verbatim-dialog"]')
        ? [...document.querySelectorAll('[data-testid="miti-verbatim-dialog"] .muted')].map((n) => n.textContent).join(' | ') : '',
    })`));

    check(report.v.dialog, '[7.4] hộp thoại "Nghe lại & ghi nguyên văn" phải mở được');
    check(report.v.title.includes('Nghe lại'), '[7.4] tiêu đề hộp thoại sai', report.v.title);
    check(report.v.label === 'Nguyên văn giọng đọc', '[7.4] vùng nhập phải có nhãn "Nguyên văn giọng đọc"', String(report.v.label));
    check(report.v.initText.includes('vệnh'), '[7.4] nội dung khởi tạo phải là bản ASR thô của dòng', String(report.v.initText));
    check(report.v.audio, '[7.4] phải có <audio> phát lại khi còn âm thanh');
    check(report.v.saveDisabled === false, '[7.4] có âm thanh thì nút "Lưu nhãn" phải bật', String(report.v.saveDisabled));
    check(
      report.v.note.includes('chỉ lưu trên máy làm nhãn huấn luyện Whisper, không thay chữ trong Lịch sử'),
      '[7.4] thiếu ghi chú "chỉ lưu trên máy làm nhãn huấn luyện Whisper, không thay chữ trong Lịch sử"',
      report.v.note.slice(0, 240)
    );

    // Go nguyen van roi luu nhan -> phai goi `corpus:save` dung id + text.
    await js(w, `window.mitiStub.reset()`);
    const VERBATIM = 'tối yêu AI lại ra việc, à ừ';
    await js(w, `(function(){
      const t = document.querySelector('[data-testid="miti-verbatim-text"]');
      t.value = ${q(VERBATIM)};
      t.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="miti-verbatim-save"]').click();
      return true;
    })()`);
    await sleep(450);

    // Giu lai ban ghi gon (bo mang bytes WAV 120 phan tu) de bao cao doc duoc.
    const rawCalls = await js(w, 'window.mitiStub.take()');
    report.vCalls = rawCalls.map((c) => ({
      channel: c.channel,
      payload: c.payload && typeof c.payload === 'object'
        ? Object.assign({}, c.payload, c.payload.audio ? { audio: '[' + c.payload.audio.length + ' bytes]' } : {})
        : c.payload,
    }));
    const saveCall = rawCalls.filter((c) => c.channel === 'corpus:save').pop();
    check(!!saveCall, '[7.4] bấm "Lưu nhãn" phải gọi corpus:save', JSON.stringify(report.vCalls.map((c) => c.channel)));
    if (saveCall) {
      check(saveCall.payload && saveCall.payload.id === 1, '[7.4] corpus:save phải gửi đúng id dòng', JSON.stringify(saveCall.payload && saveCall.payload.id));
      check(saveCall.payload && saveCall.payload.text === VERBATIM, '[7.4] corpus:save phải gửi đúng nguyên văn', JSON.stringify(saveCall.payload && saveCall.payload.text));
      check(saveCall.payload && saveCall.payload.audio && saveCall.payload.audio.length >= 44, '[7.4] corpus:save phải kèm bytes WAV', String(saveCall.payload && saveCall.payload.audio && saveCall.payload.audio.length));
      check(!!saveCall.payload.asrText, '[7.4] corpus:save phải kèm asrText gốc');
    }
    report.vResult = await js(w, `(document.querySelector('[data-testid="miti-verbatim-result"]') || {}).textContent || ''`);
    check(/Đã lưu nhãn nguyên văn/.test(report.vResult), '[7.4] phải báo đã lưu nhãn bằng tiếng Việt', report.vResult);
    check(/Kho có 1 câu/.test(report.vResult), '[7.4] phải hiện thống kê kho corpus', report.vResult);

    // Dong hop thoai truoc khi sang muc khac.
    await js(w, `(function(){
      const b = [...document.querySelectorAll('#modal-box button')].find((x) => x.textContent.trim() === 'Đóng');
      if (b) b.click();
      return true;
    })()`);
    await sleep(200);
    check(await js(w, 'document.getElementById("modal-backdrop").hidden'), '[7.4] nút Đóng phải đóng được hộp thoại');

    // ================= [3.5] Cap sua da hoc =================
    await js(w, `window.mitiStub.set('dict:state', ${JSON.stringify(SWAPS)})`);
    await js(w, 'window.MitiHubRouter.go("dictionary")');
    await sleep(600);
    await js(w, 'document.querySelector(\'[data-testid="miti-dict-tab-swaps"]\').click()');
    await sleep(350);

    report.s = JSON.parse(await js(w, `JSON.stringify({
      active: [...document.querySelectorAll('[data-testid="miti-asr-swap-active-label"]')].map((n) => n.textContent),
      suggest: [...document.querySelectorAll('[data-testid="miti-asr-swap-suggest"]')].map((n) => n.textContent.trim()),
      buttons: [...document.querySelectorAll('[data-testid="miti-asr-swap-active"] button, [data-testid="miti-asr-swap-suggest"] button')].map((n) => n.textContent.trim()),
    })`));

    check(
      JSON.stringify(report.s.active) === JSON.stringify(WANT_ACTIVE),
      '[3.5] ngữ cảnh cặp sửa sai so với bản gốc',
      JSON.stringify(report.s.active)
    );
    check(
      report.s.suggest.length === 1 && report.s.suggest[0].startsWith(WANT_SUGGEST),
      '[3.5] dòng "Chờ duyệt" phải đúng định dạng "(N lần)" của bản gốc',
      JSON.stringify(report.s.suggest)
    );
    check(
      report.s.buttons.join(',') === 'Duyệt,Bỏ,Gỡ,Gỡ,Gỡ,Gỡ',
      '[3.5] phải giữ đủ thao tác Duyệt / Bỏ / Gỡ',
      JSON.stringify(report.s.buttons)
    );

    // Thong diep loi tieng Viet cho tung ma.
    report.sErr = {};
    for (const code of ['private', 'bad-request', 'not-found']) {
      await js(w, `window.mitiStub.set('dict:swapAct', ${JSON.stringify({ ok: false, error: code })})`);
      await js(w, `(function(){
        const b = [...document.querySelectorAll('[data-testid="miti-asr-swap-active"] button')].find((x) => x.textContent.trim() === 'Gỡ');
        if (b) b.click();
        return true;
      })()`);
      await sleep(300);
      const toastText = await js(w, `(function(){
        const t = document.querySelectorAll('#toast-region .toast');
        return t.length ? t[t.length - 1].textContent : '';
      })()`);
      report.sErr[code] = toastText;
      check(toastText === SWAP_ERR_VI[code], '[3.5] lỗi "' + code + '" phải ra đúng câu tiếng Việt', String(toastText));
      check(!toastText.includes(code), '[3.5] lỗi "' + code + '" không được lộ mã thô', String(toastText));
    }

    // ================= [4.6] Debounce 400 ms cua thanh trat =================
    await js(w, 'window.MitiHubRouter.go("typing")');
    await sleep(700);
    await js(w, 'window.mitiStub.reset()');

    report.d = {};
    report.d.slider = await js(w, `(function(){
      const s = document.querySelector('[data-testid="miti-proofread-space-speed"]');
      if (!s) return 'no-slider';
      s.value = '320';
      s.dispatchEvent(new Event('input', { bubbles: true }));
      const out = s.parentElement.querySelector('span.mono');
      return out ? out.textContent : 'no-out';
    })()`);
    check(report.d.slider === '320 ms', '[4.6] kéo thanh trượt phải đổi số hiển thị ngay', String(report.d.slider));

    await sleep(250);
    report.d.at250 = (await js(w, 'window.mitiStub.take()')).filter((c) => c.channel === 'typing:save').length;
    check(report.d.at250 === 0, '[4.6] ở 250 ms CHƯA được gọi typing:save', String(report.d.at250));

    await sleep(350);
    const afterDebounce = (await js(w, 'window.mitiStub.take()')).filter((c) => c.channel === 'typing:save');
    report.d.at600 = afterDebounce.length;
    report.d.payload = afterDebounce.length ? afterDebounce[0].payload : null;
    check(report.d.at600 === 1, '[4.6] sau 400 ms phải gọi typing:save ĐÚNG 1 lần', String(report.d.at600));
    check(
      report.d.payload && report.d.payload.patch && report.d.payload.patch.doubleSpaceMs === 320,
      '[4.6] typing:save phải gửi doubleSpaceMs = 320',
      JSON.stringify(report.d.payload)
    );

    // Roi tab khi dang cho debounce: phai chot 1 lan roi huy timer.
    await js(w, `(function(){
      const s = document.querySelector('[data-testid="miti-proofread-space-speed"]');
      s.value = '340';
      s.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(80);
    await js(w, 'window.MitiHubRouter.go("dictionary")');
    await sleep(700);
    const flush = (await js(w, 'window.mitiStub.take()')).filter((c) => c.channel === 'typing:save');
    report.d.flush = flush.length;
    report.d.flushPayload = flush.length ? flush[0].payload : null;
    check(report.d.flush === 1, '[4.6] rời tab phải chốt đúng 1 lần giá trị đang chờ', String(report.d.flush));
    check(
      report.d.flushPayload && report.d.flushPayload.patch && report.d.flushPayload.patch.doubleSpaceMs === 340,
      '[4.6] lần chốt khi rời tab phải gửi 340',
      JSON.stringify(report.d.flushPayload)
    );

    await sleep(700);
    report.d.afterLeave = (await js(w, 'window.mitiStub.take()')).filter((c) => c.channel === 'typing:save').length;
    check(report.d.afterLeave === 0, '[4.6] sau khi rời tab không được còn timer nào bắn tiếp', String(report.d.afterLeave));

    // ================= [5.5] Bang the Radial =================
    await js(w, 'window.MitiHubRouter.go("typing")');
    await sleep(700);

    report.r = {};
    for (const code of Object.keys(RADIAL_ERR_VI)) {
      await js(w, `window.mitiStub.set('typing:radialSave', ${JSON.stringify({ ok: false, error: code })})`);
      await js(w, 'document.querySelector(\'[data-testid="miti-radial-save"]\').click()');
      await sleep(320);
      const txt = await js(w, `(document.querySelector('[data-testid="miti-radial-card"] [role="status"]') || {}).textContent || ''`);
      report.r[code] = txt;
      check(txt.includes(RADIAL_ERR_VI[code]), '[5.5] lỗi "' + code + '" phải ra đúng câu tiếng Việt', txt);
      check(!txt.includes(code), '[5.5] lỗi "' + code + '" không được lộ mã thô', txt);
    }

    // Tu lam moi 3000 ms khi tab dang mo.
    await js(w, 'window.mitiStub.set("typing:radialSave", { ok: true })');
    await js(w, 'window.mitiStub.reset()');
    await sleep(3300);
    report.r.refreshCalls = (await js(w, 'window.mitiStub.take()')).filter((c) => c.channel === 'typing:state').length;
    check(report.r.refreshCalls >= 1, '[5.5] đang mở tab phải tự đọc lại typing:state mỗi 3000 ms', String(report.r.refreshCalls));

    // Roi tab: interval phai duoc don.
    await js(w, 'window.MitiHubRouter.go("dictation")');
    await sleep(400);
    await js(w, 'window.mitiStub.reset()');
    await sleep(3300);
    report.r.afterLeave = (await js(w, 'window.mitiStub.take()')).filter((c) => c.channel === 'typing:state').length;
    check(report.r.afterLeave === 0, '[5.5] rời tab phải clearInterval (không còn typing:state)', String(report.r.afterLeave));
  } catch (e) {
    failures.push('unexpected: ' + String((e && e.stack) || e));
  }

  report.errors = errors;
  check(errors.length === 0, 'console errors', errors.join(' | '));

  const ok = failures.length === 0;
  process.stdout.write(
    JSON.stringify({ ok, passed: checks.filter((c) => c.ok).length, total: checks.length, failures, report }, null, 2) + '\n'
  );
  try { w.destroy(); } catch {}
  app.exit(ok ? 0 : 1);
});
