(function () {
  'use strict';

  const { invoke, museOp, on, el, clear, toast, fmtNum } = window.MitiHub;

  // Tab 1 — "Giọng nói & Micro": micrô + thanh mức âm thật (AudioWorklet), phím PTT / rảnh tay,
  // model Whisper cục bộ. Bộ sửa AI nằm ở tab Cài đặt, lịch sử ở tab Đọc chính tả & Nhật ký.
  async function renderVoicePage(root) {
    clear(root);
    const stack = el('div', { className: 'page-stack', 'data-testid': 'miti-voice-page' });
    root.appendChild(stack);
    stack.appendChild(window.MitiHub.pageBanner('voice', 'Làm việc giữa nhiều người?',
      'Chỉnh micro để MiTi nghe rõ ngay cả khi bạn nói khẽ.', [
        'Trong mục Micrô & mức âm, chọn micro gần bạn nhất.',
        'Bấm “Đo 3 giây” và đọc một câu ở âm lượng bạn thường dùng.',
        'Nếu mức âm quá thấp, đưa micro gần hơn rồi đo lại.',
      ]));

    let alive = true;
    let offLevel = null;
    let asr = null;
    let prefs = {};
    let mode = 'accurate';
    let msg = '';
    let busy = false;

    // ---------- Card 1: Micrô & mức âm ----------
    const micCard = el('section', { className: 'card', 'data-testid': 'miti-mic-card' });
    stack.appendChild(micCard);

    // Cụm phím tắt đặc trưng của trang, hiện ở góc phải topbar.
    window.MitiTopActions = window.MitiTopActions || {};
    window.MitiTopActions.voiceActions = () => [
      el('span', { className: 'hotkey-chip', title: 'Giữ phím để nói (Push-to-Talk)' },
        el('span', { className: 'kbd' }, 'Ctrl Win'), el('span', { className: 'hk-label' }, 'giữ để nói')),
      el('span', { className: 'hotkey-chip', title: 'Đổi Chính xác / Riêng tư' },
        el('span', { className: 'kbd' }, 'Ctrl Alt M'), el('span', { className: 'hk-label' }, 'Riêng tư')),
    ];

    const meterFill = el('span', { className: 'meter-fill' });
    const meter = el('div', { className: 'meter', role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '100' }, meterFill);
    const meterNote = el('span', { className: 'muted mono' }, 'chưa đo');

    // Mức âm do cửa sổ mic ẩn đẩy lên (16 kHz, PCM16) — cùng đường tiếng thật của bản ghi.
    offLevel = on('mic:level', (lv) => {
      if (!alive || !lv) return;
      const pct = Math.max(0, Math.min(100, Number(lv.pct ?? 0)));
      meterFill.style.width = pct.toFixed(1) + '%';
      meter.classList.toggle('hot', pct > 88);
      const db = Number(lv.db);
      meterNote.textContent = Number.isFinite(db) && db > -99
        ? 'RMS ' + db.toFixed(0) + ' dBFS · đỉnh ' + Number(lv.peak || 0).toFixed(2)
        : 'đang nghe…';
    });

    async function paintMic() {
      clear(micCard);
      micCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Micrô & mức âm'),
          el('p', { className: 'card-sub' }, 'Chọn thiết bị thu cho cửa sổ AudioWorklet nền (16 kHz, PCM16 mono). Bấm "Đo 3 giây" để xem mức âm thật của đúng thiết bị này.')
        ),
        el('span', { className: 'status-chip' }, '16 kHz · mono')
      ));

      let devices = [];
      let selectedId = 'default';
      try {
        const res = await invoke('settings:getAudioDevices');
        if (res && Array.isArray(res.devices)) {
          devices = res.devices;
          selectedId = res.selectedDeviceId || 'default';
        }
      } catch {}

      if (!devices.length && navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
        try {
          const media = await navigator.mediaDevices.enumerateDevices();
          devices = media.filter((d) => d.kind === 'audioinput').map((d, i) => ({
            deviceId: d.deviceId,
            label: d.label || ('Micrô #' + (i + 1)),
          }));
        } catch {}
      }

      const sel = el('select', {
        'data-testid': 'miti-mic-select',
        onChange: async (e) => {
          const r = await invoke('settings:setAudioDevice', { deviceId: e.target.value });
          if (r && r.error) toast('Chưa đổi được thiết bị micrô.', true);
          else toast('Đã đổi thiết bị micrô.');
        },
      },
        el('option', { value: 'default' }, 'Mặc định hệ thống (tự chọn)'),
        ...devices.filter((d) => d.deviceId && d.deviceId !== 'default').map((d) =>
          el('option', { value: d.deviceId }, d.label || d.deviceId))
      );
      sel.value = selectedId;

      micCard.appendChild(el('div', { className: 'mic-row' },
        sel,
        el('button', {
          type: 'button',
          className: 'btn primary',
          'data-testid': 'miti-mic-test',
          disabled: busy,
          onClick: async () => {
            busy = true;
            paintMic();
            meterNote.textContent = 'đang mở micrô…';
            const r = await invoke('voice:micProbe', { seconds: 3, deviceId: sel.value }).catch(() => null);
            busy = false;
            if (r && r.ok) {
              const pct = Math.max(0, Math.min(100, ((Number(r.db) + 60) / 60) * 100));
              meterFill.style.width = pct.toFixed(1) + '%';
              meterNote.textContent = 'đo xong · đỉnh ' + Number(r.peak || 0).toFixed(2) + ' · RMS ' + Number(r.db || 0).toFixed(0) + ' dBFS';
              toast(pct > 15 ? 'Micrô thu tốt: vạch đạt ' + pct.toFixed(0) + '%.' : 'Mức âm hơi nhỏ — hãy nói to hơn hoặc chọn micrô khác.', pct <= 15);
            } else {
              meterNote.textContent = 'không đo được';
              toast('Không mở được micrô: ' + ((r && r.error) || 'lỗi'), true);
            }
            paintMic();
          },
        }, busy ? 'Đang đo…' : 'Đo 3 giây'),
        el('button', {
          type: 'button',
          className: 'btn',
          onClick: async () => { meterFill.style.width = '0%'; meterNote.textContent = 'chưa đo'; await paintMic(); },
        }, 'Làm mới thiết bị')
      ));

      micCard.appendChild(el('div', { className: 'row', style: { marginTop: '10px' } }, meter, meterNote));
      micCard.appendChild(el('p', { className: 'muted', style: { marginTop: '8px', marginBottom: '0' } },
        'Mức âm cập nhật realtime khi đang ghi âm. Ở chế độ Riêng tư, âm thanh chỉ đi vào bộ nhận giọng trên máy.'));
    }

    // ---------- Card 2: Phím tắt ----------
    const hotkeyCard = el('section', { className: 'card', 'data-testid': 'miti-hotkey-card' });
    stack.appendChild(hotkeyCard);

    // [DOIT1] Card 2 dùng bộ ghi phím THẬT (src/renderer/hub/recorder.js) thay cho <select> tiền định.
    // Tổ hợp ghi ra là mã Windows dạng "162+91" — đúng thứ `pin_worker.ps1` (`micwatch`) và
    // `normalizeTypingShortcut` (backend) đang đọc. Mỗi tổ hợp lưu ngay, không cần nút "Lưu phím".
    const ERR_MIC = {
      'invalid-shortcut': 'Tổ hợp này không dùng được cho micro. Hãy chọn tổ hợp khác.',
      'invalid-mode': 'Kiểu kích hoạt không hợp lệ.',
      'shortcut-taken': 'Tổ hợp này đang được dùng. Hãy thử tổ hợp khác.',
      'mic-hold-same-as-toggle': 'Phím giữ để nói và phím rảnh tay không được trùng nhau.',
    };

    let hotkeyMsg = '';
    let hotkeyMsgKind = '';

    async function saveMicKeys(patch, okText) {
      const r = await invoke('settings:setShortcuts', patch);
      if (r && r.error) {
        hotkeyMsg = ERR_MIC[r.error] || 'Không lưu được phím tắt micro.';
        hotkeyMsgKind = 'warn';
        toast(hotkeyMsg, true);
      } else {
        hotkeyMsg = okText || 'Đã lưu phím tắt micro.';
        hotkeyMsgKind = 'ok';
      }
      await paintHotkeys();
    }

    // Dùng tuần tự (không `await`) để mỗi lần gọi là một microtask riêng: lần vẽ sau luôn nối sau
    // lần trước, tránh hai lần vẽ chồng nhau làm mất ô ghi phím đang dựng.
    let hotkeyPaintChain = Promise.resolve();
    function paintHotkeys() {
      hotkeyPaintChain = hotkeyPaintChain.then(() => drawHotkeys()).catch(() => {});
      return hotkeyPaintChain;
    }

    async function drawHotkeys() {
      clear(hotkeyCard);
      const cfg = await invoke('settings:getShortcuts').catch(() => null);
      if (!alive) return;
      const hmode = (cfg && cfg.mode) || 'hold';
      const holdChord = (cfg && (cfg.holdChord || (/^\d+(\+\d+)*$/.test(String(cfg.holdKey || '')) ? cfg.holdKey : ''))) || '';
      const toggleChord = (cfg && (cfg.toggleChord || (/^\d+(\+\d+)*$/.test(String(cfg.toggleKey || '')) ? cfg.toggleKey : ''))) || '';
      // [DOIT2-FIX] Giá trị cũ lưu bằng TÊN ("RightAlt", "Ctrl+Win") hoặc dạng `VK20` do
      // `vkToCombo` sinh ra cho phím đơn không phải bổ trợ. Dịch lại thành nhãn đọc được
      // ("Alt phải", "Caps Lock") thay vì in thô chuỗi lưu — trước đây ô ghi hiện đúng
      // chữ "RightAlt" nên trông như danh sách phím cứng.
      const LEGACY_LABEL = {
        RightAlt: 'Alt phải', Ctrl: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Win: 'Win', Space: 'Space',
        Tab: 'Tab', CapsLock: 'Caps Lock', PrintScreen: 'Print Screen', Insert: 'Insert',
        NumLock: 'Num Lock', Up: '↑', Down: '↓', Left: '←', Right: '→',
      };
      const legacyLabelOf = (name) => {
        const s = String(name || '').trim();
        if (!s) return '';
        if (LEGACY_LABEL[s]) return LEGACY_LABEL[s];
        const vm = /^VK(\d+)$/i.exec(s);
        if (vm) {
          const vk = Number(vm[1]);
          if (vk === 0x14) return 'Caps Lock';
          if (vk === 0x2C) return 'Print Screen';
          if (vk === 0x2D) return 'Insert';
          return 'Phím ' + vk;
        }
        // "Ctrl+Win" → "Ctrl + Win", "RightAlt+Space" → "Alt phải + Space"
        return s.split('+').map((p) => LEGACY_LABEL[p] || p).join(' + ');
      };
      const holdLabel = !holdChord && cfg && cfg.holdKey ? legacyLabelOf(cfg.holdKey) : '';
      const toggleLabel = !toggleChord && cfg && cfg.toggleKey ? legacyLabelOf(cfg.toggleKey) : '';

      hotkeyCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Phím tắt đọc giọng nói'),
          el('p', { className: 'card-sub' }, 'Bấm vào ô phím rồi bấm tổ hợp thật trên bàn phím, chuột giữa, Mouse 4 (Back) hoặc Mouse 5 (Forward). Bộ theo dõi chỉ nghe phím, không bao giờ chặn thao tác gõ.')
        ),
        el('span', { className: 'status-chip ' + (hmode === 'hold' ? 'ok' : '') },
          hmode === 'hold' ? 'Push-to-Talk (giữ)' : 'Rảnh tay (bật/tắt)')
      ));

      const Rec = window.MitiRecorder;
      if (!Rec) {
        hotkeyCard.appendChild(el('div', { className: 'banner warn' }, 'Thiếu bộ ghi phím — hãy tải lại cửa sổ MiTi.'));
        return;
      }

      // Kiểu kích hoạt: giữ để nói / rảnh tay.
      const modeSwitch = el('div', { className: 'mode-switch', 'data-testid': 'miti-hotkey-mode' },
        el('button', {
          type: 'button', 'aria-pressed': hmode === 'hold' ? 'true' : 'false',
          onClick: () => void saveMicKeys({ mode: 'hold' }, 'Đã đổi: giữ phím để nói.'),
        }, 'Giữ để nói'),
        el('button', {
          type: 'button', 'aria-pressed': hmode === 'toggle' ? 'true' : 'false',
          onClick: () => void saveMicKeys({ mode: 'toggle' }, 'Đã đổi: bấm để bật / bấm lần nữa để dừng.'),
        }, 'Rảnh tay')
      );

      hotkeyCard.appendChild(el('div', { className: 'row', style: { marginBottom: '10px' } },
        el('span', { className: 'muted' }, 'Kiểu kích hoạt'), modeSwitch));

      const both = [holdChord, toggleChord].filter(Boolean);
      // [DOIT2-FIX] `allowStandalone: true` — micro nhận ĐÚNG MỘT phím đơn (Right Alt, CapsLock,
      // F9, chuột giữa…) chứ không ép phải có phím bổ trợ như tổ hợp gõ chữ. Thiếu cờ này thì
      // `recorder.check()` trả `no-modifier` và người dùng bị đẩy về danh sách phím cứng.
      const makeRec = (testId, value, legacyLabel, onChord) => Rec.createRecorder({
        testId, value,
        allowStandalone: true,
        label: value ? undefined : (legacyLabel || ''),
        placeholder: legacyLabel ? legacyLabel : 'Bấm phím bất kỳ (hoặc tổ hợp)',
        existing: both,
        onError: (code, text) => { hotkeyMsg = text; hotkeyMsgKind = 'warn'; toast(text, true); void paintHotkeys(); },
        onChange: (chord) => onChord(chord),
      });

      const holdRec = makeRec('miti-hotkey-hold', holdChord, holdLabel, (chord) => {
        if (!chord) { hotkeyMsg = 'Phím giữ để nói cần một tổ hợp — chưa xoá.'; hotkeyMsgKind = 'warn'; toast(hotkeyMsg, true); void paintHotkeys(); return; }
        if (chord === toggleChord) { hotkeyMsg = ERR_MIC['mic-hold-same-as-toggle']; hotkeyMsgKind = 'warn'; toast(hotkeyMsg, true); void paintHotkeys(); return; }
        void saveMicKeys({ holdChord: chord, mode: 'hold' }, 'Đã lưu phím giữ để nói: ' + Rec.toLabel(chord) + '.');
      });

      const toggleRec = makeRec('miti-hotkey-toggle', toggleChord, toggleLabel, (chord) => {
        if (!chord) { hotkeyMsg = 'Phím rảnh tay cần một tổ hợp — chưa xoá.'; hotkeyMsgKind = 'warn'; toast(hotkeyMsg, true); void paintHotkeys(); return; }
        if (chord === holdChord) { hotkeyMsg = ERR_MIC['mic-hold-same-as-toggle']; hotkeyMsgKind = 'warn'; toast(hotkeyMsg, true); void paintHotkeys(); return; }
        void saveMicKeys({ toggleChord: chord }, 'Đã lưu phím rảnh tay: ' + Rec.toLabel(chord) + '.');
      });

      hotkeyCard.appendChild(el('div', { className: 'stack-tight' },
        el('div', { className: 'rec-row' },
          el('div', null,
            el('div', { className: 'opt-h' }, 'Giữ phím để nói (Push-to-Talk)'),
            el('div', { className: 'opt-d' }, 'Giữ tổ hợp để ghi, thả ra là dừng và nhận giọng.')),
          holdRec.el),
        el('div', { className: 'rec-row' },
          el('div', null,
            el('div', { className: 'opt-h' }, 'Rảnh tay (bấm để bật / tắt)'),
            el('div', { className: 'opt-d' }, 'Bấm một lần bắt đầu ghi, bấm lại để dừng.')),
          toggleRec.el)
      ));

      hotkeyCard.appendChild(el('div', { className: 'rec-presets' },
        el('button', {
          type: 'button', className: 'btn', 'data-testid': 'miti-hotkey-reset',
          onClick: () => void saveMicKeys({
            holdChord: '162+91', toggleChord: '', holdKey: 'Ctrl+Win', toggleKey: '', mode: 'hold',
          }, 'Đã trả phím micro về mặc định Ctrl + Win.'),
        }, 'Về mặc định Ctrl + Win')
      ));

      if (hotkeyMsg) hotkeyCard.appendChild(el('div', { className: 'banner ' + hotkeyMsgKind, role: 'status', style: { marginTop: '10px' } }, hotkeyMsg));

      hotkeyCard.appendChild(el('p', { className: 'muted', style: { marginTop: '10px', marginBottom: '0' } },
        'Phím hệ thống cố định: Ctrl+Alt+M đổi Chính xác / Riêng tư · Ctrl+Alt+L mở Theo dõi Muse · Ctrl+Alt+X huỷ phiên · Ctrl+Alt+F10 viết prompt. ' +
        'Sửa phím sửa đoạn (Space × 2 / Copilot) ở tab "Gõ chữ & Radial".'));
    }

    // ---------- Card 3: Whisper cục bộ + Groq dự phòng ----------
    // [DOIT2] Port `hubAsrModelsPanel` của bản gốc (ORIG-HUB offset 531.225):
    //  - tự làm mới mỗi 1500 ms khi đang cài/tải model, `clearInterval` sạch khi rời tab (2.4);
    //  - thanh tiến trình % + đúng 3 pha runtime/download/error với câu tiếng Việt gốc (2.4);
    //  - 4 vùng `data-testid` Groq: `miti-asr-groq`, `miti-asr-groq-backup`,
    //    `miti-asr-groq-models-src`, `miti-asr-groq-last` (2.5).
    const asrCard = el('section', { className: 'card', 'data-testid': 'miti-asr-card' });
    stack.appendChild(asrCard);

    const ASR_REFRESH_MS = 1500;
    let asrTimer = null;
    let asrJobBusy = false;

    // Bảng thông điệp lỗi của bản gốc (giữ nguyên câu chữ).
    const ASR_ERRS = {
      'not-installed': 'Model chưa cài xong.',
      busy: 'Model đang cài, đợi xong rồi xóa.',
      delete: 'Không xóa được thư mục model.',
      'unknown-model': 'Model không có trong danh sách.',
      unavailable: 'Không gọi được backend.',
    };
    const GROQ_ERRS = {
      'invalid-key': 'Khóa Groq không đúng định dạng.',
      'invalid-model': 'Model Groq không hợp lệ.',
      encryption: 'Máy không mã hoá được khóa, chưa lưu.',
      private: 'Hãy chuyển sang Chính xác để kiểm tra kết nối.',
      'groq-private': 'Hãy chuyển sang Chính xác để kiểm tra kết nối.',
      'key-required': 'Nhập khóa Groq trước.',
      'groq-key': 'Không giải mã được khóa đã lưu. Hãy nhập lại khóa.',
      'groq-http-401': 'Groq từ chối khóa (401). Kiểm tra lại khóa.',
      'groq-http-403': 'Groq không cho phép truy cập (403).',
      'groq-http-429': 'Groq báo hết hạn mức (429). Thử lại sau.',
      'groq-network': 'Không kết nối được api.groq.com.',
      'groq-timeout': 'Groq không trả lời kịp.',
      'groq-no-whisper': 'Khóa hợp lệ nhưng tài khoản không có model Whisper.',
      'groq-cooldown': 'Groq đang tạm dừng sau lỗi hết hạn mức (429).',
      'groq-too-large': 'Đoạn ghi âm quá lớn để gửi Groq (trên 24 MB).',
      'duplicate-key': 'Khóa này đã có trong danh sách.',
      'backup-limit': 'Đã đủ số khóa Groq dự phòng.',
      unavailable: 'Không gọi được backend.',
    };

    // Đúng hàm `phase(j)` của bản gốc: 3 pha runtime / download / error / done.
    function jobPhaseText(j) {
      if (!j) return '';
      if (j.phase === 'runtime') return 'Đang cài bộ chạy ONNX (lần đầu, vài phút)…';
      if (j.phase === 'download') {
        const pct = Math.floor((100 * Number(j.done || 0)) / Math.max(1, Number(j.total || 0)));
        return 'Đang tải ' + pct + '%…';
      }
      if (j.phase === 'error') return 'Cài lỗi: ' + (j.err || '');
      if (j.phase === 'done') return 'Đã cài.';
      return '';
    }
    function jobPercent(j) {
      if (!j || j.phase !== 'download') return null;
      return Math.max(0, Math.min(100, Math.floor((100 * Number(j.done || 0)) / Math.max(1, Number(j.total || 0)))));
    }

    function groqLastText(g) {
      if (!g || !g.last) return '';
      if (g.last === 'ok') return 'Lượt chép lời gần nhất: Groq trả lời.';
      const why = g.last === 'groq-private' ? 'đang Riêng tư' : (GROQ_ERRS[g.last] || 'mã ' + g.last).replace(/\.$/, '');
      return 'Lượt chép lời gần nhất Groq lỗi (' + why + '), MiTi đã chép bằng Whisper trên máy.';
    }

    async function loadAsr() {
      const r = await invoke('voice:state').catch(() => null);
      if (!alive) return null;
      if (r && r.asr) { asr = r.asr; prefs = r.prefs || {}; mode = r.mode || 'accurate'; }
      return asr;
    }

    // Tải lại danh sách model không vẽ lại (dùng trong vòng làm mới 1500 ms).
    async function refreshAsrSilent() {
      const prev = asr;
      await loadAsr();
      if (!alive) return;
      // Chỉ vẽ khi dữ liệu THẬT SỰ đổi, để con trỏ/ô nhập không bị nhảy trong lúc đang cài.
      const a = JSON.stringify(prev && { m: prev.models, d: prev.device, i: prev.idleMin, l: prev.lang });
      const b = JSON.stringify(asr && { m: asr.models, d: asr.device, i: asr.idleMin, l: asr.lang });
      if (a !== b) paintAsr();
    }

    function asrJobsRunning() {
      return !!(asr && Array.isArray(asr.models) && asr.models.some((m) =>
        m.job && (m.job.phase === 'runtime' || m.job.phase === 'download')));
    }

    // Bản gốc: `useEffect(..., [])` đặt `setInterval(refresh, 1500)`, và `return () => clearInterval(t)`
    // khi tháo component. Ở đây gắn với vòng đời tab, không chỉ khi đang cài — vì trạng thái Groq
    // (`cooldownMs`, `last`) cũng phải cập nhật khi Tab đang mở.
    function startAsrTimer() {
      if (asrTimer) clearInterval(asrTimer);
      asrTimer = setInterval(() => {
        if (!alive) return;
        // Không giành lượt vẽ với thao tác đang chạy (đang cài / đang chọn) để không mất thông báo.
        if (asrJobBusy) return;
        void refreshAsrSilent();
      }, ASR_REFRESH_MS);
    }
    function stopAsrTimer() {
      if (asrTimer) { clearInterval(asrTimer); asrTimer = null; }
    }

    async function asrAct(op, id, okText) {
      msg = '';
      asrJobBusy = true;
      const r = await museOp(op, { id }).catch(() => null);
      asrJobBusy = false;
      if (r && r.ok) {
        if (r.models) { asr = Object.assign({}, asr, r); }
        msg = okText || '';
      } else {
        msg = ASR_ERRS[r && r.error] || 'Không hoàn tất được yêu cầu.';
      }
      await loadAsr();
      paintAsr();
      if (asrJobsRunning()) startAsrTimer();
    }

    function paintAsr() {
      clear(asrCard);
      if (!asr) {
        asrCard.appendChild(el('div', { className: 'muted' }, 'Đang đọc danh sách model…'));
        return;
      }
      const dev = asr.device;
      const models = Array.isArray(asr.models) ? asr.models : [];

      asrCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Whisper cục bộ'),
          el('p', { className: 'card-sub' }, 'Nhận giọng ngay trên máy, không gửi âm thanh ra ngoài. Model nạp khi dùng và tự nhả sau thời gian giữ RAM.')
        ),
        el('span', { className: 'status-chip ' + (dev ? 'ok' : '') },
          dev ? 'int8 · ' + (dev.threads || 8) + ' luồng' : 'chưa nạp')
      ));

      asrCard.appendChild(el('p', { className: 'muted', style: { marginTop: '0' } },
        'Chọn model chép lời. Model trên máy lỗi thì MiTi tự quay về Whisper small. Cài model sẽ tải file từ Hugging Face và bộ chạy từ PyPI. Groq gửi audio lên api.groq.com.'));

      const langSel = el('select', {
        'data-testid': 'miti-asr-lang', className: 'sel',
        onChange: async (e) => {
          asrJobBusy = true;
          const r = await museOp('correction-asr-lang', { lang: e.target.value }).catch(() => null);
          asrJobBusy = false;
          if (r && r.ok) { asr = Object.assign({}, asr, r); msg = 'Đã đổi ngôn ngữ nhận giọng.'; }
          else msg = (r && r.error === 'invalid-lang') ? 'Ngôn ngữ nhận giọng không hợp lệ.' : (ASR_ERRS[r && r.error] || 'Chưa đổi được ngôn ngữ nhận giọng.');
          paintAsr();
        },
      },
        el('option', { value: 'vi' }, 'Tiếng Việt (mặc định)'),
        el('option', { value: 'auto-vi' }, 'Tự đoán, ưu tiên tiếng Việt'),
        el('option', { value: 'auto' }, 'Theo ngôn ngữ đã chọn trong MiTi Flow')
      );
      langSel.value = asr.lang || 'vi';

      const idleSel = el('select', {
        'data-testid': 'miti-asr-idle', className: 'sel',
        onChange: async (e) => {
          asrJobBusy = true;
          const r = await museOp('correction-asr-idle', { min: Number(e.target.value) }).catch(() => null);
          asrJobBusy = false;
          if (r && r.ok) { asr = Object.assign({}, asr, r); msg = r.idleMin === 0 ? 'MiTi sẽ luôn giữ model nhận giọng trong RAM.' : 'Đã đổi thời gian giữ model nhận giọng.'; }
          else msg = (r && r.error === 'invalid-idle') ? 'Thời gian giữ model không hợp lệ.' : (ASR_ERRS[r && r.error] || 'Chưa đổi được thời gian giữ model.');
          paintAsr();
        },
      },
        el('option', { value: '15' }, '15 phút'),
        el('option', { value: '30' }, '30 phút'),
        el('option', { value: '60' }, '60 phút (mặc định)'),
        el('option', { value: '120' }, '2 giờ'),
        el('option', { value: '0' }, 'Luôn giữ trong RAM')
      );
      idleSel.value = String(asr.idleMin != null ? asr.idleMin : 60);

      asrCard.appendChild(el('div', { className: 'field-grid' },
        el('label', { className: 'opt-h' }, 'Ngôn ngữ nhận giọng', langSel),
        el('label', { className: 'opt-h' }, 'Giữ Whisper trên máy trong RAM khi không dùng', idleSel)
      ));
      asrCard.appendChild(el('p', { className: 'muted' },
        'Gỡ model để trả RAM; lần nói sau phải nạp lại vài giây. Khi đang dùng Groq, MiTi không nạp sẵn Whisper: Groq lỗi thì lượt đó phải chờ nạp model, và Whisper tự gỡ sau 60 phút.'));

      if (dev) {
        asrCard.appendChild(el('div', { className: 'muted', 'data-testid': 'miti-asr-device' },
          'Whisper trên máy đang chạy bằng ' +
          (dev.device === 'cuda' ? 'GPU (CUDA ' + dev.compute + ')' : 'CPU (' + dev.compute + ', ' + dev.threads + ' luồng)') + '.'));
      }

      const list = el('div', { className: 'stack-tight', style: { marginTop: '10px' } });
      for (const m of models) {
        const running = !!(m.job && (m.job.phase === 'runtime' || m.job.phase === 'download'));
        const card = el('div', {
          'data-testid': 'miti-asr-model-' + m.id,
          className: 'list-item asr-model' + (m.active ? ' is-active' : ''),
        },
          el('div', { className: 'row-between' },
            el('label', { className: 'check-row', style: { cursor: m.installed ? 'pointer' : 'default' } },
              el('input', {
                type: 'radio', name: 'miti-asr-model', checked: !!m.active,
                disabled: !m.installed || running,
                onChange: () => void asrAct('correction-asr-select', m.id, 'Đang dùng ' + (m.label || m.id) + '.'),
              }),
              el('span', null, el('strong', null, m.label || m.id),
                el('span', { className: 'check-note' },
                  [m.remote ? '' : (m.sizeMb ? m.sizeMb + ' MB' : ''), m.engine, m.remote ? 'qua mạng' : 'trên máy']
                    .filter(Boolean).join(' · ')))
            ),
            !m.remote && el('div', { className: 'row' },
              !m.builtin && !m.installed && el('button', {
                type: 'button', className: 'btn', disabled: running,
                'data-testid': 'miti-asr-install-' + m.id,
                onClick: () => void asrAct('correction-asr-install', m.id, 'Bắt đầu cài ' + (m.label || m.id) + '.'),
              }, running ? 'Đang cài…' : 'Cài'),
              !m.builtin && m.installed && el('button', {
                type: 'button', className: 'btn danger',
                'data-testid': 'miti-asr-delete-' + m.id,
                onClick: () => void asrAct('correction-asr-delete', m.id, 'Đã xóa ' + (m.label || m.id) + '.'),
              }, 'Xóa')
            )
          ),
          m.note && el('div', { className: 'muted', style: { marginTop: '4px' } }, m.note),
          el('div', { className: 'muted', style: { marginTop: '2px', fontSize: '11px' } },
            'Giấy phép: ' + m.license +
            (m.builtin ? ' · có sẵn' : m.remote ? (m.installed ? ' · đã có khóa' : ' · chưa có khóa') : m.installed ? ' · đã cài' : ' · chưa cài')),
          m.job && m.job.phase !== 'done' && el('div', { role: 'status', className: 'asr-job', 'data-testid': 'miti-asr-job-' + m.id },
            el('span', null, jobPhaseText(m.job)),
            jobPercent(m.job) != null && el('div', { className: 'asr-progress', role: 'progressbar',
              'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(jobPercent(m.job)) },
              el('span', { className: 'asr-progress-fill', style: { width: jobPercent(m.job) + '%' } })))
        );
        if (m.engine === 'groq') card.appendChild(groqBox());
        list.appendChild(card);
      }
      asrCard.appendChild(list);

      if (msg) asrCard.appendChild(el('div', { className: 'banner ok', role: 'status', style: { marginTop: '10px' } }, msg));
    }

    // ---------- Groq dự phòng (4 vùng data-testid gốc) ----------
    let groqKeyDraft = '';
    let groqBackupDraft = '';
    let groqModelDraft = '';
    let groqMsg = '';
    let groqBusy = false;
    // [FIX-WIRE-GROQ] Tham chieu song toi cac nut bi khoa theo noi dung o nhap, de bat lai ngay tai cho.
    let testBtn = null;
    let bAddBtn = null;

    function groqBox() {
      const g = (asr && asr.groq) || { hasKey: false, models: [], model: '', private: false, backupCount: 0, backupLimit: 0 };
      const gm = groqModelDraft || g.model || (g.models && g.models[0]) || '';
      const draft = groqKeyDraft.trim();
      const bDraft = groqBackupDraft.trim();
      const bCount = g.backupCount || 0;
      const bFull = bCount >= (g.backupLimit || 0);

      async function groqRun(op, fields, okText) {
        groqBusy = true; groqMsg = '';
        const r = await museOp(op, fields).catch(() => null);
        groqBusy = false;
        if (r && r.ok) {
          if (r.models) { asr = Object.assign({}, asr, r); }
          if (op === 'correction-groq-save') {
            groqKeyDraft = ''; groqModelDraft = '';
            groqMsg = r.modelsError ? okText + ' Chưa tải được danh sách model: ' + (GROQ_ERRS[r.modelsError] || 'mã ' + r.modelsError) : okText;
          } else if (op === 'correction-groq-models') {
            groqModelDraft = '';
            groqMsg = 'Đã tải ' + (((r.groq && r.groq.models) || []).length) + ' model Whisper từ Groq.';
          } else if (op === 'correction-groq-backup-add' || op === 'correction-groq-backup-remove') {
            if (op === 'correction-groq-backup-add') groqBackupDraft = '';
            groqMsg = okText;
          } else {
            groqMsg = 'Groq trả lời, có model: ' + (r.models || []).join(', ') + '.';
          }
        } else {
          groqMsg = GROQ_ERRS[r && r.error] || 'Không hoàn tất được yêu cầu.';
        }
        paintAsr();
      }

      const keyIn = el('input', {
        type: 'password', autoComplete: 'new-password', className: 'inp',
        'data-testid': 'miti-asr-groq-key',
        value: groqKeyDraft, maxLength: 256, disabled: groqBusy,
        placeholder: g.hasKey ? 'Đã lưu khóa · nhập để thay' : 'Nhập khóa từ console.groq.com',
        // [FIX-WIRE-GROQ] Ban goc KHONG dat `disabled` theo noi dung o nhap: nut "Luu khoa" luon bam duoc
        // (chi khoa khi dang busy/rieng tu), de nguoi dung go khoa roi bam luu ngay. Truoc day nut bi khoa
        // theo `!draft && gm === g.model` nhung khong ve lai khi go -> khong bao gio bam duoc.
        onInput: (e) => {
          groqKeyDraft = e.target.value; groqMsg = '';
          // Bat lai "Kiem tra ket noi" ngay khi co noi dung (khong ve lai ca card de khong mat focus).
          if (testBtn) testBtn.disabled = groqBusy || g.private || !(groqKeyDraft.trim() || g.hasKey);
        },
      });

      const modelSel = el('select', {
        className: 'sel', 'data-testid': 'miti-asr-groq-model', disabled: groqBusy,
        onChange: (e) => { groqModelDraft = e.target.value; },
      }, ...((g.models && g.models.length) ? g.models : [gm]).map((id) => el('option', { value: id }, id)));
      modelSel.value = gm;

      testBtn = el('button', {
        type: 'button', className: 'btn',
        'data-testid': 'miti-asr-groq-test',
        disabled: groqBusy || g.private || (!draft && !g.hasKey),
        onClick: () => void groqRun('correction-groq-test', { key: groqKeyDraft.trim() }, ''),
      }, 'Kiểm tra kết nối');

      return el('div', { 'data-testid': 'miti-asr-groq', className: 'groq-box' },
        el('div', { className: 'groq-title' }, 'Groq Whisper (dự phòng đám mây)'),
        el('label', { className: 'opt-h' }, 'Khóa API Groq', keyIn),
        el('label', { className: 'opt-h' }, 'Model Groq', modelSel),
        el('div', { 'data-testid': 'miti-asr-groq-models-src', className: 'groq-src' },
          el('span', null, g.modelsAt ? 'Danh sách model lấy từ Groq' : 'Danh sách mặc định (chưa tải từ Groq)'),
          el('button', {
            type: 'button', className: 'btn', disabled: groqBusy || g.private || !g.hasKey,
            onClick: () => void groqRun('correction-groq-models', null, ''),
          }, 'Tải lại danh sách model')),
        el('div', { className: 'row', style: { flexWrap: 'wrap', gap: '6px' } },
          el('button', {
            type: 'button', className: 'btn primary',
            'data-testid': 'miti-asr-groq-save',
            // [FIX-WIRE-GROQ] Giong ban goc: chi khoa khi busy / dang Rieng tu. Cho phep bam lai de
            // cap nhat model Groq ngay ca khi khong go khoa moi.
            disabled: groqBusy || g.private,
            // [FIX-WIRE-GROQ] Doc bien SONG (groqKeyDraft / groqModelDraft), khong dung `draft`/`gm`
            // da chup luc ve card — neu dung ban chup thi khoa vua go se KHONG duoc gui di, va app
            // van bao "chua co khoa" du nguoi dung da dan khoa.
            onClick: () => {
              const liveKey = groqKeyDraft.trim();
              const liveModel = groqModelDraft || (asr && asr.groq && asr.groq.model) || gm;
              void groqRun('correction-groq-save', { key: liveKey, model: liveModel },
                liveKey ? 'Đã lưu khóa Groq.' : 'Đã lưu model Groq.');
            },
          }, g.hasKey && !draft ? 'Lưu model' : 'Lưu khóa'),
          testBtn,
          g.hasKey && el('button', {
            type: 'button', className: 'btn danger',
            'data-testid': 'miti-asr-groq-remove',
            disabled: groqBusy,
            onClick: () => {
              const liveModel = groqModelDraft || (asr && asr.groq && asr.groq.model) || gm;
              void groqRun('correction-groq-save', { model: liveModel, remove: true },
                bCount ? 'Đã xóa các khóa Groq.' : 'Đã xóa khóa Groq.');
            },
          }, bCount ? 'Xóa tất cả khóa Groq' : 'Xóa khóa Groq')),

        g.hasKey && el('div', { 'data-testid': 'miti-asr-groq-backup', className: 'groq-backup' },
          el('label', { className: 'opt-h' }, 'Khóa Groq dự phòng',
            el('input', {
              type: 'password', autoComplete: 'new-password', className: 'inp',
              'data-testid': 'miti-asr-groq-backup-input',
              value: groqBackupDraft, maxLength: 256, disabled: groqBusy || bFull,
              placeholder: 'Nhập một khóa dự phòng',
              // [FIX-WIRE-GROQ] Bat nut "Them khoa" ngay khi go (khong ve lai card -> khong mat focus).
              onInput: (e) => {
                groqBackupDraft = e.target.value; groqMsg = '';
                if (bAddBtn) bAddBtn.disabled = groqBusy || !groqBackupDraft.trim() || bFull;
              },
            })),
          (bAddBtn = el('button', {
            type: 'button', className: 'btn',
            'data-testid': 'miti-asr-groq-backup-add',
            disabled: groqBusy || !bDraft || bFull,
            onClick: () => void groqRun('correction-groq-backup-add', { key: groqBackupDraft.trim() }, 'Đã lưu khóa Groq dự phòng.'),
          }, 'Thêm khóa')),
          el('p', { className: 'muted' }, 'MiTi thử lần lượt khi Groq báo hết hạn mức hoặc từ chối khóa; hết khóa thì chép bằng máy.'),
          ...Array.from({ length: bCount }, (_, index) => el('div', { className: 'row-between groq-backup-row' },
            el('span', null, 'Khóa dự phòng ' + (index + 1)),
            el('button', {
              type: 'button', className: 'btn', disabled: groqBusy,
              'aria-label': 'Xóa khóa Groq dự phòng ' + (index + 1),
              'data-testid': 'miti-asr-groq-backup-remove-' + index,
              onClick: () => void groqRun('correction-groq-backup-remove', { index }, 'Đã xóa khóa Groq dự phòng.'),
            }, 'Xóa'))),
          el('div', { className: 'muted' }, 'Đã có ' + bCount + '/' + (g.backupLimit || 0) + ' khóa dự phòng.')),

        g.private && el('div', { className: 'muted', style: { marginTop: '4px' } }, 'Đang ở Riêng tư: không gọi Groq, chép lời bằng máy.'),
        el('div', {
          role: 'status', 'data-testid': 'miti-asr-groq-last', className: 'groq-last',
        },
          groqLastText(g),
          g.cooldownMs > 0 ? ' Groq hết hạn mức, MiTi chép bằng máy thêm khoảng ' + Math.ceil(g.cooldownMs / 1000) + ' giây.' : ''),
        groqMsg && el('div', { role: 'status', className: 'groq-msg' }, groqMsg));
    }

    // ---------- Card 4: chế độ Riêng tư ----------
    const privCard = el('section', { className: 'card' });
    stack.appendChild(privCard);

    function paintPrivacyNote() {
      clear(privCard);
      const priv = mode === 'private';
      privCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Chế độ Riêng tư'),
          el('p', { className: 'card-sub' }, 'Bật: chỉ nhận giọng trên máy, không mở Muse, không gọi API. Tắt: AI sửa câu được bật. Đổi nhanh bằng Ctrl+Alt+M hoặc công tắc ở thanh dưới.')
        ),
        el('span', { className: 'status-chip ' + (priv ? 'warn' : 'ok') }, priv ? 'Đang bật' : 'Đang tắt')
      ));
      privCard.appendChild(el('div', { className: 'stat-grid' },
        el('div', { className: 'stat' },
          el('div', { className: 'stat-v' }, priv ? '0' : '→'),
          el('div', { className: 'stat-k' }, priv ? 'byte ra ngoài' : 'byte khi cần sửa')),
        el('div', { className: 'stat' },
          el('div', { className: 'stat-v' }, (asr && asr.lang ? String(asr.lang).toUpperCase() : 'VI')),
          el('div', { className: 'stat-k' }, 'ngôn ngữ nhận')),
        el('div', { className: 'stat' },
          el('div', { className: 'stat-v' }, (asr && asr.active) ? '1' : '0'),
          el('div', { className: 'stat-k' }, 'model sẵn sàng'))
      ));
    }

    await Promise.all([
      paintMic().catch(() => {}),
      paintHotkeys().catch(() => {}),
    ]);
    // [DOIT2] Nạp ASR rồi mới bật vòng làm mới 1500 ms (chỉ để vẽ lại khi dữ liệu đổi).
    await loadAsr().catch(() => {});
    if (!alive) return () => {};
    paintAsr();
    paintPrivacyNote();
    startAsrTimer();

    return () => {
      alive = false;
      stopAsrTimer();
      if (typeof offLevel === 'function') { try { offLevel(); } catch {} }
      offLevel = null;
    };
  }

  window.MitiPages = window.MitiPages || {};
  window.MitiPages.voice = renderVoicePage;
})();
