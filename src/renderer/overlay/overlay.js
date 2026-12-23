(function () {
  'use strict';

  const card = document.getElementById('card');
  const k = document.getElementById('k');
  const t = document.getElementById('t');
  const m = document.getElementById('m');
  const lg = document.getElementById('lg');
  const lgm = document.getElementById('lgm');

  const cmp = document.createElement('div');
  cmp.id = 'compare';
  const cap = document.createElement('div');
  cap.textContent = 'Bản nháp đã giao';
  cmp.appendChild(cap);
  const draft = document.createElement('div');
  draft.id = 'draft';
  cmp.appendChild(draft);
  card.insertBefore(cmp, t);

  const actions = document.createElement('div');
  actions.id = 'actions';
  card.appendChild(actions);

  const changes = document.createElement('div');
  changes.id = 'changes';
  card.insertBefore(changes, t);

  let reviewId = '';
  let actionSeq = 0;

  const appearance = document.getElementById('appearance');
  const settings = document.getElementById('appearance-settings');
  const slider = document.getElementById('transparency');
  const percent = document.getElementById('transparency-value');

  function fit() {
    return Math.ceil(card.getBoundingClientRect().height) + 24;
  }

  function setTransparency(value) {
    slider.value = value;
    percent.textContent = slider.value + '%';
    card.style.setProperty('--surface-alpha', String(1 - Number(slider.value) / 100));
  }

  function showSettings(open) {
    settings.hidden = !open;
    appearance.setAttribute('aria-expanded', String(open));
  }

  function emitUiEvent(type, value) {
    if (window.mitiApi && typeof window.mitiApi.invoke === 'function') {
      void window.mitiApi.invoke('overlay:uiEvent', { type, value }).catch(() => {});
    }
    document.title = 'miti-overlay:' + type + ':' + value + ':' + (++actionSeq);
  }

  function emitReviewAction(action) {
    if (!reviewId) return;
    if (window.mitiApi && typeof window.mitiApi.invoke === 'function') {
      void window.mitiApi.invoke('overlay:action', { id: reviewId, action }).catch(() => {});
    }
    document.title = 'miti-review:' + action + ':' + reviewId + ':' + (++actionSeq);
  }

  appearance.onclick = function () {
    if (!reviewId) return;
    showSettings(settings.hidden);
    emitUiEvent('height', fit());
  };

  slider.oninput = function () {
    setTransparency(slider.value);
  };

  slider.onchange = function () {
    if (reviewId) emitUiEvent('transparency', Number(slider.value));
  };

  card.onmouseenter = function () {
    if (reviewId) emitUiEvent('hover', 1);
  };

  card.onmouseleave = function () {
    emitUiEvent('hover', 0);
  };

  document.getElementById('close-card').onclick = function () {
    emitReviewAction('dismiss');
  };

  const BUTTON_LABELS = {
    apply: 'Thay',
    dismiss: 'Giữ bản nháp',
    next: 'Lượt khác',
  };

  ['apply', 'dismiss', 'next'].forEach(function (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.id = action;
    b.textContent = BUTTON_LABELS[action];
    b.onclick = function () { emitReviewAction(action); };
    actions.appendChild(b);
  });

  let logoDataUrl = '';
  window.__setOverlayLogo = function (url) {
    if (typeof url === 'string' && url.startsWith('data:image/')) {
      logoDataUrl = url;
      lg.src = url;
    }
  };

  const PHASE_LABELS = {
    review: 'Gợi ý sửa câu',
    recording: 'Đang nghe…',
    draft: 'Bản nháp',
    typing: 'Đang gõ…',
    done: 'Đã giao',
    password: 'Ô mật khẩu',
    clipboard: 'Chờ dán',
    cancelled: 'Đã huỷ',
    mode: 'Chế độ',
    error: 'Chưa có bản sửa',
    muse: 'Đang sửa…',
    waiting: 'Bản nháp',
  };
  const WARN_PHASES = { password: 1, clipboard: 1, error: 1 };

  function renderDiff(rawDraft, rawText) {
    changes.textContent = '';
    const aw = String(rawDraft || '').trim().split(/\s+/).filter(Boolean);
    const bw = String(rawText || '').trim().split(/\s+/).filter(Boolean);
    const wn = function (x) { return x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); };
    const n = aw.length;
    const m2 = bw.length;

    if (n && m2 && n <= 120 && m2 <= 120) {
      const dp = [];
      for (let r0 = 0; r0 <= n; r0++) dp.push(new Uint16Array(m2 + 1));
      for (let i0 = n - 1; i0 >= 0; i0--) {
        for (let j0 = m2 - 1; j0 >= 0; j0--) {
          dp[i0][j0] = (wn(aw[i0]) && wn(aw[i0]) === wn(bw[j0]))
            ? dp[i0 + 1][j0 + 1] + 1
            : Math.max(dp[i0 + 1][j0], dp[i0][j0 + 1]);
        }
      }
      let p1 = 0, p2 = 0, i1 = 0, j1 = 0;
      const hunks = [];
      while (i1 < n && j1 < m2) {
        if (wn(aw[i1]) && wn(aw[i1]) === wn(bw[j1])) {
          if (i1 > p1 || j1 > p2) hunks.push([aw.slice(p1, i1).join(' '), bw.slice(p2, j1).join(' ')]);
          p1 = i1 + 1;
          p2 = j1 + 1;
          i1++;
          j1++;
        } else if (dp[i1 + 1][j1] >= dp[i1][j1 + 1]) {
          i1++;
        } else {
          j1++;
        }
      }
      if (n > p1 || m2 > p2) hunks.push([aw.slice(p1, n).join(' '), bw.slice(p2, m2).join(' ')]);
      const hasDiff = hunks.length > 0;
      changes.textContent = hasDiff ? 'Đổi: ' : '';
      hunks.slice(0, 6).forEach(function (h, idx) {
        if (idx > 0) {
          const sep = document.createElement('span');
          sep.textContent = ' · ';
          changes.appendChild(sep);
        }
        if (h[0]) {
          const dl = document.createElement('del');
          dl.textContent = h[0].slice(0, 40);
          changes.appendChild(dl);
        }
        if (h[0] && h[1]) {
          const ar = document.createElement('span');
          ar.textContent = ' → ';
          changes.appendChild(ar);
        }
        if (h[1]) {
          const mk = document.createElement('mark');
          mk.textContent = h[1].slice(0, 50);
          changes.appendChild(mk);
        }
      });
      return hasDiff;
    }

    const a = Array.from(String(rawDraft || ''));
    const b = Array.from(String(rawText || ''));
    let i = 0, j = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
    const oldPart = a.slice(i, a.length - j).join('').trim();
    const freshPart = b.slice(i, b.length - j).join('').trim();
    changes.textContent = 'Đổi: ';
    if (oldPart) {
      const del = document.createElement('del');
      del.textContent = oldPart.slice(0, 90);
      changes.appendChild(del);
    }
    const arr = document.createElement('span');
    arr.textContent = oldPart ? ' → ' : '+ ';
    changes.appendChild(arr);
    const mark = document.createElement('mark');
    mark.textContent = freshPart.slice(0, 120) || '(bỏ)';
    changes.appendChild(mark);
    return true;
  }

  window.__acc = function (s) {
    s = s || {};
    if (typeof s.logo === 'string' && s.logo.startsWith('data:image/')) {
      window.__setOverlayLogo(s.logo);
    }
    const id = s.phase === 'review' ? String(s.reviewId || '') : '';
    if (id !== reviewId) showSettings(false);
    reviewId = id;
    if (settings.hidden && Number.isInteger(s.transparency)) setTransparency(s.transparency);

    draft.textContent = s.phase === 'review' ? String(s.draft || '') : '';
    const applyBtn = document.getElementById('apply');
    const nextBtn = document.getElementById('next');
    if (applyBtn) applyBtn.disabled = !s.canApply;
    if (nextBtn) nextBtn.disabled = !s.canNext;
    cap.textContent = s.draftLabel || 'Bản nháp đã giao';
    changes.textContent = '';

    const hasDiff = reviewId ? renderDiff(s.draft, s.text) : false;

    if (s.hide) {
      card.className = '';
      k.textContent = '';
      t.textContent = '';
      m.textContent = '';
      return 1;
    }

    const ph = String(s.phase || 'done');
    card.className = ph === 'review'
      ? 'on review' + (hasDiff ? ' has-diff' : '')
      : (WARN_PHASES[ph] ? 'on warn p-' + ph : 'on p-' + ph);

    const engine = s.engine || (ph === 'muse' ? 'Muse' : '');
    const showMuseLogo = engine === 'Muse' && !!logoDataUrl;
    lg.className = showMuseLogo ? 'on' : '';
    lgm.className = showMuseLogo ? '' : 'on';
    lgm.textContent = engine === 'Gemini' ? 'G' : engine === 'Muse' ? 'M' : 'Mi';

    const title = ph === 'muse'
      ? 'Đang sửa… ' + engine
      : engine && ph === 'review'
        ? 'Bản sửa của ' + engine + (s.engineNote ? ' (' + s.engineNote + ')' : '')
        : (PHASE_LABELS[ph] || 'MiTi');

    k.textContent = title + (s.context ? ' · ' + s.context : '');
    t.textContent = String(s.text || '');
    t.className = '';
    m.textContent = s.note ? String(s.note) : '';
    return fit();
  };
})();
