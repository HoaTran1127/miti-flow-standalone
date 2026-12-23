(function () {
  'use strict';

  async function ipcInvoke(channel, payload) {
    if (window.mitiApi && typeof window.mitiApi.invoke === 'function') {
      return await window.mitiApi.invoke(channel, payload);
    }
    return { error: 'unavailable' };
  }

  function ipcOn(channel, cb) {
    if (window.mitiApi && typeof window.mitiApi.on === 'function') {
      return window.mitiApi.on(channel, cb);
    }
    return function () {};
  }

  async function museOp(op, fields) {
    return await ipcInvoke('miti:muse', { op, ...(fields || {}) });
  }

  // [FIX-WIRE-DISABLED] Thuoc tinh BOOLEAN phan anh TRANG THAI SONG (live) chu khong phai gia tri mac dinh.
  // Truoc day `el('button', { disabled: false })` roi vao nhanh `k in node` -> `node.disabled = false`,
  // ma theo chuan DOM, gan `false` cho thuoc tinh boolean la DAT thuoc tinh (disabled="") chu khong go.
  // Hau qua that: moi nut/o nhap duoc dung voi `disabled: <bien>` deu bi KHOA VINH VIEN ngay tu lan ve
  // dau tien -> o "Khoa API Groq" khoa cung, nut "Luu khoa" khong bao gio bam duoc, khong co cach nao
  // luu khoa => Groq ket o "chua co khoa". Day chinh la loai loi "UI gia / dut day".
  // Xu ly: luon dung setAttribute/removeAttribute cho cac thuoc tinh nay.
  const BOOL_ATTRS = new Set([
    'disabled', 'readonly', 'required', 'checked', 'selected', 'multiple',
    'autofocus', 'hidden', 'open', 'novalidate', 'formnovalidate', 'inert',
  ]);

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null) continue;
        const key = k.toLowerCase();
        if (k === 'className') node.className = String(v);
        else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (BOOL_ATTRS.has(key)) {
          // `checked`/`selected` la gia tri MAC DINH: dat bang property de radio group xu ly dung,
          // va van dat thuoc tinh de DOM phan anh dung. Cac thuoc tinh con lai la trang thai song.
          if (key === 'checked' || key === 'selected') {
            node[key] = !!v;
            if (v) node.setAttribute(key, ''); else node.removeAttribute(key);
          } else if (v) node.setAttribute(key, ''); else node.removeAttribute(key);
        } else if (v === false) continue;
        else if (k in node && k !== 'list' && k !== 'type' && !k.startsWith('aria-') && !k.startsWith('data-')) {
          node[k] = v;
        } else {
          node.setAttribute(k, v === true ? '' : String(v));
        }
      }
    }
    const append = (c) => {
      if (c === undefined || c === null || c === false) return;
      if (Array.isArray(c)) c.forEach(append);
      else if (c instanceof Node) node.appendChild(c);
      else node.appendChild(document.createTextNode(String(c)));
    };
    children.forEach(append);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function toast(message, isErr) {
    const region = document.getElementById('toast-region');
    if (!region) return;
    const t = el('div', { className: 'toast' + (isErr ? ' err' : '') }, message);
    region.appendChild(t);
    setTimeout(() => {
      if (t.parentNode) t.parentNode.removeChild(t);
    }, 3200);
  }

  function openModal(renderFn) {
    const backdrop = document.getElementById('modal-backdrop');
    const box = document.getElementById('modal-box');
    clear(box);
    const close = () => {
      backdrop.hidden = true;
      clear(box);
    };
    renderFn(box, close);
    backdrop.hidden = false;
    backdrop.onclick = (ev) => {
      if (ev.target === backdrop) close();
    };
    return close;
  }

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
    });
  }

  function fmtNum(n) {
    return Number(n || 0).toLocaleString('vi-VN');
  }

  function pageBanner(key, title, subtitle, steps) {
    const pref = 'mitiBanner' + key[0].toUpperCase() + key.slice(1) + 'Closed';
    let closed = false;
    try { closed = localStorage.getItem(pref) === '1'; } catch {}
    const banner = el('section', {
      className: 'hero-banner hero-' + key,
      'data-testid': 'miti-' + key + '-banner',
      'aria-label': title,
    });
    const toggle = el('button', {
      type: 'button', className: 'hero-close',
      onClick: () => {
        closed = !closed;
        try { localStorage.setItem(pref, closed ? '1' : '0'); } catch {}
        update();
      },
    });
    function update() {
      banner.classList.toggle('is-collapsed', closed);
      toggle.textContent = closed ? 'Hiện ảnh bìa' : '×';
      toggle.title = closed ? 'Hiện ảnh bìa' : 'Thu gọn ảnh bìa';
      toggle.setAttribute('aria-label', toggle.title + ' ' + title);
      toggle.setAttribute('aria-expanded', String(!closed));
    }
    const guide = el('button', {
      type: 'button', className: 'hero-guide', 'aria-haspopup': 'dialog',
      onClick: () => openModal((box, close) => {
        box.append(el('h2', { className: 'card-title' }, title),
          el('ol', { className: 'hero-steps' }, ...steps.map(step => el('li', null, step))),
          el('button', { type: 'button', className: 'btn primary', onClick: close }, 'Đã hiểu'));
      }),
    }, 'Hướng dẫn tôi');
    banner.append(el('h2', { className: 'hero-title' }, title),
      el('p', { className: 'hero-sub' }, subtitle), guide, toggle);
    update();
    return banner;
  }

  window.MitiHub = {
    pageBanner,
    invoke: ipcInvoke,
    on: ipcOn,
    museOp,
    el,
    clear,
    toast,
    openModal,
    fmtTime,
    fmtNum,
  };
})();
