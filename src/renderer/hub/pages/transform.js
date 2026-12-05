(function () {
  'use strict';

  const { invoke, el, clear, toast, openModal } = window.MitiHub;

  const BANNER_KEY = 'mitiBannerTransformClosed';

  // Tab — "Biến đổi & Prompt": banner minh hoạ, công tắc Auto Apply, lưới thẻ prompt
  // (Polish · Kỹ Sư Prompt · Tự tạo), sửa nội dung từng thẻ và lưu vào miti.sqlite (bảng
  // PromptCard). Thẻ builtin trỏ vào slot thật của prompt-overrides.json nên sửa là đổi
  // đúng chuỗi Muse nhận; thẻ custom là thư viện prompt tự viết.
  // `provider` / `model` là slot cắm sẵn cho Gemini (chưa gọi mạng ở chế độ Riêng tư).

  // Nút điều khiển ở topbar cần gọi vào trang đang mở; trang gán lại khi render.
  let pageApi = null;

  const PROVIDER_LABEL = { muse: 'Muse VM', gemini: 'Gemini' };

  async function renderTransformPage(root) {
    clear(root);
    const stack = el('div', { className: 'page-stack', 'data-testid': 'miti-transform-page' });
    root.appendChild(stack);

    let alive = true;
    let cards = [];
    let providers = [];
    let writing = null;
    let ai = null;
    let busy = false;
    let msg = '';
    let msgKind = '';

    // ---------- Banner ----------
    let bannerClosed = false;
    try { bannerClosed = localStorage.getItem(BANNER_KEY) === '1'; } catch {}
    if (!bannerClosed) {
      const banner = el('section', {
        className: 'hero-banner',
        'data-testid': 'miti-transform-banner',
        style: { backgroundImage: 'url(../../../assets/banners/banner-transform.jpg)' },
      });
      banner.appendChild(el('button', {
        type: 'button',
        className: 'hero-close',
        title: 'Thu gọn banner',
        'aria-label': 'Thu gọn banner',
        onClick: () => {
          try { localStorage.setItem(BANNER_KEY, '1'); } catch {}
          banner.remove();
        },
      }, '×'));
      banner.appendChild(el('h2', { className: 'hero-title' }, 'Biến đổi & Prompt'));
      banner.appendChild(el('p', { className: 'hero-sub' },
        'Chọn thẻ prompt để xem/sửa nội dung gửi cho AI. Polish dùng cho Space×2, Kỹ Sư Prompt dùng cho Ctrl+Alt+F10.'));
      stack.appendChild(banner);
    }

    const promptCard = el('section', { className: 'card', 'data-testid': 'miti-prompt-card' });
    const providerCard = el('section', { className: 'card', 'data-testid': 'miti-provider-card' });
    stack.appendChild(promptCard);
    stack.appendChild(providerCard);

    function say(text, kind) { msg = text || ''; msgKind = kind || ''; }

    function autoApplyOn() {
      return !!(writing && writing.mode === 'automatic');
    }

    // ---------- Lưới thẻ prompt ----------
    function paintPrompts() {
      clear(promptCard);

      promptCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Thẻ prompt'),
          el('p', { className: 'card-sub' },
            'Bấm vào thẻ để xem và sửa nội dung. Đoạn bạn viết được chèn vào đúng vị trí trong prompt gốc, lưu ở miti.sqlite và có hiệu lực ngay ở lượt sửa kế tiếp.')),
        el('div', { className: 'row' },
          el('span', { className: 'status-chip ' + (autoApplyOn() ? 'ok' : '') },
            autoApplyOn() ? 'Auto Apply bật' : 'Auto Apply tắt'),
          el('span', { className: 'status-chip' }, cards.length + ' thẻ')
        )
      ));

      // Hàng hành động
      promptCard.appendChild(el('div', { className: 'row', style: { marginBottom: '14px' } },
        el('button', {
          type: 'button',
          className: 'btn',
          'aria-pressed': autoApplyOn() ? 'true' : 'false',
          'data-testid': 'miti-auto-apply',
          disabled: busy || !writing,
          title: 'Tự áp dụng kết quả AI ngay sau khi trả về (cần khóa Gemini)',
          onClick: () => void toggleAutoApply(),
        }, 'Auto Apply'),
        el('button', {
          type: 'button',
          className: 'btn',
          'data-testid': 'miti-prompt-reset-all',
          disabled: busy,
          onClick: () => void resetAll(),
        }, 'Đặt lại về mặc định'),
        el('button', {
          type: 'button',
          className: 'btn primary',
          'data-testid': 'miti-prompt-new',
          disabled: busy,
          onClick: () => void createCard(),
        }, 'Tạo Mới')
      ));

      const grid = el('div', { className: 'prompt-grid', 'data-testid': 'miti-prompt-grid' });

      for (const c of cards) {
        const providerName = PROVIDER_LABEL[c.provider] || c.provider;
        const bodyText = String(c.body || '').trim();
        const stateLabel = bodyText ? 'đã sửa' : (c.promptId ? 'bản gốc' : 'trống');
        const preview = bodyText
          ? bodyText.replace(/\s+/g, ' ').slice(0, 150) + (bodyText.length > 150 ? '…' : '')
          : (c.promptId ? 'Bản gốc của MiTi — bấm để xem và thêm phần bạn muốn sửa.' : 'Thẻ trống — bấm để viết prompt của bạn.');

        grid.appendChild(el('button', {
          type: 'button',
          className: 'prompt-card' + (c.enabled === false ? ' is-off' : ''),
          'data-testid': 'miti-prompt-tile-' + c.id,
          onClick: () => void openCard(c),
        },
          el('div', { className: 'pc-top' },
            el('strong', { className: 'pc-title' }, c.title),
            c.shortcut && el('span', { className: 'kbd' }, c.shortcut.replace(/\+/g, ' '))
          ),
          el('div', { className: 'pc-body' }, preview),
          el('div', { className: 'pc-foot' },
            el('span', { className: 'status-chip ' + (bodyText ? 'ok' : '') }, stateLabel),
            el('span', { className: 'status-chip' }, providerName),
            c.kind === 'builtin' && el('span', { className: 'status-chip' }, 'builtin')
          )
        ));
      }

      grid.appendChild(el('button', {
        type: 'button',
        className: 'prompt-card add',
        'data-testid': 'miti-prompt-tile-add',
        onClick: () => void createCard(),
      },
        el('div', { className: 'pc-add-plus' }, '+'),
        el('div', { className: 'pc-add-label' }, 'Tạo Mới')
      ));

      promptCard.appendChild(grid);

      if (msg) promptCard.appendChild(el('div', { className: 'banner ' + msgKind, role: 'status', style: { marginTop: '12px' } }, msg));
    }

    // ---------- Card: provider slot ----------
    function paintProviders() {
      clear(providerCard);
      const st = (ai && ai.status) || {};
      const priv = !!(ai && ai.private);

      providerCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Nhà cung cấp cho prompt'),
          el('p', { className: 'card-sub' },
            'Mỗi thẻ chọn một nhà cung cấp. Muse VM là đường đang chạy thật; Gemini đã có slot và model sẵn để cắm luồng viết/tối ưu prompt sau này.')
        ),
        el('span', { className: 'status-chip ' + (st.hasKey ? 'ok' : '') },
          st.hasKey ? 'Gemini đã có khóa' : 'Gemini chưa có khóa')
      ));

      if (priv) {
        providerCard.appendChild(el('div', { className: 'banner warn', role: 'status' },
          'Đang ở chế độ Riêng tư: MiTi không gọi API. Slot Gemini chỉ lưu lựa chọn, không gửi gì ra ngoài.'));
      }

      const rows = el('div', { className: 'stack-tight' });
      for (const c of cards) {
        const sel = el('select', {
          'data-testid': 'miti-provider-' + c.id,
          onChange: async (e) => {
            const r = await invoke('prompt:cardSave', { id: c.id, provider: e.target.value });
            if (r && r.ok) { cards = r.items || cards; toast('Đã đổi nhà cung cấp cho «' + c.title + '».'); paintProviders(); paintPrompts(); }
            else toast('Chưa lưu được nhà cung cấp.', true);
          },
        }, ...(providers.length ? providers : [{ id: 'muse', label: 'Muse VM' }, { id: 'gemini', label: 'Gemini' }])
          .map((p) => el('option', { value: p.id }, p.label)));
        sel.value = c.provider || 'muse';

        const modelIn = el('input', {
          type: 'text',
          value: c.model || '',
          placeholder: c.provider === 'gemini' ? 'vd: gemini-2.5-flash' : 'mặc định của Muse',
          style: { width: '210px' },
          disabled: c.provider !== 'gemini',
        });

        rows.appendChild(el('div', { className: 'list-item' },
          el('div', { className: 'row-between' },
            el('div', { className: 'row' },
              el('strong', null, c.title),
              el('span', { className: 'status-chip' }, c.kind === 'builtin' ? 'builtin' : 'tự tạo')
            ),
            el('div', { className: 'row' },
              sel,
              modelIn,
              el('button', {
                type: 'button',
                className: 'btn',
                disabled: c.provider !== 'gemini',
                onClick: async () => {
                  const r = await invoke('prompt:cardSave', { id: c.id, model: modelIn.value.trim() || null });
                  if (r && r.ok) { cards = r.items || cards; toast('Đã lưu model Gemini cho «' + c.title + '».'); }
                  else toast('Chưa lưu được model.', true);
                },
              }, 'Lưu model')
            )
          )
        ));
      }
      providerCard.appendChild(rows);

      providerCard.appendChild(el('p', { className: 'muted', style: { marginTop: '12px' } },
        'Khóa Gemini nhập ở tab Cài đặt. Khi chưa có khóa, thẻ chọn Gemini vẫn lưu được nhưng chưa gọi mạng — đúng ràng buộc 0 byte ở chế độ Riêng tư.'));
    }

    // ---------- Hành động ----------
    async function toggleAutoApply() {
      if (busy || !writing) return;
      const next = autoApplyOn() ? 'manual' : 'automatic';
      busy = true;
      paintPrompts();
      const r = await invoke('typing:save', { patch: { mode: next } });
      busy = false;
      if (r && r.error) {
        const map = {
          'key-required': 'Cần khóa Gemini trước khi bật tự áp dụng — nhập ở tab Cài đặt.',
          'invalid-setting': 'Giá trị không hợp lệ.',
        };
        say(map[r.error] || ('Chưa đổi được Auto Apply: ' + r.error), 'warn');
      } else if (r && r.writing) {
        writing = r.writing;
        say(next === 'automatic' ? 'Đã bật Auto Apply — kết quả AI áp dụng ngay.' : 'Đã tắt Auto Apply — bạn duyệt trước khi áp dụng.', 'ok');
      }
      paintPrompts();
    }

    async function resetAll() {
      if (busy) return;
      if (!confirm('Đặt lại toàn bộ prompt đã sửa về bản gốc của MiTi?')) return;
      busy = true;
      say('', '');
      paintPrompts();
      for (const c of cards) {
        if (c.promptId) await invoke('prompt:reset', { id: c.promptId }).catch(() => null);
      }
      const r = await invoke('prompt:cardReset').catch(() => null);
      busy = false;
      if (r && r.ok) { cards = r.items || cards; say('Đã khôi phục toàn bộ prompt về bản gốc.', 'ok'); toast('Đã đặt lại prompt.'); }
      else say('Chưa đặt lại được prompt.', 'warn');
      paintPrompts();
      paintProviders();
    }

    async function createCard() {
      if (busy) return;
      busy = true;
      const r = await invoke('prompt:cardSave', {
        title: 'Thẻ mới',
        kind: 'custom',
        body: '',
        provider: 'muse',
        sortOrder: cards.length + 1,
      }).catch(() => null);
      busy = false;
      if (!r || !r.ok) { toast('Chưa tạo được thẻ mới.', true); return; }
      cards = r.items || cards;
      paintPrompts();
      paintProviders();
      const created = (r.items || []).find((x) => x.id === (r.item && r.item.id));
      if (created) void openCard(created, true);
    }

    // ---------- Trình sửa thẻ ----------
    async function openCard(card, isNew) {
      const isBuiltin = !!card.promptId;
      let original = { body: '', slot: '', template: '', edited: false };
      if (isBuiltin) {
        const g = await invoke('prompt:get', { id: card.promptId }).catch(() => null);
        if (g && !g.error) {
          original = { body: g.body || '', slot: g.slot || '', template: g.body || '', edited: !!g.edited };
        }
      }

      openModal((box, close) => {
        const wrap = el('div', { className: 'field-grid' });
        box.appendChild(wrap);

        const titleIn = el('input', {
          type: 'text',
          value: card.title,
          style: { width: '100%' },
          disabled: isBuiltin,
          placeholder: 'Tên thẻ',
        });

        wrap.appendChild(el('div', { className: 'row-between' },
          el('h3', { className: 'card-title' }, isNew ? 'Thẻ prompt mới' : 'Sửa thẻ prompt'),
          el('button', { type: 'button', className: 'btn', onClick: close }, 'Đóng')
        ));

        wrap.appendChild(el('label', null, 'Tên thẻ', titleIn));

        if (isBuiltin) {
          wrap.appendChild(el('div', { className: 'row' },
            el('span', { className: 'status-chip ' + (original.edited ? 'ok' : '') },
              original.edited ? 'đã sửa' : 'bản gốc'),
            el('span', { className: 'status-chip' }, 'slot: ' + card.promptId)
          ));
        }

        const ta = el('textarea', {
          'data-testid': 'miti-card-editor',
          rows: 12,
          spellcheck: false,
          placeholder: isBuiltin
            ? 'Viết phần bạn muốn thêm/sửa. Đoạn này được chèn vào đúng vị trí trong prompt gốc.'
            : 'Nội dung prompt của bạn…',
          style: {
            width: '100%', resize: 'vertical',
            fontFamily: '"Cascadia Mono","Consolas",ui-monospace,monospace',
            fontSize: '12px', lineHeight: '1.55',
          },
        });
        ta.value = isBuiltin ? (original.slot || '') : (card.body || '');

        const count = el('span', { className: 'muted mono' }, ta.value.length + ' ký tự');
        ta.addEventListener('input', () => { count.textContent = ta.value.length + ' ký tự'; });

        wrap.appendChild(el('label', null, isBuiltin ? 'Đoạn chèn thêm vào prompt gốc' : 'Nội dung prompt', ta));
        wrap.appendChild(el('div', { className: 'row-between' }, count, el('span', { className: 'muted' }, 'Tối đa 6000 ký tự')));

        if (isBuiltin && original.template) {
          const details = el('details', { className: 'prompt-template' },
            el('summary', null, 'Xem prompt gốc đầy đủ'),
            el('pre', { className: 'mono' }, original.template)
          );
          wrap.appendChild(details);
        }

        const noteSlot = el('div', { className: 'muted' });
        wrap.appendChild(noteSlot);

        const doSave = async () => {
          const text = ta.value;
          if (isBuiltin) {
            const r = await invoke('prompt:save', { id: card.promptId, text });
            if (!r || r.error) {
              const map = {
                'unsafe': 'Nội dung chứa link / email / khóa / đường dẫn file nên bị chặn.',
                'too-long': 'Nội dung dài quá giới hạn 6000 ký tự.',
                'unknown-prompt': 'Prompt này không còn tồn tại.',
                'save-failed': 'Không ghi được tệp prompt.',
              };
              noteSlot.textContent = map[(r && r.error) || ''] || ('Chưa lưu được: ' + ((r && r.error) || 'lỗi'));
              noteSlot.className = 'banner warn';
              return false;
            }
            // Gương nội dung sang miti.sqlite để thẻ hiện đúng trạng thái.
            const m = await invoke('prompt:cardSave', { id: card.id, body: text }).catch(() => null);
            if (m && m.ok) cards = m.items || cards;
            return true;
          }
          const r = await invoke('prompt:cardSave', {
            id: card.id,
            title: titleIn.value.trim() || 'Thẻ prompt',
            body: text,
            provider: card.provider || 'muse',
            model: card.model || null,
          }).catch(() => null);
          if (!r || !r.ok) { noteSlot.textContent = 'Chưa lưu được thẻ.'; noteSlot.className = 'banner warn'; return false; }
          cards = r.items || cards;
          return true;
        };

        const actions = el('div', { className: 'row', style: { marginTop: '4px' } },
          el('button', {
            type: 'button', className: 'btn primary', 'data-testid': 'miti-card-save',
            onClick: async () => {
              const ok = await doSave();
              if (!ok) return;
              say('Đã lưu thẻ «' + (titleIn.value.trim() || card.title) + '».', 'ok');
              toast('Đã lưu prompt.');
              close();
              paintPrompts();
              paintProviders();
            },
          }, 'Lưu'),
          isBuiltin && el('button', {
            type: 'button', className: 'btn',
            disabled: !original.edited,
            onClick: async () => {
              const r = await invoke('prompt:reset', { id: card.promptId }).catch(() => null);
              if (r && r.ok) {
                ta.value = '';
                count.textContent = '0 ký tự';
                const m = await invoke('prompt:cardSave', { id: card.id, body: '' }).catch(() => null);
                if (m && m.ok) cards = m.items || cards;
                noteSlot.textContent = 'Đã khôi phục bản gốc.';
                noteSlot.className = 'banner ok';
                paintPrompts();
              } else { noteSlot.textContent = 'Chưa khôi phục được.'; noteSlot.className = 'banner warn'; }
            },
          }, 'Khôi phục mặc định'),
          el('button', {
            type: 'button', className: 'btn',
            onClick: async () => {
              const id = isBuiltin ? card.promptId : card.id;
              const r = await invoke('prompt:preview', { id }).catch(() => null);
              if (!r || r.error) {
                noteSlot.textContent = r && r.error === 'private'
                  ? 'Đang ở chế độ Riêng tư nên không dựng trước prompt.'
                  : 'Không dựng được bản xem trước.';
                noteSlot.className = 'banner warn';
                return;
              }
              openModal((b2, c2) => {
                const w2 = el('div', { className: 'field-grid' });
                b2.appendChild(w2);
                w2.appendChild(el('div', { className: 'row-between' },
                  el('h3', { className: 'card-title' }, 'Chuỗi thật sẽ gửi'),
                  el('button', { type: 'button', className: 'btn', onClick: c2 }, 'Đóng')
                ));
                w2.appendChild(el('p', { className: 'muted' }, 'Tổng ' + r.chars + ' ký tự (cắt ở 3000 ký tự).'));
                w2.appendChild(el('pre', {
                  className: 'mono',
                  style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', margin: 0, maxHeight: '48vh', overflow: 'auto', fontSize: '11.5px', lineHeight: '1.55' },
                }, r.text));
              });
            },
          }, 'Xem trước'),
          !isBuiltin && el('button', {
            type: 'button', className: 'btn danger',
            onClick: async () => {
              const r = await invoke('prompt:cardDelete', { id: card.id }).catch(() => null);
              if (r && r.ok) {
                cards = r.items || cards;
                toast('Đã xoá thẻ.');
                close();
                paintPrompts();
                paintProviders();
              } else { noteSlot.textContent = 'Thẻ builtin không xoá được.'; noteSlot.className = 'banner warn'; }
            },
          }, 'Xoá thẻ')
        );
        wrap.appendChild(actions);
      });
    }

    // ---------- Topbar: phím tắt nhanh của trang ----------
    pageApi = {
      createCard,
      resetAll,
      toggleAutoApply,
      getAuto: autoApplyOn,
    };
    window.MitiTopActions = window.MitiTopActions || {};
    window.MitiTopActions.transformActions = () => [
      el('span', { className: 'hotkey-chip', title: 'Phím tắt Polish (Space × 2)' },
        el('span', { className: 'kbd' }, 'Win Alt 1'), el('span', { className: 'hk-label' }, 'Polish')),
      el('span', { className: 'hotkey-chip', title: 'Phím tắt Kỹ Sư Prompt (Ctrl+Alt+F10)' },
        el('span', { className: 'kbd' }, 'Win Alt 2'), el('span', { className: 'hk-label' }, 'Kỹ Sư Prompt')),
      el('button', {
        type: 'button',
        className: 'bar-btn',
        title: 'Tạo thẻ prompt mới',
        onClick: () => { if (pageApi) void pageApi.createCard(); },
      }, 'Tạo Mới'),
    ];

    // ---------- Nạp ----------
    const [cardRes, typeRes, aiRes] = await Promise.all([
      invoke('prompt:cards').catch(() => null),
      invoke('typing:state').catch(() => null),
      invoke('ai:state').catch(() => null),
    ]);
    if (!alive) return () => {};

    if (cardRes && cardRes.ok) {
      cards = cardRes.items || [];
      providers = cardRes.providers || [];
    } else {
      say('Không đọc được thẻ prompt từ miti.sqlite.', 'warn');
    }
    if (typeRes && !typeRes.error) writing = typeRes.writing;
    if (aiRes && !aiRes.error) ai = aiRes;

    paintPrompts();
    paintProviders();

    return () => { alive = false; pageApi = null; };
  }

  window.MitiPages = window.MitiPages || {};
  window.MitiPages.transform = renderTransformPage;
})();
