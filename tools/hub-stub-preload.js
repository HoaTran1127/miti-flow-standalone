'use strict';
// [CHANG-2] Cau noi gia cho Hub khi kiem tra ngoai app: cung hop dong window.mitiApi
// (invoke/on) nhu src/preload/hub-preload.js, chi khac la tra du lieu mau thay vi goi IPC that.
// [UI5TAB] Bo sung 20 kenh cua 5 tab moi voi du lieu dung hinh dang that de kiem tra
// render duoc trang, khong chi "khong loi console".
const { contextBridge } = require('electron');

const WRITING = {
  telex: true, telexRetro: true, fastPaste: true, typingDict: true,
  engine: 'muse', mode: 'manual', shortcuts: ['32+32'], doubleSpaceMs: 380,
  defaultDoubleSpaceMs: 380, minDoubleSpaceMs: 200, maxDoubleSpaceMs: 650,
  imeShortcut: '160+162', defaultImeShortcut: '160+162', imeLabel: 'Ctrl+Shift',
  copilotShortcut: '134+160+91', shortcutLimit: 4,
  privateMode: false, hasKey: false,
  shimmer: { enabled: true, tone: 'ice', seconds: 1.8, fontPx: 13 },
};

const RADIAL = {
  enabled: true, trigger: 'double_copy', theme: 'light', autoEnterAll: false,
  cards: [
    { id: 'card-1', name: 'Kiro', processName: 'Kiro', titleContains: 'Kiro', launch: '', autoSubmit: false, enabled: true },
    { id: 'card-2', name: 'Gemini', processName: 'chrome', titleContains: 'Gemini', launch: 'https://gemini.google.com', autoSubmit: true, enabled: true },
  ],
  shimmer: WRITING.shimmer,
};

const ASR = {
  ok: true, active: 'sherpa-vi', lang: 'vi', idleMin: 60, device: { threads: 8, compute: 'int8' },
  // [DOIT2 / 2.5] Groq đã có khóa + 1 khóa dự phòng + lượt trả lời gần nhất: đủ để vẽ cả 4 vùng
  // `miti-asr-groq*` của bản gốc. `modelsAt` để hiện dòng nguồn danh sách model.
  groq: { ok: true, hasKey: true, model: 'whisper-large-v3-turbo',
    models: ['whisper-large-v3-turbo', 'whisper-large-v3', 'whisper-tiny'],
    modelsAt: Date.now() - 3600000, backupCount: 1, backupLimit: 8, private: false,
    cooldownMs: 0, last: 'groq' },
  models: [
    { id: 'sherpa-vi', label: 'Sherpa VI (trên máy)', engine: 'sherpa', builtin: true, sizeMb: 78, installed: true, active: false, note: 'nhanh nhất' },
    // [DOIT2 / 2.4] Một model đang tải dở để thấy thanh % và câu trạng thái theo `phase`.
    { id: 'whisper-small', label: 'Whisper Small', engine: 'whisper', builtin: false, sizeMb: 488, installed: false, active: true,
      note: 'chính xác hơn', license: 'MIT', job: { phase: 'download', done: 268, total: 488, err: '' } },
    // Một model đang cài bộ chạy ONNX lần đầu (phase 'runtime') để thấy câu chữ khác đi.
    { id: 'whisper-large-v3', label: 'Whisper Large v3', engine: 'whisper', builtin: false, sizeMb: 3090, installed: false, active: false,
      note: 'chậm, rất chính xác', license: 'MIT', job: { phase: 'runtime', done: 0, total: 0, err: '' } },
    // [DOIT2 / 2.5] Model Groq để `paintAsr` append `groqBox()` bên dưới.
    { id: 'groq-whisper', label: 'Groq Whisper (máy chủ)', engine: 'groq', builtin: false, sizeMb: 0, installed: true, active: false,
      note: 'nhanh nhất, cần mạng', license: 'Groq' },
  ],
};

const PROMPT_ITEM = (id, group, label, body, edited) => ({
  id, group, label, body, edited: !!edited, slot: edited ? body : '', slotText: '',
});

const PROMPTS = [
  PROMPT_ITEM('space2_full', 'Space × 2', 'Bản đầy đủ (thread mới, và kênh Noise)', '[MITI FIX] Bản máy nghe: {ASR}\nTrả JSON.', false),
  PROMPT_ITEM('space2_rules', 'Space × 2', 'Bộ nhớ quy tắc (mỗi lượt sửa)', 'Quy tắc: giữ nguyên tên riêng.', true),
  PROMPT_ITEM('space2_compact', 'Space × 2', 'Compact JSON (thread đã nạp)', '{"task":"fix_asr","text":"..."}', false),
  PROMPT_ITEM('prompt_f10_full', 'Viết Prompt (Ctrl+Alt+F10)', 'Bản đầy đủ', '[MITI PROMPT MODE] Viết lại yêu cầu.', false),
  PROMPT_ITEM('prompt_f10_compact', 'Viết Prompt (Ctrl+Alt+F10)', 'Compact JSON', '{"task":"fix_prompt"}', false),
  PROMPT_ITEM('radial_cards', 'Radial Menu', 'Thẻ đích đang dùng trong menu', '◈ [{"id":"card-1","name":"Kiro"}]', false),
];

