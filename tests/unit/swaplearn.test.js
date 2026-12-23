'use strict';
// FEAT-003: test offline cho vong tu-hoc CO-NGUOI-DUYET (swapLearnFrom/swapCommit, 0 luot Muse).
// Chay: node tests/unit/swaplearn.test.js
// Trich code THAT tu src/main/backend.js (SWAP_DEACCENT + nhom ham FEAT-003) + inject fake store/log/secretLike.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src/main/backend.js'), 'utf8');

function cut(startRe, endMarker) {
  const a = src.search(startRe);
  assert.ok(a !== -1, 'khong tim thay ' + startRe);
  const b = src.indexOf(endMarker, a);
  assert.ok(b > a, 'khong tim thay ket thuc cho ' + startRe);
  return src.slice(a, b);
}

// WORD_NORM + SWAP_DEACCENT (dinh nghia that).
const wordNorm = cut(/const WORD_NORM = /, '\n');
const deaccent = cut(/const SWAP_DEACCENT = /, '\nfunction asrSwapFix');
// Khoi FEAT-003: tu hang SWAP_LEARN_MAX_TOK den het swapLearnSignal.
const feat003 = cut(/const SWAP_LEARN_MAX_TOK = /, '\n// ASR-FIX F1');

// Moi phep co store rieng. secretLike/accModeOf la fake de dieu khien ca test.
function mkCtx(mode) {
  const ctx = {
    _store: { prefs: { accMode: mode || 'accurate' }, asrSwaps: [], swapSuggest: [] },
    _logs: [],
    LEARN_CONFIRM: 2,
  };
  const prelude = [
    'const LEARN_CONFIRM = 2;',
    'let store = _store;',
    'function storeGet(){ return _store; }',
    'function storeSave(){}',
    'function log(){ _logs.push(Array.prototype.slice.call(arguments)); }',
    'function accModeOf(p){ return (p && p.accMode) || "accurate"; }',
    // secretLike gia: bat token kieu sk-/eyJ. / Bearer / chuoi dai; cau tieng Viet thi khong.
    'function secretLike(s){ s=String(s==null?"":s); return /(^sk-)|(^ghp_)|(eyJ[\\w-]+\\.eyJ)|(Bearer )|([A-Za-z0-9]{32,})/.test(s); }',
  ].join('\n');
  vm.runInNewContext(
    prelude + '\n' + wordNorm + '\n' + deaccent + '\n' + feat003 +
    '\nthis.swapLearnFrom = swapLearnFrom; this.swapCommit = swapCommit;' +
    ' this.swapLearnSignal = swapLearnSignal; this.store = _store; this.logs = _logs;',
    ctx, { timeout: 1000 });
  return ctx;
}

test('(a) cung cap 2 lan -> tu vao asrSwaps (khong can duyet); log "swap learn +1"', () => {
  const c = mkCtx('accurate');
  assert.equal(c.swapLearnFrom('Tôi thích mua xe', 'Tôi thích Muse'), 0, 'lan 1 chi vao suggest');
  // Lan 1: suggest co 1 muc, chua active.
  assert.equal(c.store.swapSuggest.length, 1);
  assert.equal(c.store.swapSuggest[0].n, 1);
  assert.equal(c.store.asrSwaps.length, 0);
  // Lan 2: du nguong -> commit vao asrSwaps.
  assert.equal(c.swapLearnFrom('mua xe', 'Muse'), 1, 'lan 2 tu-ap');
  assert.equal(c.store.asrSwaps.length, 1);
  assert.equal(c.store.asrSwaps[0].from.toLowerCase(), 'mua xe');
  assert.equal(c.store.asrSwaps[0].to, 'Muse');
  assert.equal(c.store.asrSwaps[0].src, 'learn');
  assert.ok(c.logs.some(l => String(l[0]).includes('swap learn +1')), 'phai co log swap learn +1');
  // Lan 3: da committed -> khong them luat trung.
  assert.equal(c.swapLearnFrom('mua xe', 'Muse'), 0);
  assert.equal(c.store.asrSwaps.length, 1);
});

