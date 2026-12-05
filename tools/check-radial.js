'use strict';
// [DOIT3-5.2] Kiem tra Radial Menu tren CA HAI nguon HTML:
//   1. src/renderer/radial/radial.html  (nguon runtime that — radialWinGet() uu tien loadFile)
//   2. RADIAL_HTML trong src/main/backend.js (ban nhung du phong khi thieu file)
//
// Khang dinh:
//   - Co nut xoay vong #thm tren vong cung.
//   - Bam #thm di theo NEXT: light -> dark -> glass -> light.
//   - Co du 3 nut chon truc tiep trong Mini Settings (data-mthm light/dark/glass).
//   - Bam nut Mini Settings doi theme va dong bo trang thai (.pri) giua hai cho.
//   - Hai nguon HTML phai DONG BO (cung co #thm, cung 3 nut, cung NEXT).
//
// Chay: npm run check:radial   (node tools/dev-start.js tools/check-radial.js)

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
const failures = [];
const check = (ok, label, detail) => { if (!ok) failures.push(label + (detail ? ': ' + detail : '')); return ok; };
const js = (w, expr) => w.webContents.executeJavaScript(expr, true);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Lay RADIAL_HTML ra khoi backend.js (giong tools/sync-radial-html.js, o day chi doc).
function readEmbedded() {
  const src = fs.readFileSync(path.join(root, 'src', 'main', 'backend.js'), 'utf8');
  const marker = 'const RADIAL_HTML = `';
  const start = src.indexOf(marker);
  if (start < 0) throw new Error('khong thay RADIAL_HTML');
  const bodyStart = start + marker.length;
  const end = src.indexOf('`;', bodyStart);
  if (end < 0) throw new Error('khong thay ket thuc RADIAL_HTML');
  // Giai ma escape cua template literal.
  return src.slice(bodyStart, end)
    .replace(/\\`/g, '`')
    .replace(/\\\$\{/g, '${')
    .replace(/\\\\/g, '\\');
}

function makeWin() {
  return new BrowserWindow({
    show: false,
    width: 340,
    height: 340,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
}

async function probe(w, label) {
  const report = { label };
  report.hasThm = await js(w, `!!document.getElementById('thm')`);
  check(report.hasThm, label + ': thieu nut xoay vong #thm tren vong cung');

  report.mthm = await js(w, `JSON.stringify([...document.querySelectorAll('[data-mthm]')].map(b => b.getAttribute('data-mthm')))`);
  const mthm = JSON.parse(report.mthm || '[]');
  check(mthm.length === 3 && ['light', 'dark', 'glass'].every((t) => mthm.includes(t)),
    label + ': thieu 3 nut Mini Settings (data-mthm light/dark/glass)', report.mthm);

  // Cần `cfg` thì renderMiniSettings() mới đánh dấu .pri (backend gọi __radialCfg khi mở).
  await js(w, `window.__radialCfg && window.__radialCfg({ theme: 'light', autoEnterAll: false, cards: [] })`);
  await sleep(80);

  // Bam #thm 4 lan -> phai quay vong light -> dark -> glass -> light.
  const cycle = [];
  for (let i = 0; i < 4; i++) {
    await js(w, `document.getElementById('thm').click()`);
    await sleep(60);
    cycle.push(await js(w, `document.documentElement.getAttribute('data-theme')`));
  }
  report.cycle = cycle.join('>');
  check(cycle.join('>') === 'dark>glass>light>dark',
    label + ': #thm phai di theo NEXT light->dark->glass->light', report.cycle);

  // Bam nut Mini Settings "glass" -> theme = glass, va .pri duoc danh dau dung cho.
  await js(w, `document.querySelector('[data-mthm="glass"]').click()`);
  await sleep(80);
  report.afterMini = await js(w, `document.documentElement.getAttribute('data-theme')`);
  check(report.afterMini === 'glass', label + ': nut Mini Settings khong doi duoc theme', report.afterMini);

  // Dong bo: sau khi bam #thm doi sang theme khac, .pri phai bam theo theme hien tai.
  await js(w, `document.getElementById('thm').click()`);
  await sleep(120);
  report.sync = await js(w, `JSON.stringify((() => {
    const cur = document.documentElement.getAttribute('data-theme');
    const pri = [...document.querySelectorAll('[data-mthm].pri')].map(b => b.getAttribute('data-mthm'));
    const lit = [...document.querySelectorAll('#thm .ti')].filter(e => getComputedStyle(e).opacity === '1')
      .map(e => (e.className || '').replace('ti ti-', ''));
    return { cur, pri, lit };
  })())`);
  const sync = JSON.parse(report.sync || '{}');
  check(Array.isArray(sync.pri) && sync.pri.length === 1 && sync.pri[0] === sync.cur,
    label + ': Mini Settings khong dong bo voi theme hien tai (.pri)', report.sync);
  return report;
}

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const report = {};
  const errors = [];

  // Dung MOT cua so cho ca hai lan nap: tao window thu hai sau khi destroy window dau
  // lam Electron tra ERR_FAILED (-2) khi load file:// (da tai hien). Nap lai tren cung
  // window thi on dinh va van kiem dung hai nguon HTML khac nhau.
  const w = makeWin();
  w.webContents.on('console-message', (_ev, level, message) => { if (level >= 2) errors.push(String(message).slice(0, 200)); });

  // ---- 1. radial.html (nguon runtime that) ----
  await w.loadFile(path.join(root, 'src', 'renderer', 'radial', 'radial.html'));
  await sleep(300);
  report.file = await probe(w, 'radial.html');

  // ---- 2. RADIAL_HTML nhung trong backend.js ----
  const embedded = readEmbedded();
  report.embeddedBytes = embedded.length;
  check(embedded.includes('id="thm"'), 'RADIAL_HTML: thieu #thm');
  check(embedded.includes('data-mthm="light"') && embedded.includes('data-mthm="dark"') && embedded.includes('data-mthm="glass"'),
    'RADIAL_HTML: thieu 3 nut Mini Settings');

  const os = require('os');
  const tmpHtml = path.join(os.tmpdir(), 'miti-radial-embedded-check.html');
  fs.writeFileSync(tmpHtml, embedded, 'utf8');
  await w.loadFile(tmpHtml);
  await sleep(400);
  report.embedded = await probe(w, 'RADIAL_HTML');
  try { fs.unlinkSync(tmpHtml); } catch {}
  w.destroy();

  // ---- 3. Hai nguon phai dong bo ve cau truc ----
  const fileHasBoth = report.file.hasThm && report.file.mthm && JSON.parse(report.file.mthm).length === 3;
  const embedHasBoth = report.embedded.hasThm && report.embedded.mthm && JSON.parse(report.embedded.mthm).length === 3;
  check(fileHasBoth && embedHasBoth, 'hai nguon HTML khong dong bo (thm/mini settings)');

  report.errors = errors;
  check(errors.length === 0, 'co loi console', JSON.stringify(errors.slice(0, 3)));

  report.failures = failures;
  report.ok = failures.length === 0;
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  app.exit(report.ok ? 0 : 1);
}).catch((e) => {
  process.stderr.write('ERR ' + ((e && e.stack) || e) + '\n');
  app.exit(1);
});
