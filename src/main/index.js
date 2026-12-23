'use strict';

globalThis.__MITI_STANDALONE__ = true;

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, shell } = require('electron');

app.setName('MiTi Flow');
// [FIX-TASKBAR-AUMID] AppUserModelID rieng, co dinh, dat TRUOC khi tao bat ky cua so nao.
// Khong co AUMID (hoac AUMID doi giua cac lan chay) thi Windows gom nhom taskbar theo duong dan file
// .exe va lay ten/icon mac dinh cua Electron -> nut taskbar hien "Electron" + icon nguyen tu.
// Gia tri nay la danh tinh cua BAN STANDALONE (khac `build.appId` = "vn.miti.flow" dung cho bo cai
// NSIS); ten/icon hien thi tren taskbar van lay tu VersionInfo + icon da nhung trong .exe.
const APP_USER_MODEL_ID = 'com.mitiflow.standalone';
app.setAppUserModelId(APP_USER_MODEL_ID);
// Bang chung cho log khoi dong / test dong goi: AUMID da dat that (Electron khong co getter).
globalThis.__MITI_AUMID__ = APP_USER_MODEL_ID;
// [TEST-ISO] Cho phep chay ban dev/dong goi voi thu muc du lieu rieng (chi khi bien moi truong
// duoc dat). Dung cho integration test: khong doc/ghi vao profile that cua nguoi dung.
if (process.env.MITI_USER_DATA_DIR) {
  try { app.setPath('userData', path.resolve(process.env.MITI_USER_DATA_DIR)); } catch {}
}
try { app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required'); } catch {}

if (process.platform === 'win32') {
  process.env.APPDATA ||= app.getPath('appData');
  process.env.LOCALAPPDATA ||= path.join(app.getPath('home'), 'AppData', 'Local');
}

const quitRequested = process.argv.includes('--quit-app');
// [LAUNCH-AT-STARTUP] Windows Login Item chay lai dung .exe nay voi co `--autostart`;
// khi co co nay app chi vao khay, khong mo cua so Cai dat.
const autostartRequested = process.argv.includes('--autostart');
const AUTOSTART_ARGS = ['--autostart'];
// --import-legacy-history[=<path>]: nhap lich su CHI DOC tu flow.sqlite cua ban cu roi thoat.
const importLegacyArg = process.argv.find((a) => a === '--import-legacy-history' || a.startsWith('--import-legacy-history='));
const gotLock = app.requestSingleInstanceLock({ quitRequested });

if (!gotLock || quitRequested) {
  app.exit(0);
} else {
  const { MitiDatabase } = require('./db');
  const backend = require('./backend');
  const tray = require('./tray');
  const appIcon = require('./app-icon');
  const { MicCoordinator } = require('./mic-coordinator');

  const micCoordinator = new MicCoordinator();
  let db = null;
  let hubWin = null;
  let hubCreating = null;
  let quitPromise = null;
  let retentionTimer = null;

  function sendToHub(channel, payload) {
    if (hubWin && !hubWin.isDestroyed()) {
      try { hubWin.webContents.send(channel, payload); } catch {}
    }
  }

  async function openHubWindow(navOpts = null) {
    if (hubWin && !hubWin.isDestroyed()) {
      if (hubWin.isMinimized()) hubWin.restore();
      hubWin.show();
      hubWin.focus();
      if (navOpts && navOpts.page) {
        sendToHub('hub:openSettings', navOpts);
      }
      return hubWin;
    }
    if (hubCreating) return hubCreating;
    hubCreating = (async () => {
      const w = new BrowserWindow({
        width: 1120,
        height: 760,
        minWidth: 880,
        minHeight: 600,
        show: false,
        frame: false,
        backgroundColor: '#eef4f5',
        title: 'MiTi Flow',
        // [FIX-ICON] Icon cua so/taskbar. Thieu dong nay thi luc chay dev Windows lay icon cua
        // electron.exe (icon nguyen tu mac dinh), va ban dong goi chi an theo .exe.
        icon: appIcon.iconPath() || undefined,
        webPreferences: {
          preload: path.resolve(__dirname, '..', 'preload', 'hub-preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          allowRunningInsecureContent: false,
        },
      });
      w.on('close', (e) => {
        if (quitPromise) return;
        e.preventDefault();
        w.hide();
      });
      // [FIX-MOUSE-B] Chuot 4/5 (Back/Forward) tren cua so Hub chi de chon phim mic/go chu,
      // khong duoc dieu huong trang. Chan app-command de Chromium khong lui/len lich su.
      w.on('app-command', (e, command) => {
        if (command === 'browser-backward' || command === 'browser-forward') e.preventDefault();
      });
      w.on('closed', () => {
        if (hubWin === w) hubWin = null;
      });
      w.webContents.on('render-process-gone', () => {
        if (hubWin === w) hubWin = null;
        try { w.destroy(); } catch {}
      });
      await w.loadFile(path.resolve(__dirname, '..', 'renderer', 'hub', 'index.html'));
      hubWin = w;
      w.show();
      w.focus();
      if (navOpts && navOpts.page) {
        sendToHub('hub:openSettings', navOpts);
      }
      return w;
    })();
    try {
      return await hubCreating;
    } finally {
      hubCreating = null;
    }
  }

  // [UI5TAB] miti.sqlite la nguon THAT cua tu dien; store cua backend chi la ban chieu de
  // pin_worker (typingDictTables) va dictFix doc duoc. Truoc day ham nay chi day sqlite -> store,
  // nen ban cai dat moi (miti.sqlite rong) lam mat sach tu vua co trong store, va worker nhan
  // bang rong. Bay gio:
  //   1. dong co trong sqlite  -> ghi de ban chieu trong store
  //   2. dong chi co trong store (nap tu ban cu) -> nhap vao sqlite (mot lan, theo id)
  //   3. dong da xoa mem o mot ben -> xoa mem ca hai ben
  function syncDictionaryToStore() {
    if (!db) return;
    const s = backend.storeGet();
    s.dictionary = s.dictionary || {};
    let imported = 0;

    const live = db.listDictionary({ includeDeleted: true });
    const ids = new Set(live.map(r => r.id));

    // (2) Nhap tu store: chi khi sqlite chua co id do va dong con song.
    for (const [id, v] of Object.entries(s.dictionary)) {
      if (!v || v.is_deleted || v.is_snippet) continue;
      if (ids.has(id)) continue;
      const phrase = String(v.word || v.phrase || '').trim();
      if (!phrase) continue;
      try {
        db.upsertDictionary({
          id,
          phrase,
          replacement: v.replacement || null,
          isStarred: !!(v.is_starred ?? v.isStarred),
          manualEntry: true,
          frequencyUsed: Number(v.frequency_used ?? v.frequencyUsed ?? 0) || 0,
          source: v.source || 'legacy-store',
        });
        imported++;
      } catch {}
    }

    // (1) Chieu sqlite -> store (nguon that).
    const rows = imported ? db.listDictionary({ includeDeleted: true }) : live;
    for (const r of rows) {
      s.dictionary[r.id] = {
        id: r.id,
        word: r.phrase,
        phrase: r.phrase,
        replacement: r.replacement || '',
        is_deleted: !!r.isDeleted,
        is_snippet: !!r.isSnippet,
        is_starred: !!r.isStarred,
        manual_entry: !!r.manualEntry,
        frequency_used: r.frequencyUsed || 0,
        source: r.source || 'manual',
        created_at: r.createdAt,
        modified_at: r.modifiedAt,
      };
    }

    if (imported) {
      backend.storeSave();
      try { console.log('[dict] imported ' + imported + ' entries from store into miti.sqlite'); } catch {}
    }
  }

  function applyPrefsPatch(patch) {
    const chk = backend.accPrefsCheck(patch);
    if (chk.err) return { error: chk.err };
    const s = backend.storeGet();
    const mode0 = backend.accModeOf(s.prefs);
    Object.assign(s.prefs, chk.patch);
    backend.storeSave();
    if (backend.accIsPrivate()) backend.accPrivateCleanup();
    if (backend.accModeOf(s.prefs) !== mode0) {
      if (!backend.accIsPrivate()) void backend.typingDictSyncNow(false);
      sendToHub('miti:mode-changed', { mode: backend.accModeOf(s.prefs) });
    }
    tray.rebuild();
    return s.prefs;
  }

  // [LAUNCH-AT-STARTUP] Login Item that cua Windows. `process.defaultApp` = dang chay bang electron.exe
  // (dev): phai truyen them duong dan app thi muc khoi dong moi mo duoc; ban dong goi chi can `--autostart`.
  function loginItemOptions(openAtLogin) {
    const args = process.defaultApp ? [path.resolve(process.argv[1]), ...AUTOSTART_ARGS] : AUTOSTART_ARGS.slice();
    return { openAtLogin: !!openAtLogin, path: process.execPath, args };
  }
  function startupState() {
    try {
      const s = app.getLoginItemSettings(loginItemOptions(false));
      return { ok: true, enabled: !!s.openAtLogin, launchedAtLogin: !!s.wasOpenedAtLogin };
    } catch (e) {
      return { ok: false, enabled: false, error: String((e && e.message) || e) };
    }
  }

  function registerIpc() {
    ipcMain.handle('miti:muse', async (event, m) => {
      m = m || {};
      if (typeof m.op === 'string' && m.op.startsWith('correction-')) {
        const res = await backend.correctionIpc(event, m);
        tray.rebuild();
        return res;
      }
      if (m.op === 'show') {
        if (backend.accIsPrivate()) return { shown: false, mode: 'private' };
        await backend.showMuse();
        return { shown: true };
      }
      if (m.op === 'monitor') {
        return { open: backend.monToggle() };
      }
      if (m.op === 'prefs' && m.patch) {
        return applyPrefsPatch(m.patch);
      }
      return { ok: true };
    });

    // History IPCs
    ipcMain.handle('history:list', (_ev, opts = {}) => {
      if (!db) return [];
      return db.listHistory({
        archived: Boolean(opts.archived),
        limit: opts.limit || 100,
        offset: opts.offset || 0,
      });
    });

    ipcMain.handle('history:search', (_ev, opts = {}) => {
      if (!db) return [];
      return db.listHistory({
        search: String(opts.query || ''),
        archived: Boolean(opts.archived),
        limit: opts.limit || 100,
        offset: opts.offset || 0,
      });
    });

    ipcMain.handle('history:getAudio', (_ev, opts = {}) => {
      if (!db || !opts.transcriptEntityId) return null;
      const audio = db.getHistoryAudio(opts.transcriptEntityId);
      return audio ? { audio } : null;
    });

    // [DOIT3-7.4] Nhãn "Nguyên văn giọng đọc" cho corpus huấn luyện Whisper.
    // Toàn bộ đọc/ghi nằm trong thư mục dữ liệu riêng của MiTi Flow (xem `corpusDir()`
    // trong `src/main/backend.js` — `app.getPath('userData')/asr-train/corpus`).
    ipcMain.handle('corpus:get', (_ev, opts = {}) => backend.corpusGet(String((opts && opts.id) || '')));
    ipcMain.handle('corpus:stats', () => backend.corpusStats());
    ipcMain.handle('corpus:save', (_ev, payload = {}) => backend.corpusSave(payload || {}));

    ipcMain.handle('history:archive', (_ev, opts = {}) => {
      if (!db || !opts.transcriptEntityId) return { ok: false };
      const ok = db.setHistoryArchived(opts.transcriptEntityId, Boolean(opts.archived));
      sendToHub('history:needsUpdate', {});
      return { ok };
    });

    ipcMain.handle('history:delete', (_ev, opts = {}) => {
      if (!db || !opts.transcriptEntityId) return { ok: false };
      const ok = db.deleteHistory(opts.transcriptEntityId);
      sendToHub('history:needsUpdate', {});
      return { ok };
    });

    ipcMain.handle('history:deleteAll', () => {
      if (!db) return { ok: false };
      const count = db.deleteAllHistory();
      sendToHub('history:needsUpdate', {});
      return { ok: true, count };
    });

    ipcMain.handle('history:retry', async (_ev, opts = {}) => {
      if (!db || !opts.transcriptEntityId) return { ok: false, error: 'missing-id' };
      const audio = db.getHistoryAudio(opts.transcriptEntityId);
      if (!audio) return { ok: false, error: 'audio-missing' };
      try {
        const prefs = backend.storeGet().prefs || {};
        const r = await backend.transcribeAudio({
          audio: audio.toString('base64'),
          language: prefs.asrLang || 'vi',
          context: { dictionary_context: [] },
        });
        if (!r || !r.text) return { ok: false, error: 'empty' };
        db.updateHistoryCorrection(opts.transcriptEntityId, {
          status: 'formatted',
          formattedText: r.text,
        });
        sendToHub('history:needsUpdate', {});
        return { ok: true, text: r.text };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    });

    // Nhập lịch sử CHỈ ĐỌC từ flow.sqlite của bản cũ (không sửa file nguồn).
    ipcMain.handle('history:importLegacy', (_ev, opts = {}) => {
      if (!db) return { ok: false, error: 'unavailable' };
      try {
        const res = db.importLegacyHistory(opts && opts.path ? String(opts.path) : null);
        if (res && res.ok) sendToHub('history:needsUpdate', {});
        return res;
      } catch (e) {
        return { ok: false, error: 'import-failed', detail: String((e && e.message) || e) };
      }
    });

    ipcMain.handle('history:export', () => {      if (!db) return { ok: false };
      try {
        const rows = db.listHistory({ includeArchived: true, limit: 500 });
        const dir = path.join(app.getPath('userData'), 'exports');
        fs.mkdirSync(dir, { recursive: true });
        const outFile = path.join(dir, `miti-history-${Date.now()}.json`);
        fs.writeFileSync(outFile, JSON.stringify(rows, null, 2), 'utf8');
        return { ok: true, path: outFile, count: rows.length };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    });

    // Dictionary IPCs
    ipcMain.handle('dictionary:list', (_ev, opts = {}) => {
      if (!db) return [];
      return db.listDictionary({ isSnippet: opts.isSnippet });
    });

    ipcMain.handle('dictionary:upsert', (_ev, item = {}) => {
      if (!db) return { error: 'unavailable' };
      try {
        const row = db.upsertDictionary(item);
        syncDictionaryToStore();
        backend.storeSave();
        sendToHub('dictionary:needsUpdate', {});
        return row;
      } catch (e) {
        return { error: String((e && e.message) || e) };
      }
    });

    ipcMain.handle('dictionary:delete', (_ev, opts = {}) => {
      if (!db || !opts.id) return { ok: false };
      const ok = db.deleteDictionary(opts.id);
      syncDictionaryToStore();
      backend.storeSave();
      sendToHub('dictionary:needsUpdate', {});
      return { ok };
    });

    ipcMain.handle('dictionary:star', (_ev, opts = {}) => {
      if (!db || !opts.id) return { ok: false };
      const ok = db.starDictionary(opts.id, Boolean(opts.isStarred));
      syncDictionaryToStore();
      backend.storeSave();
      sendToHub('dictionary:needsUpdate', {});
      return { ok };
    });

    // Insights IPCs
    ipcMain.handle('insights:stats', () => backend.insightsStats());
    ipcMain.handle('insights:get', () => backend.insightsStats());
    ipcMain.handle('insights:heatmap', (_ev, opts = {}) => backend.insightsHeatmap(opts.since, opts.until));

    // Settings IPCs
    ipcMain.handle('settings:getMainState', () => ({
      prefs: backend.storeGet().prefs,
      profile: backend.readLocalProfile(),
      mode: backend.accModeOf(backend.storeGet().prefs),
      shortcuts: micCoordinator.getSettings(),
    }));

    ipcMain.handle('settings:setPrefs', (_ev, patch = {}) => applyPrefsPatch(patch));
    ipcMain.handle('settings:getShortcuts', () => micCoordinator.getSettings());
    ipcMain.handle('settings:setShortcuts', (_ev, patch = {}) => micCoordinator.saveSettings(patch));
    ipcMain.handle('settings:getAudioDevices', () => micCoordinator.listAudioDevices());
    ipcMain.handle('settings:setAudioDevice', (_ev, opts = {}) => micCoordinator.saveSettings({ deviceId: opts.deviceId }));
    // [LAUNCH-AT-STARTUP] Doc trang thai THAT tu Windows; ghi thi dat/go Login Item roi doc lai
    // de tra ve dung cai he thong da ap (khong tin gia tri minh vua gui).
    ipcMain.handle('settings:getStartup', () => startupState());
    ipcMain.handle('settings:setStartup', (_ev, opts = {}) => {
      const enabled = !!opts.enabled;
      try {
        app.setLoginItemSettings(loginItemOptions(enabled));
      } catch (e) {
        return { ok: false, enabled: false, error: String((e && e.message) || e) };
      }
      try { if (db) db.setMeta('launchAtStartup', enabled ? '1' : '0'); } catch {}
      return startupState();
    });
    // [DOIT2] Ô Key Recorder đang chờ bấm phím → tạm ngắt hook nền (`micwatch` + `typingmanualscope`).
    // Chỉ bật/tắt cờ, không ghi file, không đổi tổ hợp đang lưu. Phục hồi ngay khi ghi xong / blur.
    ipcMain.on('hotkeys:capture', (_ev, payload = {}) => {
      try { backend.setHotkeyCapture(!!payload.active); } catch {}
    });

    // App IPCs
    ipcMain.handle('app:getVersion', () => app.getVersion());
    ipcMain.handle('app:openMuse', async () => {
      if (backend.accIsPrivate()) return { shown: false, mode: 'private' };
      await backend.showMuse();
      return { shown: true };
    });
    ipcMain.handle('app:toggleMonitor', () => ({ open: backend.monToggle() }));
    ipcMain.handle('app:openExternal', (_ev, url) => {
      const raw = String(url || '');
      if (/^https?:\/\//i.test(raw)) return shell.openExternal(raw);
      return Promise.resolve();
    });
    ipcMain.handle('app:quit', () => {
      void gracefulQuit('ipc-quit');
      return { ok: true };
    });
    ipcMain.handle('app:windowAction', (_ev, action) => {
      if (!hubWin || hubWin.isDestroyed()) return { ok: false };
      if (action === 'minimize') hubWin.minimize();
      else if (action === 'maximize') {
        if (hubWin.isMaximized()) hubWin.unmaximize();
        else hubWin.maximize();
      } else if (action === 'close') hubWin.hide();
      return { ok: true };
    });

    // Overlay / Radial IPCs
    ipcMain.handle('overlay:action', (_ev, payload = {}) => {
      return backend.accReviewAction(String(payload.id || ''), String(payload.action || ''));
    });
    ipcMain.handle('overlay:uiEvent', (_ev, payload = {}) => {
      if (payload.type === 'transparency' && !backend.accPrefsCheck({ accOverlayTransparency: payload.value }).err) {
        backend.storeGet().prefs.accOverlayTransparency = payload.value;
        backend.storeSave();
      }
      return { ok: true };
    });
    ipcMain.handle('radial:uiEvent', async (_ev, payload = {}) => {
      if (payload.type === 'close') backend.radialHide('ipc');
      else if (payload.type === 'op' && payload.payload) await backend.radialUiOp(payload.payload);
      return { ok: true };
    });

    // Mic Capture window IPCs
    ipcMain.on('dictation:audioChunk', (_ev, payload) => {
      micCoordinator.handleAudioChunk(payload);
    });
    ipcMain.on('dictation:recordingDone', (_ev, payload) => {
      micCoordinator.handleRecordingDone(payload);
    });
    ipcMain.on('dictation:micAcquisitionFailed', (_ev, payload) => {
      micCoordinator.handleRecordingDone({ ...(payload || {}), error: (payload && payload.error) || 'mic-failed' });
    });

    registerTabIpc();
  }

  // =====================================================================================
  // [UI5TAB] Duong noi rieng cho 5 tab. Moi kenh tra loi NGAY ket qua thuc (khong fire-and-
  // forget), va day thay doi xuong worker/backend ngay trong cung mot luot bam — khong khoi
  // dong lai app. Ba lop duoc lam moi:
  //   1. miti.sqlite  (qua `db`, ghi truoc de khong mat khi tat app)
  //   2. bo nho + file cua backend (`storeSave`, `radialSave`, `saveTypingSettings`)
  //   3. worker dang chay (`syncTypingDict` -> bảng gõ; `shimmerSync` -> shimmer; `radialSync`)
  // =====================================================================================
  function liveTypingDict() {
    try { return backend.syncTypingDict(); } catch { return Promise.resolve({ ok: false }); }
  }

  // [UI6TAB] The prompt mac dinh nam o db.js (DEFAULT_PROMPT_CARDS) va duoc tao ngay trong
  // MitiDatabase.open() -> khong con phu thuoc thu tu khoi tao IPC.

  // Cho cam provider: 'muse' la duong chay that; 'gemini' da co slot + model de sau nay noi
  // thang vao luong viet/toi uu prompt (chi luu lua chon, khong gui mang o che do Rieng tu).
  const PROMPT_PROVIDERS = [
    { id: 'muse', label: 'Muse VM', note: 'Đang chạy thật — sửa câu qua phiên Muse đã đăng nhập.' },
    { id: 'gemini', label: 'Gemini', note: 'Slot sẵn sàng: chọn model để cắm luồng viết/tối ưu prompt sau này.' },
  ];

  function seedPromptCards() {
    if (!db) return;
    try { db.ensurePromptCards(); } catch {}
  }

  function registerTabIpc() {
    // ---------- Tab 1: Giọng nói & Micro ----------
    ipcMain.handle('voice:state', () => {
      const prefs = backend.storeGet().prefs || {};
      const asr = backend.asrModelsPublic();
      // [FIX-MOUSE] `micWatch` = worker THAT SU dang poll nhung VK nao. Chi DOC: lay tu ban ghi
      // cuoi cung ma `micwatch` tra ve, KHONG gui lenh moi (gui `micwatch` voi key rong se go binding).
      const micWatch = typeof micCoordinator.lastMicWatch === 'function' ? micCoordinator.lastMicWatch() : null;
      return { prefs, shortcuts: micCoordinator.getSettings(), asr, mode: backend.accModeOf(prefs), micWatch };
    });

    ipcMain.handle('voice:micProbe', async (_ev, opts = {}) => {
      const r = await micCoordinator.probeMic({ seconds: opts.seconds || 3, deviceId: opts.deviceId || null });
      return r;
    });

    // ---------- Tab 2: Gõ chữ & Telex ----------
    ipcMain.handle('typing:state', () => ({
      writing: backend.writingSettingsPublic(),
      radial: backend.radialPublic(),
      private: backend.accIsPrivate(),
    }));

    // Space×2 / Telex / Shimmer (cung mot patch, cung mot duong luu).
    ipcMain.handle('typing:save', async (_ev, opts = {}) => {
      const patch = (opts && opts.patch) || {};
      const r = await backend.writingSettingsSave(patch);
      if (r && r.error) return r;
      // writingSettingsSave da goi shimmerSync + typingWake ben trong nen worker nhan ngay.
      let shimmer = null;
      try { shimmer = backend.shimmerSyncPublic(); } catch {}
      return { ok: true, writing: backend.writingSettingsPublic(), radial: backend.radialPublic(), shimmer };
    });

    ipcMain.handle('typing:radialSave', (_ev, opts = {}) => {
      const r = backend.radialSave((opts && opts.settings) || {});
      if (r && r.error) return r;
      return { ok: true, radial: backend.radialPublic() };
    });

    // ---------- Tab 3: Từ điển & Tự sửa ----------
    ipcMain.handle('dict:state', () => {
      const rows = db ? db.listDictionary({ isSnippet: false }) : [];
      const items = rows.map(r => Object.assign({}, r, { points: backend.dictPoints(r) }));
      let swaps = { suggest: [], active: [] };
      try { swaps = backend.swapsPublic(); } catch {}
      const tw = backend.writingSettingsPublic();
      let sync = null;
      try { sync = backend.typingDictSnapshot(); } catch {}
      return { items, swaps, private: backend.accIsPrivate(), typingDict: tw.typingDict,
        telexRetro: tw.telexRetro, sync };
    });

    ipcMain.handle('dict:upsert', async (_ev, item = {}) => {
      if (!db) return { error: 'unavailable' };
      try {
        const phrase = String(item.phrase || item.word || '').trim();
        const prev = db.listDictionary({ includeDeleted: true }).find(r => (item.id && r.id === String(item.id)) || (!item.id && r.phrase === phrase)) || null;
        const row = db.upsertDictionary(item);
        let pair = null, pairError = '';
        syncDictionaryToStore();
        backend.storeSave();
        // [MANUAL-PAIR] Both sides filled: force "tự sửa khi bấm Space" (default ON) for typing swaps.
        if (row && !row.isSnippet) {
          const to = String(row.replacement || '').trim();
          if (to) {
            pair = backend.typingDictManualPair(row.phrase, to, item.autoPair !== false);
            if (pair && pair.error) pairError = pair.error;
          } else if (prev && prev.replacement) backend.typingDictManualPair(prev.phrase, prev.replacement, false);
        }
        await liveTypingDict();
        sendToHub('dictionary:needsUpdate', {});
        return { ok: true, item: row ? Object.assign({}, row, { points: backend.dictPoints(row) }) : null, pair, pairError };
      } catch (e) {
        return { error: String((e && e.message) || e) };
      }
    });

    ipcMain.handle('dict:delete', async (_ev, opts = {}) => {
      if (!db || !opts.id) return { ok: false, error: 'missing-id' };
      const prev = db.listDictionary({ includeDeleted: true }).find(r => r.id === String(opts.id)) || null;
      const ok = db.deleteDictionary(opts.id);
      if (ok && prev && !prev.isSnippet && prev.replacement) backend.typingDictManualPair(prev.phrase, prev.replacement, false);
      syncDictionaryToStore();
      backend.storeSave();
      await liveTypingDict();
      sendToHub('dictionary:needsUpdate', {});
      return { ok };
    });

    // [MANUAL-PAIR] Bật/tắt "tự sửa" cho một mục đã có đủ 2 vế, áp dụng ngay xuống worker.
    ipcMain.handle('dict:autoPair', async (_ev, opts = {}) => {
      if (!db) return { error: 'unavailable' };
      const row = db.listDictionary({ includeDeleted: true }).find(r => r.id === String(opts.id || '')) || null;
      if (!row || row.isDeleted || row.isSnippet) return { error: 'not-found' };
      const to = String(row.replacement || '').trim();
      if (!to) return { error: 'no-replacement' };
      const r = backend.typingDictManualPair(row.phrase, to, !!opts.on);
      if (r && r.error) return r;
      backend.storeSave();
      await liveTypingDict();
      sendToHub('dictionary:needsUpdate', {});
      return { ok: true, on: !!(r && r.on), item: Object.assign({}, row, { points: backend.dictPoints(row) }) };
    });

    ipcMain.handle('dict:star', async (_ev, opts = {}) => {
      if (!db || !opts.id) return { ok: false, error: 'missing-id' };
      const ok = db.starDictionary(opts.id, Boolean(opts.isStarred));
      syncDictionaryToStore();
      backend.storeSave();
      await liveTypingDict();
      sendToHub('dictionary:needsUpdate', {});
      return { ok };
    });

    ipcMain.handle('dict:swapAct', async (_ev, opts = {}) => {
      const r = backend.swapsAct(opts || {});
      if (r && r.error) return r;
      await liveTypingDict();
      let swaps = { suggest: [], active: [] };
      try { swaps = backend.swapsPublic(); } catch {}
      return { ok: true, swaps };
    });

    ipcMain.handle('dict:rawRescue', async (_ev, opts = {}) => {
      // Raw_Rescue = co che cua worker: viet lai tu Telex thanh tieng Viet hop le khi cu phap sai.
      // Bat/tat di qua `typingRetro` (Telex lui) + `typingDict` (tu sua), roi day xuong worker ngay.
      const enable = !!(opts && opts.enabled);
      const r = backend.saveTypingSettings({ telexRetro: enable });
      if (r && r.error) return r;
      await backend.typingWake(0);
      return { ok: true, writing: backend.writingSettingsPublic() };
    });

    // [UI6TAB] "Đoạn mã" (Snippets): cùng bảng Dictionary nhưng isSnippet = 1. Ghi vẫn đi qua
    // dict:upsert / dict:delete nên không cần đường ghi riêng.
    ipcMain.handle('dict:snippets', () => {
      if (!db) return { ok: false, error: 'unavailable', items: [] };
      try {
        return { ok: true, items: db.listDictionary({ isSnippet: true }) };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e), items: [] };
      }
    });

    // ---------- Tab 4: Prompt & AI ----------
    ipcMain.handle('prompt:catalog', () => backend.promptCatalog());
    ipcMain.handle('prompt:get', (_ev, opts = {}) => backend.promptGet(opts || {}));
    ipcMain.handle('prompt:save', (_ev, opts = {}) => backend.promptSave(opts || {}));
    ipcMain.handle('prompt:reset', (_ev, opts = {}) => backend.promptReset(opts || {}));
    ipcMain.handle('prompt:preview', (_ev, opts = {}) => backend.promptSafePreview(opts || {}));

    // [UI6TAB] The prompt luu trong miti.sqlite (bang PromptCard). Builtin tro vao slot that
    // cua prompt-overrides.json; custom la noi dung nguoi dung tu viet. `provider` la cho cam
    // san Gemini: 'muse' dang chay that, 'gemini' chi luu lua chon (chua goi mang).
    ipcMain.handle('prompt:cards', () => {
      if (!db) return { ok: false, error: 'unavailable', items: [] };
      try {
        seedPromptCards();
        return { ok: true, items: db.listPromptCards(), providers: PROMPT_PROVIDERS, private: backend.accIsPrivate() };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e), items: [] };
      }
    });

    ipcMain.handle('prompt:cardSave', (_ev, card = {}) => {
      if (!db) return { ok: false, error: 'unavailable' };
      try {
        const row = db.upsertPromptCard(card || {});
        return { ok: true, item: row, items: db.listPromptCards() };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    });

    ipcMain.handle('prompt:cardDelete', (_ev, opts = {}) => {
      if (!db || !opts.id) return { ok: false, error: 'missing-id' };
      try {
        const ok = db.deletePromptCard(opts.id);
        return { ok, items: db.listPromptCards(), error: ok ? undefined : 'builtin-readonly' };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    });

    ipcMain.handle('prompt:cardReset', () => {
      if (!db) return { ok: false, error: 'unavailable' };
      try {
        for (const c of require('./db').DEFAULT_PROMPT_CARDS) db.upsertPromptCard(c);
        return { ok: true, items: db.listPromptCards() };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    });

    ipcMain.handle('ai:state', async () => {
      // [FIX-WIRE-AISTATE] Goi thang bo xu ly op (duong tin cay cua main), KHONG gia lap event
      // renderer. Truoc day `correctionIpc({}, ...)` bi guard khung tu choi -> luon tra
      // `{error:'unavailable'}`, lam the Muse VM / Gemini API trong Cai dat khong doc duoc
      // `hasKey` va khong ve khoi tuy chon Muse.
      const status = await backend.correctionCall({ op: 'correction-status' }).catch(() => null);
      const muse = await backend.correctionCall({ op: 'correction-muse-options' }).catch(() => null);
      return { status, muse, private: backend.accIsPrivate() };
    });

    // [FIX-SSOT] MOT nguon trang thai cho footer + moi tab: Gemini (khoa chinh/du phong), Groq,
    // Muse (phien that qua cookie), ASR. Khong con canh footer doc HTTP /muse/acc/status (bi
    // CORS/guard chan tu file://) trong khi Cai dat doc ai:state -> hai noi lech nhau.
    ipcMain.handle('ai:status', () => backend.aiStatusSnapshot());
    // Kiem phien Muse bang cookie that (nut "Dang nhap Muse" / "Kiem tra ket noi" goi thang).
    ipcMain.handle('ai:museCheck', async () => {
      const r = await backend.museConnectionCheck().catch((e) => ({ ok: false, error: 'unavailable', detail: String((e && e.message) || e) }));
      sendToHub('ai:updated', backend.aiStatusSnapshot());
      return r;
    });

    // ---------- Tab 5: Lịch sử & Hệ thống ----------
    ipcMain.handle('sys:state', async () => {
      const stats = backend.insightsStats();
      const rows = db ? db.listHistory({ limit: 40 }) : [];
      const logs = await backend.workerLogTail({ lines: 160 });
      return { stats, history: rows, logs, private: backend.accIsPrivate(), monitor: backend.monIsOpen(),
        authed: backend.isMuseReady ? backend.isMuseReady() : null };
    });
    ipcMain.handle('sys:logTail', (_ev, opts = {}) => backend.workerLogTail(opts || {}));
    ipcMain.handle('sys:openLogFolder', () => {
      try {
        const p = require('path').dirname(require('path').join(app.getPath('userData'), 'muse-backend.log'));
        void shell.openPath(p);
        return { ok: true, path: p };
      } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
    });
  }

  async function gracefulQuit(reason = 'quit') {
    if (quitPromise) return quitPromise;
    quitPromise = (async () => {
      clearInterval(retentionTimer);
      retentionTimer = null;
      // Cua so do main process so huu: hubWin + micWin (micCoordinator).
      // Cua so do backend so huu (win, monWin, overlayWin, radialWin) dong trong stopBackendGraceful().
      try { micCoordinator.destroy(); } catch {}
      try { tray.destroy(); } catch {}
      if (hubWin && !hubWin.isDestroyed()) {
        try { hubWin.destroy(); } catch {}
      }
      hubWin = null;
      await backend.stopBackendGraceful();
      if (db) {
        try { db.closeGracefully(); } catch {}
        db = null;
      }
      app.exit(0);
    })();
    return quitPromise;
  }

  app.on('second-instance', (_event, _argv, _cwd, additionalData) => {
    if (additionalData && additionalData.quitRequested) {
      void gracefulQuit('cli-quit-app');
      return;
    }
    void openHubWindow();
  });

  app.on('before-quit', (e) => {
    if (!quitPromise) {
      e.preventDefault();
      void gracefulQuit('before-quit');
    }
  });

  app.on('window-all-closed', () => {});

  app.whenReady().then(async () => {
    const dbPath = path.join(app.getPath('userData'), 'miti.sqlite');
    db = new MitiDatabase(dbPath).open();
    try { db.purgeOldAudio(14); } catch {}

    if (importLegacyArg) {
      const given = importLegacyArg.includes('=') ? importLegacyArg.slice(importLegacyArg.indexOf('=') + 1) : null;
      let res;
      try { res = db.importLegacyHistory(given || null); } catch (e) { res = { ok: false, error: 'import-failed', detail: String((e && e.message) || e) }; }
      process.stdout.write(JSON.stringify(res) + '\n');
      try { db.closeGracefully(); } catch {}
      app.exit(res && res.ok ? 0 : 2);
      return;
    }
    retentionTimer = setInterval(() => {
      try { if (db) db.purgeOldAudio(14); } catch {}
    }, 24 * 3600000);
    if (retentionTimer.unref) retentionTimer.unref();

    registerIpc();
    backend.startBackend({
      db,
      onMicEvent: (ev) => micCoordinator.handlePinMicEvent(ev),
      onPinReady: () => { void micCoordinator.syncHotkeys(); },
      onModeChanged: (mode) => {
        sendToHub('miti:mode-changed', { mode });
        sendToHub('ai:updated', backend.aiStatusSnapshot());
        tray.rebuild();
      },
      // [FIX-SSOT] Khoa Gemini/Groq vua doi (luu/xoa/khoa du phong) -> day trang thai moi xuong
      // footer + moi tab dang mo ngay lap tuc, khong cho vong poll 3 s.
      onAiChanged: () => {
        sendToHub('ai:updated', backend.aiStatusSnapshot());
        try { tray.rebuild(); } catch {}
      },
      onHistoryUpdate: () => sendToHub('history:needsUpdate', {}),
      onDictChange: () => sendToHub('dictionary:needsUpdate', {}),
      onOpenHub: (nav) => openHubWindow(nav),
      onTrayRebuild: () => tray.rebuild(),
      onTrayStatus: () => tray.status(),
      onWritingSync: (state) => sendToHub('miti:writing-sync', state),
      onDictationState: (state) => sendToHub('miti:dictation-state', { state }),
      // [UI5TAB] Moc muc am thuc (moi 100 ms) day tu cua so mic an -> thanh do o tab "Giong noi".
      onMicLevel: (lv) => sendToHub('mic:level', lv),
    });
    syncDictionaryToStore();
    // [MANUAL-PAIR-MIGRATE] One-time: a pair added manually before this build (vd: "flơ" -> "Flow")
    // only reached the read dictionary. Non-Vietnamese inputs become "tự sửa" so Space fixes them
    // without the user re-saving. Valid Vietnamese words stay "Chỉ gợi ý" until the user opts in.
    try {
      const s = backend.storeGet();
      const prefs = s.prefs || (s.prefs = {});
      if (!prefs.manualPairMigrated) {
        let n = 0;
        for (const r of db.listDictionary({ isSnippet: false })) {
          const from = String(r.phrase || '').trim(), to = String(r.replacement || '').trim();
          if (!r.manualEntry || !to || backend.isValidVietnameseWord(from)) continue;
          const pair = backend.typingDictManualPair(from, to, true);
          if (pair && pair.ok) n++;
        }
        prefs.manualPairMigrated = true;
        backend.storeSave();
        if (n) console.log('[dict] manual typing pairs migrated: ' + n);
      }
    } catch {}

    // [UI5TAB] Backend can cua so mic an de do muc am that (tab "Giong noi").
    globalThis.__mitiMicCoordinator = micCoordinator;

    tray.init({
      backend,
      onOpenHub: (nav) => { void openHubWindow(nav); },
      onSetPrefs: (patch) => applyPrefsPatch(patch),
      onTypingControl: (op) => {
        void backend.typingControl(op).then(() => tray.rebuild()).catch(() => {});
      },
      onQuit: (why) => { void gracefulQuit(why); },
    });

    micCoordinator.init({
      backend,
      onState: (state) => {
        sendToHub('miti:dictation-state', { state });
        // [CHANG-2] Pill ghi am khong cuop focus: 'recording' -> "Đang nghe…", 'idle' -> don pill.
        try { if (typeof backend.accDictationPill === 'function') backend.accDictationPill(state); } catch {}
      },
    });

    if (!process.argv.includes('--hidden') && !autostartRequested) {
      await openHubWindow();
    }
  });
}
