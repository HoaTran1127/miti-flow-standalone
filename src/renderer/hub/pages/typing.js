(function () {
  'use strict';

  const { invoke, museOp, el, clear, toast } = window.MitiHub;

  // Tab 2 — "Gõ chữ & Telex": bộ gõ Telex + sửa dấu lùi, Space×2 (kèm Hybrid Shimmer),
  // Radial Menu. Mỗi lần bấm Lưu là gọi thẳng `typing:save` / `typing:radialSave` để
  // backend ghi cài đặt rồi đẩy xuống pin_worker ngay, không cần khởi động lại.
  async function renderTypingPage(root) {
    clear(root);
    const stack = el('div', { className: 'page-stack', 'data-testid': 'miti-typing-page' });
    root.appendChild(stack);

    let alive = true;
    let state = null;      // { writing, radial, private }
    let busy = false;
    let cards = [];
    let radialDraft = null;

    // Mỗi thẻ mang thông điệp riêng để một thao tác ở thẻ này không ghi đè thông báo thẻ khác.
    let msg = '';
    let msgKind = '';
    let radialMsg = '';
    let radialMsgKind = '';
    // [DOIT3-5.5] Timer tự làm mới bảng thẻ Radial (3000 ms) — khai báo ở đây để hàm dọn
    // ở cuối trang huỷ được, không rò interval khi rời tab.
    let radialTimer = null;

    // [DOIT3-5.5] Thông điệp lỗi gốc tiếng Việt của bảng thẻ Radial. Ba mã đầu lấy NGUYÊN VĂN
    // từ bản gốc (`ERR` trong `src/main/backend.js` ~10791 và `radial.js`): không được in mã
    // thô `too-many-cards` ra cho người dùng đọc.
    const RADIAL_ERR = {
      'too-many-cards': 'Tối đa 8 app.',
      'invalid-name': 'Tên hiển thị cần 1–24 ký tự.',
      'invalid-match': 'Tên .exe chỉ gồm chữ, số, dấu . _ - ; hoặc nhập từ khóa tiêu đề.',
      'invalid-launch': 'Đường dẫn mở app phải là tệp .exe có thật hoặc địa chỉ https:// hợp lệ.',
      'invalid-setting': 'Giá trị không hợp lệ.',
      'save-failed': 'Không ghi được cấu hình.',
    };

    const telexCard = el('section', { className: 'card', 'data-testid': 'miti-telex-card' });
    const keysCard = el('section', { className: 'card', 'data-testid': 'miti-typing-keys-card' });
    const spaceCard = el('section', { className: 'card', 'data-testid': 'miti-space-card' });
    const scoreCard = el('section', { className: 'card', 'data-testid': 'miti-scoring-card' });
    const radialCard = el('section', { className: 'card', 'data-testid': 'miti-radial-card' });
    stack.appendChild(telexCard);
    stack.appendChild(keysCard);
    stack.appendChild(spaceCard);
    stack.appendChild(scoreCard);
    stack.appendChild(radialCard);

    // Cụm phím tắt đặc trưng của trang, hiện ở góc phải topbar.
    window.MitiTopActions = window.MitiTopActions || {};
    window.MitiTopActions.typingActions = () => [
      el('span', { className: 'hotkey-chip', title: 'Bấm Space hai lần sau một đoạn để AI sửa' },
        el('span', { className: 'kbd' }, 'Space × 2'), el('span', { className: 'hk-label' }, 'sửa đoạn')),
      el('span', { className: 'hotkey-chip', title: 'Bật/tắt bộ gõ Telex' },
        el('span', { className: 'kbd' }, 'Ctrl Shift'), el('span', { className: 'hk-label' }, 'Telex')),
      el('span', { className: 'hotkey-chip', title: 'Copy hai lần để mở Radial Menu' },
        el('span', { className: 'kbd' }, 'Ctrl C C'), el('span', { className: 'hk-label' }, 'Radial')),
    ];

    // [DOIT1] Giữ nguyên các mã lỗi của bản gốc; chỉ đổi câu chữ tiếng Việt cho rõ.
    const ERR = {
      'shortcut-taken': 'Tổ hợp này đang được dùng. Hãy thử tổ hợp khác.',
      'key-required': 'Hãy lưu khóa API Gemini trước khi bật tự động.',
      'invalid-shortcut': 'Tổ hợp này không được hỗ trợ. Để gán phím Copilot, bấm Thêm phím Copilot.',
      'invalid-engine': 'AI sửa đoạn không hợp lệ.',
      'ime-modifiers-only': 'Phím Bộ gõ chỉ nhận tổ hợp phím bổ trợ như Ctrl+Shift hoặc Alt+Shift.',
      'invalid-setting': 'Giá trị không hợp lệ.',
      'invalid-double-space-window': 'Nhịp Space × 2 nằm ngoài khoảng cho phép.',
      'save-failed': 'Không ghi được tệp cài đặt.',
    };

    // [GROQ-CHAT] Tên bộ não đang sửa đoạn — chip + câu chữ phải khớp lựa chọn thật.
    const engineName = (w) => (w && w.engine === 'groq' ? 'Groq' : w && w.engine === 'muse' ? 'Muse' : 'Gemini');
    const engineChip = (w, short) => {
      const n = engineName(w);
      return short ? n + ' sửa đoạn' : n + ' sửa văn bản';
    };
    const engineReady = (w) => !!(w && (w.keyReady !== undefined ? w.keyReady : w.hasKey));

    function setMsg(text, kind) { msg = text || ''; msgKind = kind || ''; }

    // Trả về true nếu backend nhận cài đặt (để chỗ gọi biết có nên vẽ lại theo dữ liệu mới).
    async function save(patch, okText) {
      if (busy) return false;
      busy = true;
      setMsg('', '');
      paintTelex();
      paintKeys();
      paintSpace();
      paintScore();
      let ok = false;
      try {
        const r = await invoke('typing:save', { patch });
        if (!r || r.error) {
          setMsg(ERR[(r && r.error) || ''] || 'MiTi chưa lưu được cài đặt.', 'warn');
          if (r && r.error) toast(ERR[r.error] || 'MiTi chưa lưu được cài đặt.', true);
        } else {
          state = Object.assign({}, state, { writing: r.writing, radial: r.radial });
          setMsg(okText || 'Đã lưu — bộ gõ nhận cài đặt mới ngay.', 'ok');
          ok = true;
        }
      } catch (e) {
        setMsg('Không gọi được backend: ' + ((e && e.message) || e), 'warn');
      } finally {
        busy = false;
        paintTelex();
        paintKeys();
        paintSpace();
        paintScore();
      }
      return ok;
    }

    // ---------- Card 1: Telex ----------
    function paintTelex() {
      clear(telexCard);
      const w = state && state.writing;
      telexCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Bộ gõ Telex & sửa dấu lùi'),
          el('p', { className: 'card-sub' }, 'Gõ tiếng Việt trực tiếp trong mọi ô nhập liệu. Sửa dấu lùi: quay lại từ đã gõ rồi thêm dấu, MiTi sửa tại chỗ.')
        ),
        el('span', { className: 'status-chip ' + (w && w.telex ? 'ok' : '') }, w && w.telex ? 'Telex đang bật' : 'Telex đang tắt')
      ));

      if (!w) {
        telexCard.appendChild(el('div', { className: 'muted' }, 'Đang đọc cài đặt…'));
        return;
      }

      const row = (key, label, note) => el('label', { className: 'check-row' },
        el('input', {
          type: 'checkbox',
          'data-testid': 'miti-writing-' + key,
          checked: !!w[key],
          disabled: busy,
          onChange: (e) => void save({ [key]: e.target.checked }, (e.target.checked ? 'Đã bật ' : 'Đã tắt ') + label.toLowerCase() + '.'),
        }),
        el('span', null, el('strong', null, label), note && el('span', { className: 'check-note' }, note))
      );

      telexCard.appendChild(el('div', { className: 'stack-tight' },
        row('telex', 'Bật bộ gõ Telex', 'Bật/tắt nhanh bằng ' + (w.imeLabel || 'Ctrl+Shift') + ' (dự phòng Ctrl+Alt+F7).'),
        row('telexRetro', 'Sửa dấu lùi về', 'Gõ "sô" rồi bấm s → "số"; áp dụng cả ô nhập liệu web/Electron.'),
        row('fastPaste', 'Dán nhanh đoạn dài', 'Đoạn trên 20 ký tự dán theo lô 64 ký tự, trả clipboard ngay.'),
        row('typingDict', 'Tự sửa & gợi ý theo từ điển', 'Áp dụng cặp từ đã duyệt ngay khi gõ, xác nhận bằng Space.')
      ));

      if (msg) telexCard.appendChild(el('div', { className: 'banner ' + msgKind, role: 'status', style: { marginTop: '10px' } }, msg));
    }

    // ---------- Card 2: Phím tắt sửa đoạn (bộ ghi phím thật) ----------
    // Port `hubTypingShortcut` của bản gốc (bundle gốc offset ~564.908): ghi phím thật, tối đa 4 tổ hợp,
    // preset "Thêm Space × 2" / "Thêm phím Copilot", phím chuyển bộ gõ + nút "Về Ctrl+Shift", nút xoá
    // tổ hợp, và lắng nghe `miti-typing-reset`. Backend (`saveTypingSettings`) vẫn là trọng tài cuối:
    // `shortcut-taken` / `key-required` / `invalid-shortcut` / `invalid-engine` / `ime-modifiers-only`.
    let keyMsg = '';
    let keyMsgKind = '';
    let resetHooked = false;

    const onTypingReset = () => {
      if (!alive) return;
      const st = state && state.writing;
      if (!st) return;
      void save({
        shortcuts: ['32+32'],
        doubleSpaceMs: st.defaultDoubleSpaceMs,
        imeShortcut: st.defaultImeShortcut,
      }, 'Đã đặt lại phím sửa đoạn về mặc định.').then(() => { keyMsg = ''; paintKeys(); });
    };

    function canonCopilot(chord, copilot) {
      // Bản gốc coi mọi tổ hợp Fn+Shift+Win (134+160+91 / 134+161+92) là "phím Copilot" duy nhất.
      return /^134\+16[01]\+9[12]$/.test(chord) ? copilot : chord;
    }

    function paintKeys() {
      clear(keysCard);
      const Rec = window.MitiRecorder;
      const w = state && state.writing;
      keysCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Phím tắt sửa đoạn'),
          el('p', { className: 'card-sub' }, 'Bấm vào ô rồi bấm tổ hợp thật trên bàn phím. Tổ hợp này dùng để gọi AI sửa đúng đoạn vừa gõ, dùng được ở mọi ô nhập liệu.')
        ),
        w && el('span', { className: 'status-chip ' + (w.engine === 'muse' ? 'ok' : '') },
          engineChip(w))
      ));

      if (!w) {
        keysCard.appendChild(el('div', { className: 'muted' }, 'Đang đọc phím tắt…'));
        return;
      }

      // [GROQ-CHAT] Chọn rõ bộ não sửa đoạn: Tự động (theo nhà cung cấp AI sửa câu) / Muse /
      // Gemini / Groq. Lưu thẳng vào `engineSaved`; backend là trọng tài cuối (invalid-engine).
      const engOpts = [
        ['auto', 'Tự động — ' + engineName(w)],
        ['muse', 'Muse'],
        ['gemini', 'Gemini'],
        ['groq', 'Groq'],
      ];
      const engSel = el('select', {
        'data-testid': 'miti-typing-engine',
        disabled: busy,
        onChange: (e) => {
          const v = e.target.value;
          void save({ engine: v === 'auto' ? null : v }, v === 'auto' ? 'Đã để AI sửa đoạn tự chọn theo nhà cung cấp.' : 'Đã chọn ' + v + ' sửa đoạn.');
        },
      }, ...engOpts.map(([val, text]) => el('option', { value: val }, text)));
      engSel.value = (w.engineSaved || 'auto');
      keysCard.appendChild(el('div', { className: 'row', style: { marginBottom: '12px', flexWrap: 'wrap', gap: '8px' } },
        el('label', null, 'AI sửa đoạn ', engSel),
        el('span', { className: 'muted' }, w.engine === 'muse'
          ? 'Muse sửa cả câu qua phiên đã đăng nhập.'
          : w.engine === 'groq'
            ? (w.hasGroqKey ? 'Groq (Llama) trả qua api.groq.com.' : 'Cần khóa Groq — nhập ở tab Cài đặt.')
            : (w.hasKey ? 'Gemini trả kết quả nhanh.' : 'Cần khóa Gemini — nhập ở tab Cài đặt.'))
      ));
      if (!Rec) {
        keysCard.appendChild(el('div', { className: 'banner warn' }, 'Thiếu bộ ghi phím — hãy tải lại cửa sổ MiTi.'));
        return;
      }

      const shortcuts = Array.isArray(w.shortcuts) ? w.shortcuts.slice() : [];
      const limit = Number(w.shortcutLimit || 4);
      const copilot = w.copilotShortcut || '134+160+91';
      const doubleSpace = shortcuts.includes('32+32');
      const canAdd = shortcuts.length < limit;
      const imeShortcut = w.imeShortcut || '';
      const existing = [...shortcuts, imeShortcut].filter(Boolean).map((k) => canonCopilot(k, copilot));

      const fail = (text) => { keyMsg = text; keyMsgKind = 'warn'; toast(text, true); paintKeys(); };

      // Ghi / đổi một tổ hợp trong danh sách. `before === ''` nghĩa là thêm mới.
      const changeShortcut = async (before, recorded) => {
        const after = canonCopilot(recorded, copilot);
        if (after === before) return;
        if (!after) {
          if (!before) return;
          const next = shortcuts.filter((k) => k !== before);
          const ok = await save({ shortcuts: next }, 'Đã xoá tổ hợp ' + Rec.toLabel(before) + '.');
          if (ok) { keyMsg = ''; paintKeys(); } else paintKeys();
          return;
        }
        // Tổ hợp đã có ở dòng khác (kể cả phím Bộ gõ) thì báo ngay, không chờ backend.
        const others = [...shortcuts.filter((k) => k !== before), imeShortcut]
          .filter(Boolean).map((k) => canonCopilot(k, copilot));
        if (others.includes(after)) {
          fail(ERR['shortcut-taken']);
          return;
        }
        const next = before
          ? shortcuts.map((k) => (k === before ? after : k))
          : [...shortcuts, after];
        const ok = await save({ shortcuts: next }, before
          ? 'Đã đổi tổ hợp thành ' + Rec.toLabel(after) + '.'
          : 'Đã thêm tổ hợp ' + Rec.toLabel(after) + '.');
        if (ok) { keyMsg = ''; paintKeys(); } else paintKeys();
      };

      const saveIme = async (recorded) => {
        const after = recorded || '';
        if (after === imeShortcut) return;
        const ok = await save({ imeShortcut: after }, after
          ? 'Đã đổi phím Bộ gõ: ' + Rec.toLabel(after) + '.'
          : 'Đã tắt phím chuyển Bộ gõ.');
        if (ok) { keyMsg = ''; paintKeys(); } else paintKeys();
      };

      // --- danh sách tổ hợp ---
      const rows = el('div', { className: 'stack-tight', 'data-testid': 'miti-proofread-settings' });
      const list = shortcuts.length ? shortcuts : [];
      if (!list.length) {
        rows.appendChild(el('div', { className: 'muted' }, 'Chưa có tổ hợp nào — bấm ô bên dưới để ghi tổ hợp đầu tiên.'));
      }
      list.forEach((key) => {
        const isCopilot = key === copilot;
        const rec = Rec.createRecorder({
          testId: 'miti-proofread-recorder-' + key,
          value: key,
          label: isCopilot ? 'Copilot' : undefined,
          // [FIX-MOUSE] Tổ hợp sửa đoạn do hook bàn phím bắt, chưa poll chuột -> từ chối rõ ràng
          // ngay ở bộ ghi thay vì để backend trả invalid-shortcut chung chung.
          allowMouse: false,
          existing: existing.filter((k) => k !== canonCopilot(key, copilot)),
          onError: (code, text) => fail(text),
          onChange: (chord) => { void changeShortcut(key, chord); },
        });
        rows.appendChild(el('div', { className: 'rec-row' },
          el('div', { className: 'row', style: { gap: '8px' } },
            rec.el,
            isCopilot && el('span', { className: 'status-chip' }, 'Copilot')),
          el('button', {
            type: 'button', className: 'btn danger', title: 'Xoá tổ hợp này',
            'data-testid': 'miti-proofread-remove-' + key,
            onClick: () => { void changeShortcut(key, ''); },
          }, 'Xoá'))
        );
      });

      if (canAdd) {
        const addRec = Rec.createRecorder({
          testId: 'miti-proofread-add',
          value: '',
          placeholder: 'Bấm để ghi tổ hợp mới',
          allowMouse: false,
          existing,
          onError: (code, text) => fail(text),
          onChange: (chord) => { if (chord) void changeShortcut('', chord); },
        });
        rows.appendChild(el('div', { className: 'rec-row' },
          addRec.el,
          el('span', { className: 'status-chip' }, list.length + '/' + limit)));
      }
      keysCard.appendChild(rows);

      // --- preset ---
      keysCard.appendChild(el('div', { className: 'rec-presets' },
        canAdd && !doubleSpace && el('button', {
          type: 'button', className: 'btn', 'data-testid': 'miti-proofread-double-space',
          onClick: () => { void changeShortcut('', '32+32'); },
        }, 'Thêm Space × 2'),
        canAdd && !shortcuts.includes(copilot) && el('button', {
          type: 'button', className: 'btn', 'data-testid': 'miti-proofread-copilot',
          onClick: () => { void changeShortcut('', copilot); },
        }, 'Thêm phím Copilot'),
        shortcuts.length > 0 && el('button', {
          type: 'button', className: 'btn', 'data-testid': 'miti-proofread-clear',
          onClick: () => void save({ shortcuts: [] }, 'Đã xoá hết tổ hợp sửa đoạn.').then((ok) => { if (ok) { keyMsg = ''; paintKeys(); } }),
        }, 'Xoá hết tổ hợp')
      ));

      // --- phím chuyển bộ gõ ---
      keysCard.appendChild(el('hr', { className: 'soft', style: { margin: '14px 0 12px' } }));
      const imeRec = Rec.createRecorder({
        testId: 'miti-ime-shortcut',
        value: imeShortcut,
        // Không dùng `w.imeLabel` làm nhãn: nhãn đó do backend tính lúc nạp và có thể còn là
        // giá trị cũ ngay sau khi người dùng vừa ghi tổ hợp mới. Bộ ghi tự dịch mã → nhãn.
        placeholder: 'Chưa gán — bấm để ghi (vd Ctrl + Shift)',
        allowStandalone: false,
        allowMouse: false,
        existing: existing.filter((k) => k !== canonCopilot(imeShortcut, copilot)),
        onError: (code, text) => fail(text),
        onChange: (chord) => { void saveIme(chord); },
      });
      keysCard.appendChild(el('div', { className: 'rec-row' },
        el('div', null,
          el('div', { className: 'opt-h' }, 'Bật/tắt Bộ gõ tiếng Việt'),
          el('div', { className: 'opt-d' }, 'Mặc định Ctrl+Shift như UniKey: bấm rồi thả, không kèm phím khác. Ctrl+Alt+F7 luôn dùng được.')),
        imeRec.el
      ));
      keysCard.appendChild(el('div', { className: 'rec-presets' },
        imeShortcut !== w.defaultImeShortcut && el('button', {
          type: 'button', className: 'btn', 'data-testid': 'miti-ime-default',
          onClick: () => { void saveIme(w.defaultImeShortcut); },
        }, 'Về Ctrl+Shift'),
        imeShortcut && el('button', {
          type: 'button', className: 'btn', 'data-testid': 'miti-ime-off',
          onClick: () => { void saveIme(''); },
        }, 'Tắt phím Bộ gõ'),
        el('button', {
          type: 'button', className: 'btn', 'data-testid': 'miti-typing-reset',
          onClick: () => {
            keyMsg = '';
            void save({
              shortcuts: ['32+32'],
              doubleSpaceMs: w.defaultDoubleSpaceMs,
              imeShortcut: w.defaultImeShortcut,
            }, 'Đã đặt lại phím sửa đoạn về mặc định.').then((ok) => { if (ok) paintKeys(); });
          },
        }, 'Đặt lại phím')
      ));

      // Lỗi / thông báo của riêng thẻ phím.
      if (keyMsg) keysCard.appendChild(el('div', { className: 'rec-error', role: 'alert', 'data-testid': 'miti-typing-key-error' }, keyMsg));
    }

    // ---------- Card 3: Space×2 + Shimmer ----------
    // [DOIT3-4.6] Debounce 400 ms cho thanh truot "Nhịp bấm" (doubleSpaceMs).
    // Ban goc (`hubTypingShortcut`, bundle goc offset ~552.913) lam dung nhu sau:
    //   onChange: value => { slider.current.pending = value; setDragValue(value);
    //                        clearTimeout(slider.current.timer);
    //                        slider.current.timer = setTimeout(commitSpeed, 400); }
    //   onPointerUp / onKeyUp / onBlur: commitSpeed
    //   commitSpeed: clearTimeout -> neu pending !== settings.doubleSpaceMs thi save
    // Thieu debounce thi moi buoc keo 10 ms xa mot lan `typing:save` -> pin_worker.ps1 bi
    // xa lien tuc hang chuc lan cho mot cu keo. Ba biến dưới đây giữ đúng cơ chế đó.
    let speedTimer = null;
    let speedPending = null;
    let sliderHeld = false;   // đang giữ chuột/phím trên thanh trượt

    function commitSpeed() {
      if (speedTimer) { clearTimeout(speedTimer); speedTimer = null; }
      const v = speedPending;
      speedPending = null;
      sliderHeld = false;
      if (v == null) return;
      const cur = Number((state && state.writing && state.writing.doubleSpaceMs) || 0);
      if (v === cur) return;   // không đổi thì không xả IPC
      void save({ doubleSpaceMs: v }, 'Đã đổi nhịp Space × 2.');
    }

    function paintSpace() {
      // Đang kéo thanh trượt thì KHÔNG dựng lại thẻ: `save()` gọi paintSpace() và nếu thay
      // node <input type="range"> giữa cú kéo, con trỏ mất chuột và thanh trượt nhảy về cũ.
      // Lần vẽ đầy đủ diễn ra ngay sau commitSpeed() (đã hạ sliderHeld trước khi save).
      if (sliderHeld) return;
      clear(spaceCard);
      const w = state && state.writing;
      spaceCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Space × 2 & Hybrid Shimmer'),
          el('p', { className: 'card-sub' }, 'Bấm Space hai lần sau một đoạn để AI sửa ngay trong ô nhập liệu. Shimmer phủ cấp dòng khi đang xử lý.')
        ),
        w && el('span', { className: 'status-chip' }, engineChip(w, true))
      ));

      if (!w) {
        spaceCard.appendChild(el('div', { className: 'muted' }, 'Đang đọc cài đặt…'));
        return;
      }

      const shortcuts = Array.isArray(w.shortcuts) ? w.shortcuts : [];
      const doubleSpace = shortcuts.includes('32+32');
      const speedVal = Number(w.doubleSpaceMs || 380);
      const speedOut = el('span', { className: 'mono' }, speedVal + ' ms');

      spaceCard.appendChild(el('div', { className: 'row' },
        el('label', { className: 'check-row', style: { flex: '1', minWidth: '230px' } },
          el('input', {
            type: 'checkbox',
            'data-testid': 'miti-space-double',
            checked: doubleSpace,
            disabled: busy,
            onChange: (e) => {
              const next = e.target.checked
                ? Array.from(new Set([...shortcuts, '32+32']))
                : shortcuts.filter((x) => x !== '32+32');
              void save({ shortcuts: next }, e.target.checked ? 'Đã bật Space × 2.' : 'Đã tắt Space × 2.');
            },
          }),
          el('span', null,
            el('strong', null, 'Bật Space × 2'),
            el('span', { className: 'check-note' }, 'Bấm Space hai lần liên tiếp để gọi AI sửa đoạn vừa gõ.')
          )
        ),
        el('label', null, 'Nhịp bấm ',
          el('input', {
            type: 'range',
            min: '200',
            max: '650',
            step: '10',
            value: speedVal,
            'data-testid': 'miti-proofread-space-speed',
            style: { width: '150px' },
            // Kéo: chỉ cập nhật số hiển thị + hẹn giờ, KHÔNG gọi IPC.
            onInput: (e) => {
              const v = Number(e.target.value);
              speedOut.textContent = v + ' ms';
              speedPending = v;
              sliderHeld = true;
              if (speedTimer) clearTimeout(speedTimer);
              speedTimer = setTimeout(commitSpeed, 400);
            },
            // Nhả chuột / nhả phím / rời ô: chốt ngay, không chờ hết 400 ms.
            onPointerUp: () => commitSpeed(),
            onKeyUp: () => commitSpeed(),
            onBlur: () => commitSpeed(),
            onChange: () => commitSpeed(),
          }),
          speedOut
        )
      ));

      spaceCard.appendChild(el('div', { className: 'sep-title', style: { marginTop: '12px', marginBottom: '8px' } }, 'Chế độ xem lại / tự sửa'));

      const delivery = w.mode === 'automatic' ? 'auto' : 'review';
      const canAuto = engineReady(w);
      const autoWhy = ERR['key-required'].replace('Gemini', engineName(w));
      spaceCard.appendChild(el('div', { className: 'opt-grid' },
        el('button', {
          type: 'button',
          className: 'opt-card',
          'aria-pressed': delivery === 'review' ? 'true' : 'false',
          disabled: busy,
          onClick: () => void save({ mode: 'manual' }, 'Đã chọn: xem lại trước khi áp dụng.'),
        },
          el('div', { className: 'opt-h' }, 'Xem lại (Review)'),
          el('div', { className: 'opt-d' }, 'Hiện thẻ kết quả, bạn duyệt rồi mới thay chữ')
        ),
        el('button', {
          type: 'button',
          className: 'opt-card',
          'aria-pressed': delivery === 'auto' ? 'true' : 'false',
          disabled: busy || !canAuto,
          title: canAuto ? 'Áp dụng ngay sau khi AI trả kết quả' : autoWhy,
          onClick: () => {
            // Chặn thật ở UI: bộ não đang chọn chưa đủ điều kiện thì không gửi lệnh.
            if (!canAuto) { toast(autoWhy, true); setMsg(autoWhy, 'warn'); paintSpace(); return; }
            void save({ mode: 'automatic' }, 'Đã chọn: tự sửa khi gõ.');
          },
        },
          el('div', { className: 'opt-h' }, 'Tự sửa (Auto)'),
          el('div', { className: 'opt-d' }, canAuto ? 'Áp dụng ngay sau khi AI trả kết quả' : autoWhy + ' — thêm ở tab Cài đặt')
        )
      ));

      // Hybrid Shimmer
      const sh = w.shimmer || { enabled: true, tone: 'ice', seconds: 1.8, fontPx: 13 };
      const secOut = el('output', { className: 'mono' }, Number(sh.seconds).toFixed(1) + 's');
      const fontOut = el('output', { className: 'mono' }, sh.fontPx + 'px');

      const toneSel = el('select', {
        'data-testid': 'miti-shimmer-tone',
        disabled: busy,
        onChange: (e) => void save({ shimmer: { tone: e.target.value } }, 'Đã đổi tông Shimmer.'),
      },
        el('option', { value: 'ice' }, 'Bạc Băng'),
        el('option', { value: 'gold' }, 'Ánh Kim Champagne'),
        el('option', { value: 'violet' }, 'Tím Cực Quang')
      );
      toneSel.value = sh.tone;

      spaceCard.appendChild(el('hr', { className: 'soft', style: { marginTop: '14px' } }));
      spaceCard.appendChild(el('label', { className: 'check-row' },
        el('input', {
          type: 'checkbox',
          'data-testid': 'miti-shimmer-on',
          checked: sh.enabled !== false,
          disabled: busy,
          onChange: (e) => void save({ shimmer: { enabled: e.target.checked } }, e.target.checked ? 'Đã bật Shimmer.' : 'Đã tắt Shimmer.'),
        }),
        el('span', null,
          el('strong', null, 'Hybrid Shimmer khi chờ AI sửa'),
          el('span', { className: 'check-note' }, 'Phủ cấp dòng đang chờ, ẩn pill "đang sửa…" để không che chữ.')
        )
      ));

      spaceCard.appendChild(el('div', { className: 'row', style: { marginTop: '10px' } },
        el('label', null, 'Tông ', toneSel),
        el('label', null, 'Thời gian quét ',
          el('input', {
            type: 'range',
            min: '0.8',
            max: '3.0',
            step: '0.1',
            value: sh.seconds,
            'data-testid': 'miti-shimmer-seconds',
            style: { width: '130px' },
            onInput: (e) => { secOut.textContent = Number(e.target.value).toFixed(1) + 's'; },
            onChange: (e) => void save({ shimmer: { seconds: Number(e.target.value) } }, 'Đã đổi tốc độ Shimmer.'),
          }),
          secOut
        ),
        el('label', null, 'Cỡ chữ ',
          el('input', {
            type: 'range',
            min: '10',
            max: '22',
            step: '1',
            value: sh.fontPx,
            'data-testid': 'miti-shimmer-font',
            style: { width: '110px' },
            onInput: (e) => { fontOut.textContent = e.target.value + 'px'; },
            onChange: (e) => void save({ shimmer: { fontPx: Number(e.target.value) } }, 'Đã đổi cỡ khung Shimmer.'),
          }),
          fontOut
        ),
        el('button', {
          type: 'button',
          className: 'btn',
          disabled: busy,
          'data-testid': 'miti-shimmer-preview',
          onClick: async () => {
            const r = await museOp('correction-shimmer-preview');
            if (r && r.ok) toast('Đang xem thử Shimmer · 2 giây.');
            else toast('Hãy đặt con trỏ vào một ô nhập liệu rồi thử lại.', true);
          },
        }, 'Xem thử 2 giây')
      ));

      if (msg) spaceCard.appendChild(el('div', { className: 'banner ' + msgKind, role: 'status', style: { marginTop: '10px' } }, msg));
    }

    // ---------- Card 4: Chấm điểm tự sửa (số thật từ backend) ----------
    // [SCORING-UI] Không lặp lại công thức ở UI: đọc đúng bộ `scoring` backend dùng để quyết định
    // gợi ý / tự thay. Bật/tắt và duyệt cặp nằm ở tab "Từ điển & Tự sửa".
    function paintScore() {
      clear(scoreCard);
      const w = state && state.writing;
      const sc = w && w.scoring;
      scoreCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Từ điển & chấm điểm tự sửa'),
          el('p', { className: 'card-sub' }, 'MiTi cộng điểm cho từng lần sửa đã học; đủ ngưỡng thì gợi ý hoặc tự thay khi bạn gõ.')),
        w && el('span', { className: 'status-chip ' + (w.typingDict ? 'ok' : '') },
          w.typingDict ? 'đang theo từ điển' : 'đang tắt')
      ));

      if (!sc) {
        scoreCard.appendChild(el('div', { className: 'muted' }, 'Đang đọc ngưỡng điểm…'));
        return;
      }
      const wts = sc.weights || {};
      const chip = (k, v) => el('div', { className: 'kv' }, el('span', null, k), el('b', null, String(v)));
      scoreCard.appendChild(el('div', { className: 'kv-grid' },
        chip('Gợi ý từ', sc.suggestMin + ' điểm'),
        chip('Tự thay từ', sc.autoScore + ' điểm'),
        chip('AI sửa đoạn cần', '≥ ' + sc.aiMin + ' cặp'),
        chip('Giữ khi gõ đúng', '≥ ' + sc.ratioUp),
        chip('Bỏ khi gõ sai', '≤ ' + sc.ratioDown),
        chip('Hoàn tác tối đa', sc.undoMax + ' lần')
      ));
      scoreCard.appendChild(el('div', { className: 'muted', 'data-testid': 'miti-scoring-weights', style: { marginTop: '10px' } },
        'Điểm mỗi lần: chấp nhận gợi ý +' + sc.weights.accept[0] + '/' + sc.weights.accept[1] + '/' + sc.weights.accept[2] +
        ' · AI sửa +' + wts.aiFix + ' · Telex +' + wts.telex + ' · gõ đúng +' + wts.autoHit + ' · hoàn tác ' + wts.undo +
        '. Điểm tự thay ' + sc.autoScore + ', gợi ý từ ' + sc.suggestMin + '.'));

      scoreCard.appendChild(el('div', { className: 'row', style: { marginTop: '10px', gap: '6px', flexWrap: 'wrap' } },
        el('button', {
          type: 'button', className: 'btn', 'data-testid': 'miti-scoring-open-dict',
          onClick: () => {
            const R = window.MitiHubRouter;
            if (R && typeof R.go === 'function') void R.go('dictionary');
          },
        }, 'Mở Từ điển & cặp sửa đã học'),
        !w.typingDict && el('button', {
          type: 'button', className: 'btn primary',
          disabled: busy,
          onClick: () => void save({ typingDict: true }, 'Đã bật tự sửa theo từ điển.'),
        }, 'Bật tự sửa theo từ điển')
      ));
    }

    // ---------- Card 3: Radial Menu ----------
    function paintRadial() {
      clear(radialCard);
      const r = radialDraft;
      radialCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Radial Menu — đích chuyển nhanh'),
          el('p', { className: 'card-sub' }, 'Copy đoạn chữ hai lần để hiện vòng chọn app AI. MiTi nhắm đúng cửa sổ nền và chỉ dán khi thấy ô chat.')
        ),
        el('div', { className: 'row' },
          el('span', { className: 'status-chip ' + (r && r.enabled ? 'ok' : '') }, r && r.enabled ? 'đang bật' : 'đang tắt'),
          el('span', { className: 'status-chip' }, cards.length + '/8 đích')
        )
      ));

      if (!r) {
        radialCard.appendChild(el('div', { className: 'muted' }, 'Đang tải cấu hình Radial Menu…'));
        return;
      }

      const trigSel = el('select', {
        'data-testid': 'miti-radial-trigger',
        onChange: (e) => { r.trigger = e.target.value; },
      },
        el('option', { value: 'double_copy' }, 'Copy 2 lần (Ctrl+C+C)'),
        el('option', { value: 'on_copy' }, 'Mỗi lần Copy')
      );
      trigSel.value = r.trigger || 'double_copy';

      const themeSel = el('select', {
        'data-testid': 'miti-radial-theme',
        onChange: (e) => { r.theme = e.target.value; },
      },
        el('option', { value: 'light' }, 'Sáng'),
        el('option', { value: 'dark' }, 'Tối'),
        el('option', { value: 'glass' }, 'Kính trong'),
        el('option', { value: 'system' }, 'Theo hệ thống')
      );
      themeSel.value = r.theme || 'light';

      radialCard.appendChild(el('div', { className: 'row' },
        el('label', { className: 'check-row' },
          el('input', {
            type: 'checkbox',
            'data-testid': 'miti-radial-enabled',
            checked: !!r.enabled,
            onChange: (e) => { r.enabled = e.target.checked; },
          }),
          el('span', null, 'Bật Radial Menu')
        ),
        el('label', null, 'Kích hoạt ', trigSel),
        el('label', null, 'Giao diện ', themeSel),
        el('label', { className: 'check-row' },
          el('input', {
            type: 'checkbox',
            'data-testid': 'miti-radial-autoenter',
            checked: !!r.autoEnterAll,
            onChange: (e) => { r.autoEnterAll = e.target.checked; },
          }),
          el('span', null, 'Tự nhấn Enter mọi thẻ')
        )
      ));

      radialCard.appendChild(el('div', { className: 'sep-title', style: { margin: '14px 0 8px' } },
        'Đích đến (' + cards.length + '/8)'));

      const cardsWrap = el('div', { className: 'stack-tight' });
      cards.forEach((c, idx) => {
        cardsWrap.appendChild(el('div', { 'data-testid': 'miti-radial-card', className: 'list-item' },
          el('div', { className: 'row' },
            el('input', {
              type: 'checkbox',
              checked: c.enabled !== false,
              title: 'Bật/tắt thẻ',
              onChange: (e) => { c.enabled = e.target.checked; },
            }),
            el('input', {
              type: 'text',
              placeholder: 'Tên thẻ',
              value: c.name || '',
              style: { width: '120px' },
              onInput: (e) => { c.name = e.target.value; },
            }),
            el('input', {
              type: 'text',
              placeholder: 'Tiến trình (vd: Kiro)',
              value: c.processName || '',
              style: { width: '140px' },
              onInput: (e) => { c.processName = e.target.value; },
            }),
            el('input', {
              type: 'text',
              placeholder: 'Từ khóa tiêu đề (vd: Gemini)',
              value: c.titleContains || '',
              style: { flex: '1', minWidth: '140px' },
              onInput: (e) => { c.titleContains = e.target.value; },
            }),
            el('input', {
              type: 'text',
              placeholder: 'Mở khi chưa chạy (.exe / https://)',
              value: c.launch || '',
              style: { flex: '1', minWidth: '160px' },
              onInput: (e) => { c.launch = e.target.value; },
            }),
            el('label', { className: 'row', style: { gap: '4px' } },
              el('input', {
                type: 'checkbox',
                checked: !!c.autoSubmit,
                onChange: (e) => { c.autoSubmit = e.target.checked; },
              }),
              el('span', { className: 'muted' }, '↵')
            ),
            el('button', {
              type: 'button',
              className: 'btn danger',
              onClick: () => { cards.splice(idx, 1); paintRadial(); },
            }, '×')
          )
        ));
      });
      radialCard.appendChild(cardsWrap);

      radialCard.appendChild(el('div', { className: 'row-between', style: { marginTop: '12px' } },
        el('button', {
          type: 'button',
          className: 'btn',
          disabled: cards.length >= 8,
          onClick: () => {
            if (cards.length >= 8) return;
            cards.push({ id: 'card-' + (cards.length + 1), name: 'App mới', processName: '', titleContains: '', launch: '', autoSubmit: false, enabled: true });
            paintRadial();
          },
        }, '+ Thêm đích (' + cards.length + '/8)'),
        el('button', {
          type: 'button',
          className: 'btn primary',
          'data-testid': 'miti-radial-save',
          disabled: busy,
          onClick: async () => {
            if (busy) return;
            busy = true;
            radialMsg = ''; radialMsgKind = '';
            paintRadial();
            const res = await invoke('typing:radialSave', {
              settings: {
                enabled: !!r.enabled,
                trigger: r.trigger,
                theme: r.theme,
                autoEnterAll: !!r.autoEnterAll,
                cards,
              },
            });
            busy = false;
            if (res && res.ok) {
              radialDraft = res.radial;
              cards = (res.radial.cards || []).map((x) => Object.assign({}, x));
              radialDirty = false;
              lastRadialSig = radialSigOf(res.radial);
              radialMsg = 'Đã lưu Radial Menu — menu nhận cấu hình mới ngay.';
              radialMsgKind = 'ok';
              toast('Đã lưu Radial Menu.');
            } else {
              // [DOIT3-5.5] Dịch mã lỗi sang tiếng Việt; mã lạ vẫn có câu dự phòng, không in mã thô.
              const code = (res && res.error) || 'invalid-setting';
              radialMsg = 'Lỗi lưu Radial Menu: ' + (RADIAL_ERR[code] || 'Giá trị không hợp lệ.');
              radialMsgKind = 'warn';
              toast(RADIAL_ERR[code] || 'Chưa lưu được Radial Menu.', true);
            }
            paintRadial();
          },
        }, busy ? 'Đang lưu…' : 'Lưu Radial Menu')
      ));

      if (radialMsg) radialCard.appendChild(el('div', { className: 'banner ' + radialMsgKind, role: 'status', style: { marginTop: '10px' } }, radialMsg));
    }

    // ---------- Nạp ----------
    const st = await invoke('typing:state').catch(() => null);
    if (st && !st.error) {
      state = st;
      radialDraft = st.radial ? Object.assign({}, st.radial) : null;
      cards = (st.radial && st.radial.cards ? st.radial.cards : []).map((x) => Object.assign({}, x));
    } else {
      setMsg('Không đọc được cài đặt gõ chữ từ backend.', 'warn');
    }

    // [DOIT3-5.5] Theo dõi "có sửa chưa lưu" để tự làm mới không đè lên bản nháp của người dùng.
    let radialDirty = false;
    let lastRadialSig = '';
    const radialSigOf = (r) => JSON.stringify({
      e: !!r.enabled, t: r.trigger, th: r.theme, a: !!r.autoEnterAll,
      c: (r.cards || []).map((c) => [c.id, c.name, c.processName, c.titleContains, c.launch, !!c.autoSubmit, c.enabled !== false]),
    });
    if (radialDraft) lastRadialSig = radialSigOf(radialDraft);

    // Một listener duy nhất trên thẻ (clear() chỉ xoá con, không xoá listener của chính thẻ).
    radialCard.addEventListener('input', () => { radialDirty = true; });
    radialCard.addEventListener('change', () => { radialDirty = true; });

    const RADIAL_REFRESH_MS = 3000;
    async function refreshRadialState() {
      if (!alive || busy || radialDirty) return;
      // Không vẽ lại khi con trỏ đang ở trong một ô của thẻ (đang gõ dở).
      const ae = document.activeElement;
      if (ae && radialCard.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) return;
      let fresh = null;
      try { fresh = await invoke('typing:state'); } catch { return; }
      if (!alive || !fresh || fresh.error || !fresh.radial) return;
      const sig = radialSigOf(fresh.radial);
      if (sig === lastRadialSig) return;   // không đổi thì không dựng lại DOM
      lastRadialSig = sig;
      radialDraft = Object.assign({}, fresh.radial);
      cards = (fresh.radial.cards || []).map((x) => Object.assign({}, x));
      paintRadial();
    }

    if (!resetHooked) {
      // Cùng tên sự kiện với bản gốc (`miti-typing-reset`) để lệnh reset từ nơi khác vẫn chạy được.
      window.addEventListener('miti-typing-reset', onTypingReset);
      resetHooked = true;
    }

    paintTelex();
    paintKeys();
    paintSpace();
    paintScore();
    paintRadial();

    // [DOIT3-5.5] Bật tự làm mới 3000 ms khi tab đang mở; hàm dọn bên dưới clearInterval.
    if (radialTimer) clearInterval(radialTimer);
    radialTimer = setInterval(() => { void refreshRadialState(); }, RADIAL_REFRESH_MS);

    return () => {
      alive = false;
      // [DOIT3-4.6] Rời tab: dọn timer debounce thật sạch. Nếu còn giá trị đang chờ thì chốt
      // một lần cuối để không mất thay đổi người dùng vừa kéo, rồi mới huỷ.
      if (speedTimer) {
        clearTimeout(speedTimer);
        speedTimer = null;
      }
      if (speedPending != null) {
        const v = speedPending;
        speedPending = null;
        sliderHeld = false;
        const cur = Number((state && state.writing && state.writing.doubleSpaceMs) || 0);
        if (v !== cur) void invoke('typing:save', { patch: { doubleSpaceMs: v } }).catch(() => {});
      }
      if (resetHooked) { window.removeEventListener('miti-typing-reset', onTypingReset); resetHooked = false; }
      if (radialTimer) { clearInterval(radialTimer); radialTimer = null; }
    };
  }

  window.MitiPages = window.MitiPages || {};
  window.MitiPages.typing = renderTypingPage;
})();