const DICT_ITEMS = [
  { id: 1, phrase: 'MiTi Flow', replacement: null, frequencyUsed: 12, isStarred: true, points: { phrase: 'MiTi Flow', score: 2.4, tier: 'auto', used: 12, aiFixCount: 3, hits: 9, undone: 0, dismissed: 1, blocked: false, promotions: 11 } },
  { id: 2, phrase: 'Telex', replacement: 'Telex', frequencyUsed: 4, isStarred: false, points: { phrase: 'Telex', score: 0.6, tier: 'suggest', used: 4, aiFixCount: 1, hits: 2, undone: 1, dismissed: 0, blocked: false, promotions: 2 } },
];

const HISTORY = [
  { transcriptEntityId: 1, app: 'Kiro', status: 'formatted', timestamp: new Date().toISOString(), asrText: 'tối yêu á lại ra vệnh', editedText: 'tôi yêu AI lại ra việc' },
  { transcriptEntityId: 2, app: 'Chrome', status: 'raw_transcript', timestamp: new Date().toISOString(), asrText: 'mở giúp tôi trang chủ' },
];

// [UI6TAB] The prompt cua tab "Bien doi & Prompt" (bang PromptCard trong miti.sqlite).
const PROMPT_CARDS = [
  { id: 'card-polish', title: 'Polish', kind: 'builtin', builtin: true, promptId: 'space2_full', body: '', provider: 'muse', model: null, shortcut: 'Win+Alt+1', enabled: true, sortOrder: 1 },
  { id: 'card-engineer', title: 'Kỹ Sư Prompt', kind: 'builtin', builtin: true, promptId: 'prompt_f10_full', body: '', provider: 'muse', model: null, shortcut: 'Win+Alt+2', enabled: true, sortOrder: 2 },
  { id: 'card-custom', title: 'Tự tạo', kind: 'custom', builtin: false, promptId: null, body: '', provider: 'muse', model: null, shortcut: null, enabled: true, sortOrder: 3 },
];

const SNIPPETS = [
  { id: 'sn-1', phrase: 'mẫu xin nghỉ', replacement: 'Chào anh/chị, tôi xin nghỉ phép ngày…', isSnippet: true, isStarred: false },
];

