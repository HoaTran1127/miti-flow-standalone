'use strict';
// [FIX-EXE-IDENTITY] Ghi CUNG icon + VersionInfo vao `MiTi Flow.exe` ngay sau khi electron-builder
// dong goi xong (hook `afterPack`).
//
// Vi sao can hook rieng du `win.icon` da dung:
//   1. electron-builder (app-builder-lib/out/winPackager.js) tu dat `OriginalFilename = ""` khi co
//      `internalName`, nen file .exe mang OriginalFilename rong -> mot so cho (Task Manager, Properties,
//      mot so shell extension) van doc ra ten cu.
//   2. Khi may Windows khong giai nen duoc goi `winCodeSign` (bi chan mang / antivirus khoa file), buoc
//      sua resource cua electron-builder bi bo qua hoan toan -> .exe giu nguyen ProductName "Electron",
//      icon nguyen tu, va taskbar hien "Electron".
// Hook nay chay SAU buoc do va ghi de bang `rcedit` (goi npm that, khong phu thuoc winCodeSign), nen
// ket qua khong con phu thuoc vao viec electron-builder co sua duoc resource hay khong.
//
// Ghi: icon (miti.ico da kich thuoc), ProductName, FileDescription, OriginalFilename, InternalName.
// Kiem lai ngay tai cho bang chinh `rcedit.exe --get-version-string`; sai thi nem loi de build that bai
// (khong bao gio "xong" trong im lang).

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const PRODUCT_NAME = 'MiTi Flow';
const EXE_NAME = 'MiTi Flow.exe';
const ICON_REL = path.join('src', 'renderer', 'assets', 'miti.ico');

function projectRoot(context) {
  const packager = context && context.packager;
  if (packager && packager.projectDir) return packager.projectDir;
  return path.resolve(__dirname, '..');
}

function exePathOf(context) {
  const appOutDir = context.appOutDir;
  const name = (context.packager && context.packager.appInfo && context.packager.appInfo.productFilename) || PRODUCT_NAME;
  return path.join(appOutDir, name + '.exe');
}

function rceditBinary() {
  const base = path.join(__dirname, '..', 'node_modules', 'rcedit', 'bin');
  const x64 = path.join(base, 'rcedit-x64.exe');
  if (fs.existsSync(x64)) return x64;
  const x86 = path.join(base, 'rcedit.exe');
  if (fs.existsSync(x86)) return x86;
  throw new Error('[after-pack] khong tim thay rcedit.exe trong node_modules/rcedit/bin');
}

// Doc lai dung nhung gi file .exe dang khai bao, bang chinh rcedit (khong doan, khong tin log).
// Cu phap rcedit: `rcedit <filename> --get-version-string <key>` — ten file dung TRUOC co, khong phai sau.
function readVersionString(exe, key) {
  try {
    const out = execFileSync(rceditBinary(), [exe, '--get-version-string', key], {
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
    });
    return String(out).trim();
  } catch (e) {
    return '';
  }
}

// So khung ICO trong file va so khung co mat nguyen van trong .exe (bang chung icon da nhung that).
function icoFrames(icoFile) {
  const buf = fs.readFileSync(icoFile);
  if (buf.length < 6 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return [];
  const count = buf.readUInt16LE(4);
  const frames = [];
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16;
    if (o + 16 > buf.length) break;
    const size = buf.readUInt32LE(o + 8);
    const off = buf.readUInt32LE(o + 12);
    if (off + size > buf.length) continue;
    frames.push({ px: buf[o] === 0 ? 256 : buf[o], bytes: buf.slice(off, off + size) });
  }
  return frames;
}

function framesInsideExe(exe, frames) {
  const bin = fs.readFileSync(exe);
  return frames.filter((f) => bin.indexOf(f.bytes) !== -1).map((f) => f.px);
}

// [FIX-ACL] Chromium chay renderer trong AppContainer (sandbox). Neu thu muc app khong cap quyen
// doc+thuc thi cho SID `ALL APPLICATION PACKAGES` (*S-1-15-2-1) thi cua so trang hien trang trang
// hoac thoat ngay khi mo, va chi sua duoc bang `icacls` tay. Buoc nay lap lai duoc (idempotent):
// grant lai quyen RX cho ca cay `win-unpacked` va DOC LAI ACL de xac nhan ACE da co mat that.
function ensureAppContainerAcl(appOutDir, phase) {
  if (process.platform !== 'win32') return;
  const sid = '*S-1-15-2-1';
  const grant = [appOutDir, '/grant', sid + ':(OI)(CI)(RX)', '/T'];
  let grantOut = '';
  try {
    grantOut = String(execFileSync('icacls', grant, { encoding: 'utf8', timeout: 180000, windowsHide: true }));
  } catch (e) {
    const detail = String((e && (e.stdout || e.stderr)) || '').trim().slice(0, 600);
    throw new Error('[after-pack] icacls grant ALL APPLICATION PACKAGES that bai (' + phase + '): ' +
      (detail || String((e && e.message) || e)));
  }
  const okLine = grantOut.split(/\r?\n/).map((l) => l.trim()).find((l) => /processed file:/i.test(l)) || '';
  const failed = /Failed processing (\d+) file/i.exec(grantOut);
  if (failed && Number(failed[1]) > 0) {
    throw new Error('[after-pack] icacls bao ' + failed[1] + ' file that bai (' + phase + '): ' + grantOut.slice(0, 600));
  }
  let readBack = '';
  try {
    readBack = String(execFileSync('icacls', [appOutDir], { encoding: 'utf8', timeout: 30000, windowsHide: true }));
  } catch (e) {
    throw new Error('[after-pack] khong doc lai duoc ACL cua ' + appOutDir + ': ' + String((e && e.message) || e));
  }
  const hasAce = /ALL APPLICATION PACKAGES/i.test(readBack) || /S-1-15-2-1/.test(readBack);
  if (!hasAce) {
    throw new Error('[after-pack] ACL thieu ALL APPLICATION PACKAGES sau icacls (' + phase + '): ' +
      readBack.split(/\r?\n/).slice(0, 12).join(' | '));
  }
  console.log('[after-pack:' + phase + '] ACL ' + sid + ':(OI)(CI)(RX) -> ' +
    (okLine || 'OK') + ' | doc lai: ALL APPLICATION PACKAGES da co quyen RX');
}