test('(b) cap 1 lan -> nam o swapSuggest, CHUA active', () => {
  const c = mkCtx('accurate');
  assert.equal(c.swapLearnFrom('mở gít hấp', 'mở GitHub'), 0);
  assert.equal(c.store.swapSuggest.length, 1);
  assert.equal(c.store.swapSuggest[0].from, 'gít hấp');
  assert.equal(c.store.swapSuggest[0].to, 'GitHub');
  assert.equal(c.store.swapSuggest[0].committed, false);
  assert.equal(c.store.asrSwaps.length, 0);
});

test('(c) hai chuoi giong het (chi khac dau/hoa) -> KHONG rut gi', () => {
  const c = mkCtx('accurate');
  assert.equal(c.swapLearnFrom('mua xe', 'mua xe'), 0, 'giong het');
  // Khac hoa/dau nhung cung chu (norm giong bo dau) -> bo.
  assert.equal(c.swapLearnFrom('mua xe', 'Mua xe'), 0, 'chi khac hoa');
  assert.equal(c.store.swapSuggest.length, 0);
  assert.equal(c.store.asrSwaps.length, 0);
});

test('(d) secretLike -> KHONG rut (loc bi mat)', () => {
  const c = mkCtx('accurate');
  const tok = 'sk-' + 'a'.repeat(24);
  assert.equal(c.swapLearnFrom('key la ' + tok, 'key la BI_MAT'), 0, 'ca cau secretLike');
  assert.equal(c.store.swapSuggest.length, 0);
  // Ca so thuan cung bi loc.
  assert.equal(c.swapLearnFrom('gia 12345', 'gia 99999'), 0, 'so thuan');
  assert.equal(c.store.asrSwaps.length, 0);
});

test('(e) private mode -> KHONG rut, swapSuggest khong tang', () => {
  const c = mkCtx('private');
  assert.equal(c.swapLearnFrom('Tôi thích mua xe', 'Tôi thích Muse'), 0);
  assert.equal(c.swapLearnFrom('mua xe', 'Muse'), 0);
  assert.equal(c.store.swapSuggest.length, 0, 'private khong duoc rut gi');
  assert.equal(c.store.asrSwaps.length, 0);
});

test('(f) mo ho: cung "from" ra 2 "to" khac han -> khong tu-ap du du lan, cho duyet', () => {
  const c = mkCtx('accurate');
  c.swapLearnFrom('mở gít hấp', 'mở GitHub');   // from "git hap" -> "GitHub"
  c.swapLearnFrom('mở gít hấp', 'mở GitLab');   // cung from, to khac han -> mo ho
  // Them 1 lan nua cho "GitHub" -> du 2 lan NHUNG mo ho:
  c.swapLearnFrom('mở gít hấp', 'mở GitHub');
  assert.equal(c.store.asrSwaps.length, 0, 'mo ho thi khong tu-ap');
  assert.ok(c.store.swapSuggest.length >= 2, 'van giu ca hai de duyet tay');
});

test('swapLearnSignal: rut tu nhieu ten field; giu an toan khi thieu field', () => {
  const c = mkCtx('accurate');
  // Field asr/edited phang.
  c.swapLearnSignal({ asr: 'mua xe', edited: 'Muse' });
  // Field trong b.request.
  c.swapLearnSignal({ request: { asr_text: 'mua xe', edited_text: 'Muse' } });
  assert.equal(c.store.asrSwaps.length, 1, 'du 2 lan qua signal -> tu-ap 1 luat');
  // Body khong co cap -> khong loi, khong rut.
  assert.doesNotThrow(() => c.swapLearnSignal({ candidates: ['x', 'y'] }));
  assert.doesNotThrow(() => c.swapLearnSignal(null));
});