const CANNED = {
  'app:getVersion': '1.0.0-check',
  'app:toggleMonitor': { ok: true },

  // Tab 1
  'voice:state': { prefs: { asrLang: 'vi' }, shortcuts: { mode: 'hold', holdKey: 'Ctrl+Win', toggleKey: 'Ctrl+Alt+Space' }, asr: ASR, mode: 'accurate' },
  'voice:micProbe': { ok: true, peak: 0.62, rms: 0.11, db: -19, seconds: 3 },
  'settings:getAudioDevices': { devices: [{ deviceId: 'default', label: 'Micrô mặc định' }], selectedDeviceId: 'default' },
  'settings:setAudioDevice': { ok: true },
  'settings:getShortcuts': () => STUB_SHORTCUTS(),
  'settings:setShortcuts': (payload) => STUB_SAVE_SHORTCUTS(payload),
  'correction-asr-lang': { ok: true, lang: 'vi' },
  'correction-asr-idle': { ok: true, idleMin: 60 },
  'correction-asr-select': { ok: true },
  'correction-asr-install': { ok: true },
  'correction-asr-delete': { ok: true },

  // Tab 2
  'typing:state': { writing: WRITING, radial: RADIAL, private: false },
  'typing:save': (payload) => STUB_SAVE_TYPING(payload),
  'typing:radialSave': { ok: true, radial: RADIAL },
  'correction-shimmer-preview': { ok: true },

  // Tab 3
  'dict:state': {
    items: DICT_ITEMS,
    swaps: { suggest: [{ from: 'vệnh', to: 'việc', n: 3 }], active: [{ from: 'telex', to: 'Telex', before: '', after: '' }] },
    private: false, typingDict: true, telexRetro: true,
  },
  'dict:upsert': { ok: true, item: DICT_ITEMS[0] },
  'dict:delete': { ok: true },
  'dict:star': { ok: true },
  'dict:swapAct': { ok: true, swaps: { suggest: [], active: [{ from: 'vệnh', to: 'việc', n: 3 }] } },
  'dict:rawRescue': { ok: true, writing: WRITING },
  'dict:snippets': { ok: true, items: SNIPPETS },

  // Tab 4
  'prompt:cards': {
    ok: true, private: false, items: PROMPT_CARDS,
    providers: [
      { id: 'muse', label: 'Muse VM', note: 'Đang chạy thật.' },
      { id: 'gemini', label: 'Gemini', note: 'Slot sẵn sàng.' },
    ],
  },
  'prompt:cardSave': { ok: true, item: PROMPT_CARDS[0], items: PROMPT_CARDS },
  'prompt:cardDelete': { ok: true, items: PROMPT_CARDS },
  'prompt:cardReset': { ok: true, items: PROMPT_CARDS },
  'prompt:catalog': { ok: true, private: false, items: PROMPTS, slots: ['space2_rules'], maxChars: 6000, file: '%APPDATA%\\MiTi Flow\\prompt-overrides.json' },
  'prompt:get': { ok: true, private: false, item: PROMPTS[0], id: 'space2_full', group: 'Space × 2', label: 'Bản đầy đủ', body: PROMPTS[0].body, edited: false, slot: '' },
  'prompt:save': { ok: true, item: PROMPTS[0] },
  'prompt:reset': { ok: true, item: PROMPTS[0] },
  'prompt:preview': { ok: true, text: '[MITI FIX] Bản máy nghe: tối yêu á lại ra vệnh\nTrả JSON.', chars: 62 },
  'ai:state': {
    status: { ok: true, provider: 'muse', model: 'gemini-3.5-flash-lite', hasKey: true, backupCount: 2, backupLimit: 8 },
    // [DOIT2 / 6.3] Cùng hình dạng `museColdStartStatus()` thật: { ready, warming, label, seg }.
    muse: { ok: true, noise: true, polish: false, voice: false, noiseStatus: 'Noise WS sẵn sàng',
      coldStart: { ready: true, warming: false, label: 'Muse sẵn sàng',
        seg: { at: Date.now() - 42000, connect: 812, ack: 96, first: 1143, total: 1687, via: 'noise', reused: false, path: 'space2' } } },
    private: false,
  },
  'correction-status': { ok: true, provider: 'muse', hasKey: true, model: 'gemini-3.5-flash-lite', backupCount: 2, backupLimit: 8 },
  // [FIX-SSOT] Cùng hình dạng `aiStatusSnapshot()` thật (footer + mọi tab đọc chung nguồn này).
  'ai:status': {
    provider: 'muse', model: 'gemini-3.5-flash-lite', hasKey: true, hasMainKey: true,
    backupCount: 2, backupLimit: 8,
    groq: { hasKey: false, model: '', backupCount: 0, backupLimit: 8, cooldownMs: 0, last: null },
    muse: { authed: true, known: true, ready: true, warming: false,
      seg: { at: Date.now() - 42000, connect: 812, ack: 96, first: 1143, total: 1687, via: 'noise', reused: false, path: 'space2' } },
    asr: { ready: true, running: true, compute: 'int8', threads: 8, lang: 'vi' },
    overlay: { on: true }, mode: 'accurate', private: false,
  },
  'correction-muse-options': { ok: true, noise: true, polish: false, voice: false,
    coldStart: { ready: true, warming: false, label: 'Muse sẵn sàng',
      seg: { at: Date.now() - 42000, connect: 812, ack: 96, first: 1143, total: 1687, via: 'noise', reused: false, path: 'space2' } } },
  'correction-muse-options-save': { ok: true, noise: true, polish: false, voice: false },
  'correction-backup-add': { ok: true, backupCount: 3 },
  'correction-backup-remove': { ok: true, backupCount: 1 },
  'correction-models': { ok: true, models: ['gemini-3.5-flash-lite', 'gemini-2.5-pro'] },
  'correction-save': { ok: true, provider: 'gemini', hasKey: true },
  'correction-test': { ok: true },

  // Tab 5
  'sys:state': {
    stats: { total_words: 12480, words_per_minute: 142, current_streak: 6, total_sessions: 88 },
    history: HISTORY,
    logs: { ok: true, lines: ['[12:01] warn: muse warmup timeout (1200ms)', '[12:04] error: asr worker restart'], total: 240, scanned: 160, path: '%APPDATA%\\MiTi Flow\\muse-backend.log' },
    private: false, monitor: false, authed: true,
  },
  'sys:logTail': { ok: true, lines: ['[12:04] error: asr worker restart'], total: 240, scanned: 200 },
  'sys:openLogFolder': { ok: true, path: '%APPDATA%\\MiTi Flow' },
  'history:list': HISTORY,
  'history:importLegacy': { ok: true, read: 0, inserted: 0, skipped: 0, source: 'flow.sqlite' },
  'history:export': { ok: true, path: '%APPDATA%\\MiTi Flow\\history.json' },
  'history:delete': { ok: true },
  'insights:stats': { total: 0, today: 0, words: 0, week: 0 },

  // [DOIT3-7.4] WAV gia 120 byte (>= 44 byte header) de hop thoai "Nghe lai" bat nut Luu nhan
  // va co <audio>. Khong co truong nay thi nut luu bi khoa va khong kiem duoc `corpus:save`.
  'history:getAudio': () => ({ ok: true, audio: new Array(120).fill(0) }),
  'corpus:get': () => ({
    ok: true, private: false, label: null,
    stats: { count: 0, totalSec: 0, train: { count: 0 }, holdout: { count: 0 } },
  }),
  'corpus:save': (payload) => ({
    ok: true,
    id: String((payload && payload.id) || ''),
    label: { split: 'train', edits: 1, text: String((payload && payload.text) || '') },
    stats: { count: 1, totalSec: 42, train: { count: 1 }, holdout: { count: 0 } },
  }),
  'corpus:stats': () => ({ ok: true, stats: { count: 1, totalSec: 42, train: { count: 1 }, holdout: { count: 0 } } }),
};

