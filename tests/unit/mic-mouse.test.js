'use strict';

// [FIX-MOUSE] Regression: mouse middle / Mouse 4 (Back) / Mouse 5 (Forward) must survive every layer:
// recorder produces Windows VKs 4/5/6 -> backend normalizeTypingShortcut keeps them (legacy 4098-4100
// mapped) -> mic-coordinator saves them and restores them after restart -> pin_worker polls/swallows.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..');
const coordinatorFile = path.join(ROOT, 'src', 'main', 'mic-coordinator.js');
const backendFile = path.join(ROOT, 'src', 'main', 'backend.js');
const recorderFile = path.join(ROOT, 'src', 'renderer', 'hub', 'recorder.js');
const voiceFile = path.join(ROOT, 'src', 'renderer', 'hub', 'pages', 'voice.js');
const backendSource = fs.readFileSync(backendFile, 'utf8').replace(/\r\n/g, '\n');

function extractFn(source, signature) {
  const at = source.indexOf(signature);
  assert.ok(at >= 0, 'missing ' + signature);
  const open = source.indexOf('{', at + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(at, i + 1);
    }
  }
  throw new Error('unbalanced ' + signature);
}

function loadCoordinator(userDataDir) {
  const source = fs.readFileSync(coordinatorFile, 'utf8');
  const sandbox = {
    require(id) {
      if (id === 'fs') return fs;
      if (id === 'path') return path;
      if (id === 'crypto') return require('node:crypto');
      if (id === 'electron') {
        return {
          app: { getPath: () => userDataDir },
          BrowserWindow: function BrowserWindow() {},
          globalShortcut: { register: () => true, unregister() {}, unregisterAll() {} },
        };
      }
      throw new Error('unexpected require ' + id);
    },
    module: { exports: {} },
    exports: {},
    __dirname: path.dirname(coordinatorFile),
    __filename: coordinatorFile,
    console, Buffer, process, URL, JSON, Math, Date, Number, String, Boolean, Object, Array, Error, Set, Map,
    Promise, setTimeout, clearTimeout,
  };
  sandbox.exports = sandbox.module.exports;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: coordinatorFile, timeout: 5000 });
  return sandbox.module.exports;
}

test('mic-coordinator: middle / Mouse4 / Mouse5 save as VK 4/5/6 and survive a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miti-mic-mouse-'));
  try {
    const { MicCoordinator } = loadCoordinator(dir);
    const mc = new MicCoordinator();

    let r = mc.saveSettings({ holdChord: '5' });
    assert.equal(r.error, undefined, 'Mouse 4 alone must not be rejected');
    assert.equal(r.holdChord, '5');
    assert.equal(r.holdKey, 'Mouse4');

    r = mc.saveSettings({ holdChord: '17+5' });
    assert.equal(r.error, undefined, 'Ctrl + Mouse 4 must be accepted');
    assert.equal(r.holdChord, '17+5');
    assert.equal(r.holdKey, 'Ctrl+Mouse4');

    r = mc.saveSettings({ toggleChord: '6' });
    assert.equal(r.error, undefined, 'Mouse 5 must be accepted');
    assert.equal(r.toggleChord, '6');
    assert.equal(r.toggleKey, 'Mouse5');

    r = mc.saveSettings({ holdChord: '4' });
    assert.equal(r.error, undefined, 'middle click must be accepted');
    assert.equal(r.holdKey, 'MouseMiddle');

    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'mic-settings.json'), 'utf8'));
    assert.equal(saved.holdChord, '4', 'file must keep the chord the worker actually polls');
    assert.equal(saved.toggleChord, '6');

    const restarted = new MicCoordinator();
    const loaded = restarted.loadSettings();
    assert.equal(loaded.holdChord, '4', 'restart must not fall back to the default chord');
    assert.equal(loaded.toggleChord, '6');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('backend normalizeTypingShortcut: legacy 4098-4100 map to 4/5/6, real VKs stay', () => {
  const src = extractFn(backendSource, 'function normalizeTypingShortcut(');
  const fn = vm.runInNewContext(
    '(function () { const DEFAULT_TYPING_SHORTCUT = "32+32"; const COPILOT_TYPING_SHORTCUT = "134+160+91"; '
    + src + '; return normalizeTypingShortcut; })()',
    {},
    { filename: 'normalizeTypingShortcut.js' },
  );
  assert.equal(fn('4098'), '4', 'legacy middle pseudo-code -> VK_MBUTTON');
  assert.equal(fn('4099'), '5', 'legacy Mouse4 pseudo-code -> VK_XBUTTON1');
  assert.equal(fn('4100'), '6', 'legacy Mouse5 pseudo-code -> VK_XBUTTON2');
  assert.equal(fn('4'), '4');
  assert.equal(fn('5'), '5');
  assert.equal(fn('6'), '6');
  // normalizeTypingShortcut sap xep bang sort() mac dinh (so sanh chuoi), nen '17' dung truoc '5'
  // va '162' dung truoc '5'; worker chi tach so nen thu tu khong anh huong.
  assert.equal(fn('17+5'), '17+5', 'modifier + mouse is a valid chord');
  assert.equal(fn('5+65'), null, 'mouse + character key is rejected');
  assert.equal(fn('5+6'), null, 'two mouse buttons are rejected');
  assert.equal(fn('4099+162'), '162+5', 'legacy alias works inside a chord too');
  assert.equal(fn('32+32'), '32+32', 'double space default untouched');
});