// Ghi icon + VersionInfo va kiem chung ngay tai cho. Dung chung cho ca hai luot chay
// (afterPack va sau signApp) de khong bao gio ket luan "xong" ma khong do lai file that.
async function writeIdentity(context, phase) {
  if (!context || context.electronPlatformName !== 'win32') return;

  const root = projectRoot(context);
  const exe = exePathOf(context);
  const ico = path.join(root, ICON_REL);

  if (!fs.existsSync(exe)) throw new Error('[after-pack] khong thay file exe: ' + exe);
  if (!fs.existsSync(ico)) throw new Error('[after-pack] khong thay icon: ' + ico);

  const frames = icoFrames(ico);
  if (frames.length < 6) throw new Error('[after-pack] miti.ico phai co du 6 khung, dang co ' + frames.length);

  const version = (context.packager && context.packager.appInfo && context.packager.appInfo.version) || '1.0.0';

  const { rcedit } = await import('rcedit');
  await rcedit(exe, {
    icon: ico,
    'file-version': version,
    'product-version': version,
    'version-string': {
      ProductName: PRODUCT_NAME,
      FileDescription: PRODUCT_NAME,
      OriginalFilename: EXE_NAME,
      InternalName: PRODUCT_NAME,
      CompanyName: PRODUCT_NAME,
      LegalCopyright: 'Copyright (c) 2026 ' + PRODUCT_NAME,
    },
  });

  // --- Kiem chung ngay tai cho: sai thi build that bai, khong de lot ra ban "Electron" ---
  const expected = {
    ProductName: PRODUCT_NAME,
    FileDescription: PRODUCT_NAME,
    OriginalFilename: EXE_NAME,
    InternalName: PRODUCT_NAME,
  };
  const problems = [];
  for (const [key, want] of Object.entries(expected)) {
    const got = readVersionString(exe, key);
    if (got !== want) problems.push(key + ' = "' + got + '" (can "' + want + '")');
  }
  const found = framesInsideExe(exe, frames);
  if (found.length !== frames.length) {
    problems.push('icon: chi thay ' + found.length + '/' + frames.length + ' khung trong exe');
  }
  if (problems.length) throw new Error('[after-pack] ghi resource that bai (' + phase + '): ' + problems.join('; '));

  console.log('[after-pack:' + phase + '] ' + path.basename(exe) + ' -> ProductName="' + PRODUCT_NAME +
    '" FileDescription="' + PRODUCT_NAME + '" OriginalFilename="' + EXE_NAME +
    '" InternalName="' + PRODUCT_NAME + '" icon=' + found.join('/') + 'px');

  // --- Cuoi cung: cap quyen AppContainer (Chromium sandbox) cho ca thu muc ban dong goi ---
  ensureAppContainerAcl(context.appOutDir, phase);
}

// LUOT 0 — hook `beforePack`: bao `WinPackager.signApp` de luot 2 chay duoc. Khong ghi file o day.
module.exports.beforePack = async function beforePack() {
  require('./identity-hook').install();
};

// LUOT 1 — hook `afterPack` (luc nay electron-builder CHUA sua resource).
module.exports.afterPack = async function afterPack(context) {
  await writeIdentity(context, 'afterPack');
};

// LUOT 2 — sau khi electron-builder sua resource + ky. Xem `tools/identity-hook.js`.
//
// Vi sao phai co luot nay (day chinh la goc cua loi "OriginalFilename rong"):
//   `platformPackager.doPack()` goi `emitAfterPack` (hook cua ta) TRUOC, roi moi goi
//   `doSignAfterPack` -> `signApp` -> `signAndEditResources`, va ham do tu dat
//   `versionStrings.OriginalFilename = ""` moi khi co `internalName`
//   (app-builder-lib/out/winPackager.js:145). Nghia la moi thu ta ghi o luot 1 bi luot sau ghi de.
// Neu may nay giai nen duoc `winCodeSign`, luot 2 ghi lai sau khi ky -> ket qua dung.
// Neu khong giai nen duoc, `signApp` khong chay va luot 1 van la ket qua cuoi cung.
module.exports.writeIdentity = writeIdentity;
module.exports.ensureAppContainerAcl = ensureAppContainerAcl;
