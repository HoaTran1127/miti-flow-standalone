'use strict';
// [CHANG-2] Kiem tra 3 cua so phu (overlay / radial / monitor) nap duoc tu src/renderer/*
// va API JS cua chung phan hoi dung. Chay: npm run check:renderer
// (tools/dev-start.js da go ELECTRON_RUN_AS_NODE; o day tu go truoc khi require('electron')).

const path = require('path');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
const failures = [];
const report = {};
// Giu cua so song den cuoi: huy cua so truoc khi nap cua so ke tiep lam hong luot nap sau
// (ERR_FAILED -2) — day la hanh vi cua harness, khong phai cua app.
const alive = [];

function check(ok, label, detail) {
  if (!ok) failures.push(label + (detail ? ': ' + detail : ''));
  return ok;
}

async function openPage(file, tag) {
  const errors = [];
  const w = new BrowserWindow({
    show: false,
    width: 420,
    height: 320,
    frame: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      partition: 'miti-check-' + tag,
    },
  });
  alive.push(w);
  w.webContents.on('console-message', (_ev, level, message) => {
    if (level >= 2) errors.push(String(message).slice(0, 240));
  });
  w.webContents.on('did-fail-load', (_ev, code, desc, url, isMain) => {
    if (isMain) errors.push('fail-load:' + code + ' ' + desc);
  });
  w.webContents.on('render-process-gone', (_ev, d) => errors.push('render-gone:' + ((d && d.reason) || '?')));
  w.webContents.on('preload-error', (_ev, p, err) => errors.push('preload-error:' + String(err).slice(0, 160)));
  await w.loadFile(file);
  await new Promise(r => setTimeout(r, 300));
  return { w, errors };
}

async function probeOverlay() {
  const file = path.join(root, 'src', 'renderer', 'overlay', 'overlay.html');
  const { w, errors } = await openPage(file, 'overlay');
  const has = await w.webContents.executeJavaScript('typeof window.__acc === "function"', true);
  check(has === true, 'overlay: window.__acc missing');
  const height = await w.webContents.executeJavaScript(
    'window.__acc(' + JSON.stringify({ phase: 'recording', text: 'Đang nghe…', note: 'Nhả phím để chuyển thành chữ' }) + ')',
    true
  );
  check(typeof height === 'number' && height > 0, 'overlay: recording pill did not paint', String(height));
  const hidden = await w.webContents.executeJavaScript('window.__acc({hide:true})', true);
  check(hidden === 1, 'overlay: hide did not return 1', String(hidden));
  const review = await w.webContents.executeJavaScript(
    'window.__acc(' + JSON.stringify({
      phase: 'review', reviewId: '11111111-1111-1111-1111-111111111111',
      draft: 'toi di hoc', text: 'tôi đi học', canApply: true, canNext: false,
    }) + ')',
    true
  );
  check(typeof review === 'number' && review > 0, 'overlay: review card did not paint', String(review));
  const cardClass = await w.webContents.executeJavaScript('document.getElementById("card").className', true);
  check(String(cardClass).includes('review'), 'overlay: review class missing', String(cardClass));
  const diff = await w.webContents.executeJavaScript('document.getElementById("changes").textContent', true);
  check(String(diff).length > 0, 'overlay: diff not rendered');
  report.overlay = { height, review, cardClass, diff, errors };
  check(errors.length === 0, 'overlay: console errors', errors.join(' | '));
}

async function probeRadial() {
  const file = path.join(root, 'src', 'renderer', 'radial', 'radial.html');
  const { w, errors } = await openPage(file, 'radial');
  const api = await w.webContents.executeJavaScript(
    '[typeof window.__radial, typeof window.__radialCfg, typeof window.__radialNote].join(",")', true
  );
  check(api === 'function,function,function', 'radial: JS API missing', api);
  const cfgOk = await w.webContents.executeJavaScript(
    'window.__radialCfg({theme:"light"}); document.body.getAttribute("data-theme") || "ok"', true
  );
  check(!!cfgOk, 'radial: __radialCfg failed');
  const shown = await w.webContents.executeJavaScript(
    'window.__radial(' + JSON.stringify({
      theme: 'light',
      allCards: true,
      cards: [{ name: 'ChatGPT', color: 1, target: 'chrome' }],
    }) + ')',
    true
  );
  check(typeof shown === 'number', 'radial: __radial show failed', String(shown));
  const hidden = await w.webContents.executeJavaScript('window.__radial({hide:true})', true);
  check(hidden === 0, 'radial: __radial hide did not return 0', String(hidden));
  report.radial = { api, shown, hidden, errors };
  check(errors.length === 0, 'radial: console errors', errors.join(' | '));
}

async function probeMonitor() {
  const file = path.join(root, 'src', 'renderer', 'monitor', 'monitor.html');
  const { w, errors } = await openPage(file, 'monitor');
  const dom = await w.webContents.executeJavaScript(
    '["conv","log","bar","empty"].map(function(id){return !!document.getElementById(id)}).join(",")', true
  );
  check(dom === 'true,true,true,true', 'monitor: DOM ids missing', dom);
  const title = await w.webContents.executeJavaScript('document.title', true);
  check(String(title).includes('MiTi'), 'monitor: title missing', String(title));
  report.monitor = { dom, title, errors };
  // monitor poll goi loopback (khong chay khi kiem tra) -> loi fetch la binh thuong, khong tinh la loi console.
  const fatal = errors.filter(e => !/Failed to fetch|ERR_CONNECTION|net::/i.test(e));
  check(fatal.length === 0, 'monitor: console errors', fatal.join(' | '));
}

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  try {
    await probeOverlay();
    await probeRadial();
    await probeMonitor();
  } catch (e) {
    failures.push('unexpected: ' + String((e && e.stack) || e));
  }
  for (const w of alive) { try { if (!w.isDestroyed()) w.destroy(); } catch {} }
  const ok = failures.length === 0;
  process.stdout.write(JSON.stringify({ ok, failures, report }, null, 2) + '\n');
  app.exit(ok ? 0 : 1);
});
