(function () {
  'use strict';

  // [DOIT1] Bộ ghi tổ hợp phím thật — port hành vi của `Recorder` trong bundle gốc
  // (`.webpack/renderer/hub/index.js` offset ~1.508.100, component `Yk` + module keycode 28889).
  // Khác biệt duy nhất: bản gốc dùng keycode thiết bị (mac = 0..127); bản này chỉ chạy Windows nên
  // dùng mã Windows (`alt+0` = VK) — đúng định dạng `pin_worker.ps1`, `normalizeTypingShortcut`
  // trong `src/main/backend.js` và `parseComboToVk` trong `src/main/mic-coordinator.js` đang đọc.
  //
  // Không dùng <select> tiền định: người dùng BẤM tổ hợp thật, component bắt keydown/keyup.

  const { el } = window.MitiHub;

  // Bảng mã Windows lấy đúng thứ tự/nhóm của module keycode gốc (chỉ phần Windows).
  const VK = {
    opt: 164, alt: 164, alt_r: 165,
    backspace: 8, caps_lock: 20, cmd: 91, win: 91, win_r: 92,
    ctrl: 162, ctrl_r: 163, delete: 46, down: 40, end: 35, enter: 13, esc: 27,
    f1: 112, f2: 113, f3: 114, f4: 115, f5: 116, f6: 117, f7: 118, f8: 119,
    f9: 120, f10: 121, f11: 122, f12: 123, f13: 124, f14: 125, f15: 126,
    f16: 127, f17: 128, f18: 129, f19: 130, f20: 131, f21: 132, f22: 133, f23: 134, f24: 135,
    home: 36, left: 37, page_down: 34, page_up: 33, right: 39,
    shift: 160, shift_r: 161, space: 32, space2: 32, tab: 9, up: 38,
    a: 65, b: 66, c: 67, d: 68, e: 69, f: 70, g: 71, h: 72, i: 73, j: 74, k: 75, l: 76, m: 77,
    n: 78, o: 79, p: 80, q: 81, r: 82, s: 83, t: 84, u: 85, v: 86, w: 87, x: 88, y: 89, z: 90,
    one: 49, two: 50, three: 51, four: 52, five: 53, six: 54, seven: 55, eight: 56, nine: 57, zero: 48,
    minus: 189, equals: 187,
    squareBracketOpen: 219, squareBracketClose: 221, backSlash: 220,
    semicolon: 186, apostrophe: 222, comma: 188, period: 190, forwardSlash: 191, backTick: 192,
    print_screen: 44, insert: 45,
    num_pad_one: 97, num_pad_two: 98, num_pad_three: 99, num_pad_four: 100, num_pad_five: 101,
    num_pad_six: 102, num_pad_seven: 103, num_pad_eight: 104, num_pad_nine: 105, num_pad_zero: 96,
    multiply: 106, add: 107, subtract: 108, decimal: 110, divide: 111, num_lock: 19,
    // [FIX-MOUSE] Mã CHUỘT dùng đúng VK Windows mà `pin_worker.ps1` poll được bằng
    // GetAsyncKeyState: VK_MBUTTON 0x04, VK_XBUTTON1 0x05 (Back), VK_XBUTTON2 0x06 (Forward).
    // Bản trước để 4098/4099/4100 (mã giả của hook chuột trong bundle gốc) nên dù có ghi được thì
    // worker cũng không bao giờ thấy — chuỗi "4098" đi xuống `micwatch` mà không ai poll.
    mouse_middle: 4, mouse4: 5, mouse5: 6,
  };

  // Chỉ 3 nút chuột Windows poll được mà không cần hook chuột riêng.
  const MOUSE_BUTTON_VK = { 1: 4, 3: 5, 4: 6 };   // MouseEvent.button -> VK
  const MOUSE_VKS = [4, 5, 6];

  // Chặn điều hướng Back/Forward và autoscroll của chuột giữa trong cửa sổ Hub.
  // Cửa sổ Hub không có lịch sử duyệt web, nên bấm Mouse 4/5 (kể cả lúc đang ghi phím) không được
  // làm nhảy trang. Luôn bật, không chỉ trong lúc ghi.
  function blockMouseNav(ev) {
    if (ev.button === 1 || ev.button === 3 || ev.button === 4) {
      try { ev.preventDefault(); } catch {}
    }
  }
  document.addEventListener('mousedown', blockMouseNav, true);
  document.addEventListener('mouseup', blockMouseNav, true);
  document.addEventListener('auxclick', blockMouseNav, true);

  // KeyboardEvent.code → tên khóa trong bảng gốc. code là vị trí vật lý nên phân biệt được
  // Ctrl trái/phải, Shift trái/phải, Alt trái/phải — đúng thứ bản gốc lưu ("160+162").
  const CODE_TO_NAME = {
    ControlLeft: 'ctrl', ControlRight: 'ctrl_r',
    ShiftLeft: 'shift', ShiftRight: 'shift_r',
    AltLeft: 'alt', AltRight: 'alt_r',
    MetaLeft: 'win', MetaRight: 'win_r',
    Space: 'space', Tab: 'tab', Enter: 'enter', NumpadEnter: 'enter',
    Escape: 'esc', Backspace: 'backspace', CapsLock: 'caps_lock',
    Delete: 'delete', Insert: 'insert', PrintScreen: 'print_screen',
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
    Home: 'home', End: 'end', PageUp: 'page_up', PageDown: 'page_down',
    Minus: 'minus', Equal: 'equals', BracketLeft: 'squareBracketOpen', BracketRight: 'squareBracketClose',
    Backslash: 'backSlash', Semicolon: 'semicolon', Quote: 'apostrophe',
    Comma: 'comma', Period: 'period', Slash: 'forwardSlash', Backquote: 'backTick',
    NumLock: 'num_lock', NumpadMultiply: 'multiply', NumpadAdd: 'add', NumpadSubtract: 'subtract',
    NumpadDecimal: 'decimal', NumpadDivide: 'divide',
  };

  for (let i = 1; i <= 24; i++) CODE_TO_NAME['F' + i] = 'f' + i;
  for (let i = 0; i <= 9; i++) CODE_TO_NAME['Digit' + i] = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'][i];
  for (let i = 0; i <= 9; i++) CODE_TO_NAME['Numpad' + i] = ['num_pad_zero', 'num_pad_one', 'num_pad_two', 'num_pad_three', 'num_pad_four', 'num_pad_five', 'num_pad_six', 'num_pad_seven', 'num_pad_eight', 'num_pad_nine'][i];
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') CODE_TO_NAME['Key' + ch] = ch.toLowerCase();

  const MODIFIER_VKS = [VK.opt, VK.alt_r, VK.ctrl, VK.ctrl_r, VK.win, VK.win_r, VK.shift, VK.shift_r];

  // Nhãn hiển thị — cùng bảng `S` của bản gốc (nhánh Windows).
  const LABEL = {
    ctrl: 'Ctrl', ctrl_r: 'Ctrl →', win: 'Win', win_r: 'Win →',
    alt: 'Alt', alt_r: 'Alt →', opt: 'Alt', opt_r: 'Alt →',
    shift: 'Shift', shift_r: 'Shift →', space: 'Space', caps: 'Caps Lock', caps_lock: 'Caps Lock',
    enter: 'Enter', tab: 'Tab', esc: 'Esc', backspace: 'Backspace', delete: 'Del',
    up: '↑', down: '↓', left: '←', right: '→',
  };
  for (let i = 1; i <= 24; i++) LABEL['f' + i] = 'F' + i;
  LABEL.minus = '-'; LABEL.equals = '='; LABEL.squareBracketOpen = '[';
  LABEL.squareBracketClose = ']'; LABEL.backSlash = '\\'; LABEL.semicolon = ';';
  LABEL.apostrophe = "'"; LABEL.comma = ','; LABEL.period = '.'; LABEL.forwardSlash = '/';
  LABEL.backTick = '`'; LABEL.print_screen = 'Print Screen'; LABEL.num_lock = 'Num Lock';
  const NUMPAD_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  NUMPAD_WORDS.forEach((w) => { LABEL['num_pad_' + w] = 'Num Pad ' + w.charAt(0).toUpperCase() + w.slice(1); });
  LABEL.multiply = '×'; LABEL.add = '+'; LABEL.subtract = '−'; LABEL.decimal = '.';
  LABEL.divide = '÷'; LABEL.mouse_middle = 'Middle Click';
  LABEL.mouse4 = 'Mouse 4 (Back)'; LABEL.mouse5 = 'Mouse 5 (Forward)';
  LABEL.mouse_aux = 'Aux Button';

  function nameToVk(name) {
    const v = VK[name];
    return typeof v === 'number' && v >= 0 && v !== 65535 ? v : null;
  }

  function eventToVk(ev) {
    const name = CODE_TO_NAME[ev.code];
    if (!name) {
      // Dự phòng: vài bàn phím ảo / layout lạ không trả `code`. Suy từ keyCode.
      const kc = Number(ev.keyCode);
      if (!kc) return null;
      if (kc === 17) return ev.location === 2 ? VK.ctrl_r : VK.ctrl;
      if (kc === 16) return ev.location === 2 ? VK.shift_r : VK.shift;
      if (kc === 18) return ev.location === 2 ? VK.alt_r : VK.alt;
      if (kc === 91 || kc === 92) return kc;
      if ((kc >= 65 && kc <= 90) || (kc >= 48 && kc <= 57) || (kc >= 112 && kc <= 135)) return kc;
      if (kc === 32 || kc === 9 || kc === 13 || kc === 27 || kc === 8 || kc === 46 || kc === 20) return kc;
      if (kc >= 186 && kc <= 192) return kc;
      if (kc >= 219 && kc <= 222) return kc;
      return null;
    }
    return nameToVk(name);
  }

  // Thứ tự lưu trữ: SỐ TĂNG DẦN, đúng `codes.sort()` của `normalizeTypingShortcut` trong
  // `src/main/backend.js` (`"65+160+162"`, `"160+162"`, `"32+32"`, `"134+160+91"`).
  // Không xếp phím bổ trợ lên trước: backend sẽ trả về thứ tự đã sắp, và hai đầu phải khớp nhau
  // thì `shortcut-taken` / so sánh "tổ hợp đã có" mới đúng.
  function sortVks(codes) {
    return [...codes].sort((a, b) => a - b);
  }

  function vkToLabel(vk) {
    // [FIX-MOUSE] Mã VK chung: bảng `VK` không có (có `cmd`=91 trước `win`=91), nên đọc riêng
    // để "17+5" hiện "Ctrl + Mouse 4 (Back)" thay vì "17".
    if (vk === 17) return 'Ctrl'; if (vk === 16) return 'Shift'; if (vk === 18) return 'Alt';
    for (const [name, code] of Object.entries(VK)) {
      if (code === vk && LABEL[name]) return LABEL[name];
    }
    return String(vk);
  }

  // Chuỗi lưu trữ: "160+162" (đúng định dạng backend `codes.sort().join('+')`).
  function toChord(codes) {
    return sortVks(codes).join('+');
  }

  // Thứ tự HIỂN THỊ (chỉ để đọc, không ảnh hưởng chuỗi lưu): phím bổ trợ trước — Ctrl, Win,
  // Alt, Shift — rồi tới phím thường tăng dần. Nhờ vậy "91+162" đọc là "Ctrl + Win", còn
  // "65+160+162" đọc là "Ctrl + Shift + A", đúng thói quen của bản gốc.
  // [FIX-MOUSE] Thêm mã VK CHUNG của phím bổ trợ (17/16/18/91) — backend/micwatch có thể lưu
  // dạng này (vd "17+5" = Ctrl + Mouse 4); thiếu ở đây thì nhãn đọc sai thứ tự ("Mouse 4 + 17").
  const LABEL_RANK = new Map();
  [17, VK.ctrl, VK.ctrl_r, 16, VK.shift, VK.shift_r, 18, VK.alt, VK.alt_r, 91, VK.win, VK.win_r]
    .forEach((vk) => { if (!LABEL_RANK.has(vk)) LABEL_RANK.set(vk, LABEL_RANK.size); });
  function labelOrder(codes) {
    return [...codes].sort((a, b) => {
      const ra = LABEL_RANK.has(a) ? LABEL_RANK.get(a) : 100;
      const rb = LABEL_RANK.has(b) ? LABEL_RANK.get(b) : 100;
      return ra !== rb ? ra - rb : a - b;
    });
  }

  // Chuỗi hiển thị: "Ctrl + Shift".
  function toLabel(chord) {
    if (!chord) return '';
    return labelOrder(String(chord).split('+').map(Number)).map(vkToLabel).join(' + ');
  }

  // Kiểm tra giống `Ql()` gốc, nhưng trả mã lỗi mà UI cần (không chặn độc quyền:
  // backend vẫn là trọng tài cuối — `shortcut-taken`, `ime-modifiers-only`, v.v.).
  function check(codes, { existing = [], current = '', allowStandalone = false } = {}) {
    const list = Array.from(new Set(codes));
    if (!list.length) return { ok: false, code: 'empty' };
    const chord = toChord(list);
    const others = (existing || []).filter((k) => k && k !== current);
    if (others.includes(chord)) return { ok: false, code: 'shortcut-taken' };
    const hasModifier = list.some((vk) => MODIFIER_VKS.includes(vk) || MOUSE_VKS.includes(vk));
    if (!hasModifier && !(allowStandalone && list.length === 1)) return { ok: false, code: 'no-modifier' };
    if (list.length > 3) return { ok: false, code: 'too-many-keys' };
    const pairs = [[VK.ctrl, VK.ctrl_r], [VK.shift, VK.shift_r], [VK.alt, VK.alt_r], [VK.win, VK.win_r]];
    if (pairs.some(([l, r]) => list.includes(l) && list.includes(r))) return { ok: false, code: 'left-right-same' };
    if (list.filter((vk) => MOUSE_VKS.includes(vk)).length > 1) return { ok: false, code: 'too-many-keys' };
    // [FIX-MOUSE] "Phím ký tự" loại thêm mã VK CHUNG của phím bổ trợ (17/16/18/91) — tổ hợp
    // "17+5" (Ctrl + Mouse 4, dạng `micwatch` lưu) không được bị coi là chuột + phím ký tự.
    const isModifier = (vk) => MODIFIER_VKS.includes(vk) || vk === 17 || vk === 16 || vk === 18 || vk === 91;
    if (list.some((vk) => MOUSE_VKS.includes(vk)) && list.some((vk) => !MOUSE_VKS.includes(vk) && !isModifier(vk)))
      return { ok: false, code: 'mouse-with-key' };
    return { ok: true, chord };
  }

  const MESSAGES = {
    'shortcut-taken': 'Tổ hợp này đang được dùng. Hãy thử tổ hợp khác.',
    'no-modifier': 'Tổ hợp phải có ít nhất một phím bổ trợ (Ctrl, Alt, Shift hoặc Win).',
    'too-many-keys': 'Chỉ ghi được tối đa 3 phím cho một tổ hợp.',
    'left-right-same': 'Không thể ghi cả phím trái và phím phải của cùng một phím bổ trợ.',
    'mouse-with-key': 'Tổ hợp dùng chuột thì chỉ thêm phím bổ trợ, không thêm phím ký tự.',
    // [FIX-MOUSE] Hai mã dưới chỉ dùng cho bộ ghi; backend vẫn là trọng tài cuối.
    'mouse-primary': 'Chỉ gán được chuột giữa, Mouse 4 (Back) hoặc Mouse 5 (Forward) — không dùng chuột trái/phải.',
    'mouse-not-allowed': 'Tổ hợp này chỉ nhận phím, không nhận nút chuột.',
    'ime-modifiers-only': 'Phím Bộ gõ chỉ nhận tổ hợp phím bổ trợ như Ctrl+Shift hoặc Alt+Shift.',
    'key-required': 'Hãy lưu khóa API Gemini trước khi bật tự động.',
    'invalid-shortcut': 'Tổ hợp này không được hỗ trợ. Để gán phím Copilot, bấm Thêm phím Copilot.',
    'invalid-engine': 'AI sửa đoạn không hợp lệ.',
    'invalid-setting': 'Giá trị không hợp lệ.',
    'invalid-double-space-window': 'Nhịp Space × 2 nằm ngoài khoảng cho phép.',
    'save-failed': 'Không ghi được tệp cài đặt.',
    empty: 'Hãy bấm một tổ hợp phím.',
    'not-detected': 'Không nhận được phím. Hãy nhấn trực tiếp vào ô ghi rồi bấm lại.',
  };

  function messageFor(code) {
    return MESSAGES[code] || 'MiTi chưa lưu được tổ hợp phím này.';
  }

  // ---------------------------------------------------------------------------------------
  // [DOIT2] Khoá hook nền trong lúc ghi phím.
  //
  // Khi ô ghi đang chờ bấm phím, người dùng bấm đúng tổ hợp PTT (vd Ctrl+Win) hoặc đúng tổ hợp
  // sửa đoạn (Space×2). `pin_worker.ps1` có 2 hook bàn phím nền:  - `micwatch`  (MicHotkeyWatcher)
  // - `typingmanualscope` (TypingManualScope) — cả hai đều bắn sự kiện khi thấy tổ hợp. Phía renderer
  // Hub đã `preventDefault`. Nhưng để chắc chắn hook nền KHÔNG chạy hành động thu âm / sửa chữ,
  // main sẽ tạm "ngắt ngòi" bằng cách đẩy lại scope rỗng xuống worker (`scopetoggle 0` /
  // `micwatch ''`), rồi phục hồi ĐÚNG cấu hình đang lưu khi ghi xong / blur / huỷ.
  //
  // Renderer không biết key-string nền là gì (nó phụ thuộc mode + nhiều tổ hợp), nên chỉ báo
  // "đang ghi" lên main; main mới là nơi biết cách trả lại đúng trạng thái.
  let holdCount = 0;
  const heldRecorders = new Set();

  function suspendBackgroundHooks() {
    holdCount += 1;
    if (holdCount !== 1) return;
    try { window.mitiApi?.setHotkeyCapture?.({ active: true }); } catch {}
  }

  function resumeBackgroundHooks() {
    if (holdCount === 0) return;
    holdCount -= 1;
    if (holdCount !== 0) return;
    try { window.mitiApi?.setHotkeyCapture?.({ active: false }); } catch {}
  }

  // ---------------------------------------------------------------------------------------
  // UI: một ô ghi phím. Bấm → "Đang ghi…" → bấm tổ hợp → thả → callback(chord).
  // Esc huỷ. Backspace / Delete trên ô trống = gỡ tổ hợp (giống nút × của bản gốc).
  // ---------------------------------------------------------------------------------------
  function createRecorder(opts) {
    const o = opts || {};
    const box = el('button', {
      type: 'button',
      className: 'mt-rec',
      'data-testid': o.testId || 'miti-recorder',
      'aria-label': o.ariaLabel || 'Ghi tổ hợp phím',
      title: 'Bấm để ghi tổ hợp phím mới (Esc để huỷ)',
    });

    let recording = false;
    let pressed = [];
    let value = o.value || '';

    function paint() {
      while (box.firstChild) box.removeChild(box.firstChild);
      box.classList.toggle('is-recording', recording);
      box.disabled = !!o.disabled;
      if (recording) {
        box.appendChild(el('span', { className: 'mt-rec-keys' },
          pressed.length
            ? labelOrder(pressed).map((vk) => el('span', { className: 'kbd' }, vkToLabel(vk)))
            : el('span', { className: 'mt-rec-hint' }, 'Đang ghi… bấm tổ hợp')));
        box.appendChild(el('span', { className: 'mt-rec-action' }, 'Esc'));
        return;
      }
      if (!value) {
        box.appendChild(el('span', { className: 'mt-rec-hint' }, o.placeholder || 'Chưa gán phím'));
        return;
      }
      const label = o.label || toLabel(value);
      box.appendChild(el('span', { className: 'mt-rec-keys' },
        String(label).split(' + ').map((k) => el('span', { className: 'kbd' }, k))));
    }

    function stop() {
      if (!recording) return;
      recording = false;
      pressed = [];
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('keyup', onKeyUp, true);
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('mouseup', onMouseUp, true);
      document.removeEventListener('contextmenu', onContextMenu, true);
      if (heldRecorders.delete(box)) resumeBackgroundHooks();
      paint();
    }

    function finish(chord) {
      stop();
      if (chord === undefined) return;
      value = chord || '';
      paint();
      if (typeof o.onChange === 'function') o.onChange(value);
    }

    function onKeyDown(ev) {
      if (!recording) return;
      if (ev.key === 'Escape' && (pressed.length <= 1)) { ev.preventDefault(); ev.stopPropagation(); finish(undefined); return; }
      const vk = eventToVk(ev);
      if (vk == null) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (!pressed.includes(vk)) pressed.push(vk);
      paint();
    }

    function onKeyUp(ev) {
      if (!recording) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (!pressed.length) return;
      const res = check(pressed, { existing: o.existing || [], current: value, allowStandalone: o.allowStandalone });
      if (!res.ok) {
        stop();
        if (typeof o.onError === 'function') o.onError(res.code, messageFor(res.code));
        return;
      }
      finish(res.chord);
    }

    // ---------- [FIX-MOUSE] Ghi nút chuột ----------
    // MouseEvent.button: 0 = trái, 1 = giữa, 2 = phải, 3 = Back (Mouse 4), 4 = Forward (Mouse 5).
    // Chỉ 1/3/4 có VK Windows để `pin_worker.ps1` poll bằng GetAsyncKeyState.
    function onMouseDown(ev) {
      if (!recording) return;
      // Bấm vào chính ô ghi = bật/tắt ghi, để handler click của ô lo.
      if (box.contains(ev.target)) return;
      const vk = MOUSE_BUTTON_VK[ev.button];
      if (vk == null && ev.button !== 0 && ev.button !== 2) return;   // nút lạ: bỏ qua
      ev.preventDefault();
      ev.stopPropagation();
      if (vk == null) {
        // Chuột trái / phải: chặn, không cho thành tổ hợp.
        const code = 'mouse-primary';
        stop();
        if (typeof o.onError === 'function') o.onError(code, messageFor(code));
        return;
      }
      if (o.allowMouse === false) {
        const code = 'mouse-not-allowed';
        stop();
        if (typeof o.onError === 'function') o.onError(code, messageFor(code));
        return;
      }
      if (!pressed.includes(vk)) pressed.push(vk);
      paint();
    }

    function onMouseUp(ev) {
      if (!recording) return;
      const vk = MOUSE_BUTTON_VK[ev.button];
      if (vk == null) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (!pressed.length) return;
      const res = check(pressed, { existing: o.existing || [], current: value, allowStandalone: o.allowStandalone });
      if (!res.ok) {
        stop();
        if (typeof o.onError === 'function') o.onError(res.code, messageFor(res.code));
        return;
      }
      finish(res.chord);
    }

    function onContextMenu(ev) {
      if (!recording) return;
      ev.preventDefault();
      ev.stopPropagation();
    }

    function start() {
      if (o.disabled || recording) return;
      recording = true;
      pressed = [];
      if (!heldRecorders.has(box)) { heldRecorders.add(box); suspendBackgroundHooks(); }
      paint();
      document.addEventListener('keydown', onKeyDown, true);
      document.addEventListener('keyup', onKeyUp, true);
      document.addEventListener('mousedown', onMouseDown, true);
      document.addEventListener('mouseup', onMouseUp, true);
      document.addEventListener('contextmenu', onContextMenu, true);
    }

    box.addEventListener('click', (ev) => {
      ev.preventDefault();
      if (recording) stop(); else start();
    });
    box.addEventListener('blur', () => { if (recording) stop(); });

    paint();

    return {
      el: box,
      start,
      stop,
      setValue(next) { value = next || ''; paint(); },
      getValue() { return value; },
      isRecording() { return recording; },
      setDisabled(next) { o.disabled = !!next; paint(); },
      destroy() { stop(); },
    };
  }

  // Bảo hiểm: rời tab / đóng cửa sổ khi còn ô đang ghi → phải nhả hook nền ngay, không để hook
  // (hoặc bộ thu âm) bị treo ở trạng thái tạm dừng.
  window.addEventListener('beforeunload', () => {
    if (holdCount === 0) return;
    heldRecorders.clear();
    holdCount = 0;
    try { window.mitiApi?.setHotkeyCapture?.({ active: false }); } catch {}
  });

  window.MitiRecorder = {
    VK, toChord, toLabel, check, messageFor, MESSAGES, createRecorder, eventToVk, sortVks,
    MOUSE_VKS, MOUSE_BUTTON_VK,
  };
})();
