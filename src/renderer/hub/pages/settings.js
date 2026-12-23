(function () {
  'use strict';

  const { invoke, museOp, el, clear, toast, fmtNum } = window.MitiHub;

  // Tab — "Cài đặt" (ghim đáy sidebar): kết nối Muse VM, khóa + model Gemini, bảng phím tắt
  // hệ thống, nút mở Theo dõi Muse (Ctrl+Alt+L) và xem log worker. Không có ô nào là trang trí:
  // mỗi nút gọi đúng kênh IPC đang chạy thật.
  async function renderSettingsPage(root) {
    clear(root);
    const stack = el('div', { className: 'page-stack', 'data-testid': 'miti-settings-page' });
    root.appendChild(stack);

    let alive = true;
    let ai = null;
    let busy = false;
    let keyDraft = '';
    let modelDraft = 'gemini-3.5-flash-lite';
    // [DOIT2 / 6.6] Nháp khóa Gemini dự phòng + dòng phản hồi riêng của khối backup.
    let backupDraft = '';
    let backupFeedback = '';
    // Mã lỗi thật của `correction-backup-add` / `correction-backup-remove` (xem backend.js dòng 435-449).
    // Câu chữ bám bản gốc ORIG-HUB (~528.900) để người dùng đã quen MiTi không thấy khác đi.
    const GEMINI_KEY_ERRS = {
      'key-required': 'Chưa có khóa Gemini chính. Lưu khóa chính trước rồi thêm khóa dự phòng.',
      'invalid-key': 'Khóa Gemini không đúng định dạng.',
      'duplicate-key': 'Khóa này đã có trong danh sách.',
      'backup-limit': 'Đã đủ số khóa dự phòng.',
      encryption: 'Hệ điều hành chưa sẵn sàng kho bảo mật để mã hóa khóa.',
      private: 'Đang ở chế độ Riêng tư nên MiTi không lưu khóa.',
      unavailable: 'Không gọi được backend.',
    };
    let models = [];
    let logs = { lines: [], total: 0 };
    let showAll = false;
    let version = '';
    // [LAUNCH-AT-STARTUP] Trạng thái thật của Login Item trong Windows.
    const startup = { enabled: false, known: false, busy: false, error: '' };

    // [FIX-WIRE-AISTATE] Ma loi THAT tu backend -> cau chu ro nghia. Truoc day UI in nguyen ma
    // (`gemini-http-400`) nen nguoi dung khong biet khoa sai hay mang loi.
    const GEMINI_ERRS = {
      'gemini-key': 'Khóa Gemini không hợp lệ (máy chủ từ chối khóa). Kiểm tra lại khóa AIza…',
      'gemini-http-400': 'Gemini từ chối yêu cầu (400). Kiểm tra khóa và model đang chọn.',
      'gemini-http-403': 'Khóa Gemini không có quyền dùng model này (403).',
      'gemini-http-404': 'Không thấy model Gemini đang chọn (404). Bấm "Tải model" để chọn lại.',
      'gemini-http-429': 'Gemini báo hết hạn mức (429). Thử lại sau hoặc thêm khóa dự phòng.',
      'gemini-network': 'Không kết nối được generativelanguage.googleapis.com.',
      'gemini-empty': 'Gemini trả về câu rỗng — thử lại.',
      'gemini-unavailable': 'Đang Riêng tư hoặc chưa có khóa: không gọi Gemini.',
      'reply timeout or cancelled': 'Gemini không trả lời kịp.',
      'key-required': 'Chưa có khóa Gemini. Nhập khóa rồi bấm "Lưu cấu hình AI".',
      'invalid-key': 'Khóa Gemini không đúng định dạng.',
      'invalid-model': 'Model Gemini không hợp lệ.',
      encryption: 'Máy chưa sẵn sàng kho bảo mật để mã hóa khóa.',
      unavailable: 'Không gọi được backend.',
    };
    const geminiWhy = (code) => GEMINI_ERRS[code] || ('Lỗi Gemini: ' + (code || 'không rõ'));

    const aiCard = el('section', { className: 'card', 'data-testid': 'miti-ai-card' });
    const museCard = el('section', { className: 'card', 'data-testid': 'miti-muse-card' });
    const geminiCard = el('section', { className: 'card', 'data-testid': 'miti-gemini-card' });
    const keyCard = el('section', { className: 'card', 'data-testid': 'miti-hotkeys-card' });
    // [LAUNCH-AT-STARTUP] Công tắc chạy cùng Windows — trạng thái đọc thẳng từ Windows (Login Item),
    // không phải từ file cấu hình trong %APPDATA% của bản trước.
    const startupCard = el('section', { className: 'card', 'data-testid': 'miti-startup-card' });
    const logCard = el('section', { className: 'card', 'data-testid': 'miti-log-card' });
    stack.appendChild(aiCard);
    stack.appendChild(museCard);
    stack.appendChild(geminiCard);
    stack.appendChild(keyCard);
    stack.appendChild(startupCard);
    stack.appendChild(logCard);

    window.MitiTopActions = window.MitiTopActions || {};
    window.MitiTopActions.settingsActions = () => [
      el('span', { className: 'hotkey-chip', title: 'Phím tắt mở Theo dõi Muse' },
        el('span', { className: 'kbd' }, 'Ctrl Alt L'), el('span', { className: 'hk-label' }, 'Theo dõi Muse')),
      el('button', {
        type: 'button',
        className: 'bar-btn',
        onClick: async () => {
          await invoke('app:toggleMonitor').catch(() => null);
          toast('Đã bật/tắt cửa sổ Theo dõi Muse.');
        },
      }, 'Mở Theo dõi'),
    ];

    // [GROQ-CHAT] Khóa/chat model Groq nằm chung khối với 4 lựa chọn AI sửa câu.
    let groq = null;
    let groqKeyDraft = '';
    let groqModelDraft = '';
    let groqBusy = false;
    let groqMsg = '';

    const GROQ_ERRS = {
      'invalid-key': 'Khóa Groq không đúng định dạng.',
      'invalid-model': 'Model Groq không hợp lệ.',
      encryption: 'Máy không mã hoá được khóa, chưa lưu.',
      private: 'Đang ở Riêng tư: không gọi Groq.',
      'groq-private': 'Đang ở Riêng tư: không gọi Groq.',
      'key-required': 'Nhập khóa Groq trước.',
      'groq-key': 'Không giải mã được khóa đã lưu. Hãy nhập lại khóa.',
      'groq-http-401': 'Groq từ chối khóa (401). Kiểm tra lại khóa.',
      'groq-http-403': 'Groq không cho phép truy cập (403).',
      'groq-http-429': 'Groq báo hết hạn mức (429). Thử lại sau.',
      'groq-network': 'Không kết nối được api.groq.com.',
      'groq-timeout': 'Groq không trả lời kịp.',
      'groq-no-chat': 'Khóa hợp lệ nhưng tài khoản không có model chat.',
      'groq-cooldown': 'Groq đang tạm dừng sau lỗi hết hạn mức (429).',
      unavailable: 'Không gọi được backend.',
    };
    const groqWhy = (code) => GROQ_ERRS[code] || ('Lỗi Groq: ' + (code || 'không rõ'));

    // ---------- AI sửa câu: chọn rõ một bộ não ----------
    function paintAi() {
      clear(aiCard);
      const priv = !!(ai && ai.private);
      const st = (ai && ai.status) || {};
      const g = groq || (ai && ai.groq) || {};
      const chat = g.chat || { hasKey: false, model: '', models: [] };
      const provider = st.provider || 'muse';
      if (!groqModelDraft && chat.model) groqModelDraft = chat.model;

      aiCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'AI sửa câu'),
          el('p', { className: 'card-sub' }, 'Chọn đúng một bộ não cho lời đọc chính tả, Space × 2 và Viết prompt. Khóa API lưu bằng kho bảo mật của hệ điều hành.')),
        el('span', { className: 'status-chip ' + (priv ? 'warn' : 'ok') },
          priv ? 'Riêng tư: 0 byte ra ngoài'
            : provider === 'groq' ? 'Groq'
            : provider === 'gemini' ? 'Gemini Fast-Lane' : 'Muse')
      ));

      const peer = (id, title, note, pressed) => el('button', {
        type: 'button', className: 'opt-card', 'data-testid': 'miti-ai-peer-' + id,
        'aria-pressed': pressed ? 'true' : 'false',
        disabled: busy,
        onClick: () => void chooseAi(id),
      },
        el('div', { className: 'opt-h' }, title),
        el('div', { className: 'opt-d' }, note)
      );

      aiCard.appendChild(el('div', { className: 'opt-grid', 'data-testid': 'miti-ai-peers', style: { marginBottom: '12px' } },
        peer('muse', 'Muse', st.muse && st.muse.ready ? 'Phiên đã đăng nhập, sẵn sàng' : 'Sửa cả câu qua phiên Muse đã đăng nhập', !priv && provider === 'muse'),
        peer('gemini', 'Gemini', (st.hasMainKey !== undefined ? st.hasMainKey : st.hasKey) ? 'Đã có khóa Gemini' : 'Cần nhập khóa Gemini bên dưới', !priv && provider === 'gemini'),
        peer('groq', 'Groq', chat.hasKey ? 'Llama trên api.groq.com' : 'Cần nhập khóa Groq bên dưới', !priv && provider === 'groq'),
        peer('private', 'Riêng tư', 'Tắt mọi AI, chỉ chép lời trên máy', priv)
      ));

      if (priv) {
        aiCard.appendChild(el('div', { className: 'banner warn', role: 'status', 'data-testid': 'miti-ai-private-note' },
          'Đang ở Riêng tư: Muse, Gemini và Groq đều tắt, 0 byte ra ngoài. Chọn Muse/Gemini/Groq để bật lại AI sửa câu.'));
      }

      // Khối khóa Groq hiện khi đang chọn Groq hoặc người dùng vừa bấm thẻ Groq.
      const showGroq = !priv && (provider === 'groq' || !chat.hasKey && aiPicked === 'groq');
      if (showGroq) {
        const keySaved = !!chat.hasKey;
        const keyIn = el('input', {
          type: 'password', autoComplete: 'new-password',
          'data-testid': 'miti-groq-chat-key',
          placeholder: keySaved ? 'Đã lưu khóa Groq (nhập mới để thay)…' : 'Groq API key (gsk_…)',
          value: groqKeyDraft,
          style: { flex: '1', minWidth: '220px' },
          disabled: groqBusy,
          onInput: (e) => { groqKeyDraft = e.target.value; },
        });
        const chats = Array.isArray(chat.models) && chat.models.length ? chat.models : [chat.model || 'llama-3.3-70b-versatile'];
        const modelSel = el('select', {
          'data-testid': 'miti-groq-chat-model',
          disabled: groqBusy,
          onChange: (e) => { groqModelDraft = e.target.value; },
        }, ...chats.map((m) => el('option', { value: m }, m)));
        modelSel.value = chats.includes(groqModelDraft) ? groqModelDraft : chats[0];

        aiCard.appendChild(el('div', { 'data-testid': 'miti-groq-chat', className: 'backup-box' },
          el('div', { className: 'card-head sub' },
            el('div', null,
              el('h3', { className: 'card-title sm' }, 'Khóa Groq dùng cho sửa câu'),
              el('p', { className: 'card-sub' }, 'Dùng chung khóa với Groq Whisper ở tab Giọng nói. Khóa không bao giờ hiện lại trong log.')),
            el('span', { className: 'status-chip ' + (keySaved ? 'ok' : '') }, keySaved ? 'đã lưu khóa' : 'chưa có khóa')
          ),
          el('div', { className: 'row', style: { flexWrap: 'wrap', gap: '6px' } }, keyIn, modelSel),
          el('div', { className: 'row', style: { marginTop: '8px', flexWrap: 'wrap', gap: '6px' } },
            el('button', {
              type: 'button', className: 'btn primary', disabled: groqBusy || priv,
              'data-testid': 'miti-groq-chat-save',
              onClick: () => void saveGroqChat(),
            }, groqBusy ? 'Đang lưu…' : 'Lưu khóa Groq'),
            el('button', {
              type: 'button', className: 'btn', disabled: groqBusy || priv || (!groqKeyDraft.trim() && !keySaved),
              'data-testid': 'miti-groq-chat-models',
              onClick: () => void fetchGroqChatModels(),
            }, 'Tải model Groq'),
            el('button', {
              type: 'button', className: 'btn', disabled: groqBusy || priv || !keySaved,
              'data-testid': 'miti-groq-chat-test',
              onClick: () => void testGroqChat(),
            }, 'Kiểm tra Groq')
          ),
          groqMsg && el('div', { role: 'status', className: 'muted', 'data-testid': 'miti-groq-chat-msg', style: { marginTop: '8px' } }, groqMsg)
        ));
      } else if (provider === 'gemini' && !(st.hasKey && !st.hasMainKey)) {
        // Gemini chọn rồi nhưng thiếu khóa chính: chỉ đường, không tự nhảy focus.
        aiCard.appendChild(el('div', { className: 'muted', 'data-testid': 'miti-ai-gemini-hint', style: { marginTop: '8px' } },
          st.hasKey ? 'Đã có khóa Gemini dự phòng — nhập khóa chính ở thẻ Gemini API bên dưới.' : 'Nhập khóa Gemini ở thẻ Gemini API bên dưới rồi bấm Lưu cấu hình AI.'));
      }

      if (aiMsg) aiCard.appendChild(el('div', { className: 'banner ' + (aiMsgKind || 'warn'), role: 'status', style: { marginTop: '10px' } }, aiMsg));
    }

    let aiPicked = '';
    let aiMsg = '';
    let aiMsgKind = '';

    async function chooseAi(id) {
      if (busy) return;
      aiMsg = ''; aiMsgKind = '';
      if (id === 'private') {
        const r = await museOp('prefs', { patch: { accMode: 'private' } }).catch(() => null);
        if (!r || r.error) { toast('Chưa đổi được chế độ Riêng tư.', true); return; }
        aiPicked = '';
        toast('Đã bật Riêng tư: mọi AI tắt, 0 byte ra ngoài.');
        await reloadAi();
        paintAll();
        return;
      }
      if (ai && ai.private) {
        const r = await museOp('prefs', { patch: { accMode: 'accurate' } }).catch(() => null);
        if (!r || r.error) { toast('Chưa tắt được Riêng tư.', true); return; }
        await reloadAi();
      }
      aiPicked = id;
      const st = (ai && ai.status) || {};
      const chat = (ai && ai.groq && ai.groq.chat) || {};
      if (id === 'groq' && !chat.hasKey) {
        aiMsg = 'Nhập khóa Groq rồi bấm "Lưu khóa Groq" để dùng Groq sửa câu.';
        aiMsgKind = 'warn';
        paintAll();
        return;
      }
      if (id === 'gemini' && !st.hasKey) {
        aiMsg = 'Nhập khóa Gemini ở thẻ Gemini API bên dưới rồi bấm Lưu cấu hình AI.';
        aiMsgKind = 'warn';
        paintAll();
        return;
      }
      await saveCorrection(id);
    }

    async function saveGroqChat() {
      if (groqBusy || busy) return;
      groqBusy = true;
      groqMsg = '';
      paintAi();
      const key = groqKeyDraft.trim();
      const r = await museOp('correction-groq-chat-save', {
        key: key || undefined,
        model: groqModelDraft || undefined,
      }).catch(() => null);
      if (r && r.ok) {
        groq = r;
        ai = Object.assign({}, ai, { groq: r });
        if (key) groqKeyDraft = '';
        const cs = await museOp('correction-save', { provider: 'groq', model: modelDraft }).catch(() => null);
        if (cs && cs.ok) {
          aiPicked = 'groq';
          groqMsg = 'Đã lưu khóa Groq — Groq đang sửa câu.';
          await reloadAi();
        } else {
          groqMsg = 'Đã lưu khóa nhưng chưa đổi được nhà cung cấp: ' + geminiWhy(cs && cs.error);
        }
        if (r.modelsError) groqMsg += ' (không tải được danh sách model: ' + groqWhy(r.modelsError) + ')';
      } else {
        groqMsg = groqWhy(r && r.error);
        toast(groqMsg, true);
      }
      groqBusy = false;
      paintAll();
    }

    async function fetchGroqChatModels() {
      if (groqBusy || busy) return;
      groqBusy = true; groqMsg = ''; paintAi();
      const r = await museOp('correction-groq-chat-models').catch(() => null);
      if (r && r.ok) {
        groq = r;
        ai = Object.assign({}, ai, { groq: r });
        const list = (r.chat && r.chat.models) || [];
        if (list.length) groqModelDraft = (r.chat && r.chat.model) || list[0];
        groqMsg = 'Đã tải ' + list.length + ' model chat Groq.';
      } else {
        groqMsg = groqWhy(r && r.error);
        toast(groqMsg, true);
      }
      groqBusy = false;
      paintAll();
    }

    async function testGroqChat() {
      if (groqBusy || busy) return;
      groqBusy = true; groqMsg = ''; paintAi();
      // Bảo đảm backend kiểm đúng Groq rồi mới gọi thử (correction-test bám provider đã lưu).
      const cs = await museOp('correction-save', { provider: 'groq', model: modelDraft }).catch(() => null);
      const r = cs && cs.ok ? await museOp('correction-test').catch(() => null) : cs;
      if (r && r.ok) groqMsg = 'Kết nối Groq thành công.';
      else { groqMsg = groqWhy(r && r.error); toast(groqMsg, true); }
      groqBusy = false;
      await reloadAi();
      paintAll();
    }

    function paintAll() {
      paintAi();
      paintMuse();
      paintGemini();
    }

    // ---------- Muse VM ----------
    function paintMuse() {
      clear(museCard);
      const priv = !!(ai && ai.private);
      const st = (ai && ai.status) || {};
      const muse = (ai && ai.muse) || null;

      museCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Muse VM'),
          el('p', { className: 'card-sub' }, 'Muse sửa cả câu qua phiên đã đăng nhập. Cửa sổ Theo dõi Muse cho xem từng lượt AI đang làm gì.')),
        el('div', { className: 'row' },
          el('span', { className: 'status-chip ' + (priv ? 'warn' : (st.provider === 'muse' ? 'ok' : '')) },
            priv ? 'Riêng tư: tắt' : (st.provider === 'muse' ? 'đang dùng' : 'dự phòng')),
          el('span', { className: 'status-chip ' + (st.hasKey ? 'ok' : '') },
            st.hasKey ? 'Gemini đã có khóa' : 'chưa có khóa Gemini')
        )
      ));

      if (priv) {
        museCard.appendChild(el('div', { className: 'banner warn', role: 'status' },
          'Đang ở chế độ Riêng tư: MiTi không mở Muse và không gọi API. Tắt công tắc Riêng tư ở thanh dưới để dùng AI sửa câu.'));
      }

      museCard.appendChild(el('div', { className: 'row', style: { marginBottom: '12px' } },
        el('button', {
          type: 'button', className: 'btn primary', 'data-testid': 'miti-open-monitor',
          onClick: async () => {
            await invoke('app:toggleMonitor');
            toast('Đã mở/đóng cửa sổ Theo dõi Muse.');
          },
        }, 'Mở Theo dõi Muse (Ctrl+Alt+L)'),
        el('button', {
          type: 'button', className: 'btn', disabled: priv || busy,
          'data-testid': 'miti-muse-check',
          onClick: async () => {
            busy = true; paintMuse();
            // [FIX-MUSE-CHECK] Kiem tra THAT: phien muse.ai + /api/session (khong con bao
            // "phan hoi binh thuong" khi chua dang nhap).
            const r = await museOp('correction-muse-check').catch(() => null);
            busy = false;
            if (r && r.ok) toast('Muse đã đăng nhập' + (r.ready ? ' và kênh Noise sẵn sàng.' : ' (Noise chưa sẵn sàng).'));
            else toast(r && r.error === 'private'
              ? 'Đang Riêng tư: MiTi không mở Muse.'
              : ((r && r.detail) || 'Muse chưa phản hồi — hãy đăng nhập ở thanh dưới.'), true);
            await reloadAi();
            paintMuse();
          },
        }, 'Kiểm tra kết nối'),
        el('button', {
          type: 'button', className: 'btn',
          onClick: async () => {
            const r = await invoke('sys:openLogFolder');
            if (r && r.ok) toast('Đã mở thư mục dữ liệu.'); else toast('Không mở được thư mục.', true);
          },
        }, 'Mở thư mục dữ liệu')
      ));

      if (muse && muse.ok && !priv) {
        // [FIX-WIRE-MUSE-OPT] Ten truong THAT cua `museOptionsPublic()` (giong ban goc patched-1297-hub):
        // `noise.on` (khong phai `muse.noise` — object luon truthy nen checkbox tung luon bat),
        // `noise.available` (gate rieng), `musePolish`, `museVoiceProfile`, `noiseLink.last` (dòng
        // trạng thái lượt Noise gần nhất). Gui sai khoa -> backend tra `bad-request`.
        const noise = muse.noise || { available: false, on: false };
        const noiseOff = busy || !noise.available;
        const saveOpt = async (patch) => {
          const r = await museOp('correction-muse-options-save', patch);
          if (r && r.ok) { ai = Object.assign({}, ai, { muse: r }); toast('Đã cập nhật tùy chọn Muse.'); }
          else toast('Lỗi cập nhật Muse.', true);
          paintMuse();
        };
        // Dòng trạng thái Noise gần nhất — cùng câu chữ với bản gốc (ORIG-HUB `noiseText`).
        const link = muse.noiseLink || {};
        const last = link.last;
        const ago = last ? (last.agoSec >= 60 ? Math.round(last.agoSec / 60) + ' phút trước' : Math.max(0, last.agoSec | 0) + ' giây trước') : '';
        const noiseText = link.busy ? 'Noise: đang gửi một lượt…'
          : last && last.ok ? 'Noise: lượt gần nhất xong sau ' + last.ms + ' ms (' + ago + ')'
          : last ? 'Noise: lượt gần nhất lỗi (' + (last.stage || 'không rõ') + ')' + (last.stage === 'pre' || last.stage === 'rejected' ? ', đã quay về trang web Muse' : '')
          : 'Noise: chưa có lượt nào từ lúc mở app';
        museCard.appendChild(el('div', { className: 'stack-tight', 'data-testid': 'miti-muse-options' },
          el('label', { className: 'check-row' },
            el('input', { type: 'checkbox', 'data-testid': 'miti-muse-noise', checked: !!noise.on, disabled: noiseOff, onChange: (e) => void saveOpt({ noise: e.target.checked }) }),
            el('span', null,
              el('strong', null, 'Muse nhanh (Noise) cho mọi lượt Muse'),
              el('span', { className: 'check-note' }, noise.available
                ? 'Gửi thẳng qua Noise thay cho trang web Muse, kể cả Space×2. Lỗi trước khi gửi thì quay về trang web.'
                : 'Máy chưa có cấu hình Noise.')
            )
          ),
          noise.on && el('div', { className: 'muted', 'data-testid': 'miti-muse-noise-status', style: { margin: '0 0 6px 22px' } }, noiseText),
          el('label', { className: 'check-row' },
            el('input', { type: 'checkbox', 'data-testid': 'miti-muse-polish', checked: muse.musePolish !== false, disabled: busy, onChange: (e) => void saveOpt({ musePolish: e.target.checked }) }),
            el('span', null,
              el('strong', null, 'Học từ mới qua Muse khi tắt Tự sửa'),
              el('span', { className: 'check-note' }, 'Muse đọc bản chép lời để thêm từ mới vào Từ điển.')
            )
          ),
          el('label', { className: 'check-row' },
            el('input', { type: 'checkbox', 'data-testid': 'miti-muse-voice', checked: muse.museVoiceProfile !== false, disabled: busy, onChange: (e) => void saveOpt({ museVoiceProfile: e.target.checked }) }),
            el('span', null,
              el('strong', null, 'Gửi lịch sử lên Muse để tạo Hồ sơ giọng (Insights)'),
              el('span', { className: 'check-note' }, 'Tắt thì Hồ sơ giọng không được cập nhật.')
            )
          )
        ));

        // [FIX-NOISE-DIAG] Loi THAT cua duong Noise (thieu goi python, worker thoat, ...). Truoc day
        // Muse chi hien "chua san sang" ma khong noi vi sao.
        const nErr = muse.noise && muse.noise.error;
        if (nErr) {
          museCard.appendChild(el('div', {
            className: 'banner warn', role: 'status', 'data-testid': 'miti-muse-noise-error',
            style: { marginTop: '10px' },
          },
            'Kênh Noise đang lỗi: ' + (nErr.code || 'noise') +
            (nErr.detail ? ' — ' + nErr.detail : '') +
            '. MiTi vẫn sửa câu bằng Gemini Fast-Lane hoặc cửa sổ Muse thường.'));
        }
      }
    }

    // ---------- Gemini ----------
    function paintGemini() {
      clear(geminiCard);
      const priv = !!(ai && ai.private);
      const st = (ai && ai.status) || {};
      modelDraft = st.model || modelDraft;

      geminiCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Gemini API'),
          el('p', { className: 'card-sub' }, 'Gemini Fast-Lane trả kết quả dưới 2 giây khi Muse đang khởi động. Khóa lưu bằng kho bảo mật của hệ điều hành, không ghi ra file thường.')),
        el('span', { className: 'status-chip ' + (st.hasKey ? 'ok' : '') },
          st.hasKey ? 'đã lưu khóa' : 'chưa có khóa')
      ));

      // [AI-PEER] Khối chọn Muse/Gemini đã chuyển sang thẻ "AI sửa câu" ở trên. Thẻ này chỉ
      // còn khóa + model + khóa dự phòng của Gemini, đúng thứ tự gốc.

      // [FIX-SSOT] Ô nhập này là KHÓA CHÍNH: câu gợi ý phải theo `hasMainKey` (backend mới trả),
      // không theo `hasKey` gộp (khóa dự phòng không thay được ô khóa chính).
      const mainKeySaved = st.hasMainKey !== undefined ? !!st.hasMainKey : !!st.hasKey;
      const keyIn = el('input', {
        type: 'password',
        'data-testid': 'miti-gemini-key',
        placeholder: mainKeySaved ? 'Đã lưu khóa (nhập mới để thay)…' : 'Gemini API key (AIza…)',
        value: keyDraft,
        style: { flex: '1', minWidth: '220px' },
        onInput: (e) => { keyDraft = e.target.value; },
      });

      const modelSel = el('select', {
        'data-testid': 'miti-gemini-model',
        onChange: (e) => { modelDraft = e.target.value; },
      }, ...(models.length ? models : [modelDraft]).map((m) => el('option', { value: m }, m)));
      modelSel.value = modelDraft;

      const modelOut = el('div', { className: 'muted' });

      geminiCard.appendChild(el('div', { className: 'field-grid' },
        el('div', { className: 'row' }, keyIn, modelSel,
          el('button', {
            type: 'button', className: 'btn', disabled: busy || priv,
            onClick: async () => {
              busy = true; paintGemini();
              const r = await museOp('correction-models', { key: keyDraft.trim() });
              busy = false;
              if (r && r.ok && Array.isArray(r.models)) {
                models = r.models;
                if (!models.includes(modelDraft) && models.length) modelDraft = models[0];
                modelOut.textContent = 'Đã tải ' + models.length + ' model Gemini.';
              } else {
                modelOut.textContent = 'Không tải được danh sách model: ' + geminiWhy(r && r.error);
              }
              paintGemini();
            },
          }, 'Tải model')
        ),
        modelOut,
        el('div', { className: 'row' },
          el('button', {
            type: 'button', className: 'btn primary', disabled: busy || priv,
            'data-testid': 'miti-ai-save',
            onClick: async () => {
              busy = true; paintGemini();
              const r = await museOp('correction-save', {
                provider: st.provider || 'muse',
                model: modelDraft,
                key: keyDraft.trim() || undefined,
              });
              busy = false;
              if (r && r.ok) { keyDraft = ''; toast('Đã lưu cấu hình AI sửa câu.'); await reloadAi(); }
              else toast('Chưa lưu được: ' + geminiWhy(r && r.error), true);
              paintGemini();
            },
          }, 'Lưu cấu hình AI'),
          el('button', {
            type: 'button', className: 'btn', disabled: busy || priv,
            onClick: async () => {
              busy = true; paintGemini();
              const r = await museOp('correction-test');
              busy = false;
              toast(r && r.ok ? 'Kết nối Gemini thành công.' : geminiWhy(r && r.error), !(r && r.ok));
              paintGemini();
            },
          }, 'Kiểm tra Gemini'),
          st.backupCount !== undefined && el('span', { className: 'muted' },
            'khóa dự phòng: ' + st.backupCount + '/' + (st.backupLimit || 8))
        )
      ));

      // ---------- [DOIT2 / 6.6] Khóa Gemini dự phòng ----------
      // Port khối backup keys của `correction-save` gốc (ORIG-HUB offset ~528.900):
      // ô nhập khóa dự phòng + "Thêm khóa" + danh sách "Khóa dự phòng N" + "Xóa" từng khóa.
      // Đi qua `correction-backup-add` / `correction-backup-remove` → `safeStorage.encryptString`.
      const backupLimit = Number(st.backupCount !== undefined ? (st.backupLimit || 8) : 8);
      const backupCount = Number(st.backupCount || 0);
      const backupFull = backupCount >= backupLimit;

      const backupIn = el('input', {
        type: 'password', autoComplete: 'new-password', className: 'inp',
        'data-testid': 'miti-gemini-backup-input',
        placeholder: 'Nhập một khóa dự phòng',
        value: backupDraft, maxLength: 512,
        disabled: busy || priv || backupFull,
        onInput: (e) => {
          backupDraft = e.target.value;
          // [FIX-WIRE-BACKUP] Ban goc la React nen nut tu ve lai khi go. Ban port la vanilla: khong ve lai
          // ca card (mat focus giua luc go), chi bat/tat nut "Them khoa" ngay tai cho.
          if (backupAddBtn) backupAddBtn.disabled = busy || priv || !backupDraft.trim() || backupFull;
        },
      });

      const backupAddBtn = el('button', {
        type: 'button', className: 'btn',
        'data-testid': 'miti-gemini-backup-add',
        disabled: busy || priv || !backupDraft.trim() || backupFull,
        onClick: () => void runGeminiBackup('correction-backup-add', { key: backupDraft.trim() }, 'Đã lưu khóa dự phòng.'),
      }, 'Thêm khóa');

      geminiCard.appendChild(el('div', { 'data-testid': 'miti-gemini-backup', className: 'backup-box' },
        el('div', { className: 'card-head sub' },
          el('div', null,
            el('h3', { className: 'card-title sm' }, 'Khóa Gemini dự phòng'),
            el('p', { className: 'card-sub' }, 'MiTi thử lần lượt khi Gemini báo hết hạn mức. Các khóa cùng dự án dùng chung hạn mức.')),
          el('span', { className: 'status-chip ' + (backupFull ? 'warn' : '') },
            backupCount + '/' + backupLimit + ' khóa')
        ),
        el('div', { className: 'row', style: { flexWrap: 'wrap', gap: '6px' } },
          backupIn,
          backupAddBtn),

        backupCount > 0 && el('div', { className: 'stack-tight' },
          ...Array.from({ length: backupCount }, (_, index) => el(
            'div', { className: 'row-between backup-row', 'data-testid': 'miti-gemini-backup-row-' + index },
            el('span', null, 'Khóa dự phòng ' + (index + 1)),
            el('button', {
              type: 'button', className: 'btn', disabled: busy || priv,
              'aria-label': 'Xóa khóa dự phòng ' + (index + 1),
              'data-testid': 'miti-gemini-backup-remove-' + index,
              onClick: () => void runGeminiBackup('correction-backup-remove', { index }, 'Đã xóa khóa dự phòng.'),
            }, 'Xóa')))),
        backupFeedback && el('div', { role: 'status', className: 'muted', 'data-testid': 'miti-gemini-backup-msg' }, backupFeedback)
      ));
    }

    async function runGeminiBackup(op, fields, okText) {
      busy = true;
      backupFeedback = '';
      paintGemini();
      const r = await museOp(op, fields).catch(() => null);
      busy = false;
      if (r && r.ok) {
        backupDraft = '';
        backupFeedback = okText;
        toast(okText);
        await reloadAi();
      } else {
        backupFeedback = GEMINI_KEY_ERRS[r && r.error] || geminiWhy(r && r.error);
        toast(backupFeedback, true);
      }
      paintAll();
    }

    async function saveCorrection(provider) {
      if (busy) return;
      busy = true;
      aiMsg = ''; aiMsgKind = '';
      paintAll();
      const r = await museOp('correction-save', { provider, model: modelDraft }).catch(() => null);
      busy = false;
      if (r && r.ok) {
        aiPicked = '';
        toast(provider === 'groq' ? 'Đã chọn Groq sửa câu.' : provider === 'gemini' ? 'Đã chọn Gemini Fast-Lane.' : 'Đã chọn Muse.');
        await reloadAi();
      } else {
        aiMsg = 'Chưa đổi được nhà cung cấp: ' + (provider === 'groq' ? groqWhy(r && r.error) : geminiWhy(r && r.error));
        aiMsgKind = 'warn';
        toast(aiMsg, true);
      }
      paintAll();
    }

    // ---------- Khởi động cùng Windows ----------
    function paintStartup() {
      clear(startupCard);
      startupCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Khởi động cùng Windows'),
          el('p', { className: 'card-sub' }, 'Bật thì MiTi Flow tự chạy khi đăng nhập Windows và thu về khay (không mở Cài đặt). Trạng thái đọc thẳng từ mục khởi động của Windows.')),
        el('span', { className: 'status-chip ' + (startup.enabled ? 'ok' : '') },
          startup.known ? (startup.enabled ? 'đang bật' : 'đang tắt') : 'chưa đọc được')
      ));
      startupCard.appendChild(el('label', { className: 'check-row' },
        el('input', {
          type: 'checkbox',
          'data-testid': 'miti-launch-at-startup',
          checked: startup.enabled,
          disabled: startup.busy || !startup.known,
          onChange: (e) => void toggleStartup(e.target.checked),
        }),
        el('span', null,
          el('strong', null, 'Tự khởi động khi đăng nhập Windows'),
          el('span', { className: 'check-note' }, 'Tắt ở đây là gỡ hẳn mục khởi động; không ghi vào dữ liệu cũ của bản trước.')
        )
      ));
      if (startup.error) {
        startupCard.appendChild(el('div', { className: 'banner warn', role: 'status', 'data-testid': 'miti-startup-error' }, startup.error));
      }
    }

    async function toggleStartup(enabled) {
      if (startup.busy) return;
      startup.busy = true; startup.error = '';
      paintStartup();
      const r = await invoke('settings:setStartup', { enabled }).catch(() => null);
      startup.busy = false;
      if (r && r.ok) {
        startup.enabled = !!r.enabled;
        startup.known = true;
        toast(r.enabled ? 'MiTi Flow sẽ tự khởi động cùng Windows.' : 'Đã tắt khởi động cùng Windows.');
      } else {
        startup.enabled = !enabled;
        startup.error = 'Không đổi được mục khởi động (' + ((r && r.error) || 'không rõ') + ').';
        toast(startup.error, true);
      }
      paintStartup();
    }

    // ---------- Phím tắt ----------
    function paintKeys() {
      clear(keyCard);
      keyCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Phím tắt hệ thống'),
          el('p', { className: 'card-sub' }, 'Các tổ hợp cố định do hook bàn phím xử lý. Hook chỉ theo dõi phím, không bao giờ chặn thao tác gõ của bạn.')),
        el('span', { className: 'status-chip' }, 'đọc từ worker')
      ));

      const rows = [
        ['Ctrl + Alt + M', 'Đổi Chính xác / Riêng tư'],
        ['Ctrl + Alt + L', 'Mở / đóng Theo dõi Muse'],
        ['Ctrl + Alt + X', 'Huỷ phiên đang đọc'],
        ['Ctrl + Alt + F10', 'Viết prompt từ lời nói'],
        ['Win + Alt + 1', 'Polish (Space × 2)'],
        ['Win + Alt + 2', 'Kỹ Sư Prompt'],
        ['Space × 2', 'AI sửa đoạn vừa gõ'],
      ];
      keyCard.appendChild(el('div', { className: 'stack-tight' },
        ...rows.map(([k, v]) => el('div', { className: 'kv hotkey-row' },
          el('span', { className: 'kbd' }, k),
          el('b', null, v)
        ))
      ));

      keyCard.appendChild(el('div', { className: 'row', style: { marginTop: '12px' } },
        el('button', {
          type: 'button', className: 'btn',
          onClick: () => {
            const R = window.MitiHubRouter;
            if (R && typeof R.go === 'function') void R.go('voice');
          },
        }, 'Đổi phím PTT / rảnh tay ở tab Giọng nói'),
        version && el('span', { className: 'muted mono' }, 'MiTi Flow ' + version)
      ));
    }

    // ---------- Log worker ----------
    function paintLog() {
      clear(logCard);
      const lines = logs.lines || [];
      const shown = showAll ? lines : lines.slice(-12);

      logCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Log worker'),
          el('p', { className: 'card-sub' }, 'Chỉ hiện các dòng có dấu hiệu lỗi trong log backend (không hiện nội dung bạn đã đọc).')),
        el('div', { className: 'row' },
          el('span', { className: 'status-chip ' + (lines.length ? 'warn' : 'ok') },
            lines.length ? lines.length + ' dòng lỗi' : 'không có lỗi'),
          el('button', {
            type: 'button', className: 'btn',
            onClick: async () => {
              const r = await invoke('sys:logTail', { lines: 200 }).catch(() => null);
              if (r && r.ok) { logs = r; paintLog(); }
              else toast('Không đọc được log.', true);
            },
          }, 'Làm mới'),
          el('button', {
            type: 'button', className: 'btn',
            disabled: lines.length <= 12,
            onClick: () => { showAll = !showAll; paintLog(); },
          }, showAll ? 'Thu gọn' : 'Xem tất cả')
        )
      ));

      if (!lines.length) {
        logCard.appendChild(el('div', { className: 'banner ok', role: 'status' },
          'Không có dòng lỗi nào trong ' + fmtNum(logs.scanned || logs.total || 0) + ' dòng log gần nhất.'));
        return;
      }

      logCard.appendChild(el('pre', {
        className: 'mono',
        style: { margin: 0, maxHeight: showAll ? '46vh' : '210px', overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '11.5px', lineHeight: '1.55' },
      }, shown.join('\n')));

      if (logs.path) {
        logCard.appendChild(el('div', { className: 'muted mono', style: { marginTop: '8px' } }, logs.path));
      }
    }

    async function reloadAi() {
      const [r, snap] = await Promise.all([
        invoke('ai:state').catch(() => null),
        invoke('ai:status').catch(() => null),
      ]);
      if (!alive || !r || r.error) return;
      ai = r;
      // [GROQ-CHAT] `ai:state` chỉ có correctionPublic (không kèm Groq) — bổ sung từ snapshot
      // chung mà footer cũng đọc, để thẻ "AI sửa câu" và footer không lệch nhau.
      if (snap && !snap.error) ai.groq = snap.groq || null;
      if (r.status && r.status.model) modelDraft = r.status.model;
    }

    await reloadAi();
    version = await invoke('app:getVersion').catch(() => '');
    const tail = await invoke('sys:logTail', { lines: 200 }).catch(() => null);
    if (tail && tail.ok) logs = tail;
    const st = await invoke('settings:getStartup').catch(() => null);
    if (st && st.ok) { startup.enabled = !!st.enabled; startup.known = true; }

    paintAi();
    paintMuse();
    paintGemini();
    paintKeys();
    paintStartup();
    paintLog();

    return () => { alive = false; };
  }

  window.MitiPages = window.MitiPages || {};
  window.MitiPages.settings = renderSettingsPage;
})();
