'use strict';
// [CHANG-2] Kiem tra Hub: nap src/renderer/hub/index.html voi cau noi mitiApi gia, roi do DOM.
// [UI6TAB] Bo cuc 6 muc: 5 muc chuc nang o #rail-nav + "Cai dat" ghim day (.rail-bottom).
// Moi tab duoc bam THAT va kiem tra:
//   - tieu de topbar doi dung
//   - co >= 2 the noi dung (tab khong bi rong)
//   - co chu khoa dac trung cua tab do (de bat truong hop trang render nhung sai noi dung)
//   - cum phim tat o goc phai topbar (#topbar-actions) co noi dung that
// Chay: npm run check:hub

const path = require('path');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
const failures = [];

function check(ok, label, detail) {
  if (!ok) failures.push(label + (detail ? ': ' + detail : ''));
  return ok;
}

const js = (w, expr) => w.webContents.executeJavaScript(expr, true);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const TABS = [
  { key: 'dictation', title: 'Đọc chính tả & Nhật ký', needles: ['Lịch sử', 'Thống kê'], banner: true },
  { key: 'transform', title: 'Biến đổi & Prompt', needles: ['Polish', 'Kỹ Sư Prompt', 'Auto Apply', 'Gemini'], banner: true },
  { key: 'dictionary', title: 'Từ điển & Tự sửa', needles: ['Từ điển', 'Raw_Rescue', 'Đoạn mã'] },
  { key: 'typing', title: 'Gõ chữ & Radial', needles: ['Telex', 'Space × 2', 'Radial Menu'] },
  { key: 'voice', title: 'Giọng nói & Micro', needles: ['Micrô', 'Whisper', 'Riêng tư'], noNeedles: ['Lịch sử nhận giọng'] },
  { key: 'settings', title: 'Cài đặt', needles: ['Muse', 'Gemini', 'Log'] },
];

