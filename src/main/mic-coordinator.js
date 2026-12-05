'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, BrowserWindow, globalShortcut } = require('electron');

const SAMPLE_RATE = 16000;
const CHANNELS = 1;
const BITS_PER_SAMPLE = 16;
const MAX_PCM_BYTES = SAMPLE_RATE * 2 * 600; // 10 min safety cap (19.2 MB)
// [TAIL-PAD] Renderer giữ thu thêm 250 ms sau khi nhả phím rồi mới flush (khớp ~7 khung
// post-release của bản gốc); cửa sổ chờ ở đây phải rộng hơn tail + thời gian flush worklet.
const STOP_FLUSH_TIMEOUT_MS = 1100;

const KEY_TO_VK = {
  ctrl: 17, control: 17, lctrl: 162, rctrl: 163,
  shift: 16, lshift: 160, rshift: 161,
  alt: 18, lalt: 164, ralt: 165, rightalt: 165,
  win: 91, meta: 91, super: 91, lwin: 91, rwin: 92,
  space: 32, tab: 9, enter: 13, esc: 27, escape: 27,
  f1: 112, f2: 113, f3: 114, f4: 115, f5: 116, f6: 117,
  f7: 118, f8: 119, f9: 120, f10: 121, f11: 122, f12: 123,
  // [FIX-MOUSE] Nút chuột — phải có ở đây, nếu không `parseComboToVk('Mouse4')` trả '' và
  // `saveSettings` coi cả gói patch là `invalid-shortcut` rồi VỨT BỎ luôn `holdChord` hợp lệ
  // đứng trước nó. Đây chính là lý do "lưu phím chuột mà không vào".
  mousemiddle: 4, mouse3: 4, mouse4: 5, mouseback: 5, mouse5: 6, mouseforward: 6,
  // [FIX-MOUSE] Phím đơn mà bộ ghi phím thật sinh ra (`holdKey` đi kèm `holdChord`). Thiếu ở
  // đây thì cùng một lỗi: gói patch có `holdKey: 'CapsLock'` bị từ chối oan.
  capslock: 20, printscreen: 44, insert: 45, numlock: 19,
  up: 38, down: 40, left: 37, right: 39,
  backspace: 8, delete: 46, del: 46, home: 36, end: 35,
  pageup: 33, pagedown: 34, pause: 19, scrolllock: 145,
};

function parseComboToVk(combo) {
  const s = String(combo || '').trim();
  if (!s) return '';
  if (/^\d+(?:\+\d+)*$/.test(s)) return s;
  const parts = s.split('+').map(p => p.trim()).filter(Boolean);
  const vks = [];
  for (const p of parts) {
    const low = p.toLowerCase();
    if (KEY_TO_VK[low] !== undefined) {
      vks.push(KEY_TO_VK[low]);
    } else if (/^vk(\d+)$/.test(low)) {
      // [FIX-MOUSE] `vkToCombo` sinh tên `VK<code>` cho mọi mã lạ; phải đọc ngược lại được,
      // nếu không mọi phím không nằm trong bảng trên đều bị coi là sai khi lưu.
      vks.push(Number(low.slice(2)));
    } else if (/^[a-z0-9]$/.test(low)) {
      vks.push(low.toUpperCase().charCodeAt(0));
    } else {
      return '';
    }
  }
  return vks.slice(0, 4).join('+');
}

