'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ICO = path.join(ROOT, 'src', 'renderer', 'assets', 'miti.ico');

function readIcoSizes(buf) {
  if (!buf || buf.length < 6) return [];
  if (buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return [];
  const count = buf.readUInt16LE(4);
  const out = [];
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16;
    if (o + 16 > buf.length) break;
    const w = buf[o] === 0 ? 256 : buf[o];
    const bytes = buf.readUInt32LE(o + 8);
    const off = buf.readUInt32LE(o + 12);
    const dibHeaderSize = (off + 4 <= buf.length) ? buf.readUInt32LE(off) : 0;
    out.push({ size: w + 'x' + w, w, bytes, off, dibHeaderSize });
  }
  return out;
}

const checks = [];
const check = (ok, msg, extra) => checks.push({ ok: !!ok, msg, extra });

const ico = fs.readFileSync(ICO);
const sizes = readIcoSizes(ico);
check(sizes.length === 6, 'ico co dung 6 khung', sizes.length);
for (const want of [16, 32, 48, 64, 128, 256]) {
  const hit = sizes.find((s) => s.w === want);
  check(!!hit, 'ico co khung ' + want + 'px', hit || null);
  if (hit) check(hit.dibHeaderSize === 40, 'khung ' + want + 'px co BMP DIB header 40 bytes', hit.dibHeaderSize);
}
check(ico.length > 3000, 'ico khong rong', ico.length);

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
check(pkg.build && pkg.build.win && pkg.build.win.icon === 'src/renderer/assets/miti.ico',
  'package.json build.win.icon = src/renderer/assets/miti.ico', pkg.build && pkg.build.win && pkg.build.win.icon);
const extra = (pkg.build && pkg.build.extraResources || []).find((r) => r.to === 'assets');
check(!!extra && extra.filter.includes('miti.ico'), 'extraResources chep miti.ico vao <resources>/assets', extra && extra.filter);

const idx = fs.readFileSync(path.join(ROOT, 'src', 'main', 'index.js'), 'utf8');
check(/app\.setAppUserModelId\(APP_USER_MODEL_ID\)/.test(idx), "app.setAppUserModelId(APP_USER_MODEL_ID)", null);
check(/icon:\s*appIcon\.iconPath\(\)/.test(idx), 'BrowserWindow Hub co icon: appIcon.iconPath()', null);
check(/require\(['"]\.\/app-icon['"]\)/.test(idx), 'index.js nap ./app-icon', null);

const be = fs.readFileSync(path.join(ROOT, 'src', 'main', 'backend.js'), 'utf8');
const beIcons = (be.match(/icon:\s*appIcon\.iconPath\(\)/g) || []).length;
check(beIcons >= 2, 'backend.js gan icon cho >=2 cua so phu', beIcons);
check(/require\(['"]\.\/app-icon['"]\)/.test(be), 'backend.js nap ./app-icon', null);

const tray = fs.readFileSync(path.join(ROOT, 'src', 'main', 'tray.js'), 'utf8');
check(/appIcon\.trayImage\(\)/.test(tray), 'tray.js dung appIcon.trayImage()', null);
check(!/createFromPath/.test(tray), 'tray.js KHONG tu do tim file icon nua', null);

const failures = checks.filter((c) => !c.ok);
process.stdout.write(JSON.stringify({
  ok: failures.length === 0,
  ico: ICO,
  sizes: sizes.map((s) => s.size),
  total: checks.length,
  passed: checks.length - failures.length,
  failures: failures.map((f) => f.msg),
  checks,
}, null, 2) + '\n');
process.exit(failures.length ? 1 : 0);
