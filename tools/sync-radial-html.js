'use strict';
// [RADIAL-SYNC] Dong bo hang RADIAL_HTML trong src/main/backend.js voi
// src/renderer/radial/radial.html + radial.js (nguon runtime that).
//
// Ly do: radialWinGet() uu tien loadFile(radial.html) khi file ton tai, va chi roi ve
// RADIAL_HTML khi thieu file. Hai ban da lech nhau (ban nhung thieu ca cum Mini Settings
// #mini voi 3 nut data-mthm). Script nay sinh lai RADIAL_HTML = radial.html voi
// <script src="./radial.js"> thay bang JS inline, de khong bao gio lech nua.
//
// Usage: node tools/sync-radial-html.js [--check]
//   --check : chi bao lech, khong ghi.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const HTML_FILE = path.join(ROOT, 'src', 'renderer', 'radial', 'radial.html');
const JS_FILE = path.join(ROOT, 'src', 'renderer', 'radial', 'radial.js');
const BACKEND = path.join(ROOT, 'src', 'main', 'backend.js');

const SCRIPT_TAG = '<script src="./radial.js"></script>';

// radial.html nap JS bang <script src="./radial.js"> nen CSP la `script-src 'self'`.
// Ban nhung chay tu data: URL phai inline JS, va `'self'` khong con nghia ly o data: URL
// -> phai doi sang `script-src 'unsafe-inline'` (khong mo mang: default-src 'none').
const CSP_FILE = '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; style-src \'unsafe-inline\'; script-src \'self\'; connect-src \'none\';">';
const CSP_EMBED = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'">';

function buildEmbedded() {
  const html = fs.readFileSync(HTML_FILE, 'utf8');
  const js = fs.readFileSync(JS_FILE, 'utf8');
  if (!html.includes(SCRIPT_TAG)) {
    throw new Error('radial.html khong con the ' + SCRIPT_TAG + ' — cap nhat script nay.');
  }
  if (!html.includes(CSP_FILE)) {
    throw new Error('radial.html doi the CSP — cap nhat CSP_FILE/CSP_EMBED trong script nay.');
  }
  // Nhung JS inline (data: URL khong resolve duoc ./radial.js) + doi CSP cho inline.
  return html
    .replace(CSP_FILE, CSP_EMBED)
    .replace(SCRIPT_TAG, '<script>\n' + js + '\n</script>');
}

// Escape de dat vao template literal `...` cua backend.js.
function toTemplateLiteral(text) {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${');
}

function currentEmbedded(src) {
  const marker = 'const RADIAL_HTML = `';
  const start = src.indexOf(marker);
  if (start < 0) throw new Error('khong thay RADIAL_HTML trong backend.js');
  const bodyStart = start + marker.length;
  const end = src.indexOf('`;', bodyStart);
  if (end < 0) throw new Error('khong thay ket thuc RADIAL_HTML');
  return { start, bodyStart, end, body: src.slice(bodyStart, end) };
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const src = fs.readFileSync(BACKEND, 'utf8');
  const cur = currentEmbedded(src);
  const wanted = toTemplateLiteral(buildEmbedded());

  const same = cur.body === wanted;
  process.stdout.write('RADIAL_HTML hien tai: ' + cur.body.length + ' ky tu\n');
  process.stdout.write('RADIAL_HTML sinh lai: ' + wanted.length + ' ky tu\n');
  process.stdout.write('Dong bo: ' + (same ? 'YES' : 'NO') + '\n');

  if (checkOnly) process.exit(same ? 0 : 1);
  if (same) { process.stdout.write('Khong can ghi.\n'); return; }

  const next = src.slice(0, cur.bodyStart) + wanted + src.slice(cur.end);
  fs.writeFileSync(BACKEND, next);
  process.stdout.write('Da ghi ' + BACKEND + '\n');
}

main();