function buildWavBuffer(pcmBuffer, sampleRate = SAMPLE_RATE, channels = CHANNELS, bitsPerSample = BITS_PER_SAMPLE) {
  const pcm = Buffer.isBuffer(pcmBuffer) ? pcmBuffer : Buffer.from(pcmBuffer || []);
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function toElectronAccelerator(combo) {
  const s = String(combo || '').trim();
  if (!s) return '';
  return s
    .replace(/\bCtrl\b/gi, 'CommandOrControl')
    .replace(/\bWin\b/gi, 'Super')
    .replace(/\bRightAlt\b/gi, 'Alt');
}

class MicCoordinator {
  constructor() {
    this.backend = null;
    this.onState = null;
    this.micWin = null;
    this.micWinPromise = null;
    this.settings = {
      mode: 'hold',
      holdKey: 'Ctrl+Win',
      toggleKey: 'Ctrl+Alt+Space',
      // [DOIT1] Tổ hợp dạng VK ("162+91") do bộ ghi phím thật sinh ra. Bản gốc lưu đúng dạng này
      // cho phím hệ thống; giữ riêng để không phá `holdKey`/`toggleKey` do `parseComboToVk` đọc.
      holdChord: '',
      toggleChord: '',
      deviceId: 'default',
    };
    this.activeSession = null;
    this.registeredToggleAccel = '';
    this.stopping = false;
    // [DOIT2] Hub đang ghi phím: `micwatch` phải im lặng, nếu không bấm đúng tổ hợp PTT sẽ bật thu âm.
    this.capturePaused = false;
    // [FIX-MOUSE] Phản hồi `micwatch` gần nhất từ worker (chứa `mouse` = VK chuột đang poll thật).
    this._lastMicWatch = null;
  }

  // Bật/tắt tạm ngừng hook `micwatch` trong lúc ô Key Recorder đang chờ bấm phím. Không đổi file cài đặt:
  // chỉ đẩy `micwatch ''` xuống worker (giải phóng cả 4 binding), rồi đẩy lại đúng tổ hợp đang lưu khi xong.
  setHotkeyCapture(active) {
    const next = !!active;
    if (next === this.capturePaused) return this.capturePaused;
    this.capturePaused = next;
    void this.syncHotkeys();
    return this.capturePaused;
  }

  settingsPath() {
    return path.join(app.getPath('userData'), 'mic-settings.json');
  }

  loadSettings() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.settingsPath(), 'utf8'));
      if (saved && typeof saved === 'object') {
        if (saved.mode === 'hold' || saved.mode === 'toggle') this.settings.mode = saved.mode;
        if (typeof saved.holdKey === 'string' && saved.holdKey.trim()) this.settings.holdKey = saved.holdKey.trim();
        if (typeof saved.toggleKey === 'string') this.settings.toggleKey = saved.toggleKey.trim();
        if (typeof saved.holdChord === 'string' && /^\d+(?:\+\d+){0,2}$/.test(saved.holdChord)) this.settings.holdChord = saved.holdChord;
        if (typeof saved.toggleChord === 'string' && /^\d+(?:\+\d+){0,2}$/.test(saved.toggleChord)) this.settings.toggleChord = saved.toggleChord;
        if (typeof saved.deviceId === 'string' && saved.deviceId.trim()) this.settings.deviceId = saved.deviceId.trim();
      }
    } catch {}
    return { ...this.settings };
  }

  saveSettings(patch = {}) {
    const next = { ...this.settings };
    if (patch.mode !== undefined) {
      if (patch.mode !== 'hold' && patch.mode !== 'toggle') return { error: 'invalid-mode' };
      next.mode = patch.mode;
    }
    // Bộ ghi phím thật gửi thẳng tổ hợp VK. `holdChord`/`toggleChord` là dạng đã lưu chuẩn
    // ("162+91"), nên lưu thêm vào `holdKey`/`toggleKey` để file cài đặt và màn hình cũ vẫn đọc được.
    //
    // [DOIT2-FIX] Bản trước chỉ dịch được vài mã VK quen (Ctrl/Alt/Shift/Win/Space/Tab/F1–F24/chữ/số),
    // mã nào khác (CapsLock 20, PrintScreen 44, Insert 45, phím mũi tên, numpad, chuột giữa 4098…)
    // trả `''` → dòng dưới coi là `invalid-shortcut` → người dùng bấm phím đơn bị từ chối, buộc phải
    // quay lại danh sách phím cứng. Giờ mã lạ được ghi dạng `VK<code>` (vd `VK20`) để `holdKey` luôn
    // có giá trị đọc lại được, còn `holdChord` (chuỗi số) mới là thứ `micwatch` thật sự nhận.
    const vkToCombo = (chord) => {
      const label = (vk) => {
        // [FIX-MOUSE] Ma VK "chung" (khong phan trai/phai) — trinh duyet chi gui duoc ma nay khi
        // nguoi dung bam phim bo tro, nen phai dich ra ten quen thay vi "VK17".
        if (vk === 17) return 'Ctrl'; if (vk === 16) return 'Shift';
        if (vk === 18) return 'Alt';
        if (vk === 162) return 'Ctrl'; if (vk === 163) return 'Ctrl';
        if (vk === 164) return 'Alt'; if (vk === 165) return 'RightAlt';
        if (vk === 160) return 'Shift'; if (vk === 161) return 'Shift';
        if (vk === 91) return 'Win'; if (vk === 92) return 'Win';
        if (vk === 32) return 'Space'; if (vk === 9) return 'Tab';
        if (vk === 20) return 'CapsLock'; if (vk === 44) return 'PrintScreen';
        if (vk === 45) return 'Insert'; if (vk === 19) return 'NumLock';
        if (vk === 38) return 'Up'; if (vk === 40) return 'Down';
        if (vk === 37) return 'Left'; if (vk === 39) return 'Right';
        if (vk >= 112 && vk <= 135) return 'F' + (vk - 111);
        if (vk >= 65 && vk <= 90) return String.fromCharCode(vk);
        if (vk >= 48 && vk <= 57) return String.fromCharCode(vk);
        // [FIX-MOUSE] Nut chut: hien ten nguoi dung quen thay vi "VK5". 0x04 = giua, 0x05 = Mouse 4
        // (Back), 0x06 = Mouse 5 (Forward) — dung 3 ma `pin_worker.ps1` poll bang GetAsyncKeyState.
        if (vk === 4) return 'MouseMiddle';
        if (vk === 5) return 'Mouse4';
        if (vk === 6) return 'Mouse5';
        // Mọi mã VK còn lại (numpad, dấu câu, …) vẫn dịch được, không bị chặn.
        if (Number.isFinite(vk) && vk > 0) return 'VK' + vk;
        return '';
      };
      const parts = String(chord).split('+').map(Number).map(label);
      return parts.every(Boolean) ? parts.join('+') : '';
    };
    // [FIX-MOUSE] Thứ tự ưu tiên: `holdChord`/`toggleChord` (chuỗi VK — thứ `micwatch` thật sự
    // nhận) THẮNG `holdKey`/`toggleKey` (nhãn hiển thị). Nếu không, một gói patch có cả hai
    // (nhãn cũ + tổ hợp mới) sẽ bị nhãn cũ ghi đè, và người dùng lưu phím chuột nhưng file vẫn
    // giữ phím cũ. `chordSet` ghi nhớ khóa nào vừa được đặt bằng chord để bỏ qua bản trùng.
    const chordSet = new Set();
    if (patch.holdChord !== undefined) {
      const chord = String(patch.holdChord || '').trim();
      if (chord && !/^\d+(?:\+\d+){0,2}$/.test(chord)) return { error: 'invalid-shortcut' };
      const combo = chord ? vkToCombo(chord) : '';
      if (chord && !combo) return { error: 'invalid-shortcut' };
      next.holdChord = chord;
      if (combo) next.holdKey = combo;
      chordSet.add('hold');
    }
    if (patch.toggleChord !== undefined) {
      const chord = String(patch.toggleChord || '').trim();
      if (chord && !/^\d+(?:\+\d+){0,2}$/.test(chord)) return { error: 'invalid-shortcut' };
      const combo = chord ? vkToCombo(chord) : '';
      if (chord && !combo) return { error: 'invalid-shortcut' };
      next.toggleChord = chord;
      if (combo) next.toggleKey = combo;
      chordSet.add('toggle');
    }
    if (patch.holdKey !== undefined && !chordSet.has('hold')) {
      const vk = parseComboToVk(patch.holdKey);
      if (!vk) return { error: 'invalid-shortcut' };
      next.holdKey = String(patch.holdKey).trim();
      if (/^\d+(?:\+\d+)*$/.test(String(patch.holdKey).trim())) next.holdChord = String(patch.holdKey).trim();
    }
    if (patch.toggleKey !== undefined && !chordSet.has('toggle')) {
      const tk = String(patch.toggleKey).trim();
      if (tk && !parseComboToVk(tk)) return { error: 'invalid-shortcut' };
      next.toggleKey = tk;
      if (tk && /^\d+(?:\+\d+)*$/.test(tk)) next.toggleChord = tk;
    }
    if (patch.deviceId !== undefined) {
      next.deviceId = String(patch.deviceId || 'default').trim() || 'default';
    }
    this.settings = next;
    try {
      const file = this.settingsPath();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(next, null, 2));
      fs.renameSync(file + '.tmp', file);
    } catch {}
    void this.syncHotkeys();
    return { ...this.settings };
  }

  getSettings() {
    return { ...this.settings };
  }

  async ensureMicWindow() {
    if (this.micWin && !this.micWin.isDestroyed()) return this.micWin;
    if (this.micWinPromise) return this.micWinPromise;
    this.micWinPromise = (async () => {
      const w = new BrowserWindow({
        show: false,
        width: 240,
        height: 160,
        skipTaskbar: true,
        frame: false,
        title: 'MiTi Mic Capture',
        // [FIX-ICON] Cua so an van phai co icon MiTi (Windows dung icon cua so cho media/overlay
        // va cho alt-tab); thieu `icon` thi roi ve icon electron.exe khi chay dev.
        icon: require('./app-icon').iconPath() || undefined,
        webPreferences: {
          preload: path.resolve(__dirname, '..', 'preload', 'mic-preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          allowRunningInsecureContent: false,
          backgroundThrottling: false,
        },
      });
      w.on('closed', () => {
        if (this.micWin === w) this.micWin = null;
      });
      w.webContents.on('render-process-gone', () => {
        if (this.micWin === w) this.micWin = null;
        try { w.destroy(); } catch {}
      });
      await w.loadFile(path.resolve(__dirname, '..', 'renderer', 'mic', 'mic-capture.html'));
      this.micWin = w;
      return w;
    })();
    try {
      return await this.micWinPromise;
    } finally {
      this.micWinPromise = null;
    }
  }

  async listAudioDevices() {
    try {
      const w = await this.ensureMicWindow();
      const devices = await w.webContents.executeJavaScript(`
        navigator.mediaDevices && navigator.mediaDevices.enumerateDevices
          ? navigator.mediaDevices.enumerateDevices().then(ds =>
              ds.filter(d => d.kind === 'audioinput').map((d, i) => ({
                deviceId: d.deviceId,
                label: d.label || ('Micrô #' + (i + 1))
              }))
            )
          : []
      `);
      return { devices: Array.isArray(devices) ? devices : [], selectedDeviceId: this.settings.deviceId };
    } catch {
      return { devices: [], selectedDeviceId: this.settings.deviceId };
    }
  }

  async syncHotkeys() {
    if (this.registeredToggleAccel) {
      try { globalShortcut.unregister(this.registeredToggleAccel); } catch {}
      this.registeredToggleAccel = '';
    }
    const accel = toElectronAccelerator(this.settings.toggleKey);
    if (accel && !/^(CommandOrControl|Alt|Shift|Super)(\+(CommandOrControl|Alt|Shift|Super))*$/i.test(accel)) {
      try {
        if (globalShortcut.register(accel, () => { void this.toggleRecording(); })) {
          this.registeredToggleAccel = accel;
        }
      } catch {}
    }
    if (this.backend && typeof this.backend.pinCall === 'function') {
      // [DOIT2] Đang ghi phím ở Hub: đẩy chuỗi rỗng để `MicHotkeyWatcher.Configure` gỡ cả 4 binding.
      // Ghi xong / blur: đẩy lại đúng tổ hợp thật ngay (không chờ timer nào).
      const keyStr = this.capturePaused ? '' : (this.settings.mode === 'hold'
        ? (this.settings.holdChord || parseComboToVk(this.settings.holdKey))
        : (this.settings.toggleChord || parseComboToVk(this.settings.toggleKey || this.settings.holdKey)));
      if (keyStr || this.capturePaused) {
        try {
          // [FIX-MOUSE] Ghi lai phan hoi THAT cua worker (`pin_worker.ps1` -> `MicWatchScope`),
          // trong do co truong `mouse` = danh sach VK chuot worker dang poll that su
          // (0x04/0x05/0x06). Chi doc ra qua `lastMicWatch()`, khong bao gio gui lenh moi
          // tu duong doc (gui `micwatch` voi key rong se GO het binding).
          this._lastMicWatch = await this.backend.pinCall('micwatch', { key: keyStr, text: this.settings.mode });
        } catch {}
      }
    }
  }

  // [FIX-MOUSE] Chi DOC: tra ve phan hoi `micwatch` gan nhat tu worker de UI/test kiem chung
  // rang phim chuot da thuc su xuong toi `pin_worker.ps1` (khong chi nam trong file cau hinh).
  lastMicWatch() {
    return this._lastMicWatch || null;
  }

  init({ backend, onState }) {
    this.backend = backend;
    this.onState = onState;
    this.loadSettings();
    void this.ensureMicWindow().catch(() => {});
    setTimeout(() => { void this.syncHotkeys(); }, 2500).unref?.();
  }

  handlePinMicEvent(ev) {
    if (!ev || !ev.event) return;
    if (this.settings.mode === 'toggle') {
      if (ev.event === 'mic-down') void this.toggleRecording();
      return;
    }
    if (ev.event === 'mic-down') void this.startRecording();
    else if (ev.event === 'mic-up') void this.stopRecording();
  }

  async toggleRecording() {
    if (this.activeSession && !this.stopping) {
      return this.stopRecording();
    }
    return this.startRecording();
  }

  emitState(state) {
    try { if (this.onState) this.onState(state); } catch {}
  }

  async startRecording() {
    if (this.activeSession || this.stopping) return false;
    const sessionId = crypto.randomUUID();
    this.activeSession = {
      sessionId,
      chunks: [],
      totalBytes: 0,
      startedAt: Date.now(),
      doneResolve: null,
      doneTimer: null,
      error: null,
    };
    this.emitState('recording');
    if (this.backend && typeof this.backend.handleWarmup === 'function') {
      try { this.backend.handleWarmup(); } catch {}
    }
    try {
      const w = await this.ensureMicWindow();
      if (!this.activeSession || this.activeSession.sessionId !== sessionId) return false;
      w.webContents.send('media:playCue', 'start');
      w.webContents.send('dictation:audioStart', {
        sessionId,
        deviceId: this.settings.deviceId,
        sampleRate: SAMPLE_RATE,
      });
      return true;
    } catch {
      this.activeSession = null;
      this.emitState('idle');
      return false;
    }
  }

  handleAudioChunk(payload) {
    const s = this.activeSession;
    if (!s || !payload || payload.sessionId !== s.sessionId) return;
    if (s.totalBytes >= MAX_PCM_BYTES) return;
    const buf = Buffer.isBuffer(payload.pcm16)
      ? payload.pcm16
      : Buffer.from(payload.pcm16 instanceof ArrayBuffer ? new Uint8Array(payload.pcm16) : (payload.pcm16 || []));
    if (!buf.length) return;
    const remain = MAX_PCM_BYTES - s.totalBytes;
    const slice = buf.length > remain ? buf.subarray(0, remain) : buf;
    s.chunks.push(slice);
    s.totalBytes += slice.length;
  }

  handleRecordingDone(payload) {
    const s = this.activeSession;
    if (!s || !payload || payload.sessionId !== s.sessionId) return;
    if (payload.error) s.error = String(payload.error);
    if (s.doneTimer) { clearTimeout(s.doneTimer); s.doneTimer = null; }
    if (s.doneResolve) {
      const r = s.doneResolve;
      s.doneResolve = null;
      r();
    }
  }

  async stopRecording() {
    const s = this.activeSession;
    if (!s || this.stopping) return null;
    this.stopping = true;
    try {
      const w = await this.ensureMicWindow().catch(() => null);
      if (w && !w.isDestroyed()) {
        w.webContents.send('media:playCue', 'stop');
        await new Promise(resolve => {
          s.doneResolve = resolve;
          s.doneTimer = setTimeout(() => {
            s.doneTimer = null;
            s.doneResolve = null;
            resolve();
          }, STOP_FLUSH_TIMEOUT_MS);
          w.webContents.send('dictation:audioStop', { sessionId: s.sessionId });
        });
      }
      const pcmBuffer = Buffer.concat(s.chunks);
      const durationSec = pcmBuffer.length / (SAMPLE_RATE * 2);
      const sessionId = s.sessionId;
      const err = s.error;
      this.activeSession = null;

      if (err || pcmBuffer.length < 1600) {
        this.emitState('idle');
        return { status: 'empty', error: err || 'too-short' };
      }

      this.emitState('transcribing');
      const wavBuffer = buildWavBuffer(pcmBuffer, SAMPLE_RATE, CHANNELS, BITS_PER_SAMPLE);
      let snap = null;
      if (this.backend && typeof this.backend.pinCall === 'function') {
        try { snap = await this.backend.pinCall('snap', {}, 450); } catch {}
      }
      const prefs = (this.backend && this.backend.storeGet && this.backend.storeGet().prefs) || {};
      const rq = {
        audio: wavBuffer.toString('base64'),
        language: prefs.asrLang || 'vi',
        context: {
          app: { name: (snap && snap.exe) || '' },
          dictionary_context: [],
        },
      };
      const out = await this.backend.handleDictation(rq, {
        transcriptEntityId: sessionId,
        wavBuffer,
        durationSec,
        speechDurationSec: durationSec,
        micDevice: this.settings.deviceId,
        appName: (snap && snap.exe) || null,
        transcriptCommand: 'ptt',
      });
      this.emitState('idle');
      return out;
    } finally {
      this.activeSession = null;
      this.stopping = false;
    }
  }

  // [UI5TAB] Do muc am THAT trong cua so mic an (cung ong AudioWorklet 16 kHz voi luc doc giong).
  // Main chi nhan moc 100 ms roi day ve Hub qua `onProbeLevel`; khong gui chunk, khong luu am thanh.
  async probeMic({ seconds = 3, deviceId = null } = {}) {
    const w = await this.ensureMicWindow();
    if (!this.probeReplyHooked) {
      this.probeReplyHooked = true;
      const { ipcMain } = require('electron');
      ipcMain.on('mic:probe-reply', (_ev, payload) => {
        const cur = this.probeCurrent;
        if (!cur || !payload || payload.id !== cur.id) return;
        if (payload.type === 'level') {
          try { if (typeof this.onProbeLevel === 'function') this.onProbeLevel({ peak: payload.peak || 0, db: payload.db, remaining: payload.remaining }); } catch {}
          return;
        }
        this.probeCurrent = null;
        clearTimeout(cur.timer);
        cur.resolve({ ok: !!payload.ok, peak: payload.peak || 0, rms: payload.rms || 0, db: payload.db, error: payload.error || null });
      });
    }
    if (this.probeCurrent) {
      clearTimeout(this.probeCurrent.timer);
      this.probeCurrent = null;
    }
    const id = 'p' + Date.now().toString(36);
    const secs = Math.max(0.5, Math.min(10, Number(seconds) || 3));
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.probeCurrent = null;
        resolve({ ok: false, error: 'timeout', peak: 0, rms: 0, db: -100 });
      }, secs * 1000 + 4000);
      this.probeCurrent = { id, resolve, timer };
      const dev = deviceId || this.settings.deviceId || 'default';
      w.webContents.send('mic:probe', { id, seconds: secs, deviceId: dev });
    });
  }

  destroy() {
    if (this.registeredToggleAccel) {
      try { globalShortcut.unregister(this.registeredToggleAccel); } catch {}
      this.registeredToggleAccel = '';
    }
    if (this.activeSession && this.activeSession.doneTimer) {
      clearTimeout(this.activeSession.doneTimer);
    }
    this.activeSession = null;
    if (this.probeCurrent) {
      clearTimeout(this.probeCurrent.timer);
      try { this.probeCurrent.resolve({ ok: false, error: 'destroyed', peak: 0, rms: 0, db: -100 }); } catch {}
      this.probeCurrent = null;
    }
    if (this.micWin) {
      try { if (!this.micWin.isDestroyed()) this.micWin.destroy(); } catch {}
      this.micWin = null;
    }
  }
}

module.exports = { MicCoordinator, buildWavBuffer, parseComboToVk };
