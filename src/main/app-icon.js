'use strict';
// [FIX-ICON] Mot nguon duy nhat cho icon cua MiTi Flow (taskbar, title bar, tray, cua so phu).
//
// Truoc day moi noi tu tim file mot kieu:
//   - `BrowserWindow` khong truyen `icon` -> khi chay dev (chua dong goi) Windows lay icon cua
//     `electron.exe` (icon nguyen tu mac dinh), con ban dong goi thi an theo .exe.
//   - `tray.js` tu thu `miti-mark.png` roi `miti.ico`.
// Nay tap trung o day, va phan biet ro dev / da dong goi:
//   - da dong goi: `extraResources` chep asset sang `<resources>\assets\` -> process.resourcesPath
//   - chay dev:    doc thang `src/renderer/assets/`
// `miti.ico` la file NHIEU KICH THUOC (16/32/48/64/128/256) do `tools/make-ico.js` sinh ra.

const fs = require('fs');
const path = require('path');
const { app, nativeImage } = require('electron');

function assetCandidates(name) {
  const out = [];
  if (process.resourcesPath) out.push(path.join(process.resourcesPath, 'assets', name));
  out.push(path.join(__dirname, '..', 'renderer', 'assets', name));
  if (app && typeof app.getAppPath === 'function') {
    try { out.push(path.join(app.getAppPath(), 'src', 'renderer', 'assets', name)); } catch {}
  }
  return out;
}

function assetPath(name) {
  for (const p of assetCandidates(name)) {
    try { if (p && fs.existsSync(p)) return p; } catch {}
  }
  return '';
}

// Duong dan .ico da kich thuoc. Tra '' neu thieu ca hai ban (khong bao gio crash).
function iconPath() {
  return assetPath('miti.ico');
}

// nativeImage de dung cho Tray / setIcon luc chay. Uu tien .ico (Windows chon dung co 16/32),
// thieu thi roi ve PNG goc roi moi den anh rong.
function iconImage() {
  const ico = iconPath();
  if (ico) {
    const img = nativeImage.createFromPath(ico);
    if (img && !img.isEmpty()) return img;
  }
  const png = assetPath('miti-mark.png');
  if (png) {
    const img = nativeImage.createFromPath(png);
    if (img && !img.isEmpty()) return img;
  }
  return nativeImage.createEmpty();
}

// Icon 16/32 cho khay he thong: Windows scale theo DPI, nen dua ban 32 px cho man hinh 200%.
function trayImage() {
  const ico = iconPath();
  if (ico) {
    const img = nativeImage.createFromPath(ico);
    if (img && !img.isEmpty()) return img;
  }
  const png = assetPath('miti-mark.png');
  if (png) {
    const img = nativeImage.createFromPath(png);
    if (img && !img.isEmpty()) return img.resize({ width: 16, height: 16 });
  }
  return nativeImage.createEmpty();
}

// [FIX-ICON] Kich thuoc that trong file .ico (doc header ICO, khong doan). Dung cho log khoi dong
// va cho test: chung minh Windows co du anh 16/32/48/64/128/256 de ve taskbar/title bar.
function icoSizes(file) {
  try {
    const buf = fs.readFileSync(file || iconPath());
    if (buf.length < 6 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return [];
    const count = buf.readUInt16LE(4);
    const out = [];
    for (let i = 0; i < count; i++) {
      const o = 6 + i * 16;
      if (o + 16 > buf.length) break;
      out.push(buf[o] === 0 ? 256 : buf[o]);
    }
    return out;
  } catch { return []; }
}

// Anh dung cho MOI cua so: uu tien .ico da kich thuoc, roi PNG goc, cuoi cung la anh rong.
function windowIcon() {
  return iconImage();
}

// Bao cao mot dong cho log/test (khong chua duong dan tuyet doi cua du lieu nguoi dung).
function summary() {
  const ico = iconPath();
  const img = iconImage();
  return {
    ico: ico ? path.basename(ico) : '',
    dir: ico ? path.basename(path.dirname(ico)) : '',
    sizes: icoSizes(ico),
    png: assetPath('miti-mark.png') ? 'miti-mark.png' : '',
    empty: !img || img.isEmpty(),
    size: img && !img.isEmpty() ? img.getSize() : null,
  };
}

module.exports = { iconPath, iconImage, trayImage, assetPath, windowIcon, icoSizes, summary };
