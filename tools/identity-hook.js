'use strict';
// [FIX-EXE-IDENTITY] Diem moc chi dung LUC BUILD (khong bao gio chay trong app da dong goi).
//
// electron-builder khong co hook nao chay SAU buoc sua resource cua no:
//   platformPackager.doPack():
//     emitAfterPack(...)        <- hook `afterPack` cua ta
//     framework.afterPack(...)
//     doAddElectronFuses(...)
//     doSignAfterPack(...)      <- signApp -> signAndEditResources, ham nay tu dat
//                                  OriginalFilename = "" (winPackager.js:145)
//
// Nen ta bao `WinPackager.prototype.signApp` mot lan trong tien trinh build: chay xong viec goc
// (sua resource + ky) thi ghi lai danh tinh MiTi Flow. `tools/after-pack.js` van giu nguyen luot
// chay sau `afterPack` lam luoi an toan cho truong hop khong co buoc sua resource nao chay.
const afterPack = require('./after-pack');

let installed = false;

function install() {
  if (installed) return true;
  let WinPackager;
  try {
    ({ WinPackager } = require('app-builder-lib/out/winPackager'));
  } catch {
    try {
      ({ WinPackager } = require('app-builder-lib/out/winPackager.js'));
    } catch {
      return false;
    }
  }
  if (!WinPackager || !WinPackager.prototype || WinPackager.prototype.__mitiIdentityPatched) return true;

  const original = WinPackager.prototype.signApp;
  if (typeof original !== 'function') return false;

  WinPackager.prototype.signApp = async function signAppWithMitiIdentity(packContext, isAsar) {
    const didSign = await original.call(this, packContext, isAsar);
    // Chi khi electron-builder thuc su sua resource (khong bi tat bang `signAndEditExecutable: false`).
    const opts = this.platformSpecificBuildOptions || {};
    if (opts.signAndEditExecutable === false) return didSign;
    if (!packContext || packContext.electronPlatformName !== 'win32') return didSign;
    await afterPack.writeIdentity({
      electronPlatformName: 'win32',
      appOutDir: packContext.appOutDir,
      packager: this,
    }, 'afterSignApp');
    return didSign;
  };
  Object.defineProperty(WinPackager.prototype, '__mitiIdentityPatched', { value: true, enumerable: false });
  installed = true;
  return true;
}

module.exports = { install };
