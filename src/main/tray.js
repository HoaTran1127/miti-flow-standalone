'use strict';

const { Tray, Menu, nativeImage } = require('electron');
const appIcon = require('./app-icon');

let tray = null;
let deps = null;
let lastTemplate = [];
let lastError = null;

function loadTrayIcon() {
  // [FIX-ICON] Dung chung mot nguon voi cua so/taskbar: uu tien `miti.ico` (nhieu kich thuoc),
  // roi moi den `miti-mark.png` thu nho. Khong tu tim file rieng nhu truoc.
  const img = appIcon.trayImage();
  if (img && !img.isEmpty()) return img;
  // Du phong cuoi cung: neu appIcon khong doc duoc (file bi thieu), tra anh rong de Tray van tao
  // duoc (Windows se hien o trong) thay vi crash.
  return nativeImage.createEmpty();
}

function buildMenu() {
  const b = deps.backend;
  const prefs = (b.storeGet() && b.storeGet().prefs) || {};
  const mode = b.accModeOf(prefs);
  const isAcc = mode === 'accurate';
  const delivery = prefs.accDelivery || 'review';
  const autoFix = prefs.accAutoFix !== false;
  const promptMode = prefs.accPromptMode === true;
  const overlayOn = prefs.accOverlay !== false;
  const cs = b.getCorrectionSettings ? b.getCorrectionSettings() : { provider: 'muse' };
  const museStat = b.museColdStartStatus ? b.museColdStartStatus() : { ready: false, warming: false, label: 'Muse' };
  const typing = b.typingSettingsPublic ? b.typingSettingsPublic() : {};
  const telexOn = prefs.typingTelex !== false;

  let museLabel = 'Mở Muse / Đăng nhập…';
  if (isAcc) {
    if (museStat.ready) museLabel = 'Muse: Sẵn sàng';
    else if (museStat.warming) museLabel = 'Muse: Đang khởi động…';
  }

  const template = [
    { label: 'Mở MiTi Flow', click: () => deps.onOpenHub && deps.onOpenHub() },
    { type: 'separator' },
    {
      label: cs.provider === 'gemini'
        ? 'Chế độ chính xác (Gemini sửa câu)'
        : 'Chế độ chính xác (Muse sửa cả câu)',
      type: 'radio',
      checked: isAcc,
      click: () => deps.onSetPrefs({ accMode: 'accurate', accAutoFix: true }),
    },
    {
      label: 'Chế độ riêng tư (0 byte ra ngoài)',
      type: 'radio',
      checked: !isAcc,
      click: () => deps.onSetPrefs({ accMode: 'private' }),
    },
    {
      label: museLabel,
      enabled: isAcc,
      click: () => { if (b.showMuse) void b.showMuse(); },
    },
    {
      label: 'Theo dõi Muse (Ctrl+Alt+L)',
      click: () => { if (b.monToggle) b.monToggle(); },
    },
    {
      label: 'Kiểu giao chữ & Muse',
      enabled: isAcc,
      submenu: [
        {
          label: 'Review — Gõ nháp ngay, duyệt sau',
          type: 'radio',
          checked: delivery === 'review',
          click: () => deps.onSetPrefs({ accDelivery: 'review' }),
        },
        {
          label: 'Defer — Đợi AI sửa xong mới gõ',
          type: 'radio',
          checked: delivery === 'defer',
          click: () => deps.onSetPrefs({ accDelivery: 'defer' }),
        },
        {
          label: 'Sync — Đồng bộ nhanh (13.5s)',
          type: 'radio',
          checked: delivery === 'sync',
          click: () => deps.onSetPrefs({ accDelivery: 'sync' }),
        },
        { type: 'separator' },
        {
          label: cs.provider === 'gemini' ? 'Tự động gọi Gemini sửa câu' : 'Tự động gọi Muse sửa câu',
          type: 'checkbox',
          checked: autoFix,
          click: () => deps.onSetPrefs({ accAutoFix: !autoFix }),
        },
        {
          label: 'Chế độ Prompt Markdown (AI / Code)',
          type: 'checkbox',
          checked: promptMode,
          click: () => deps.onSetPrefs({ accPromptMode: !promptMode }),
        },
        {
          label: 'Hiện thẻ nổi trạng thái',
          type: 'checkbox',
          checked: overlayOn,
          click: () => deps.onSetPrefs({ accOverlay: !overlayOn }),
        },
      ],
    },
    {
      label: 'Bộ gõ tiếng Việt',
      submenu: [
        {
          label: 'Tiếng Việt (Telex) · ' + (typing.imeLabel || 'Ctrl+Shift'),
          type: 'radio',
          checked: telexOn,
          click: () => deps.onTypingControl('vi'),
        },
        {
          label: 'English (US) · ' + (typing.imeLabel || 'Ctrl+Shift'),
          type: 'radio',
          checked: !telexOn,
          click: () => deps.onTypingControl('en'),
        },
        { type: 'separator' },
        {
          label: 'Bỏ dấu ngược · sửa dấu từ cũ',
          type: 'checkbox',
          checked: typing.telexRetro !== false,
          click: () => deps.onTypingControl('retro-toggle'),
        },
        {
          label: 'Dán nhanh đoạn dài (Ctrl+V)',
          type: 'checkbox',
          checked: typing.fastPaste !== false,
          click: () => deps.onTypingControl('paste-toggle'),
        },
        {
          id: 'miti-typing-dict',
          label: 'Tự sửa & gợi ý theo từ điển',
          type: 'checkbox',
          checked: typing.typingDict !== false,
          click: () => deps.onTypingControl('dict-toggle'),
        },
        { type: 'separator' },
        {
          label: 'Sửa đoạn: Gemini',
          type: 'radio',
          checked: typing.engine !== 'muse',
          click: () => deps.onTypingControl('engine-gemini'),
        },
        {
          label: 'Sửa đoạn: Muse',
          type: 'radio',
          checked: typing.engine === 'muse',
          click: () => deps.onTypingControl('engine-muse'),
        },
        { type: 'separator' },
        {
          label: 'Tự sửa cụm trong lúc gõ',
          type: 'checkbox',
          checked: Boolean(typing.enabled),
          click: () => deps.onTypingControl('toggle'),
        },
        {
          label: 'Viết prompt · Ctrl+Alt+F10',
          click: () => deps.onTypingControl('prompt'),
        },
      ],
    },
    { type: 'separator' },
    {
      label: 'Thoát MiTi Flow',
      click: () => deps.onQuit && deps.onQuit('tray'),
    },
  ];
  lastTemplate = template;
  return Menu.buildFromTemplate(template);
}

