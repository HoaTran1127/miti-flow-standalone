(function () {
  'use strict';

  const { invoke, on, toast, el, clear, openModal } = window.MitiHub;

  const PAGES = [
    { key: 'dictation', title: 'Đọc chính tả & Nhật ký', actionKey: 'dictationActions' },
    { key: 'transform', title: 'Biến đổi & Prompt', actionKey: 'transformActions' },
    { key: 'dictionary', title: 'Từ điển & Tự sửa', actionKey: 'dictionaryActions' },
    { key: 'typing', title: 'Gõ chữ & Radial', actionKey: 'typingActions' },
    { key: 'voice', title: 'Giọng nói & Micro', actionKey: 'voiceActions' },
    { key: 'settings', title: 'Cài đặt', actionKey: 'settingsActions' },
  ];

  const TITLES = {};
  const ACTION_KEYS = {};
  for (const p of PAGES) {
    TITLES[p.key] = p.title;
    ACTION_KEYS[p.key] = p.actionKey;
  }

  // Tên tab cũ (bookmark, lệnh từ backend, tray) vẫn phải mở đúng tab mới.
  const ALIASES = {
    dictation: 'dictation', history: 'dictation', logs: 'dictation', sessions: 'dictation',
    scratchpad: 'dictation', home: 'dictation',

    transform: 'transform', prompt: 'transform', prompts: 'transform', ai: 'transform',
    muse: 'transform', gemini: 'transform', llm: 'transform', polish: 'transform',

    dictionary: 'dictionary', dict: 'dictionary', words: 'dictionary', vocabulary: 'dictionary',
    autofix: 'dictionary', 'auto-fix': 'dictionary', snippets: 'dictionary',

    typing: 'typing', type: 'typing', writing: 'typing', telex: 'typing',
    keyboard: 'typing', radial: 'typing', shimmer: 'typing',

    voice: 'voice', 'ai-voice': 'voice', shortcuts: 'voice', account: 'voice',
    mic: 'voice', microphone: 'voice',

    settings: 'settings', system: 'settings', monitor: 'settings', log: 'settings',
  };

  let currentTab = 'dictation';
  let cleanupCurrent = null;
  let lastStatus = null;
  let navSeq = 0;

  const root = document.getElementById('page-root');
  const titleEl = document.getElementById('page-title');
  const railNav = document.getElementById('rail-nav');
  const topbarActions = document.getElementById('topbar-actions');
  const dictationBadge = document.getElementById('dictation-badge');
  const privacyToggle = document.getElementById('privacy-toggle');
  const privacySub = document.getElementById('privacy-sub');
  const museLoginBtn = document.getElementById('muse-login-btn');
  const lights = {
    whisper: { box: document.getElementById('light-whisper'), note: document.getElementById('light-whisper-note') },
    muse: { box: document.getElementById('light-muse'), note: document.getElementById('light-muse-note') },
    gemini: { box: document.getElementById('light-gemini'), note: document.getElementById('light-gemini-note') },
  };

  function setLight(which, state, note) {
    const l = lights[which];
    if (!l || !l.box) return;
    l.box.setAttribute('data-state', state);
    if (l.note) l.note.textContent = note;
  }

  function applyTheme(theme) {
    const t = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem('mitiTheme', t); } catch {}
  }

  function initTheme() {
    let saved = 'light';
    try { saved = localStorage.getItem('mitiTheme') || 'light'; } catch {}
    applyTheme(saved);
  }

  function renderTopActions(key) {
    clear(topbarActions);
    const factory = window.MitiTopActions && window.MitiTopActions[ACTION_KEYS[key]];
    if (typeof factory !== 'function') return;
    try {
      const nodes = factory();
      if (Array.isArray(nodes)) nodes.forEach((n) => { if (n) topbarActions.appendChild(n); });
      else if (nodes) topbarActions.appendChild(nodes);
    } catch (err) {
      console.error('top actions', err);
    }
  }

  async function go(tab) {
    const key = ALIASES[String(tab || '').toLowerCase()] || 'dictation';
    if (!window.MitiPages || typeof window.MitiPages[key] !== 'function') return;
    const seq = ++navSeq;
    currentTab = key;
    titleEl.textContent = TITLES[key] || 'MiTi Flow';

    railNav.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.setAttribute('aria-current', btn.getAttribute('data-tab') === key ? 'page' : 'false');
    });
    document.querySelector('.rail-bottom').querySelectorAll('.nav-btn').forEach((btn) => {
      btn.setAttribute('aria-current', btn.getAttribute('data-tab') === key ? 'page' : 'false');
    });

    if (typeof cleanupCurrent === 'function') {
      try { cleanupCurrent(); } catch {}
      cleanupCurrent = null;
    }

    clear(root);
    // Cụm phím tắt ở topbar do chính trang đăng ký (window.MitiTopActions.<key>Actions) trong
    // lúc render, nên phải vẽ SAU khi trang dựng xong — nếu vẽ trước thì lần mở đầu tiên sẽ trống.
    try {
      const cleanup = await window.MitiPages[key](root);
      if (seq !== navSeq) {
        if (typeof cleanup === 'function') { try { cleanup(); } catch {} }
        return;
      }
      if (typeof cleanup === 'function') cleanupCurrent = cleanup;
    } catch (err) {
      if (seq !== navSeq) return;
      root.appendChild(el('div', { className: 'card banner danger' },
        el('strong', null, 'Không hiển thị được trang này'),
        el('div', { className: 'muted' }, String((err && err.message) || err))
      ));
      toast('Không hiển thị được trang: ' + ((err && err.message) || err), true);
    }
    if (seq !== navSeq) return;
    renderTopActions(key);
  }

  // ---------- Thanh trạng thái ----------

  // [FIX-SSOT] Footer + mọi tab đọc CÙNG một nguồn: IPC `ai:status` (main dựng từ
  // `backend.aiStatusSnapshot()`). Trước đây footer gọi HTTP `/muse/acc/status` từ trang
  // `file://` — bị CORS + guard `isLocalApiRequest` chặn nên KHÔNG BAO GIỜ vẽ, và chỉ đếm
  // khóa chính nên lệch với tab Cài đặt (đếm cả khóa dự phòng).
  let aiSnapshot = null;

  function paintStatus(d) {
    lastStatus = d;
    aiSnapshot = d;
    const priv = d.mode === 'private' || d.private === true;

    privacyToggle.setAttribute('aria-pressed', priv ? 'true' : 'false');
    privacySub.textContent = priv
      ? 'Bật · 0 byte ra ngoài'
      : 'Tắt · AI sửa câu bật';

    // Whisper
    const asr = d.asr || {};
    if (asr.ready) {
      setLight('whisper', 'ok', (asr.compute || 'int8') + ' · ' + (asr.threads || 8) + 'T · ' + String(asr.lang || 'vi').toUpperCase());
    } else if (asr.running) {
      setLight('whisper', 'busy', 'nạp model…');
    } else {
      setLight('whisper', 'idle', 'chờ');
    }

    // Muse VM — `muse.authed === true` là đã đăng nhập (probe cookie thật).
    const muse = d.muse || {};
    if (priv) setLight('muse', 'idle', 'tắt');
    else if (muse.authed === true) setLight('muse', 'ok', muse.ready ? 'sẵn sàng' : 'đã đăng nhập');
    else if (muse.authed === null || muse.authed === undefined) setLight('muse', 'idle', 'chưa kiểm');
    else setLight('muse', 'off', 'chưa đăng nhập');

    // Gemini / bộ sửa — `hasKey` đã tính CẢ khóa chính lẫn khóa dự phòng (một nguồn ở backend).
    const provider = d.provider || d.correctionProvider || 'muse';
    const geminiOk = d.hasKey === true;
    if (priv) setLight('gemini', 'idle', 'tắt');
    else if (provider === 'gemini' && geminiOk) setLight('gemini', 'ok', 'Fast-Lane');
    else if (provider === 'gemini') setLight('gemini', 'off', 'thiếu khóa');
    else if (geminiOk) setLight('gemini', 'idle', 'dự phòng');
    else setLight('gemini', 'idle', 'chưa có khóa');

    // Nút đăng nhập Muse
    if (priv) {
      museLoginBtn.textContent = 'Đăng nhập Muse';
      museLoginBtn.disabled = true;
      museLoginBtn.title = 'Đang ở chế độ Riêng tư: không mở Muse';
    } else if (muse.authed === false) {
      museLoginBtn.textContent = 'Đăng nhập Muse';
      museLoginBtn.disabled = false;
      museLoginBtn.title = 'Mở cửa sổ Muse để đăng nhập';
    } else if (muse.authed === true) {
      museLoginBtn.textContent = muse.ready ? 'Muse đã kết nối' : 'Muse đã đăng nhập';
      museLoginBtn.disabled = false;
      museLoginBtn.title = 'Mở lại cửa sổ Muse';
    } else {
      museLoginBtn.textContent = 'Mở Muse';
      museLoginBtn.disabled = false;
      museLoginBtn.title = 'Mở cửa sổ Muse';
    }
  }

  async function refreshStatus() {
    // Đọc nguồn chung qua IPC (không dùng HTTP từ file:// nữa). Snapshot đã có `mode` thật.
    const st = await invoke('ai:status').catch(() => null);
    if (!st || st.error) return;
    paintStatus(st);
  }

  // ---------- Sự kiện thanh trạng thái ----------

  privacyToggle.addEventListener('click', async () => {
    const priv = privacyToggle.getAttribute('aria-pressed') === 'true';
    // [FIX-SSOT] Đổi chế độ qua IPC thật (HTTP /muse/prefs từ file:// bị chặn) rồi vẽ lại ngay.
    const r = await invoke('miti:muse', { op: 'prefs', patch: { accMode: priv ? 'accurate' : 'private' } }).catch(() => null);
    if (!r || r.error) {
      toast('Chưa đổi được chế độ. Hãy thử lại.', true);
      return;
    }
    await refreshStatus();
    void go(currentTab);
  });

  museLoginBtn.addEventListener('click', async () => {
    const st = aiSnapshot || {};
    const priv = st.mode === 'private' || st.private === true;
    if (priv) {
      toast('Đang ở chế độ Riêng tư nên không mở Muse.', true);
      return;
    }
    // [FIX-MUSE-LOGIN] Mở cửa sổ muse.ai (partition persist:muse) rồi kiểm phiên thật bằng cookie.
    const r = await invoke('miti:muse', { op: 'show' }).catch(() => null);
    if (r && r.shown === false && r.mode === 'private') {
      toast('Đang ở chế độ Riêng tư nên không mở Muse.', true);
      return;
    }
    // Probe ngay (nếu đã có cookie) và lại sau khi người dùng kịp đăng nhập.
    void invoke('ai:museCheck').catch(() => null).then(() => refreshStatus());
    setTimeout(() => { void invoke('ai:museCheck').catch(() => null).then(() => refreshStatus()); }, 4000);
  });

  // ---------- Cài đặt nhanh ----------

  async function openSettings() {
    const st = lastStatus || {};
    const prefs = st.mode ? { accMode: st.mode, accOverlay: st.overlay ? st.overlay.on : true } : {};
    let version = '';
    try { version = await invoke('app:getVersion'); } catch {}

    openModal((box, close) => {
      const wrap = el('div', { className: 'field-grid' });
      box.appendChild(wrap);

      wrap.appendChild(el('div', { className: 'row-between' },
        el('h3', { className: 'card-title' }, 'Cài đặt nhanh'),
        el('button', { type: 'button', className: 'btn', onClick: close }, 'Đóng')
      ));

      const themeNow = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      const themeSel = el('select', {
        value: themeNow,
        onChange: (e) => applyTheme(e.target.value),
      },
        el('option', { value: 'light' }, 'Sáng (kim loại nhẹ)'),
        el('option', { value: 'dark' }, 'Tối')
      );

      wrap.appendChild(el('div', { className: 'row' },
        el('label', null, 'Giao diện ', themeSel),
        el('button', {
          type: 'button',
          className: 'btn',
          onClick: async () => {
            await invoke('app:toggleMonitor');
            toast('Đã bật/tắt cửa sổ Theo dõi Muse.');
          },
        }, 'Theo dõi Muse (Ctrl+Alt+L)')
      ));

      wrap.appendChild(el('label', { className: 'check-row' },
        el('input', {
          type: 'checkbox',
          checked: prefs.accOverlay !== false,
          onChange: async (e) => {
            const r = await invoke('miti:muse', { op: 'prefs', patch: { accOverlay: !!e.target.checked } }).catch(() => null);
            if (!r || r.error) toast('Chưa lưu được tùy chọn thẻ nổi.', true);
            else { await refreshStatus(); toast('Đã cập nhật thẻ nổi trạng thái.'); }
          },
        }),
        el('span', null,
          el('strong', null, 'Hiện thẻ nổi trạng thái'),
          el('span', { className: 'check-note' }, 'Pill nhỏ ở góc màn hình khi đang nghe / đang sửa câu.')
        )
      ));

      wrap.appendChild(el('hr', { className: 'soft' }));
      wrap.appendChild(el('div', { className: 'kv' },
        el('span', null, 'Phiên bản'), el('b', null, version || '1.6.1297'),
        el('span', { style: { marginLeft: '12px' } }, 'Dữ liệu'), el('b', null, '%APPDATA%\\MiTi Flow')
      ));
      wrap.appendChild(el('div', { className: 'muted' },
        'Phím hệ thống: Ctrl+Alt+M đổi Chính xác / Riêng tư · Ctrl+Alt+L mở Theo dõi Muse · Ctrl+Alt+X huỷ phiên · Ctrl+Alt+F10 viết prompt.'));
    });
  }

  document.getElementById('settings-btn').addEventListener('click', () => { void openSettings(); });

  // ---------- Điều hướng / cửa sổ ----------

  function onRailClick(ev) {
    const btn = ev.target.closest('.nav-btn');
    if (!btn) return;
    const tab = btn.getAttribute('data-tab');
    if (tab) void go(tab);
  }
  railNav.addEventListener('click', onRailClick);
  document.querySelector('.rail-bottom').addEventListener('click', onRailClick);

  document.getElementById('win-min').addEventListener('click', () => void invoke('app:windowAction', 'minimize'));
  document.getElementById('win-max').addEventListener('click', () => void invoke('app:windowAction', 'maximize'));
  document.getElementById('win-close').addEventListener('click', () => void invoke('app:windowAction', 'close'));

  // ---------- Đồng bộ trạng thái / sự kiện backend ----------

  on('history:needsUpdate', () => {
    if (currentTab === 'dictation') void go('dictation');
  });

  on('dictionary:needsUpdate', () => {
    if (currentTab === 'dictionary') void go('dictionary');
  });

  on('miti:mode-changed', () => {
    void refreshStatus();
    void go(currentTab);
  });

  // [FIX-SSOT] Khoa Gemini/Groq, phiên Muse, chế độ Riêng tư vừa đổi ở bất kỳ đâu -> main đẩy
  // `ai:updated` (cùng `aiStatusSnapshot()`), footer + tab đang mở vẽ lại ngay, không chờ poll 3 s.
  on('ai:updated', (snap) => {
    if (!snap || typeof snap !== 'object') { void refreshStatus(); return; }
    paintStatus(snap);
    if (currentTab === 'settings' || currentTab === 'voice') void go(currentTab);
  });

  on('miti:dictation-state', (state) => {
    const map = {
      recording: ['Đang nghe…', 'warn'],
      transcribing: ['Đang nhận giọng…', 'ok'],
      polishing: ['AI đang sửa…', 'ok'],
    };
    const info = map[state];
    if (!info) {
      dictationBadge.hidden = true;
    } else {
      dictationBadge.hidden = false;
      dictationBadge.textContent = info[0];
      dictationBadge.className = 'status-chip ' + info[1];
    }
  });

  // Tương thích backend: radial "Cài đặt" và các lệnh mở tab cũ.
  // `refreshActions` để trang tự vẽ lại cụm phím tắt ở topbar khi trạng thái của nó đổi.
  window.MitiHubRouter = {
    go,
    refreshActions: () => renderTopActions(currentTab),
  };
  window.__mitiOpenWriting = () => { void go('typing'); return { ok: true }; };
  window.__mitiSelectSettingsTab = (tab) => { void go(tab); return { ok: true }; };
  on('hub:openSettings', (payload) => {
    void go((payload && payload.page) || 'settings');
  });

  initTheme();
  void go('dictation');
  void refreshStatus();
  setInterval(() => { void refreshStatus(); }, 3000);
})();
