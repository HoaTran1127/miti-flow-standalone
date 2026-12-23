(function () {
  'use strict';

  const { invoke, el, clear, toast, fmtTime, fmtNum, openModal } = window.MitiHub;

  const BANNER_KEY = 'mitiBannerDictationClosed';

  // Tab — "Đọc chính tả & Nhật ký": banner minh họa, lịch sử đọc theo ngày,
  // thống kê từ miti.sqlite, chip chuyển nhanh sang Sổ tay nháp.
  async function renderDictationPage(root) {
    clear(root);
    const stack = el('div', { className: 'page-stack', 'data-testid': 'miti-dictation-page' });
    root.appendChild(stack);

    let alive = true;
    let st = null;
    let subTab = 'history'; // 'history' | 'scratchpad'
    let query = '';
    let refocusSearch = false;
    let scratch = localStorage.getItem('mitiScratchpad') || '';

    // ---------- Banner ----------
    let bannerClosed = false;
    try { bannerClosed = localStorage.getItem(BANNER_KEY) === '1'; } catch {}
    if (!bannerClosed) {
      const banner = el('section', {
        className: 'hero-banner',
        'data-testid': 'miti-dictation-banner',
        style: { backgroundImage: 'url(../../../assets/banners/banner-dictation.jpg)' },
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
      banner.appendChild(el('h2', { className: 'hero-title' }, 'Đọc chính tả trực tiếp'));
      banner.appendChild(el('p', { className: 'hero-sub' },
        'Giữ phím nói để nhận giọng, AI sửa câu ngay trong ô nhập liệu. Bản ghi lưu vào miti.sqlite trên máy.'));
      stack.appendChild(banner);
    }

    const sysCard = el('section', { className: 'card', 'data-testid': 'miti-dictation-stats' });
    const histCard = el('section', { className: 'card', 'data-testid': 'miti-dictation-history' });
    stack.appendChild(sysCard);
    stack.appendChild(histCard);

    // ---------- Top actions ----------
    window.MitiTopActions = window.MitiTopActions || {};
    window.MitiTopActions.dictationActions = () => [
      el('button', {
        type: 'button',
        className: 'bar-btn',
        title: 'Mở/đóng sổ tay nháp (Win+Alt+N)',
        onClick: () => {
          subTab = subTab === 'scratchpad' ? 'history' : 'scratchpad';
          paintHist();
          const R = window.MitiHubRouter;
          if (R && typeof R.refreshActions === 'function') R.refreshActions();
        },
      }, subTab === 'scratchpad' ? '← Nhật ký' : 'Sổ tay nháp'),
      el('button', {
        type: 'button',
        className: 'bar-btn primary',
        title: 'Bắt đầu phiên đọc giọng mới (phím tắt ở tab Giọng nói & Micro)',
        onClick: () => toast('Hãy giữ phím tắt PTT hoặc bấm nút rảnh tay ở tab Giọng nói & Micro.'),
      }, 'Bắt đầu đọc'),
    ];

    // ---------- Stats ----------
    function paintSys() {
      clear(sysCard);
      const stats = (st && st.stats) || {};
      const priv = !!(st && st.private);
      sysCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, 'Thống kê đọc giọng'),
          el('p', { className: 'card-sub' }, 'Số liệu tổng hợp từ miti.sqlite, cập nhật khi làm mới.')
        ),
        el('span', { className: 'status-chip ' + (priv ? 'warn' : 'ok') }, priv ? 'Riêng tư' : 'Chính xác')
      ));

      sysCard.appendChild(el('div', { className: 'stat-grid' },
        el('div', { className: 'stat' }, el('div', { className: 'stat-v' }, fmtNum(stats.total_words || 0)), el('div', { className: 'stat-k' }, 'từ đã đọc')),
        el('div', { className: 'stat' }, el('div', { className: 'stat-v' }, String(stats.words_per_minute || 0)), el('div', { className: 'stat-k' }, 'từ / phút')),
        el('div', { className: 'stat' }, el('div', { className: 'stat-v' }, String(stats.current_streak || 0)), el('div', { className: 'stat-k' }, 'ngày liên tục')),
        el('div', { className: 'stat' }, el('div', { className: 'stat-v' }, String(stats.total_sessions || stats.totalSessions || 0)), el('div', { className: 'stat-k' }, 'phiên'))
      ));
    }

    // ---------- History / Scratchpad ----------
    // [HIST-CLEAR] "Xóa tất cả" nằm ngay đầu danh sách; xác nhận trong hộp thoại rồi gọi IPC deleteAll.
    function confirmClearAll() {
      openModal((box, closeModal) => {
        box.appendChild(el('h3', { className: 'card-title' }, 'Xóa tất cả lịch sử?'));
        box.appendChild(el('p', { className: 'muted' },
          'Toàn bộ bản ghi chữ trong miti.sqlite sẽ bị xoá. Không hoàn tác được.'));
        box.appendChild(el('div', { className: 'row', style: { justifyContent: 'flex-end' } },
          el('button', { type: 'button', className: 'btn', onClick: closeModal }, 'Hủy'),
          el('button', {
            type: 'button', className: 'btn danger',
            'data-testid': 'miti-history-clear-confirm',
            onClick: async () => {
              const r = await invoke('history:deleteAll', {}).catch(() => null);
              closeModal();
              toast(r && r.ok ? 'Đã xóa toàn bộ lịch sử.' : 'Chưa xóa được lịch sử.', !(r && r.ok));
              await reload();
            },
          }, 'Xóa tất cả')));
      });
    }

    function paintHist() {
      clear(histCard);
      const rows = (st && st.history) || [];

      histCard.appendChild(el('div', { className: 'card-head' },
        el('div', null,
          el('h2', { className: 'card-title' }, subTab === 'scratchpad' ? 'Sổ tay nháp' : 'Lịch sử nhận giọng & sửa câu'),
          el('p', { className: 'card-sub' },
            subTab === 'scratchpad'
              ? 'Ghi chú nhanh, tự lưu cục bộ trong trình duyệt. Không đồng bộ ra ngoài.'
              : 'Lưu trong miti.sqlite — tối đa 30 mục gần nhất, không lưu âm thanh.')
        ),
        el('div', { className: 'row' },
          subTab !== 'scratchpad' && rows.length > 0 && el('button', {
            type: 'button', className: 'btn danger',
            'data-testid': 'miti-history-clear-all',
            onClick: () => confirmClearAll(),
          }, 'Xóa tất cả'),
          subTab !== 'scratchpad' && el('button', {
            type: 'button', className: 'btn',
            'data-testid': 'miti-import-legacy',
            onClick: async () => {
              const r = await invoke('history:importLegacy', {});
              if (r && r.ok) { toast('Đã nhập ' + r.inserted + ' mục.'); await reload(); }
              else toast('Chưa nhập được lịch sử.', true);
            },
          }, 'Nhập từ bản cũ (chỉ đọc)'),
          subTab !== 'scratchpad' && el('button', {
            type: 'button', className: 'btn',
            onClick: async () => {
              const r = await invoke('history:export');
              if (r && r.ok) toast('Đã xuất: ' + (r.path || 'xong')); else toast('Chưa xuất được.', true);
            },
          }, 'Xuất JSON'),
          el('button', {
            type: 'button', className: 'btn',
            onClick: async () => { await reload(); toast('Đã làm mới.'); },
          }, 'Làm mới')
        )
      ));

      if (subTab === 'scratchpad') {
        const ta = el('textarea', {
          rows: 14,
          placeholder: 'Gõ ghi chú tạm ở đây…',
          style: { width: '100%', resize: 'vertical', fontSize: '13px', lineHeight: '1.6' },
          onInput: (e) => {
            scratch = e.target.value;
            try { localStorage.setItem('mitiScratchpad', scratch); } catch {}
          },
        });
        ta.value = scratch;
        histCard.appendChild(ta);
        histCard.appendChild(el('p', { className: 'muted' }, 'Tự động lưu vào bộ nhớ cục bộ của Hub.'));
        return;
      }

      if (!rows.length) {
        histCard.appendChild(el('div', { className: 'muted' }, 'Chưa có bản ghi nào. Giữ phím đọc giọng nói để bắt đầu.'));
        return;
      }

      // Tìm kiếm trên chữ đã lưu + tên ứng dụng. Lọc tại chỗ nên không tốn lượt IPC nào.
      const search = el('input', {
        type: 'search',
        'data-testid': 'miti-history-search',
        placeholder: 'Tìm trong lịch sử…',
        value: query,
        style: { width: '100%', marginBottom: '10px' },
        onInput: (e) => { query = e.target.value; refocusSearch = true; paintHist(); },
      });
      histCard.appendChild(search);
      if (refocusSearch) {
        refocusSearch = false;
        search.focus();
        try { search.setSelectionRange(search.value.length, search.value.length); } catch {}
      }

      const q = query.trim().toLowerCase();
      const shown = q
        ? rows.filter((item) => {
          const text = [item.editedText, item.formattedText, item.pastedText, item.asrText, item.app]
            .filter(Boolean).join(' ').toLowerCase();
          return text.includes(q);
        })
        : rows;

      if (!shown.length) {
        histCard.appendChild(el('div', { className: 'muted' }, 'Không có bản ghi nào khớp «' + query.trim() + '».'));
        return;
      }

      // group by day
      const groups = new Map();
      for (const item of shown) {
        const d = new Date(item.timestamp || Date.now());
        const key = isNaN(d.getTime()) ? 'Không rõ ngày' : d.toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit' });
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
      }

      for (const [day, items] of groups) {
        histCard.appendChild(el('div', { className: 'sep-title', style: { margin: '12px 0 8px' } }, day));
        const list = el('div', { className: 'list-scroll', style: { maxHeight: 'none' } });
        for (const item of items) {
          const text = item.editedText || item.formattedText || item.pastedText || item.asrText || '(không có nội dung)';
          list.appendChild(el('div', { className: 'list-item' },
            el('div', { className: 'row-between' },
              el('div', { className: 'row' },
                el('span', { className: 'status-chip' }, item.app || 'Ứng dụng'),
                el('span', { className: 'status-chip ' + (item.status === 'formatted' ? 'ok' : '') },
                  item.status === 'formatted' ? 'Đã sửa' : item.status === 'raw_transcript' ? 'Bản nghe' : (item.status || 'Xong')),
                el('span', { className: 'muted mono' }, fmtTime(item.timestamp))
              ),
              el('div', { className: 'row' },
                el('button', {
                  type: 'button', className: 'btn',
                  onClick: () => navigator.clipboard.writeText(text).then(() => toast('Đã sao chép.')).catch(() => toast('Không sao chép được.', true)),
                }, 'Sao chép'),
                item.hasAudio && el('button', { type: 'button', className: 'btn', onClick: () => openVerbatim(item) }, 'Nghe lại'),
                el('button', {
                  type: 'button', className: 'btn danger',
                  onClick: async () => { await invoke('history:delete', { transcriptEntityId: item.transcriptEntityId }); toast('Đã xoá.'); await reload(); },
                }, 'Xoá')
              )
            ),
            el('div', { style: { marginTop: '6px', whiteSpace: 'pre-wrap' } }, text)
          ));
        }
        histCard.appendChild(list);
      }
    }

    // [DOIT3-7.4] Hộp thoại "Nghe lại" + nhãn NGUYÊN VĂN cho corpus huấn luyện Whisper.
    // Port đầy đủ component gốc `hubVerbatimDialog` (bundle gốc ~offset 555.0xx):
    //  - nghe lại bằng <audio> lấy từ `history:getAudio`;
    //  - ô "Nguyên văn giọng đọc" (textarea) để người dùng gõ ĐÚNG từng chữ đã nói;
    //  - lưu nhãn qua `corpus:save` (backend: `corpusSave`), đọc `corpus:get` (label + corpusStats);
    //  - dòng ghi chú bắt buộc: "chỉ lưu trên máy làm nhãn huấn luyện Whisper, không thay chữ
    //    trong Lịch sử" — nhãn KHÔNG ghi ngược vào History.
    // Toàn bộ đọc/ghi nằm trong <userData>\asr-train\corpus của MiTi Flow.
    const CORPUS_ERR = {
      private: 'Đang ở chế độ Riêng tư nên MiTi không lưu mẫu huấn luyện.',
      'text-required': 'Hãy gõ nguyên văn câu đã đọc trước khi lưu.',
      'text-too-long': 'Nội dung quá dài (tối đa 4000 ký tự).',
      'audio-invalid': 'Âm thanh của dòng này không đọc được nên chưa lưu.',
      'audio-missing': 'MiTi không còn âm thanh của dòng này nên không lưu được nhãn.',
      'invalid-id': 'Dòng lịch sử này không có mã hợp lệ.',
      write: 'Không ghi được tệp vào kho huấn luyện.',
      unavailable: 'Không gọi được backend MiTi.',
    };
    // "Kho có N câu · X phút có nhãn (train a · holdout b)" — cùng công thức với bản gốc.
    const corpusMinutes = (sec) => (Math.round((Number(sec) || 0) / 6) / 10).toLocaleString('vi-VN');
    const corpusStatsText = (s) => s
      ? 'Kho có ' + s.count + ' câu · ' + corpusMinutes(s.totalSec) + ' phút có nhãn (train '
        + s.train.count + ' · holdout ' + s.holdout.count + ')'
      : '';

    function openVerbatim(item) {
      const id = item.transcriptEntityId;
      // Bytes WAV của dòng này: cần cho cả <audio> và cho `corpus:save`.
      let bytes = null;
      let audioUrl = '';
      let label = null;

      openModal((box, closeModal) => {
        // Bọc close để thu hồi blob URL của <audio> khi đóng (tránh rò bộ nhớ).
        const close = () => {
          if (audioUrl) { try { URL.revokeObjectURL(audioUrl); } catch {} audioUrl = ''; }
          closeModal();
        };
        const wrap = el('div', { className: 'field-grid', 'data-testid': 'miti-verbatim-dialog' });
        box.appendChild(wrap);

        const msgSlot = el('div', {});
        const statsSlot = el('div', { className: 'muted' }, 'Đang đọc kho nhãn…');

        wrap.appendChild(el('div', { className: 'row-between' },
          el('h3', { className: 'card-title' }, 'Nghe lại & ghi nguyên văn'),
          el('button', { type: 'button', className: 'btn', onClick: close }, 'Đóng')
        ));

        // Ghi chú bắt buộc của bản gốc: nói rõ mục đích và giới hạn.
        wrap.appendChild(el('p', { className: 'muted', style: { margin: '0 0 4px' } },
          'Nghe lại rồi gõ đúng từng chữ bạn đã nói, kể cả từ đệm. Không sửa văn phong. '
          + 'Bản này chỉ lưu trên máy làm nhãn huấn luyện Whisper, không thay chữ trong Lịch sử.'));

        const audioSlot = el('div', { className: 'muted', role: 'status' }, 'Đang tải âm thanh…');
        wrap.appendChild(audioSlot);

        const shown = item.editedText || item.formattedText || item.pastedText || item.asrText || '';
        if (shown && shown !== item.asrText) {
          wrap.appendChild(el('div', { className: 'muted', style: { fontSize: '12px' } },
            'Bản đang hiển thị trong Lịch sử: ' + shown));
        }

        const textarea = el('textarea', {
          rows: 5,
          maxLength: 4000,
          'data-testid': 'miti-verbatim-text',
          'aria-label': 'Nguyên văn giọng đọc',
          placeholder: 'Gõ đúng từng chữ bạn đã nói…',
          style: { width: '100%', resize: 'vertical', fontSize: '13px', lineHeight: '1.55' },
        });
        // Nội dung khởi tạo: nhãn đã lưu > bản ASR thô của dòng (KHÔNG lấy bản đã sửa).
        textarea.value = item.asrText || '';
        wrap.appendChild(el('label', null, 'Nguyên văn giọng đọc', textarea));

        wrap.appendChild(statsSlot);
        wrap.appendChild(msgSlot);

        const saveBtn = el('button', {
          type: 'button', className: 'btn primary', 'data-testid': 'miti-verbatim-save',
          disabled: true,
          onClick: async () => {
            if (!bytes) { msgSlot.textContent = CORPUS_ERR['audio-missing']; return; }
            const text = String(textarea.value || '').trim();
            if (!text) { msgSlot.textContent = CORPUS_ERR['text-required']; return; }
            saveBtn.disabled = true;
            saveBtn.textContent = 'Đang lưu…';
            msgSlot.textContent = '';
            const r = await invoke('corpus:save', {
              id,
              text,
              audio: bytes,
              asrText: item.asrText || '',
              shownText: item.pastedText || item.formattedText || '',
              timestamp: item.timestamp,
            }).catch(() => ({ error: 'unavailable' }));
            saveBtn.textContent = 'Lưu nhãn';
            if (r && r.ok) {
              label = r.label;
              statsSlot.textContent = (label ? 'Đã có nhãn (' + label.split + ', sửa ' + label.edits + ' lần). ' : '')
                + corpusStatsText(r.stats) + '.';
              msgSlot.textContent = 'Đã lưu nhãn nguyên văn (' + r.label.split + '). ' + corpusStatsText(r.stats) + '.';
              msgSlot.setAttribute('data-testid', 'miti-verbatim-result');
              toast('Đã lưu nhãn nguyên văn · ' + corpusStatsText(r.stats));
              saveBtn.disabled = false;
            } else {
              const t = CORPUS_ERR[(r && r.error) || ''] || 'Chưa lưu được nhãn.';
              msgSlot.textContent = t;
              msgSlot.setAttribute('data-testid', 'miti-verbatim-result');
              toast(t, true);
              saveBtn.disabled = !bytes || !String(textarea.value || '').trim();
            }
          },
        }, 'Lưu nhãn');

        wrap.appendChild(el('div', { className: 'row', style: { justifyContent: 'flex-end' } },
          el('button', { type: 'button', className: 'btn', onClick: close }, 'Đóng'),
          saveBtn
        ));

        // Đọc nhãn đã có + thống kê kho corpus.
        invoke('corpus:get', { id }).then((r) => {
          if (r && r.ok) {
            label = r.label || null;
            if (r.private) {
              statsSlot.textContent = CORPUS_ERR.private;
              saveBtn.disabled = true;
            } else {
              statsSlot.textContent = (label ? 'Đã có nhãn (' + label.split + ', sửa ' + label.edits + ' lần). ' : 'Dòng này chưa có nhãn. ')
                + corpusStatsText(r.stats) + '.';
              if (label && label.text) textarea.value = label.text;
            }
          } else {
            statsSlot.textContent = CORPUS_ERR[(r && r.error) || ''] || CORPUS_ERR.unavailable;
          }
        }).catch(() => { statsSlot.textContent = CORPUS_ERR.unavailable; });

        // Âm thanh: giữ bytes để lưu nhãn, và phát lại bằng blob URL.
        invoke('history:getAudio', { transcriptEntityId: id }).then((res) => {
          clear(audioSlot);
          const raw = res && (res.audio || res);
          try {
            if (raw instanceof Uint8Array) bytes = raw;
            else if (raw instanceof ArrayBuffer) bytes = new Uint8Array(raw);
            else if (Array.isArray(raw)) bytes = new Uint8Array(raw);
            else if (typeof raw === 'string') {
              const bin = atob(raw); bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            } else if (raw && raw.data) bytes = new Uint8Array(raw.data);
          } catch { bytes = null; }
          if (!bytes || bytes.length < 44) {
            audioSlot.textContent = 'MiTi không còn âm thanh của dòng này nên không lưu được nhãn.';
            saveBtn.disabled = true;
            return;
          }
          audioUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
          audioSlot.appendChild(el('audio', {
            controls: true, src: audioUrl, preload: 'auto',
            'data-testid': 'miti-verbatim-audio', style: { width: '100%' },
          }));
          saveBtn.disabled = false;
        }).catch(() => {
          clear(audioSlot);
          audioSlot.textContent = CORPUS_ERR['audio-missing'];
          saveBtn.disabled = true;
        });
      });
    }

    async function reload() {
      const r = await invoke('sys:state').catch(() => null);
      if (!alive) return;
      if (r && !r.error) st = r;
      else toast('Không đọc được trạng thái hệ thống.', true);
      paintSys();
      paintHist();
    }

    await reload();
    return () => { alive = false; };
  }

  window.MitiPages = window.MitiPages || {};
  window.MitiPages.dictation = renderDictationPage;
})();