function init(options) {
  deps = options;
  if (tray && !tray.isDestroyed()) return tray;
  tray = new Tray(loadTrayIcon());
  tray.setToolTip('MiTi Flow');
  tray.on('click', () => {
    if (deps && deps.onOpenHub) deps.onOpenHub();
  });
  rebuild();
  return tray;
}

function rebuild() {
  if (!tray || tray.isDestroyed() || !deps) return;
  try {
    tray.setContextMenu(buildMenu());
    lastError = null;
  } catch (e) {
    lastError = String((e && e.message) || e).slice(0, 80);
  }
}

// Trang thai khay that cho /muse/acc/status (thay hook legacy __mitiAcc khong con ton tai).
function status() {
  const loaded = !!(tray && !tray.isDestroyed());
  let mode = null;
  try {
    const prefs = deps && deps.backend && deps.backend.storeGet ? (deps.backend.storeGet().prefs || {}) : {};
    mode = deps && deps.backend && deps.backend.accModeOf ? deps.backend.accModeOf(prefs) : null;
  } catch {}
  const labels = lastTemplate.map((x) => (x && x.type === 'separator' ? '-' : String((x && x.label) || '') + (x && x.enabled === false ? ' [tat]' : '')));
  return {
    loaded,
    mode,
    items: lastTemplate.length,
    radio: lastTemplate.filter((x) => x && x.type === 'radio' && x.checked).length,
    labels,
    err: loaded ? lastError : (lastError || 'tray-not-created'),
  };
}

function destroy() {
  if (tray) {
    try { if (!tray.isDestroyed()) tray.destroy(); } catch {}
    tray = null;
  }
  lastTemplate = [];
}

module.exports = { init, rebuild, destroy, status };
