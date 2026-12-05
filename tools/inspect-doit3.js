'use strict';
// [DOIT3] Nghiệm thu Đợt 3 trên TIẾN TRÌNH APP THẬT (npm start), qua CDP.
// Không stub preload: đọc DOM thật, gọi IPC thật, chụp ảnh thật.
//
// Kiểm:
//   3.5  Ngữ cảnh cặp sửa "(sau “…”, trước “…”)" + data-testid gốc.
//   4.6  Debounce 400 ms cho slider doubleSpaceMs (đếm lời gọi typing:save).
//   5.2  Radial: #thm NEXT + 3 nút Mini Settings + đồng bộ .pri (chạy trong app thật).
//   5.5  Bảng thẻ Radial: thông điệp lỗi tiếng Việt (invalid-name) + tự làm mới.
//   7.4  Hộp thoại "Nguyên văn giọng đọc" trong tab Đọc chính tả.
//   7.5  Đường dẫn lưu corpus thật (ghi thử rồi xoá) — phải nằm trong dữ liệu MiTi Flow.
//
// Usage: node tools/inspect-doit3.js <cdpPort> <outDir>

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.argv[2] || 9333);
const outDir = process.argv[3] || path.join(process.cwd(), 'shots/accept-doit3');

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const timer = setTimeout(() => reject(new Error('ws open timeout')), 10000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      const send = (method, params) => new Promise((res, rej) => {
        const mid = ++id;
        const to = setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); rej(new Error(method + ' timeout')); } }, 40000);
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
    throw new Error('eval: ' + JSON.stringify((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
  }
  return r.result && r.result.value;
}

// WAV PCM 16 kHz mono 16-bit, 0.5 s im lặng — đủ để corpusWavInfo() nhận (>= 0.2 s).
function makeWav(seconds = 0.5) {
  const rate = 16000, ch = 1, bits = 16;
  const samples = Math.round(rate * seconds);
  const dataLen = samples * ch * (bits / 8);
  const b = Buffer.alloc(44 + dataLen);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + dataLen, 4); b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20);
  b.writeUInt16LE(ch, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * ch * bits / 8, 28); b.writeUInt16LE(ch * bits / 8, 32);
  b.writeUInt16LE(bits, 34); b.write('data', 36, 'ascii'); b.writeUInt32LE(dataLen, 40);
  return b;
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const list = await getJSON(`http://127.0.0.1:${PORT}/json/list`);
  const hub = list.filter((t) => t.type === 'page').find((p) => /hub\/index\.html/i.test(p.url));
  if (!hub) { process.stderr.write('NO HUB TARGET\n'); process.exit(2); }
  process.stdout.write('HUB TARGET: ' + hub.url + '\n');

  const { send, close } = await connect(hub.webSocketDebuggerUrl);
  await send('Runtime.enable');
  await send('Page.enable');
  await sleep(500);

  const out = {};

  out.runtime = await evaluate(send, `({
    preloadStub: !!(window.mitiApi && window.mitiApi.__stub),
    hasMitiHub: !!window.MitiHub, hasRouter: !!window.MitiHubRouter,
    href: location.href, innerW: innerWidth, innerH: innerHeight, hidden: document.hidden,
  })`);

  // ---------- 3.5 Cặp sửa đã học ----------
  await evaluate(send, `window.MitiHubRouter.go('dictionary')`);
  await sleep(900);
  await evaluate(send, `(() => { const b = document.querySelector('[data-testid="miti-dict-tab-swaps"]'); if (b) b.click(); return !!b; })()`);
  await sleep(900);
  out.swaps = await evaluate(send, `(() => {
    const page = document.querySelector('[data-testid="miti-dictionary-page"]');
    if (!page) return { err: 'no dictionary page' };
    const active = [...document.querySelectorAll('[data-testid="miti-asr-swap-active"]')].map(e => e.textContent.trim());
    const suggest = [...document.querySelectorAll('[data-testid="miti-asr-swap-suggest"]')].map(e => e.textContent.trim());
    const text = page.innerText;
    return {
      activeCount: active.length, suggestCount: suggest.length,
      activeSample: active.slice(0, 3),
      hasOldWording: /khi gần/.test(text),
      hasCtxFormat: /\(sau “.*”, trước “.*”\)/.test(text),
      hasLegacyTestids: active.length + suggest.length > 0,
      note: text.includes('Duyệt') && text.includes('Gỡ') ? 'has-approve-remove' : 'missing-buttons',
    };
  })()`);

  // ---------- 4.6 Debounce slider ----------
  await evaluate(send, `window.MitiHubRouter.go('typing')`);
  await sleep(1200);
  out.debounce = await evaluate(send, `(async () => {
    // Đếm lời gọi IPC thật bằng cách bọc window.mitiApi.invoke (api.js gọi động mỗi lần).
    if (!window.__doit3count) {
      window.__doit3count = { typingSave: 0, all: 0 };
      const orig = window.mitiApi.invoke.bind(window.mitiApi);
      window.mitiApi.invoke = (ch, p) => {
        window.__doit3count.all++;
        if (ch === 'typing:save' && p && p.patch && Object.prototype.hasOwnProperty.call(p.patch, 'doubleSpaceMs')) {
          window.__doit3count.typingSave++;
        }
        return orig(ch, p);
      };
    }
    const sl = document.querySelector('[data-testid="miti-proofread-space-speed"]');
    if (!sl) return { err: 'no speed slider' };
    window.__doit3count.typingSave = 0;
    const base = Number(sl.value) || 380;
    // Giả lập một cú kéo: 24 bước 10 ms.
    for (let i = 0; i < 24; i++) {
      const v = Math.min(650, Math.max(200, base + (i % 2 === 0 ? 10 : -10) + i));
      sl.value = String(v);
      sl.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const rightAfter = window.__doit3count.typingSave;
    await new Promise(r => setTimeout(r, 250));   // < 400 ms: chưa được xả
    const at250 = window.__doit3count.typingSave;
    await new Promise(r => setTimeout(r, 500));   // qua mốc 400 ms
    const at750 = window.__doit3count.typingSave;
    // Trả về giá trị gốc để không đổi cài đặt người dùng.
    sl.value = String(base);
    sl.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 600));
    return { base, steps: 24, rightAfter, at250, at750, finalSave: window.__doit3count.typingSave };
  })()`);

  // ---------- 5.5 Thông điệp lỗi tiếng Việt của bảng thẻ Radial ----------
  out.radialErrors = await evaluate(send, `(async () => {
    const card = document.querySelector('[data-testid="miti-radial-card"]');
    if (!card) return { err: 'no radial card' };
    // Đặt tên thẻ quá 24 ký tự -> backend trả 'invalid-name'.
    const nameInput = card.querySelector('input[type="text"]');
    if (!nameInput) return { err: 'no name input' };
    const before = nameInput.value;
    nameInput.value = 'Tên thẻ cố tình dài quá hai mươi bốn ký tự';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 120));
    const saveBtn = document.querySelector('[data-testid="miti-radial-save"]');
    saveBtn.click();
    await new Promise(r => setTimeout(r, 1600));
    const banner = [...card.querySelectorAll('.banner')].map(e => e.textContent.trim()).join(' | ');
    const hasRawCode = /invalid-name|invalid-match|invalid-launch|too-many-cards/.test(banner);
    // khôi phục
    nameInput.value = before;
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 120));
    return { banner, hasRawCode, vietnamese: /Tên hiển thị cần 1–24 ký tự/.test(banner) };
  })()`);

  // ---------- 7.5 Đường dẫn corpus: ghi thử rồi xoá ----------
  const wavB64 = makeWav(0.5).toString('base64');
  const testId = 'doit3corpushprobe';
  out.corpus = await evaluate(send, `(async () => {
    const bin = atob(${JSON.stringify(wavB64)});
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const before = await window.MitiHub.invoke('corpus:stats');
    const r = await window.MitiHub.invoke('corpus:save', {
      id: ${JSON.stringify(testId)}, text: 'nhãn kiểm tra đợt ba', audio: bytes,
      asrText: 'nhan kiem tra', shownText: 'nhãn kiểm tra', timestamp: Date.now(),
    });
    const after = await window.MitiHub.invoke('corpus:stats');
    const got = await window.MitiHub.invoke('corpus:get', { id: ${JSON.stringify(testId)} });
    return {
      saveOk: !!(r && r.ok), saveError: (r && r.error) || null,
      labelSplit: r && r.label && r.label.split,
      statsBefore: before && before.count, statsAfter: after && after.count,
      getOk: !!(got && got.ok), getLabelText: got && got.label && got.label.text,
      getStats: got && got.stats,
    };
  })()`);

  // Xác minh file thật nằm ở đâu (phía Node, không qua app).
  const userData = path.join(process.env.APPDATA || '', 'MiTi Flow');
  const corpusFile = path.join(userData, 'asr-train', 'corpus', testId + '.json');
  const wavFile = path.join(userData, 'asr-train', 'corpus', testId + '.wav');
  const oldPath = path.join(process.env.LOCALAPPDATA || '', 'MiTiFlow', 'asr-train', 'corpus', testId + '.json');
  out.corpusPath = {
    expectedDir: path.join(userData, 'asr-train', 'corpus'),
    jsonExists: fs.existsSync(corpusFile),
    wavExists: fs.existsSync(wavFile),
    jsonBytes: fs.existsSync(corpusFile) ? fs.statSync(corpusFile).size : 0,
    // Đường dẫn CŨ (thư mục app cũ) phải KHÔNG có file.
    oldPathHasFile: fs.existsSync(oldPath),
    insideMiTiFlow: corpusFile.toLowerCase().includes(path.join('MiTi Flow', 'asr-train', 'corpus').toLowerCase()),
    outsideOldAppDir: !corpusFile.toLowerCase().includes(path.join('local', 'mitiflow').toLowerCase()),
  };
  // Dọn: xoá file thử để không làm bẩn kho nhãn của người dùng.
  for (const f of [corpusFile, wavFile]) { try { fs.unlinkSync(f); } catch {} }
  out.corpusPath.cleanedUp = !fs.existsSync(corpusFile) && !fs.existsSync(wavFile);

  // ---------- 7.4 Hộp thoại "Nguyên văn giọng đọc" ----------
  await evaluate(send, `window.MitiHubRouter.go('dictation')`);
  await sleep(1500);
  out.verbatim = await evaluate(send, `(async () => {
    const page = document.querySelector('[data-testid="miti-dictation-page"]');
    if (!page) return { err: 'no dictation page' };
    const btn = [...page.querySelectorAll('button')].find(b => b.textContent.trim() === 'Nghe lại');
    if (!btn) return { err: 'no replay button (chưa có lịch sử)' };
    btn.click();
    await new Promise(r => setTimeout(r, 1400));
    const dlg = document.querySelector('[data-testid="miti-verbatim-dialog"]');
    if (!dlg) return { err: 'dialog did not open' };
    const ta = dlg.querySelector('[data-testid="miti-verbatim-text"]');
    const note = dlg.innerText;
    const save = dlg.querySelector('[data-testid="miti-verbatim-save"]');
    return {
      opened: true,
      hasTextarea: !!ta,
      ariaLabel: ta && ta.getAttribute('aria-label'),
      hasNote: /chỉ lưu trên máy làm nhãn huấn luyện Whisper/.test(note),
      hasNoHistoryReplace: /không thay chữ trong Lịch sử/.test(note),
      hasSaveBtn: !!save,
      saveDisabled: save ? save.disabled : null,
      hasAudio: !!dlg.querySelector('[data-testid="miti-verbatim-audio"]'),
    };
  })()`);

  // ---------- Ảnh chụp ----------
  async function shoot(file) {
    try {
      const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, optimizeForSpeed: true });
      fs.writeFileSync(path.join(outDir, file), Buffer.from(s.data, 'base64'));
      process.stdout.write('WROTE ' + file + '\n');
    } catch (e) { process.stdout.write('SHOT FAIL ' + file + ': ' + e.message + '\n'); }
  }

  // Ảnh hộp thoại nguyên văn (nếu mở được)
  if (out.verbatim && out.verbatim.opened) await shoot('doit3-verbatim-dialog.png');

  // Đóng hộp thoại
  await evaluate(send, `(() => { const b = document.getElementById('modal-backdrop'); if (b) b.hidden = true; return true; })()`);

  // Ảnh tab Gõ chữ (slider + bảng thẻ Radial)
  await evaluate(send, `window.MitiHubRouter.go('typing')`);
  await sleep(1200);
  await evaluate(send, `(() => { const c = document.querySelector('[data-testid="miti-space-card"]'); if (c) c.scrollIntoView({block:'center'}); return true; })()`);
  await sleep(600);
  await shoot('doit3-typing-space.png');
  await evaluate(send, `(() => { const c = document.querySelector('[data-testid="miti-radial-card"]'); if (c) c.scrollIntoView({block:'start'}); return true; })()`);
  await sleep(600);
  await shoot('doit3-radial-card.png');

  // Ảnh tab Từ điển > Cặp sửa đã học
  await evaluate(send, `window.MitiHubRouter.go('dictionary')`);
  await sleep(900);
  await evaluate(send, `(() => { const b = document.querySelector('[data-testid="miti-dict-tab-swaps"]'); if (b) b.click(); return true; })()`);
  await sleep(900);
  await shoot('doit3-swaps.png');

  close();
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  process.exit(0);
})().catch((e) => { process.stderr.write('ERR ' + ((e && e.stack) || e) + '\n'); process.exit(1); });
