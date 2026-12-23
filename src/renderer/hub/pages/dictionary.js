(function () {
  'use strict';

  const { invoke, el, clear, toast, fmtNum, openModal } = window.MitiHub;

  // Tab — "Từ điển & Tự sửa": giữ nguyên thiết kế thẻ + 4 ô thống kê + thanh tiến độ điểm +
  // bộ chip trạng thái. Bổ sung chip phụ "Đoạn mã" (Snippets) nằm cùng khu vực:
  // cùng bảng Dictionary nhưng isSnippet = 1, đọc bằng `dict:snippets`, ghi bằng `dict:upsert`.
  async function renderDictionaryPage(root) {
    clear(root);
    const stack = el('div', { className: 'page-stack', 'data-testid': 'miti-dictionary-page' });
    root.appendChild(stack);
    stack.appendChild(window.MitiHub.pageBanner('dictionary', 'Có từ nào MiTi hay viết sai?',
      'Lưu tên riêng và thuật ngữ theo cách bạn muốn viết.', [
        'Chọn “+ Thêm cụm từ” trong Từ điển.',
        'Nhập cách viết thường gặp và cách viết đúng mà bạn muốn dùng.',
        'Chọn tự sửa nếu cần, rồi bấm “Thêm”.',
      ]));

    let alive = true;
    let items = [];
    let snips = [];
    let swaps = { suggest: [], active: [] };
    let isPrivate = false;
    let typingDictOn = true;
    let rawRescueOn = true;
    let sync = null;
    let busy = false;
    let sortKey = 'points';
    let tab = 'words';          // words | swaps | snippets
    let filter = '';

    const rescueCard = el('section', { className: 'card', 'data-testid': 'miti-dict-rescue' });
    const wordCard = el('section', { className: 'card', 'data-testid': 'miti-dict-words' });
    stack.appendChild(rescueCard);
    stack.appendChild(wordCard);

    function tierLabel(t) { return t === 'auto' ? 'Tự sửa khi bấm Space' : 'Chỉ gợi ý'; }

    // ---------- Topbar ----------
    window.MitiTopActions = window.MitiTopActions || {};
    window.MitiTopActions.dictionaryActions = () => [
      el('span', { className: 'hotkey-chip', title: 'Trạng thái từ điển' },
        el('span', { className: 'kbd' }, 'Win Alt 3'), el('span', { className: 'hk-label' }, 'Từ điển')),
      el('button', {
        type: 'button',
        className: 'bar-btn primary',
        onClick: () => { tab = 'words'; openEditor(null, false); },
      }, '+ Thêm cụm từ'),
    ];

    // ---------- Card: Raw_Rescue ----------
    function paintRescue() {
      clear(rescueCard);
      rescueCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Tự sửa khi gõ'),
          el('p', { className: 'card-sub' }, 'Bấm Space khi gợi ý hiện để nhận, Esc để bỏ qua. Bấm Backspace ngay sau khi tự sửa để hoàn tác. MiTi học từ những lần bạn sửa lỗi trong một từ và từ các bản sửa AI.')),
        el('div', { className: 'row' },
          el('span', { className: 'status-chip ' + (typingDictOn ? 'ok' : '') }, typingDictOn ? 'từ điển đang bật' : 'từ điển đang tắt'),
          el('span', { className: 'status-chip ' + (rawRescueOn ? 'ok' : '') }, rawRescueOn ? 'Raw_Rescue bật' : 'Raw_Rescue tắt'),
          sync && el('span', {
            className: 'status-chip ' + (sync.sent ? 'ok' : 'warn'),
            title: 'Số lần đẩy bảng gõ xuống pin_worker trong phiên này',
          }, sync.sent ? 'đã đồng bộ · ' + sync.syncs + ' lần' : (sync.worker ? 'chưa đẩy' : 'worker chưa chạy'))
        )
      ));

      if (sync) rescueCard.appendChild(el('p', { className: 'card-sub' },
        'Phiên này · Đã hiện ' + (sync.shown || 0) + ' · Nhận ' + (sync.accepted || 0) + ' · Bỏ qua (Esc) ' + (sync.dismissed || 0) +
        ' · Tự sửa ' + (sync.autoApplied || 0) + ' · Hoàn tác ' + (sync.undone || 0) +
        ' · Học từ sửa tay ' + (sync.manualLearned || 0) + ' · Học từ AI ' + (sync.aiLearned || 0)));
      rescueCard.appendChild(el('div', { className: 'stack-tight' },
        el('label', { className: 'check-row' },
          el('input', {
            type: 'checkbox',
            'data-testid': 'miti-dict-typingdict',
            checked: typingDictOn,
            disabled: busy,
            onChange: async (e) => {
              const v = e.target.checked;
              busy = true; paintRescue();
              const r = await invoke('typing:save', { patch: { typingDict: v } });
              busy = false;
              if (r && !r.error) { typingDictOn = v; toast(v ? 'Đã bật tự sửa theo từ điển.' : 'Đã tắt tự sửa theo từ điển.'); }
              else toast('Không lưu được tùy chọn.', true);
              paintRescue();
            },
          }),
          el('span', null,
            el('strong', null, 'Tự sửa & gợi ý theo từ điển'),
            el('span', { className: 'check-note' }, 'Cặp từ đã duyệt được áp dụng ngay khi gõ; xác nhận bằng Space.')
          )
        ),
        el('label', { className: 'check-row' },
          el('input', {
            type: 'checkbox',
            'data-testid': 'miti-dict-rawrescue',
            checked: rawRescueOn,
            disabled: busy,
            onChange: async (e) => {
              const v = e.target.checked;
              busy = true; paintRescue();
              const r = await invoke('dict:rawRescue', { enabled: v });
              busy = false;
              if (r && !r.error) { rawRescueOn = v; toast(v ? 'Đã bật Raw_Rescue.' : 'Đã tắt Raw_Rescue.'); }
              else toast('Không lưu được Raw_Rescue.', true);
              paintRescue();
            },
          }),
          el('span', null,
            el('strong', null, 'Raw_Rescue (sửa dấu lùi khi cụm sai)'),
            el('span', { className: 'check-note' }, 'Gõ "vệnh" rồi Space → "việnh"/"vệnh" được viết lại theo Telex hợp lệ.')
          )
        )
      ));

      const auto = items.filter((x) => x.points && x.points.tier === 'auto').length;
      rescueCard.appendChild(el('div', { className: 'stat-grid', style: { marginTop: '12px' } },
        el('div', { className: 'stat' }, el('div', { className: 'stat-v' }, fmtNum(items.length)), el('div', { className: 'stat-k' }, 'mục từ điển')),
        el('div', { className: 'stat' }, el('div', { className: 'stat-v' }, fmtNum(auto)), el('div', { className: 'stat-k' }, 'đang tự sửa')),
        el('div', { className: 'stat' }, el('div', { className: 'stat-v' }, fmtNum(swaps.active.length)), el('div', { className: 'stat-k' }, 'luật đang áp dụng')),
        el('div', { className: 'stat' }, el('div', { className: 'stat-v' }, fmtNum(swaps.suggest.length)), el('div', { className: 'stat-k' }, 'chờ duyệt'))
      ));
    }

    // ---------- Trình thêm / sửa ----------
    function openEditor(existing, isSnippet) {
      const isNew = !existing;
      openModal((box, close) => {
        const wrap = el('div', { className: 'field-grid' });
        box.appendChild(wrap);

        wrap.appendChild(el('div', { className: 'row-between' },
          el('h3', { className: 'card-title' },
            isSnippet
              ? (isNew ? 'Thêm đoạn mã' : 'Sửa đoạn mã')
              : (isNew ? 'Thêm mục từ điển' : 'Sửa mục từ điển')),
          el('button', { type: 'button', className: 'btn', onClick: close }, 'Đóng')
        ));

        const phraseIn = el('input', {
          type: 'text',
          value: (existing && (existing.phrase || existing.word)) || '',
          placeholder: isSnippet ? 'Tên đoạn mã (vd: mẫu email xin nghỉ)' : 'Từ / tên riêng (vd: MiTi Flow)',
          style: { width: '100%' },
        });

        const replIn = isSnippet
          ? el('textarea', {
            rows: 8,
            value: (existing && existing.replacement) || '',
            placeholder: 'Nội dung đoạn mã sẽ chèn khi gõ tên…',
            style: { width: '100%', resize: 'vertical', fontSize: '12.5px', lineHeight: '1.55' },
          })
          : el('input', {
            type: 'text',
            value: (existing && existing.replacement) || '',
            placeholder: 'Thay bằng (tuỳ chọn) — để trống nếu chỉ cần hotword',
            style: { width: '100%' },
          });

        const noteIn = el('input', {
          type: 'text',
          value: (existing && (existing.note || '')) || '',
          placeholder: 'Ghi chú (tuỳ chọn)',
          style: { width: '100%' },
        });
        const starIn = el('input', { type: 'checkbox', checked: !!(existing && (existing.isStarred ?? existing.is_starred)) });
        const hasRepl = !!String(replIn.value || '').trim();
        const autoIn = el('input', { type: 'checkbox', checked: !isSnippet && hasRepl, disabled: isSnippet || !hasRepl });
        let autoTouched = false;
        autoIn.addEventListener('change', () => { autoTouched = true; });
        const syncAutoToggle = () => {
          const ok = !isSnippet && !!String(replIn.value || '').trim();
          autoIn.disabled = !ok;
          if (!ok) autoIn.checked = false;
          else if (!autoTouched) autoIn.checked = true;
        };
        replIn.addEventListener('input', syncAutoToggle);

        wrap.appendChild(el('label', null, isSnippet ? 'Tên đoạn mã' : 'Cụm từ', phraseIn));
        wrap.appendChild(el('label', null, isSnippet ? 'Nội dung' : 'Thay bằng', replIn));
        wrap.appendChild(el('label', null, 'Ghi chú', noteIn));
        if (!isSnippet) wrap.appendChild(el('label', { className: 'check-row' }, autoIn,
          el('span', null,
            el('strong', null, 'Tự sửa ngay khi bấm Space (auto)'),
            el('span', { className: 'check-note' }, 'Điền đủ 2 vế thì mặc định bật: gõ "' + (phraseIn.value.trim() || 'từ sai') + '" rồi Space sẽ thay bằng "' + (replIn.value.trim() || 'bản đúng') + '". Bỏ trống "Thay bằng" thì chỉ là hotword gợi ý.')
          )
        ));
        wrap.appendChild(el('label', { className: 'check-row' }, starIn,
          el('span', null,
            el('strong', null, 'Ưu tiên trong hotword'),
            el('span', { className: 'check-note' }, 'Cụm từ được nhắc cho Whisper ở mỗi lượt nhận giọng.')
          )
        ));

        const msgSlot = el('div', { className: 'muted' });
        wrap.appendChild(msgSlot);

        wrap.appendChild(el('div', { className: 'row' },
          el('button', {
            type: 'button',
            className: 'btn primary',
            onClick: async () => {
              const phrase = phraseIn.value.trim();
              if (!phrase) { msgSlot.textContent = isSnippet ? 'Hãy nhập tên đoạn mã.' : 'Hãy nhập cụm từ.'; return; }
              const payload = {
                phrase,
                replacement: String(replIn.value || '').trim() || null,
                isSnippet: !!isSnippet,
                manualEntry: true,
                isStarred: starIn.checked,
                autoPair: !isSnippet && autoIn.checked,
              };
              if (existing && existing.id) payload.id = existing.id;
              if (noteIn.value.trim()) payload.note = noteIn.value.trim();
              const r = await invoke('dict:upsert', payload);
              if (r && r.error) { msgSlot.textContent = 'Chưa lưu được: ' + r.error; return; }
              if (r && r.pairError) {
                toast('Đã lưu "' + phrase + '" nhưng chưa bật tự sửa được: cặp chỉ hỗ trợ chữ (tối đa 2 từ), không chứa số/ký hiệu.', true);
              } else {
                toast(isNew ? 'Đã thêm "' + phrase + '".' : 'Đã cập nhật "' + phrase + '".');
              }
              close();
              await reload();
            },
          }, isNew ? 'Thêm' : 'Lưu thay đổi'),
          el('button', { type: 'button', className: 'btn', onClick: close }, 'Huỷ')
        ));
      });
    }

    // ---------- Card: từ điển ----------
    function paintWords() {
      clear(wordCard);

      wordCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, tab === 'snippets' ? 'Đoạn mã & cặp sửa' : 'Từ điển & cặp sửa'),
          el('p', { className: 'card-sub' },
            tab === 'snippets'
              ? 'Đoạn mã là mẫu chữ dài gắn với một tên ngắn: gõ tên là chèn cả đoạn. Lưu cùng bảng Dictionary, cờ isSnippet = 1.'
              : 'Điểm thăng hạng = hits + lần AI sửa − lần bạn hoàn tác − lần bỏ qua. Đủ điểm thì mục chuyển sang "Tự sửa (auto)".')),
        el('div', { className: 'tabs' },
          el('button', {
            type: 'button', className: 'tab-btn',
            'aria-selected': tab === 'words' ? 'true' : 'false',
            'data-testid': 'miti-dict-tab-words',
            onClick: () => { tab = 'words'; paintWords(); },
          }, 'Từ vựng (' + items.length + ')'),
          el('button', {
            type: 'button', className: 'tab-btn',
            'aria-selected': tab === 'swaps' ? 'true' : 'false',
            'data-testid': 'miti-dict-tab-swaps',
            onClick: () => { tab = 'swaps'; paintWords(); },
          }, 'Cặp sửa đã học (' + (swaps.suggest.length + swaps.active.length) + ')'),
          el('button', {
            type: 'button', className: 'tab-btn',
            'aria-selected': tab === 'snippets' ? 'true' : 'false',
            'data-testid': 'miti-dict-tab-snippets',
            onClick: () => { tab = 'snippets'; paintWords(); },
          }, 'Đoạn mã (' + snips.length + ')')
        )
      ));

      if (tab === 'swaps') { paintSwaps(); return; }
      if (tab === 'snippets') { paintSnippets(); return; }

      const search = el('input', {
        type: 'search',
        placeholder: 'Tìm cụm từ…',
        value: filter,
        style: { flex: '1', minWidth: '180px' },
        onInput: (e) => { filter = e.target.value; paintList(); },
      });
      const sortSel = el('select', {
        onChange: (e) => { sortKey = e.target.value; paintList(); },
      },
        el('option', { value: 'points' }, 'Xếp theo điểm'),
        el('option', { value: 'used' }, 'Xếp theo số lần dùng'),
        el('option', { value: 'az' }, 'Xếp A → Z')
      );
      sortSel.value = sortKey;

      wordCard.appendChild(el('div', { className: 'row', style: { marginBottom: '12px' } },
        search, sortSel,
        el('button', {
          type: 'button', className: 'btn primary', 'data-testid': 'miti-dict-add',
          onClick: () => openEditor(null, false),
        }, '+ Thêm cụm từ'),
        el('button', {
          type: 'button', className: 'btn',
          onClick: async () => { await reload(); toast('Đã làm mới từ miti.sqlite.'); },
        }, 'Làm mới')
      ));

      const listSlot = el('div', {});
      wordCard.appendChild(listSlot);

      function paintList() {
        clear(listSlot);
        let rows = items.slice();
        if (filter.trim()) {
          const q = filter.trim().toLowerCase();
          rows = rows.filter((x) => String(x.phrase || x.word || '').toLowerCase().includes(q));
        }
        if (sortKey === 'az') rows.sort((a, b) => String(a.phrase || '').localeCompare(String(b.phrase || ''), 'vi'));
        else if (sortKey === 'used') rows.sort((a, b) => Number((b.points && b.points.used) || 0) - Number((a.points && a.points.used) || 0));
        else rows.sort((a, b) => Number((b.points && b.points.score) || 0) - Number((a.points && a.points.score) || 0));

        if (!rows.length) {
          listSlot.appendChild(el('div', { className: 'muted' },
            items.length ? 'Không có mục nào khớp từ khóa.' : 'Chưa có mục từ điển nào. Bấm "+ Thêm cụm từ" để bắt đầu.'));
          return;
        }

        const list = el('div', { className: 'list-scroll' });
        for (const item of rows) {
          const phrase = item.phrase || item.word || '';
          const repl = item.replacement || '';
          const p = item.points || { score: 0, tier: 'suggest', used: 0, hits: 0, aiFixCount: 0 };
          const starred = !!(item.isStarred ?? item.is_starred);
          const pct = Math.max(0, Math.min(100, Math.round((Number(p.score) || 0) * 20 + Number(p.used) * 4)));

          list.appendChild(el('div', { className: 'list-item' },
            el('div', { className: 'row-between' },
              el('div', { style: { minWidth: '0' } },
                el('div', { className: 'row' },
                  el('strong', null, phrase),
                  repl && el('span', { className: 'muted' }, '→ ' + repl),
                  el('span', { className: 'status-chip ' + (p.tier === 'auto' ? 'ok' : '') }, tierLabel(p.tier)),
                  starred && el('span', { className: 'status-chip' }, '★ ưu tiên')
                ),
                el('div', { className: 'muted', style: { marginTop: '4px' } },
                  'điểm ' + (Number(p.score) || 0).toFixed(1) +
                  ' · dùng ' + fmtNum(p.used) + ' lần' +
                  ' · AI sửa ' + fmtNum(p.aiFixCount) +
                  ' · hoàn tác ' + fmtNum(p.undone) +
                  ' · bỏ qua ' + fmtNum(p.dismissed))
              ),
              el('div', { className: 'row' },
                el('button', {
                  type: 'button', className: 'btn', title: 'Ưu tiên trong hotword (gợi ý cho Whisper), không phải tự sửa',
                  onClick: async () => {
                    const r = await invoke('dict:star', { id: item.id, isStarred: !starred });
                    if (r && r.ok) await reload();
                    else toast('Chưa đổi được ưu tiên.', true);
                  },
                }, (starred ? '★' : '☆') + ' Ưu tiên'),
                repl && el('button', {
                  type: 'button',
                  className: 'btn' + (p.tier === 'auto' ? ' primary' : ''),
                  'data-testid': 'miti-dict-auto',
                  title: p.tier === 'auto' ? 'Đang tự sửa khi bấm Space — bấm để chuyển về chỉ gợi ý' : 'Bật tự sửa ngay khi bấm Space (đồng bộ xuống bộ gõ ngay)',
                  onClick: async () => {
                    const want = p.tier !== 'auto';
                    const r = await invoke('dict:autoPair', { id: item.id, on: want });
                    if (r && r.ok) { toast(want ? 'Đã bật tự sửa "' + phrase + ' → ' + repl + '".' : 'Đã chuyển "' + phrase + '" về chỉ gợi ý.'); await reload(); }
                    else toast(r && r.error === 'no-replacement' ? 'Mục này chưa có "Thay bằng".' : 'Chưa đổi được chế độ tự sửa.', true);
                  },
                }, p.tier === 'auto' ? 'Đang tự sửa' : 'Bật tự sửa'),
                el('button', { type: 'button', className: 'btn', onClick: () => openEditor(item, false) }, 'Sửa'),
                el('button', {
                  type: 'button', className: 'btn danger',
                  onClick: async () => {
                    const r = await invoke('dict:delete', { id: item.id });
                    if (r && r.ok) { toast('Đã xoá "' + phrase + '".'); await reload(); }
                    else toast('Chưa xoá được mục này.', true);
                  },
                }, 'Xoá')
              )
            ),
            el('div', { className: 'meter', style: { marginTop: '8px', height: '5px' } },
              el('span', { className: 'meter-fill', style: { width: pct + '%' } }))
          ));
        }
        listSlot.appendChild(list);
      }

      paintList();
    }

    // ---------- Chip phụ: Đoạn mã ----------
    function paintSnippets() {
      wordCard.appendChild(el('div', { className: 'row', style: { marginBottom: '12px' } },
        el('button', {
          type: 'button', className: 'btn primary', 'data-testid': 'miti-snippet-add',
          onClick: () => openEditor(null, true),
        }, '+ Thêm đoạn mã'),
        el('button', {
          type: 'button', className: 'btn',
          onClick: async () => { await reload(); toast('Đã làm mới đoạn mã.'); },
        }, 'Làm mới')
      ));

      if (!snips.length) {
        wordCard.appendChild(el('div', { className: 'muted' },
          'Chưa có đoạn mã nào. Thêm một mẫu chữ để gõ tên ngắn là chèn cả đoạn.'));
        return;
      }

      const list = el('div', { className: 'list-scroll' });
      for (const s of snips) {
        const bodyText = String(s.replacement || '');
        list.appendChild(el('div', { className: 'list-item' },
          el('div', { className: 'row-between' },
            el('div', { className: 'row' },
              el('strong', null, s.phrase),
              el('span', { className: 'status-chip' }, 'đoạn mã'),
              s.isStarred && el('span', { className: 'status-chip' }, '★ ưu tiên')
            ),
            el('div', { className: 'row' },
              el('button', { type: 'button', className: 'btn', onClick: () => openEditor(s, true) }, 'Sửa'),
              el('button', {
                type: 'button', className: 'btn danger',
                onClick: async () => {
                  const r = await invoke('dict:delete', { id: s.id });
                  if (r && r.ok) { toast('Đã xoá đoạn mã.'); await reload(); }
                  else toast('Chưa xoá được đoạn mã.', true);
                },
              }, 'Xoá')
            )
          ),
          el('div', { className: 'muted', style: { marginTop: '6px', whiteSpace: 'pre-wrap', maxHeight: '120px', overflow: 'auto' } },
            bodyText ? bodyText.slice(0, 400) + (bodyText.length > 400 ? '…' : '') : '(chưa có nội dung)')
        ));
      }
      wordCard.appendChild(list);
    }

    function paintSwaps() {
      if (isPrivate) {
        wordCard.appendChild(el('div', { className: 'banner warn', role: 'status' },
          'Đang ở Riêng tư: không đổi cặp sửa.'));
        return;
      }

      wordCard.appendChild(el('p', { className: 'muted', style: { marginBottom: '12px' } },
        'Cặp sửa do AI đề xuất từ các lượt bạn sửa tay. Duyệt thì áp dụng ngay khi gõ; gỡ thì MiTi thôi sửa cặp đó.'));

      // [DOIT3-3.5] Khôi phục ĐÚNG thông điệp lỗi của bản gốc (`hubSwapsPanel` trong bundle
      // gốc): mã lỗi nào cũng phải đọc được bằng tiếng Việt, không gộp thành một câu chung.
      const SWAP_ERR = {
        private: 'Đang ở Riêng tư: không đổi cặp sửa.',
        'bad-request': 'Yêu cầu không hợp lệ.',
        'not-found': 'Không còn thấy luật này, danh sách đã được tải lại.',
        unavailable: 'Không gọi được backend.',
      };

      // [DOIT3-3.5] Ngữ cảnh của luật, khớp nguyên văn bản gốc:
      //   const ctx = r => (r.before || r.after) ? ' (sau “…”, trước “…”)' : ''
      // `before` = chữ đứng NGAY SAU cụm được thay; `after` = chữ đứng NGAY TRƯỚC.
      // Thiếu vế nào thì in dấu “…” đúng như gốc, không bỏ vế còn lại.
      const swapCtx = (r) => (r.before || r.after)
        ? ' (sau “' + (r.before || '…') + '”, trước “' + (r.after || '…') + '”)'
        : '';

      const act = async (action, item, okText) => {
        const fields = { action, from: item.from, to: item.to };
        if (action === 'disable') { fields.before = item.before || ''; fields.after = item.after || ''; }
        const r = await invoke('dict:swapAct', fields);
        if (r && r.ok) { swaps = r.swaps; toast(okText); paintWords(); }
        else {
          const text = SWAP_ERR[(r && r.error) || ''] || 'Chưa thực hiện được.';
          toast(text, true);
          // 'not-found' nghĩa là danh sách đã cũ — tải lại để người dùng thấy đúng thực tế.
          if (r && r.error === 'not-found') await reload();
        }
      };

      wordCard.appendChild(el('div', { className: 'sep-title', style: { marginBottom: '8px' } },
        'Chờ duyệt (' + swaps.suggest.length + ')'));
      if (!swaps.suggest.length) {
        wordCard.appendChild(el('div', { className: 'muted' }, 'Không có cặp nào chờ duyệt.'));
      } else {
        for (const x of swaps.suggest) {
          wordCard.appendChild(el('div', { className: 'list-item', 'data-testid': 'miti-asr-swap-suggest' },
            el('div', { className: 'row-between' },
              // [DOIT3-3.5] Nguyên văn bản gốc: `x.from + ' → ' + x.to + ' (' + (x.n || 1) + ' lần)'`.
              el('span', null, x.from + ' → ' + x.to + ' (' + (x.n || 1) + ' lần)'),
              el('div', { className: 'row' },
                el('button', { type: 'button', className: 'btn primary', onClick: () => void act('approve', x, 'Đã duyệt: ' + x.from + ' → ' + x.to + '.') }, 'Duyệt'),
                el('button', { type: 'button', className: 'btn', onClick: () => void act('reject', x, 'Đã bỏ gợi ý ' + x.from + ' → ' + x.to + '.') }, 'Bỏ')
              )
            )
          ));
        }
      }

      wordCard.appendChild(el('div', { className: 'sep-title', style: { margin: '14px 0 8px' } },
        'Đang áp dụng (' + swaps.active.length + ')'));
      if (!swaps.active.length) {
        wordCard.appendChild(el('div', { className: 'muted' }, 'Chưa có luật nào đang áp dụng.'));
      } else {
        for (const r of swaps.active) {
          wordCard.appendChild(el('div', { className: 'list-item', 'data-testid': 'miti-asr-swap-active' },
            el('div', { className: 'row-between' },
              el('span', { 'data-testid': 'miti-asr-swap-active-label' }, r.from + ' → ' + r.to + swapCtx(r)),
              el('button', { type: 'button', className: 'btn', onClick: () => void act('disable', r, 'Đã gỡ: ' + r.from + ' → ' + r.to + '.') }, 'Gỡ')
            )
          ));
        }
      }
    }

    async function reload() {
      const [st, sn] = await Promise.all([
        invoke('dict:state').catch(() => null),
        invoke('dict:snippets').catch(() => null),
      ]);
      if (!alive) return;
      if (st && !st.error) {
        items = Array.isArray(st.items) ? st.items : [];
        swaps = st.swaps || { suggest: [], active: [] };
        isPrivate = !!st.private;
        typingDictOn = st.typingDict !== false;
        rawRescueOn = st.telexRetro !== false;
        sync = st.sync || null;
      } else {
        toast('Không đọc được từ điển từ miti.sqlite.', true);
      }
      snips = (sn && Array.isArray(sn.items)) ? sn.items : [];
      paintRescue();
      paintWords();
    }

    await reload();

    return () => { alive = false; };
  }

  window.MitiPages = window.MitiPages || {};
  window.MitiPages.dictionary = renderDictionaryPage;
})();
