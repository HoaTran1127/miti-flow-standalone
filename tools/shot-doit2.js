'use strict';
// Chụp đúng vùng UI mới của ĐợT 2: ASR models / Groq box (tab Voice) + Gemini backup + cold-start (tab Settings).
// Dùng stub preload; không cần app thật đang chạy.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
const outDir = process.argv[2] || path.join(os.tmpdir(), 'miti-doit2-shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.disableHardwareAcceleration();

async function shot(w, file, action) {
  if (action) await w.webContents.executeJavaScript(action, true);
  await sleep(700);
  const img = await w.webContents.capturePage();
  fs.writeFileSync(file, img.toPNG());
  process.stdout.write(file + '\n');
}

app.whenReady().then(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const w = new BrowserWindow({
    show: true,
    width: 1360,
    height: 1600,
    webPreferences: {
      preload: path.join(__dirname, 'hub-stub-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      partition: 'miti-shot-doit2',
      backgroundThrottling: false,
    },
  });
  await w.loadFile(path.join(root, 'src', 'renderer', 'hub', 'index.html'));
  await sleep(900);

  // Voice tab, cuộn xuống phần ASR models & Groq box.
  await w.webContents.executeJavaScript(`document.querySelector('.nav-btn[data-tab="voice"]').click()`, true);
  await sleep(600);
  await w.webContents.executeJavaScript(`document.querySelector('[data-testid="miti-asr-groq"]')?.scrollIntoView({ behavior: 'instant', block: 'center' }) || document.querySelector('.page-stack').scrollTo(0, 900)`, true);
  await shot(w, path.join(outDir, 'doit2-asr-models.png'));

  // Settings tab, cuộn xuống Gemini backup + cold-start Muse.
  await w.webContents.executeJavaScript(`document.querySelector('.nav-btn[data-tab="settings"]').click()`, true);
  await sleep(600);
  await w.webContents.executeJavaScript(`document.querySelector('[data-testid="miti-gemini-card"]')?.scrollIntoView({ behavior: 'instant', block: 'start' }) || document.querySelector('.page-stack').scrollTo(0, 120)`, true);
  await shot(w, path.join(outDir, 'doit2-settings-gemini.png'));
  await w.webContents.executeJavaScript(`document.querySelector('[data-testid="miti-muse-card"]')?.scrollIntoView({ behavior: 'instant', block: 'start' }) || document.querySelector('.page-stack').scrollTo(0, 0)`, true);
  await shot(w, path.join(outDir, 'doit2-settings-muse.png'));

  try { w.destroy(); } catch {}
  app.exit(0);
});