const WANT_KEYS = TABS.map(t => t.key).join(',');

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const errors = [];
  const w = new BrowserWindow({
    show: false,
    width: 1080,
    height: 760,
    webPreferences: {
      preload: path.join(__dirname, 'hub-stub-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      partition: 'miti-check-hub',
    },
  });
  w.webContents.on('console-message', (_ev, level, message) => {
    if (level >= 2) errors.push(String(message).slice(0, 300));
  });
  w.webContents.on('did-fail-load', (_ev, code, desc, url, isMain) => {
    if (isMain) errors.push('fail-load:' + code + ' ' + desc);
  });
  w.webContents.on('render-process-gone', (_ev, d) => errors.push('render-gone:' + ((d && d.reason) || '?')));

  const report = { tabs: {} };
  try {
    await w.loadFile(path.join(root, 'src', 'renderer', 'hub', 'index.html'));
    await sleep(900);

    // ---------- Khung dieu huong ----------
    report.navTabs = await js(w, 'document.querySelectorAll("#rail-nav .nav-btn").length');
    check(report.navTabs === 5, 'hub: expected exactly 5 functional nav tabs', String(report.navTabs));
    report.bottomTabs = await js(w, 'document.querySelectorAll(".rail-bottom .nav-btn").length');
    check(report.bottomTabs === 1, 'hub: expected exactly 1 pinned bottom tab (Cài đặt)', String(report.bottomTabs));

    report.navKeys = await js(w, `[
      ...document.querySelectorAll('#rail-nav .nav-btn, .rail-bottom .nav-btn')
    ].map(b=>b.getAttribute("data-tab")).join(",")`);
    check(report.navKeys === WANT_KEYS, 'hub: nav tab order/keys wrong', report.navKeys + ' != ' + WANT_KEYS);

    report.tabLabels = await js(w, `[
      ...document.querySelectorAll('#rail-nav .nav-label, .rail-bottom .nav-label')
    ].map(n=>n.textContent.trim()).join(" | ")`);
    for (const t of TABS) {
      check(report.tabLabels.includes(t.title), 'hub: tab label missing «' + t.title + '»', report.tabLabels);
    }
    check(!/Đọc & Sửa giọng nói|Viết & Sửa chữ/.test(report.tabLabels), 'hub: old 2-tab labels still present', report.tabLabels);

    // ---------- Topbar: khong con nut vien thuoc rong, co cum phim tat ----------
    report.emptyPill = await js(w, `[...document.querySelectorAll('.topbar .topbar-right > *')]
      .filter(n => n.tagName === 'BUTTON' && !n.textContent.trim() && !n.querySelector('svg')).length`);
    check(report.emptyPill === 0, 'hub: topbar still has an empty pill button', String(report.emptyPill));

    report.titleHasBorder = await js(w, `getComputedStyle(document.querySelector('.topbar')).borderBottomWidth`);
    check(report.titleHasBorder !== '0px', 'hub: topbar must keep a bottom border for contrast', String(report.titleHasBorder));

    // ---------- Footer trang thai (giu nguyen) ----------
    report.statusbar = await js(w, `JSON.stringify({
      privacy: !!document.getElementById('privacy-toggle'),
      lights: document.querySelectorAll('.lights .light').length,
      login: !!document.getElementById('muse-login-btn'),
      settings: !!document.getElementById('settings-btn'),
      help: !!document.querySelector('[data-testid="miti-help"], #help-btn'),
    })`);
    const sb = JSON.parse(report.statusbar);
    check(sb.privacy, 'hub: privacy toggle missing');
    check(sb.lights === 3, 'hub: expected 3 status lights', String(sb.lights));
    check(sb.login, 'hub: Muse login button missing');
    check(sb.settings, 'hub: settings button missing');
    check(!sb.help, 'hub: help button must not exist');

    // ---------- Bam that tung tab ----------
    for (const t of TABS) {
      await js(w, `document.querySelector('.nav-btn[data-tab="${t.key}"]').click()`);
      await sleep(520);
      const r = {};
      r.title = await js(w, 'document.getElementById("page-title").textContent.trim()');
      r.cards = await js(w, 'document.querySelectorAll("#page-root .card").length');
      r.text = await js(w, 'document.getElementById("page-root").textContent.replace(/\\s+/g," ").slice(0, 5000)');
      r.current = await js(w, `document.querySelector('.nav-btn[data-tab="${t.key}"]').getAttribute('aria-current')`);
      r.hasRoot = await js(w, '!!document.querySelector("#page-root .page-stack")');
      r.actions = await js(w, 'document.getElementById("topbar-actions").textContent.trim().length');
      r.banner = await js(w, 'document.querySelectorAll("#page-root .hero-banner").length');

      check(r.title === t.title, 'hub[' + t.key + ']: page title wrong', r.title + ' != ' + t.title);
      check(r.current === 'page', 'hub[' + t.key + ']: nav not marked current', String(r.current));
      check(r.hasRoot, 'hub[' + t.key + ']: page-stack missing');
      check(r.cards >= 2, 'hub[' + t.key + ']: too few cards rendered', String(r.cards));
      check(r.actions > 0, 'hub[' + t.key + ']: topbar quick-action cluster is empty', String(r.actions));
      if (t.banner) {
        check(r.banner === 1, 'hub[' + t.key + ']: illustration banner missing', String(r.banner));
      }
      for (const n of t.needles) {
        check(r.text.includes(n), 'hub[' + t.key + ']: missing «' + n + '»', '');
      }
      for (const n of (t.noNeedles || [])) {
        check(!r.text.includes(n), 'hub[' + t.key + ']: should not contain «' + n + '» here', '');
      }
      report.tabs[t.key] = { title: r.title, cards: r.cards, ariaCurrent: r.current, actions: r.actions, banner: r.banner };
    }

    // ---------- Alias cu van mo dung tab moi ----------
    report.alias = await js(w, `(function(){
      const R = window.MitiHubRouter;
      if (!R) return 'no-router';
      R.go('writing');
      return new Promise(res => setTimeout(() => res(document.getElementById('page-title').textContent.trim()), 400));
    })()`);
    check(report.alias === 'Gõ chữ & Radial', 'hub: alias "writing" must open typing tab', String(report.alias));

    report.aliasDict = await js(w, `(function(){
      window.MitiHubRouter.go('prompt');
      return new Promise(res => setTimeout(() => res(document.getElementById('page-title').textContent.trim()), 400));
    })()`);
    check(report.aliasDict === 'Biến đổi & Prompt', 'hub: alias "prompt" must open transform tab', String(report.aliasDict));

    // ---------- Modal Cai dat ----------
    await js(w, 'document.getElementById("settings-btn").click()');
    await sleep(250);
    report.settingsOpen = await js(w, '!document.getElementById("modal-backdrop").hidden');
    check(report.settingsOpen, 'hub: settings modal did not open');
    report.externalLinks = await js(w, 'document.querySelectorAll(\'#modal-box a[href^="http"]\').length');
    check(report.externalLinks === 0, 'hub: settings modal must not link outside', String(report.externalLinks));

    // ---------- Khong co link ngoai / script ngoai trong toan trang ----------
    report.remoteAssets = await js(w, `[
      ...document.querySelectorAll('script[src], link[href], img[src]')
    ].filter(n => /^(https?:)?\\/\\//.test(n.getAttribute('src') || n.getAttribute('href') || '')).length`);
    check(report.remoteAssets === 0, 'hub: must not load remote assets', String(report.remoteAssets));
  } catch (e) {
    failures.push('unexpected: ' + String((e && e.stack) || e));
  }

  report.errors = errors;
  check(errors.length === 0, 'hub: console errors', errors.join(' | '));

  const ok = failures.length === 0;
  process.stdout.write(JSON.stringify({ ok, failures, report }, null, 2) + '\n');
  try { w.destroy(); } catch {}
  app.exit(ok ? 0 : 1);
});
