(function () {
  'use strict';

  const B = 'http://127.0.0.1:18620';
  let since = 0;
  let tseq = 0;
  let tep = 0;
  let chatOn = false;
  let priv = false;
  let qmsg = '';
  let qbusy = false;
  let logoOk = false;

  const EMPTY = 'Chưa có câu nào. Đọc một câu ở chế độ Chính xác để thấy bản nghe (ASR) và bản đã sửa ở đây.';
  const bar = document.getElementById('bar');
  const logEl = document.getElementById('log');
  const conv = document.getElementById('conv');
  const empty = document.getElementById('empty');
  const btns = document.getElementById('btns');
  const logo = document.getElementById('logo');
  const mark = document.getElementById('mark');

  let turns = {};

  logo.onload = function () {
    logoOk = true;
    logo.className = 'on';
    mark.className = 'off';
    avs();
  };
  logo.onerror = function () {
    logo.className = '';
    mark.className = '';
    setTimeout(function () { logo.src = B + '/muse/monitor/logo.svg?r=' + Date.now(); }, 15000);
  };

  const L = {
    fix_start: 'Bắt đầu sửa',
    fix_done: 'Sửa xong',
    fix_fail: 'Sửa lỗi',
    ask_done: 'Muse trả lời',
    fix_off: 'Không sửa',
    fix_on: 'Bật sửa',
    downgrade: 'Hạ compact',
    retry: 'Thử lại',
    boot_reset: 'Reset thread',
    auth: 'Phiên',
    acct: 'Tài khoản',
    stall: 'Muse chậm',
    ask_error: 'Lỗi Muse',
    cold_seg: 'Mốc khởi động nguội',
    load_fail: 'Tải trang lỗi',
    quota: 'Quota',
    mode: 'Chế độ',
    warm: 'Nạp seed',
    mon: 'Theo dõi',
  };
  const S = {
    run: ['Đang sửa…', ''],
    done: ['Đã sửa', 'ok'],
    fail: ['Không có bản sửa, giữ bản nghe', 'err'],
    off: ['Không sửa: tự sửa đang tắt', 'warn'],
  };

  function cls(k, w) {
    if (/fail|error/.test(k) || /error|timeout|logged-out/.test(w || '')) return 'err';
    if (/stall|retry|downgrade|boot_reset|fix_off/.test(k)) return 'warn';
    if (/done|ok|fix_on/.test(k)) return 'ok';
    return '';
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function hms(t) {
    const d = new Date(t);
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function el(tag, c, txt) {
    const x = document.createElement(tag);
    if (c) x.className = c;
    if (txt != null) x.textContent = txt;
    return x;
  }

  function line(e) {
    const div = el('div', 'ln');
    div.appendChild(el('span', 't', hms(e.t) + ' '));
    div.appendChild(el('span', 'k ' + cls(e.kind, e.why), L[e.kind] || e.kind));
    const p = [];
    if (e.why) p.push(e.why);
    // [DOIT2 / 6.3] Cùng bộ số với thẻ Muse VM ở tab Cài đặt: connect / token đầu / tổng / đường đi.
    if (e.kind === 'cold_seg') {
      if (e.connect != null) p.push('nối ' + e.connect + 'ms');
      if (e.ack != null) p.push('ack ' + e.ack + 'ms');
      if (e.first != null) p.push('token đầu ' + e.first + 'ms');
      if (e.total != null) p.push('tổng ' + e.total + 'ms');
      if (e.via) p.push(e.via);
      if (e.reused) p.push('dùng lại');
    } else {
    if (e.ms_first != null) p.push('token đầu ' + e.ms_first + 'ms');
    if (e.ms_total != null) p.push('tổng ' + e.ms_total + 'ms');
    }
    if (e.len != null) p.push('dài ' + e.len);
    if (e.asr_len != null) p.push('nghe ' + e.asr_len);
    if (e.pct != null) p.push(e.pct + '%');
    if (e.q != null) p.push('chờ ' + e.q);
    if (e.retry) p.push('thử lại');
    if (e.acct6) p.push('tk ' + e.acct6);
    if (e.thread6) p.push('th ' + e.thread6);
    div.appendChild(el('span', '', p.length ? ' · ' + p.join(' · ') : ''));
    return div;
  }

  function chip(t, c) { bar.appendChild(el('span', 'chip' + (c ? ' ' + c : ''), t)); }
  function asrL(a) {
    a = String(a || '');
    return a.indexOf('groq-') === 0
      ? 'Groq ' + a.slice(5)
      : (a === 'tiny' || a === 'base' || a === 'small' || a === 'medium' || a.indexOf('large') === 0)
        ? 'Whisper ' + a + ' (máy)'
        : a;
  }

  function av() {
    const a = el('div', 'av');
    if (logoOk) {
      const i = document.createElement('img');
      i.alt = '';
      i.src = logo.src;
      a.appendChild(i);
    } else {
      a.textContent = 'M';
    }
    return a;
  }

  function avs() {
    Object.keys(turns).forEach(function (k) {
      const t = turns[k];
      const n = av();
      t.mu.replaceChild(n, t.av);
      t.av = n;
    });
  }

  function turn(it) {
    let t = turns[it.id];
    if (!t) {
      t = {};
      t.root = el('div', 'turn');
      t.meta = el('div', 'meta');
      t.me = el('div', 'me');
      t.mu = el('div', 'mu');
      t.av = av();
      t.bx = el('div', 'bx');
      t.st = el('div', 'st');
      t.tx = el('div', 'tx');
      t.bx.appendChild(t.st);
      t.bx.appendChild(t.tx);
      t.mu.appendChild(t.av);
      t.mu.appendChild(t.bx);
      t.root.appendChild(t.meta);
      t.root.appendChild(t.me);
      t.root.appendChild(t.mu);
      t.manual = el('div', 'me');
      t.root.appendChild(t.manual);
      conv.appendChild(t.root);
      turns[it.id] = t;
    }
    t.meta.textContent = 'Bạn nói (bản nghe ASR' + (it.asrEngine ? ' · ' + asrL(it.asrEngine) : '') + ')' + (it.app ? ' · ' + it.app : '') + ' · ' + hms(it.t);
    t.me.textContent = it.asr || '';
    t.manual.hidden = !it.manual;
    t.manual.textContent = it.manual ? 'Bạn sửa tay · ' + it.manual : '';
    const s = S[it.state] || S.run;
    t.st.className = 'st ' + s[1];
    t.st.textContent = s[0]
      + (it.state === 'done' && it.engine ? ' · ' + it.engine : '')
      + (it.ms != null ? ' · ' + (it.ms / 1000).toFixed(1) + ' s' : '')
      + (it.state === 'fail' && it.why ? ' · ' + it.why : '')
      + (it.state === 'done' && it.muse === it.asr ? ' · giữ nguyên' : '');
    const body = it.state === 'done' ? it.muse : (it.state === 'run' || it.state === 'fail') ? (it.stream || '') : '';
    t.tx.className = 'tx' + (it.state === 'run' ? ' run' : '');
    t.tx.textContent = body || '';
  }

  function clearConv() {
    turns = {};
    while (conv.lastChild && conv.lastChild !== empty) conv.removeChild(conv.lastChild);
    empty.textContent = EMPTY;
    empty.style.display = '';
  }

  function qshow() {
    const q = document.getElementById('qmsg');
    const b = document.getElementById('qbtn');
    if (q) q.textContent = qmsg;
    if (b) {
      b.disabled = priv || qbusy;
      b.textContent = qbusy ? 'Đang đọc quota…' : 'Cập nhật quota';
    }
  }

  function quota() {
    if (qbusy || priv) return;
    qbusy = true;
    qmsg = 'Đang đọc quota…';
    qshow();
    fetch(B + '/muse/usage', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && d.ok && typeof d.weeklyPct === 'number') qmsg = 'Quota tuần: ' + d.weeklyPct + '%';
        else if (d && d.reason === 'muse-busy') qmsg = 'Muse đang bận, thử lại sau';
        else if (d && d.reason === 'window-closed') qmsg = 'Chưa mở Muse: mở Muse rồi thử lại';
        else if (d && d.reason === 'private-mode') qmsg = 'Riêng tư: không đọc quota';
        else qmsg = 'Không đọc được quota';
      })
      .catch(function () { qmsg = 'Không đọc được quota'; })
      .then(function () { qbusy = false; qshow(); });
  }

  function post(b) {
    return fetch(B + '/muse/monitor/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(b),
    }).catch(function () {});
  }

  function paint(st) {
    bar.textContent = '';
    priv = st.mode === 'private';
    chatOn = !!st.chat;
    document.body.className = chatOn ? 'chat' : '';
    chip(priv ? 'Riêng tư' : 'Chính xác', priv ? 'warn' : 'ok');
    if (!priv) chip(st.autoFix === false ? 'Tự sửa: tắt' : 'Tự sửa: bật', st.autoFix === false ? 'warn' : 'ok');
    chip(
      st.authed === true ? 'Đã đăng nhập' : st.authed === false ? 'Chưa đăng nhập' : 'Đăng nhập: ?',
      st.authed === true ? 'ok' : st.authed === false ? 'bad' : ''
    );
    chip('Tài khoản ' + (st.acct6 || '-'));
    chip('Quota ' + (st.quota && st.quota.pct != null ? st.quota.pct + '%' : '-'));
    chip('Thread ' + (st.thread && st.thread.thread6 ? st.thread.thread6 + ' · ' : '') + (st.thread ? st.thread.n : 0) + ' lượt' + (st.thread && st.thread.bootstrapped ? ' · đã nạp' : ''));
    chip('Chờ ' + (st.pending || 0), st.pending ? 'warn' : '');

    btns.textContent = '';
    const bt = el('button', '', chatOn ? 'Ẩn khung chat' : 'Khung chat');
    bt.type = 'button';
    bt.disabled = priv;
    bt.title = priv ? 'Chế độ Riêng tư: không mở Muse' : '';
    bt.onclick = function () { void post({ chat: !chatOn }); };
    btns.appendChild(bt);

    const qb = el('button', '', qbusy ? 'Đang đọc quota…' : 'Cập nhật quota');
    qb.type = 'button';
    qb.disabled = priv || qbusy;
    qb.title = priv ? 'Chế độ Riêng tư: không đọc quota' : '';
    qb.id = 'qbtn';
    qb.onclick = quota;
    btns.appendChild(qb);

    const qs = el('span', '', priv ? '' : qmsg);
    qs.id = 'qmsg';
    qs.setAttribute('role', 'status');
    btns.appendChild(qs);
  }

  function pollText() {
    return fetch(B + '/muse/monitor/text?since=' + tseq + '&epoch=' + tep, { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d.reset) clearConv();
        tep = d.epoch;
        tseq = d.seq;
        if (d.private) {
          empty.textContent = 'Chế độ Riêng tư: không hiện và không giữ chữ nào.';
          empty.style.display = '';
          return;
        }
        const near = conv.scrollHeight - conv.scrollTop - conv.clientHeight < 60;
        (d.items || []).forEach(turn);
        const ks = Object.keys(turns);
        while (ks.length > 20) {
          conv.removeChild(turns[ks[0]].root);
          delete turns[ks[0]];
          ks.shift();
        }
        if (ks.length) empty.style.display = 'none';
        else { empty.textContent = EMPTY; empty.style.display = ''; }
        if (near) conv.scrollTop = conv.scrollHeight;
      });
  }

  let pollTimer = 0;
  let polling = false;
  function pollLater() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, document.hidden ? 2000 : 500);
  }

  function poll() {
    clearTimeout(pollTimer);
    pollTimer = 0;
    if (polling) return;
    polling = true;
    fetch(B + '/muse/monitor/events?since=' + since, { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d.next < since) { since = 0; logEl.textContent = ''; }
        const near = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 40;
        (d.events || []).forEach(function (e) {
          logEl.appendChild(line(e));
          since = Math.max(since, e.n);
        });
        while (logEl.childNodes.length > 500) logEl.removeChild(logEl.firstChild);
        if (near) logEl.scrollTop = logEl.scrollHeight;
        if (d.status) paint(d.status);
        return pollText();
      })
      .catch(function () {
        bar.textContent = '';
        chip('Mất kết nối backend', 'bad');
      })
      .then(function () {
        polling = false;
        pollLater();
      });
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && !polling) {
      clearTimeout(pollTimer);
      poll();
    }
  });
  poll();
})();