// [DOIT1] Gia lap bo ghi phim: giu trang thai phim micro + phim sua doan de kiem tra that
// (bam phim -> backend gia doi -> o phim ve dung to hop), va ghi lai moi lan goi de assert.
const STUB_CALLS = [];
function STUB_SHORTCUTS() {
  return Object.assign({}, CANNED['voice:state'].shortcuts);
}
// [DOIT1] Gia lap `saveTypingSettings`: ap patch vao WRITING, sap so tang dan nhu backend that,
// va tu choi cac to hop ma `normalizeTypingShortcut` se tu choi. Khong co buoc nay thi sau khi
// luu, the phim ve lai bang du lieu CU va nut preset khong bien mat.
function STUB_SAVE_TYPING(payload) {
  const patch = (payload && payload.patch) || {};
  const next = Object.assign({}, WRITING);
  if (Array.isArray(patch.shortcuts)) {
    next.shortcuts = patch.shortcuts.map((k) => {
      const sorted = String(k).split('+').map(Number).sort((a, b) => a - b).join('+');
      // Cung quy tac voi `normalizeTypingShortcut`: moi to hop Fn+Shift+Win la MOT phim Copilot.
      return /^91\+134\+160$|^134\+160\+91$|^92\+134\+161$|^134\+161\+92$/.test(sorted)
        ? '134+160+91' : sorted;
    });
  }
  if (typeof patch.imeShortcut === 'string') next.imeShortcut = patch.imeShortcut;
  if (typeof patch.doubleSpaceMs === 'number') next.doubleSpaceMs = patch.doubleSpaceMs;
  if (typeof patch.mode === 'string') next.mode = patch.mode;
  Object.assign(WRITING, next);
  return Promise.resolve({ ok: true, writing: WRITING, radial: RADIAL });
}
function STUB_SAVE_SHORTCUTS(payload) {
  const patch = payload || {};
  if (patch.holdChord === '160+162') return Promise.resolve({ error: 'invalid-shortcut' });
  if (patch.mode && patch.mode !== 'hold' && patch.mode !== 'toggle') return Promise.resolve({ error: 'invalid-mode' });
  Object.assign(CANNED['voice:state'].shortcuts, patch);
  return Promise.resolve(Object.assign({}, CANNED['voice:state'].shortcuts));
}

contextBridge.exposeInMainWorld('mitiStub', {
  calls: STUB_CALLS,
  take() { const out = STUB_CALLS.slice(); STUB_CALLS.length = 0; return out; },
  // [DOIT3] Cho phep bai kiem tra thay du lieu mau cua mot kenh truoc khi mo tab,
  // va gia lap mot kenh tra ve loi de kiem tra cau chu tieng Viet.
  set(channel, value) { CANNED[channel] = value; return true; },
  reset() { STUB_CALLS.length = 0; return true; },
});

contextBridge.exposeInMainWorld('mitiApi', {
  invoke(channel, payload) {
    // [DOIT1] Ghi lai MOI lan goi (kem payload) de kiem tra duoc "bam phim -> gui dung to hop".
    // Truoc day chi `settings:setShortcuts` tu ghi, nen `typing:save` bi coi la "khong goi".
    STUB_CALLS.push({ channel, payload });
    if (Object.prototype.hasOwnProperty.call(CANNED, channel)) {
      const v = CANNED[channel];
      return Promise.resolve(typeof v === 'function' ? v(payload) : v);
    }
    return Promise.resolve({ ok: true });
  },
  on() {
    return () => {};
  },
});