test('recorder: MouseEvent.button 1/3/4 -> Windows VKs 4/5/6, nav blocked while capturing', () => {
  const source = fs.readFileSync(recorderFile, 'utf8');
  assert.match(source, /const MOUSE_BUTTON_VK = \{ 1: 4, 3: 5, 4: 6 \};/);
  assert.match(source, /const MOUSE_VKS = \[4, 5, 6\];/);
  assert.match(source, /mouse_middle: 4, mouse4: 5, mouse5: 6/);
  assert.match(source, /function blockMouseNav\(ev\)/);
  assert.match(source, /document\.addEventListener\('mousedown', blockMouseNav, true\)/);
  assert.match(source, /document\.addEventListener\('auxclick', blockMouseNav, true\)/);
  assert.match(source, /document\.addEventListener\('mousedown', onMouseDown, true\)/);
});

test('voice page: mic hotkey recorder allows mouse buttons (no allowMouse:false)', () => {
  const voice = fs.readFileSync(voiceFile, 'utf8').replace(/\r\n/g, '\n');
  const start = voice.indexOf('const makeRec = (testId, value, legacyLabel, onChord) => Rec.createRecorder({');
  assert.ok(start >= 0, 'mic recorder factory not found');
  const block = voice.slice(start, voice.indexOf('});', start) + 3);
  assert.match(block, /allowStandalone: true/);
  assert.doesNotMatch(block, /allowMouse: false/, 'mic recorder must accept middle/Mouse4/Mouse5');
});

test('worker: MouseButtonVk maps WM_MBUTTON (0x207/0x208) and XBUTTON (0x20B/0x20C), not right click', () => {
  const worker = fs.readFileSync(path.join(ROOT, 'src', 'workers', 'pin_worker.ps1'), 'utf8');
  const body = extractFn(worker, 'public static int MouseButtonVk(');
  assert.match(body, /msg == 0x207 \|\| msg == 0x208\) return 0x04/);
  assert.match(body, /msg == 0x20B \|\| msg == 0x20C/);
  assert.match(body, /\(mouseData >> 16\) & 0xFFFF/);
  assert.match(body, /x == 1 \? 0x05 : x == 2 \? 0x06 : 0/);
  assert.doesNotMatch(body, /0x204|0x205/, 'right button must never map to VK_MBUTTON');
});
