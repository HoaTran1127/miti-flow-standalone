'use strict';
// [DOIT3-PHASE2] Nghiệm thu phần cần DỮ LIỆU: máy này chưa có cặp sửa nào và chưa có
// lịch sử đọc, nên pha 1 không mở được hai vùng UI mới. Cách làm: bọc `window.mitiApi.invoke`
// (api.js gọi ĐỘNG mỗi lần -> bọc có tác dụng) để trả dữ liệu tổng hợp, rồi điều hướng lại
// trang cho nó vẽ lại. Không ghi gì vào DB thật, không đổi cài đặt người dùng.
//
// Kiểm:
//   3.5  Ngữ cảnh "(sau “…”, trước “…”)" + data-testid gốc + nút Duyệt/Gỡ.
//   4.6  Debounce 400 ms: kéo slider sang giá trị KHÁC rồi đếm typing:save.
//   7.4  Hộp thoại "Nguyên văn giọng đọc" mở được, có textarea + ghi chú + nút Lưu.
//
// Usage: node tools/inspect-doit3b.js <cdpPort> <outDir>

const http = require('http');
const fs = require('fs');
const path = require('path');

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

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const list = await getJSON(`http://127.0.0.1:${PORT}/json/list`);
  const hub = list.filter((t) => t.type === 'page').find((p) => /hub\/index\.html/i.test(p.url));
  if (!hub) { process.stderr.write('NO HUB TARGET\n'); process.exit(2); }
  process.stdout.write('HUB TARGET: ' + hub.url + '\n');

  const { send, close } = await connect(hub.webSocketDebuggerUrl);
  await send('Runtime.enable');
  await send('Page.enable');
  await sleep(400);

  const out = {};

  // ---- Cài bộ chặn IPC trả dữ liệu tổng hợp ----
  await evaluate(send, `(() => {
    if (window.__doit3bInstalled) return true;
    window.__doit3bInstalled = true;
    const orig = window.mitiApi.invoke.bind(window.mitiApi);
    window.__doit3bOrig = orig;
    window.mitiApi.invoke = (ch, p) => {
      if (ch === 'dict:state') {
        return Promise.resolve({
          items: [],
          swaps: {
            suggest: [{ from: 'máy tinh', to: 'máy tính', n: 4 }],
            active: [
              { from: 'rảnh rang', to: 'rảnh rỗi', before: 'lúc', after: 'thì' },
              { from: 'vệnh', to: 'việng', before: '', after: 'hôm' },
              { from: 'so do', to: 'sơ đồ', before: 'vẽ', after: '' },
              { from: 'abc', to: 'abd' },
            ],
          },
          private: false, typingDict: true, telexRetro: true, sync: null,
        });
      }
      if (ch === 'dict:snippets') return Promise.resolve({ items: [] });
      if (ch === 'sys:state') {
        return Promise.resolve({
          stats: {}, private: false, logs: [], monitor: false, authed: true,
          history: [{
            transcriptEntityId: 'doit3fake0001', timestamp: new Date().toISOString(),
            app: 'Kiểm tra', status: 'formatted',
            asrText: 'toi muon kiem tra nhan nguyen van',
            formattedText: 'Tôi muốn kiểm tra nhãn nguyên văn',
            editedText: '', pastedText: '',
          }],
        });
      }
      if (ch === 'corpus:get') {
        return Promise.resolve({ ok: true, private: false, label: null, stats: { count: 0, totalSec: 0, train: { count: 0, totalSec: 0 }, holdout: { count: 0, totalSec: 0 } } });
      }
      if (ch === 'history:getAudio') return Promise.resolve(null);
      return orig(ch, p);
    };
    return true;
  })()`);

  // ---------- 3.5 Cặp sửa: ngữ cảnh ----------
  await evaluate(send, `window.MitiHubRouter.go('typing')`);
  await sleep(700);
  await evaluate(send, `window.MitiHubRouter.go('dictionary')`);
  await sleep(1100);
  await evaluate(send, `(() => { const b = document.querySelector('[data-testid="miti-dict-tab-swaps"]'); if (b) b.click(); return !!b; })()`);
  await sleep(1000);

  out.swaps = await evaluate(send, `(() => {
    const act = [...document.querySelectorAll('[data-testid="miti-asr-swap-active"]')].map(e => e.textContent.trim());
    const sug = [...document.querySelectorAll('[data-testid="miti-asr-swap-suggest"]')].map(e => e.textContent.trim());
    const page = document.querySelector('[data-testid="miti-dictionary-page"]');
    const text = page ? page.innerText : '';
    return {
      activeCount: act.length, suggestCount: sug.length,
      active: act, suggest: sug,
      hasExactCtx: /rảnh rang → rảnh rỗi \\(sau “lúc”, trước “thì”\\)/.test(text),
      hasEllipsisBefore: /vệnh → việng \\(sau “…”, trước “hôm”\\)/.test(text),
      hasEllipsisAfter: /so do → sơ đồ \\(sau “vẽ”, trước “…”\\)/.test(text),
      noCtxWhenEmpty: /abc → abd(?!\\s*\\()/.test(text),
      hasOldWording: /khi gần/.test(text),
      buttons: {
        approve: [...document.querySelectorAll('[data-testid="miti-asr-swap-suggest"] button')].map(b => b.textContent.trim()),
        disable: [...document.querySelectorAll('[data-testid="miti-asr-swap-active"] button')].map(b => b.textContent.trim()),
      },
    };
  })()`);

  // ---------- 4.6 Debounce (giá trị KHÁC giá trị đang lưu) ----------
  await evaluate(send, `window.MitiHubRouter.go('typing')`);
  await sleep(1200);
  out.debounce = await evaluate(send, `(async () => {
    if (!window.__doit3count) {
      window.__doit3count = { typingSave: 0 };
      const cur = window.mitiApi.invoke;   // đã bọc ở trên, vẫn gọi orig bên trong
      window.mitiApi.invoke = (ch, p) => {
        if (ch === 'typing:save' && p && p.patch && Object.prototype.hasOwnProperty.call(p.patch, 'doubleSpaceMs')) {
          window.__doit3count.typingSave++;
          window.__doit3lastMs = p.patch.doubleSpaceMs;
        }
        return cur(ch, p);
      };
    }
    const sl = document.querySelector('[data-testid="miti-proofread-space-speed"]');
    if (!sl) return { err: 'no slider' };
    window.__doit3count.typingSave = 0;
    const base = Number(sl.value) || 380;
    // Chọn đích khác hẳn giá trị hiện tại (slider có thể đang ở 650 = max).
    const target = base >= 500 ? 320 : 600;
    // Mô phỏng kéo: nhiều bước, kết thúc đúng ở target.
    for (let i = 1; i <= 24; i++) {
      const v = Math.round(base + (target - base) * (i / 24));
      sl.value = String(v);
      sl.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const rightAfter = window.__doit3count.typingSave;
    await new Promise(r => setTimeout(r, 250));
    const at250 = window.__doit3count.typingSave;
    await new Promise(r => setTimeout(r, 600));
    const at850 = window.__doit3count.typingSave;
    const lastMs = window.__doit3lastMs;
    // Trả lại giá trị gốc.
    sl.value = String(base);
    sl.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 700));
    return { base, target, steps: 24, rightAfter, at250, at850, lastMs, restoredTo: base };
  })()`);

  // ---------- 7.4 Hộp thoại nguyên văn ----------
  await evaluate(send, `window.MitiHubRouter.go('dictation')`);
  await sleep(1400);
  out.verbatim = await evaluate(send, `(async () => {
    const page = document.querySelector('[data-testid="miti-dictation-page"]');
    if (!page) return { err: 'no page' };
    const btn = [...page.querySelectorAll('button')].find(b => b.textContent.trim() === 'Nghe lại');
    if (!btn) return { err: 'no replay button' };
    btn.click();
    await new Promise(r => setTimeout(r, 1200));
    const dlg = document.querySelector('[data-testid="miti-verbatim-dialog"]');
    if (!dlg) return { err: 'dialog did not open' };
    const ta = dlg.querySelector('[data-testid="miti-verbatim-text"]');
    const save = dlg.querySelector('[data-testid="miti-verbatim-save"]');
    const t = dlg.innerText;
    return {
      opened: true,
      hasTextarea: !!ta,
      ariaLabel: ta && ta.getAttribute('aria-label'),
      prefilledFromAsr: ta ? ta.value : null,
      hasNote: /chỉ lưu trên máy làm nhãn huấn luyện Whisper/.test(t),
      hasNoHistoryReplace: /không thay chữ trong Lịch sử/.test(t),
      hasSaveBtn: !!save, saveLabel: save ? save.textContent.trim() : null,
      saveDisabledBecauseNoAudio: save ? save.disabled : null,
      hasAudioSlot: !!dlg.querySelector('[data-testid="miti-verbatim-audio"]'),
      mentionsAudioMissing: /không còn âm thanh/i.test(t),
    };
  })()`);

  async function shoot(file) {
    try {
      const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, optimizeForSpeed: true });
      fs.writeFileSync(path.join(outDir, file), Buffer.from(s.data, 'base64'));
      process.stdout.write('WROTE ' + file + '\n');
    } catch (e) { process.stdout.write('SHOT FAIL ' + file + ': ' + e.message + '\n'); }
  }

  if (out.verbatim && out.verbatim.opened) await shoot('doit3-verbatim-dialog.png');
  await evaluate(send, `(() => { const b = document.getElementById('modal-backdrop'); if (b) b.hidden = true; return true; })()`);

  await evaluate(send, `window.MitiHubRouter.go('dictionary')`);
  await sleep(900);
  await evaluate(send, `(() => { const b = document.querySelector('[data-testid="miti-dict-tab-swaps"]'); if (b) b.click(); return true; })()`);
  await sleep(900);
  await evaluate(send, `(() => { const c = document.querySelector('[data-testid="miti-asr-swap-active"]'); if (c) c.scrollIntoView({block:'center'}); return true; })()`);
  await sleep(400);
  await shoot('doit3-swaps-context.png');

  // ---- Gỡ bộ chặn, khôi phục IPC gốc ----
  await evaluate(send, `(() => {
    if (window.__doit3bOrig) { window.mitiApi.invoke = window.__doit3bOrig; window.__doit3bOrig = null; }
    window.__doit3bInstalled = false;
    window.__doit3count = null;
    return true;
  })()`);

  close();
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  process.exit(0);
})().catch((e) => { process.stderr.write('ERR ' + ((e && e.stack) || e) + '\n'); process.exit(1); });
