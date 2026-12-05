(function () {
  'use strict';

  let n = 0;
  let inside = false;
  let busy = false;
  let tok = 0;
  let cfg = null;

  const $ = function (id) { return document.getElementById(id); };
  const ring = $('ring');
  const fan = $('fan');
  const pv = $('pv');
  const note = $('note');
  const lbl = $('lbl');
  const arcLine = $('arcLine');
  const arcBand = $('arcBand');
  const arcHi = $('arcHi');
  const mcards = $('mcards');
  const mall = $('mall');
  const mname = $('mname');
  const mmatch = $('mmatch');
  const merr = $('merr');

  const CX = 150;
  const CY = 178;
  const R = 94;

  const NEXT = { light: 'dark', dark: 'glass', glass: 'light' };
  const ERR = {
    'too-many-cards': 'Tối đa 8 app.',
    'invalid-name': 'Tên hiển thị cần 1–24 ký tự.',
    'invalid-match': 'Tên .exe chỉ gồm chữ, số, dấu . _ - ; hoặc nhập từ khóa tiêu đề.',
    'no-card': 'Không còn app này.',
    'save-failed': 'Không ghi được cấu hình.',
    'invalid-setting': 'Giá trị không hợp lệ.',
  };

  function svgEl(tag, attrs, children) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    }
    if (children) {
      children.forEach(function (c) { el.appendChild(c); });
    }
    return el;
  }

  function makeBrandIcon(name, idx) {
    const raw = String(name || '');
    const gid = 'rg' + idx;
    if (/antigravity/i.test(raw)) {
      return {
        c1: '#38BDF8',
        c2: '#6366F1',
        node: svgEl('svg', { viewBox: '0 0 24 24' }, [
          svgEl('defs', null, [
            svgEl('linearGradient', { id: gid, x1: '0', y1: '0', x2: '1', y2: '1' }, [
              svgEl('stop', { offset: '0', 'stop-color': '#38BDF8' }),
              svgEl('stop', { offset: '1', 'stop-color': '#6366F1' }),
            ]),
          ]),
          svgEl('path', {
            fill: 'url(#' + gid + ')',
            d: 'M12 2.8c.7 0 1.3.4 1.6 1l7.3 15.1c.5 1-.2 2.2-1.4 2.2-.6 0-1.1-.3-1.4-.9L12 9.7l-6.1 10.5c-.3.6-.8.9-1.4.9-1.2 0-1.9-1.2-1.4-2.2l7.3-15.1c.3-.6.9-1 1.6-1z',
          }),
          svgEl('circle', { cx: '12', cy: '17.6', r: '1.7', fill: '#7DD3FC' }),
        ]),
      };
    }
    if (/chatgpt|openai/i.test(raw)) {
      return {
        c1: '#10A37F',
        c2: '#34D399',
        node: svgEl('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: '#10A37F', 'stroke-width': '1.7' }, [
          svgEl('ellipse', { cx: '12', cy: '12', rx: '8.8', ry: '4.3', transform: 'rotate(30 12 12)' }),
          svgEl('ellipse', { cx: '12', cy: '12', rx: '8.8', ry: '4.3', transform: 'rotate(90 12 12)' }),
          svgEl('ellipse', { cx: '12', cy: '12', rx: '8.8', ry: '4.3', transform: 'rotate(150 12 12)' }),
          svgEl('circle', { cx: '12', cy: '12', r: '1.6', fill: '#34D399', stroke: 'none' }),
        ]),
      };
    }
    if (/kiro/i.test(raw)) {
      return {
        c1: '#8B5CF6',
        c2: '#A78BFA',
        node: svgEl('svg', { viewBox: '0 0 24 24' }, [
          svgEl('defs', null, [
            svgEl('linearGradient', { id: gid, x1: '0', y1: '0', x2: '0', y2: '1' }, [
              svgEl('stop', { offset: '0', 'stop-color': '#C4B5FD' }),
              svgEl('stop', { offset: '1', 'stop-color': '#8B5CF6' }),
            ]),
          ]),
          svgEl('path', {
            fill: 'url(#' + gid + ')',
            d: 'M12 3.2c-4 0-6.9 3-6.9 7.1v8.7c0 .8.9 1.2 1.5.7l1.4-1.1 1.6 1.3c.4.3.9.3 1.3 0L12 18.6l1.1 1.3c.4.3.9.3 1.3 0l1.6-1.3 1.4 1.1c.6.5 1.5.1 1.5-.7v-8.7c0-4.1-2.9-7.1-6.9-7.1z',
          }),
          svgEl('ellipse', { cx: '9.7', cy: '10.9', rx: '1.15', ry: '1.65', fill: '#0E1016' }),
          svgEl('ellipse', { cx: '14.3', cy: '10.9', rx: '1.15', ry: '1.65', fill: '#0E1016' }),
        ]),
      };
    }
    if (/gemini|bard/i.test(raw)) {
      return {
        c1: '#60A5FA',
        c2: '#C084FC',
        node: svgEl('svg', { viewBox: '0 0 24 24' }, [
          svgEl('defs', null, [
            svgEl('linearGradient', { id: gid, x1: '0', y1: '0', x2: '1', y2: '1' }, [
              svgEl('stop', { offset: '0', 'stop-color': '#60A5FA' }),
              svgEl('stop', { offset: '1', 'stop-color': '#C084FC' }),
            ]),
          ]),
          svgEl('path', {
            fill: 'url(#' + gid + ')',
            d: 'M12 2.4c.6 5 4.6 9 9.6 9.6-5 .6-9 4.6-9.6 9.6-.6-5-4.6-9-9.6-9.6 5-.6 9-4.6 9.6-9.6z',
          }),
        ]),
      };
    }
    return { c1: '#087e80', c2: '#38BDF8', node: null };
  }

  function send(cmd, payload) {
    n++;
    if (window.mitiApi && typeof window.mitiApi.invoke === 'function') {
      void window.mitiApi.invoke('radial:uiEvent', { type: cmd, payload }).catch(() => {});
    }
    document.title = 'miti-radial:' + cmd + ':' + n;
  }

  function sendOp(o) {
    send('op:' + encodeURIComponent(JSON.stringify(o)), o);
  }

  function curTheme() {
    const t = document.documentElement.getAttribute('data-theme');
    return NEXT[t] ? t : 'light';
  }

  function setTheme(t) {
    document.documentElement.setAttribute('data-theme', NEXT[t] ? t : 'light');
  }

  function over(t) {
    return !!(t && t.closest && t.closest('.card,.cb,#arcBand,#mini'));
  }

  document.addEventListener('mousemove', function (ev) {
    const on = over(ev.target);
    if (on !== inside) {
      inside = on;
      send('hover:' + (on ? 1 : 0), on);
    }
  });

  document.addEventListener('mouseleave', function () {
    if (inside) {
      inside = false;
      send('hover:0', false);
    }
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      if (document.body.classList.contains('settings-open')) {
        closeMiniSettings();
      } else {
        send('close');
      }
    }
  });

  $('close').addEventListener('click', function () { send('close'); });
  $('thm').addEventListener('click', function () {
    const t = NEXT[curTheme()];
    setTheme(t);
    sendOp({ op: 'theme', theme: t });
    // [DOIT3-5.2] Đồng bộ NGAY với Mini Settings: đánh dấu lại nút đang chọn (.pri) để hai chỗ
    // không lệch nhau trong lúc chờ backend trả `__radialCfg({theme})`.
    if (cfg) cfg.theme = t;
    renderMiniSettings();
  });

  function openMiniSettings() {
    if (cfg && Array.isArray(cfg.cards)) {
      document.body.classList.add('settings-open');
      renderMiniSettings();
      send('settings:1', { inWindow: true });
    } else {
      send('settings:1', { inWindow: false });
    }
  }

  function closeMiniSettings() {
    document.body.classList.remove('settings-open');
    merr.textContent = '';
    send('settings:0', { inWindow: true });
  }

  $('gear').addEventListener('click', function () {
    if (!busy) openMiniSettings();
  });

  $('mback').addEventListener('click', closeMiniSettings);
  $('mfull').addEventListener('click', function () {
    document.body.classList.remove('settings-open');
    send('settings:1', { openHub: true });
  });

  document.querySelectorAll('[data-mthm]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const th = btn.getAttribute('data-mthm');
      setTheme(th);
      sendOp({ op: 'theme', theme: th });
      if (cfg) cfg.theme = th;
      renderMiniSettings();
    });
  });

  mall.addEventListener('change', function () {
    sendOp({ op: 'all', on: mall.checked });
  });

  $('maddbtn').addEventListener('click', function () {
    const name = mname.value.trim();
    const match = mmatch.value.trim();
    if (!name || name.length > 24) {
      merr.textContent = ERR['invalid-name'];
      return;
    }
    if (!match) {
      merr.textContent = ERR['invalid-match'];
      return;
    }
    merr.textContent = '';
    sendOp({ op: 'add', name, match, enter: false });
    mname.value = '';
    mmatch.value = '';
  });

  function renderMiniSettings() {
    if (!cfg) return;
    mall.checked = !!cfg.autoEnterAll;
    document.querySelectorAll('[data-mthm]').forEach(function (b) {
      b.classList.toggle('pri', b.getAttribute('data-mthm') === curTheme());
    });
    mcards.textContent = '';
    (cfg.cards || []).forEach(function (c) {
      const row = document.createElement('div');
      row.className = 'mcard';

      const lb = document.createElement('label');
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = c.enabled !== false;
      chk.onchange = function () { sendOp({ op: 'toggle', id: c.id, on: chk.checked }); };
      const sp = document.createElement('span');
      sp.textContent = c.name;
      lb.appendChild(chk);
      lb.appendChild(sp);

      const ent = document.createElement('button');
      ent.type = 'button';
      ent.className = 'mbtn' + (c.autoSubmit ? ' pri' : '');
      ent.title = 'Tự nhấn Enter sau khi dán';
      ent.textContent = '↵';
      ent.onclick = function () { sendOp({ op: 'enter', id: c.id, on: !c.autoSubmit }); };

      row.appendChild(lb);
      row.appendChild(ent);
      mcards.appendChild(row);
    });
  }

  window.__radialCfg = function (c) {
    if (!c) return;
    cfg = Object.assign({}, cfg || {}, c);
    if (c.theme) setTheme(c.theme);
    if (c.error) merr.textContent = ERR[c.error] || c.error;
    if (document.body.classList.contains('settings-open')) renderMiniSettings();
  };

  function setAct(el) {
    const cur = fan.querySelectorAll('.card.act');
    for (let j = 0; j < cur.length; j++) if (cur[j] !== el) cur[j].classList.remove('act');
    if (!el) {
      if (!busy) ring.classList.remove('act');
      return;
    }
    el.classList.add('act');
    ring.classList.add('act');
    lbl.textContent = el.getAttribute('data-name') || '';
    ring.style.setProperty('--bc', el.style.getPropertyValue('--c1'));
  }

  function pt(deg, r) {
    const a = deg * Math.PI / 180;
    return (CX + r * Math.cos(a)).toFixed(2) + ' ' + (CY + r * Math.sin(a)).toFixed(2);
  }

  window.__radialNote = function (text, b) {
    note.textContent = text || '';
    busy = !!b;
    document.body.classList.toggle('busy', busy);
    if (!busy && !fan.querySelector('.card.act:hover')) {
      setAct(fan.querySelector('.card:hover'));
    }
  };

  window.__radial = function (st) {
    tok++;
    if (!st || st.hide) {
      ring.className = '';
      document.body.classList.remove('settings-open');
      inside = false;
      return 0;
    }
    if (st.theme) setTheme(st.theme);
    if (st.allCards) {
      cfg = Object.assign({}, cfg || {}, {
        theme: st.theme,
        autoEnterAll: !!st.autoEnterAll,
        cards: st.allCards,
      });
    }

    const old = fan.querySelectorAll('.card');
    for (let j = 0; j < old.length; j++) old[j].remove();

    const cards = st.cards || [];
    const k = cards.length;
    const span = k >= 4 ? Math.min(170, 130 + (k - 4) * 12) : 130 * Math.max(0, k - 1) / 3;
    const S = k <= 4 ? 42 : 36;
    const a0 = -90 - span / 2;
    const step = k > 1 ? span / (k - 1) : 0;
    let e0 = a0;
    let e1 = a0 + span;
    if (e1 - e0 < 1) { e0 -= 0.5; e1 += 0.5; }

    const d = 'M ' + pt(e0, R) + ' A ' + R + ' ' + R + ' 0 0 1 ' + pt(e1, R);
    arcLine.setAttribute('d', d);
    arcBand.setAttribute('d', d);
    const RH = R + 26.5;
    arcHi.setAttribute('d', 'M ' + pt(e0, RH) + ' A ' + RH + ' ' + RH + ' 0 0 1 ' + pt(e1, RH));

    for (let i = 0; i < k; i++) {
      const deg = a0 + step * i;
      const a = deg * Math.PI / 180;
      const ux = Math.cos(a);
      const uy = Math.sin(a);
      const br = makeBrandIcon(cards[i].name, i);

      const el = document.createElement('div');
      el.className = 'card';
      el.style.width = S + 'px';
      el.style.height = S + 'px';
      el.style.left = (CX - S / 2) + 'px';
      el.style.top = (CY - S / 2) + 'px';
      el.style.setProperty('--x', (R * ux).toFixed(2) + 'px');
      el.style.setProperty('--y', (R * uy).toFixed(2) + 'px');
      el.style.setProperty('--ux', ux.toFixed(3));
      el.style.setProperty('--uy', uy.toFixed(3));
      el.style.setProperty('--i', String(i));
      el.style.setProperty('--c1', br.c1);
      el.style.setProperty('--c2', br.c2);
      el.setAttribute('data-name', cards[i].name);
      el.title = cards[i].name;

      const bg = document.createElement('span');
      bg.className = 'bg';
      el.appendChild(bg);

      const ico = document.createElement('div');
      ico.className = 'ico';
      if (br.node) {
        ico.appendChild(br.node);
      } else {
        const lt = document.createElement('span');
        lt.className = 'lt';
        lt.textContent = cards[i].badge || '?';
        ico.appendChild(lt);
      }
      el.appendChild(ico);

      const fl = document.createElement('span');
      fl.className = 'fl';
      el.appendChild(fl);

      (function (idx, card) {
        card.addEventListener('mouseenter', function () { if (!busy) setAct(card); });
        card.addEventListener('mouseleave', function () { if (!busy) setAct(null); });
        card.addEventListener('click', function (ev) {
          if (busy) return;
          setAct(card);
          card.classList.remove('pick');
          requestAnimationFrame(function () {
            requestAnimationFrame(function () { card.classList.add('pick'); });
          });
          send('pick:' + idx + ':' + (ev.shiftKey ? 1 : 0), { index: idx, shift: !!ev.shiftKey });
        });
      })(i, el);

      fan.appendChild(el);
    }

    const p = String(st.preview || '');
    const chars = Array.from(p);
    pv.textContent = chars.length > 40 ? chars.slice(0, 39).join('') + '\u2026' : p;
    pv.title = p;
    window.__radialNote(st.note, st.busy);
    ring.className = st.autoEnterAll ? 'ae' : '';
    const my = tok;
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { if (my === tok) ring.classList.add('on'); });
    });
    return k;
  };
})();
