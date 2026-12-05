'use strict';
// Chup anh tung tab cua Hub de nhin bang mat (khong phai test logic).
// Chay: npx electron tools/shot-hub.js [thu-muc-ra]
// Dung cau noi gia (tools/hub-stub-preload.js) nen khong can app that dang chay.

const path = require('path');
const fs = require('fs');
const os = require('os');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
const outDir = process.argv[2] || path.join(os.tmpdir(), 'miti-hub-shots');
const TABS = ['dictation', 'transform', 'dictionary', 'typing', 'voice', 'settings'];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const w = new BrowserWindow({
    // Phai show that: cua so an bi throttle animation/compositor nen anh chup bi lech mot nhip
    // (tab dang chon hien sai). Anh chi de nhin bang mat nen hien len trong 1-2 giay la chap nhan.
    show: true,
    width: 1360,
    height: 900,
    webPreferences: {
      preload: path.join(__dirname, 'hub-stub-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      partition: 'miti-shot-hub',
      // Cua so an van phai chay CSS transition, neu khong tab dang chon se bi ket o trang thai cu.
      backgroundThrottling: false,
    },
  });
  await w.loadFile(path.join(root, 'src', 'renderer', 'hub', 'index.html'));
  await sleep(900);

  for (const key of TABS) {
    await w.webContents.executeJavaScript(`document.querySelector('.nav-btn[data-tab="${key}"]').click()`, true);
    await sleep(650);
    const img = await w.webContents.capturePage();
    const file = path.join(outDir, 'hub-' + key + '.png');
    fs.writeFileSync(file, img.toPNG());
    process.stdout.write(file + '\n');
  }
  try { w.destroy(); } catch {}
  app.exit(0);
});
