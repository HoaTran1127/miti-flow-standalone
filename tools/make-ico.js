'use strict';
// [FIX-ICON-REAL] Sinh `src/renderer/assets/miti.ico` DUNG CHUAN da kich thuoc
// (16/32/48/64/128/256) TU LOGO GOC MiTi la `miti-512.png` (anh that, khong phai SVG tu ve).
//
// Cong cu that, khong phai doi duoi:
//   - `sharp` (libvips) ha kich thuoc that tu 512 px -> tung khung, kernel lanczos3, giu alpha.
//   - `png-to-ico` (goi npm that) dong goi cac khung PNG thanh 1 file ICO nhieu anh.
// Khong co buoc nao chi doi ten `.png` -> `.ico`.
//
// Vi sao phai da kich thuoc: Windows ve taskbar/title bar bang khung 16/32; ban ICO chi co 1 khung
// 128 px bi phong to mo, hoac te hon la Windows roi ve icon mac dinh cua Electron (nguyen tu).
//
// Chay: node tools/make-ico.js            -> ghi file
//       node tools/make-ico.js --check    -> chi kiem tra, exit 1 neu thieu kich thuoc
const fs = require('node:fs');
const path = require('node:path');

const SIZES = [16, 32, 48, 64, 128, 256];
const assets = path.resolve(__dirname, '..', 'src', 'renderer', 'assets');
// Logo goc: ban PNG 512 px (nguon that, dung trong Hub). 256 chi la du phong.
const SOURCES = [path.join(assets, 'miti-512.png'), path.join(assets, 'miti-256.png')];
const OUT = path.join(assets, 'miti.ico');

function sourcePng() {
  for (const p of SOURCES) if (fs.existsSync(p)) return p;
  throw new Error('Khong tim thay logo goc: ' + SOURCES.join(' | '));
}

// Doc header ICO de biet file that su chua nhung khung nao (khong doan).
function readIcoSizes(buf) {
  if (!buf || buf.length < 6) return [];
  if (buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return [];
  const count = buf.readUInt16LE(4);
  const out = [];
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16;
    if (o + 16 > buf.length) break;
    const w = buf[o] === 0 ? 256 : buf[o];
    const h = buf[o + 1] === 0 ? 256 : buf[o + 1];
    out.push({
      width: w,
      height: h,
      bpp: buf.readUInt16LE(o + 6),
      bytes: buf.readUInt32LE(o + 8),
      offset: buf.readUInt32LE(o + 12),
    });
  }
  return out;
}

// Moi khung phai la anh that, nam trong file, va dai dung bang bytes ghi trong thu muc.
function verifyIco(buf) {
  const frames = readIcoSizes(buf);
  const problems = [];
  for (const s of SIZES) {
    if (!frames.some((f) => f.width === s && f.height === s)) problems.push('thieu khung ' + s + 'x' + s);
  }
  for (const f of frames) {
    if (f.offset + f.bytes > buf.length) problems.push('khung ' + f.width + ' tran file');
    if (f.bytes < 64) problems.push('khung ' + f.width + ' qua nho (' + f.bytes + ' bytes)');
  }
  return { frames, problems };
}

async function build() {
  const sharp = require('sharp');
  const pngToIco = (await import('png-to-ico')).default;
  const src = sourcePng();
  const meta = await sharp(src).metadata();
  if (meta.width !== meta.height) throw new Error('Logo goc phai vuong, dang ' + meta.width + 'x' + meta.height);

  const pngs = [];
  for (const size of SIZES) {
    // Ha kich thuoc that bang libvips; nen trong suot de khung nho khong bi vien den.
    const buf = await sharp(src)
      .resize(size, size, { kernel: 'lanczos3', fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ compressionLevel: 9, adaptiveFiltering: true })
      .toBuffer();
    const check = await sharp(buf).metadata();
    if (check.width !== size || check.height !== size) throw new Error('Khung ' + size + ' sai kich thuoc');
    pngs.push(buf);
  }

  const ico = await pngToIco(pngs);
  const { problems } = verifyIco(ico);
  if (problems.length) throw new Error('ICO sinh ra khong hop le: ' + problems.join('; '));
  fs.writeFileSync(OUT, ico);
  return { src, ico };
}

(async () => {
  const checkOnly = process.argv.includes('--check');

  if (checkOnly) {
    const exists = fs.existsSync(OUT);
    const buf = exists ? fs.readFileSync(OUT) : null;
    const { frames, problems } = verifyIco(buf || Buffer.alloc(0));
    const ok = exists && problems.length === 0;
    process.stdout.write(JSON.stringify({
      ok,
      file: OUT,
      bytes: buf ? buf.length : 0,
      sizes: frames.map((f) => f.width),
      problems,
    }, null, 2) + '\n');
    process.exit(ok ? 0 : 1);
  }

  const { src, ico } = await build();
  const { frames } = verifyIco(ico);
  process.stdout.write(JSON.stringify({
    ok: true,
    source: path.basename(src),
    file: OUT,
    bytes: ico.length,
    frames: frames.map((f) => f.width + 'x' + f.height + '@' + f.bpp + 'bpp/' + f.bytes + 'B'),
  }, null, 2) + '\n');
})().catch((e) => { console.error(String((e && e.stack) || e)); process.exit(1); });
