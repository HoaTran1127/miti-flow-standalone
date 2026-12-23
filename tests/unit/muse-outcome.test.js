'use strict';
// MUSE-LATENCY-SEGMENT (2026-11-29): nhan phan loai cho ket qua parseFixReply (doc chinh ta) + prompt doc chinh ta khong doi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const src = fs.readFileSync(path.join(__dirname, '../../src/main/backend.js'), 'utf8');
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i + 1); assert.ok(i > 0 && j > i, a); return src.slice(i, j); };
const c = {};
vm.runInNewContext(cut('function fixReplyClass(', '// Ti le token ban nhap') + '\n' +
  cut('const MUSE_REFUSAL_RE', 'function museClassError(') + '\nthis.f = fixReplyClass;', c);

test('ok -> OK; empty/lines/len/unrelated -> PARSE_FALLBACK or MUSE_REFUSAL by reply text; guards -> GUARD:<why>', () => {
  assert.equal(c.f('x', { ok: true, why: 'ok' }), 'OK');
  for (const why of ['empty', 'lines', 'len', 'unrelated']) {
    assert.equal(c.f('Câu này không liên quan gì', { ok: false, why }), 'PARSE_FALLBACK');
    assert.equal(c.f('Xin lỗi, tôi không thể giúp việc này.', { ok: false, why }), 'MUSE_REFUSAL');
    assert.equal(c.f("I'm sorry, I can't help with that.", { ok: false, why }), 'MUSE_REFUSAL');
  }
  for (const why of ['protected', 'id', 'agent-unsure', 'offline', 'no-asr']) assert.equal(c.f('x', { ok: false, why }), 'GUARD:' + why);
  assert.equal(c.f(null, null), 'PARSE_FALLBACK');
});
test('dictation prompt builder untouched: no NGỮ CẢNH/CẦN SỬA blocks in buildFixPrompt', () => {
  const b = cut('function buildFixPrompt(o)', '// Kiem cau tra loi');
  assert.ok(!b.includes('NGỮ CẢNH') && !b.includes('CẦN SỬA'));
  assert.ok(b.includes("const head = '[MITI SỬA] Bạn sửa bản chép lời giọng nói của tôi."));
});
test('acc fix done logs cls and a muse outcome line for the dictation path only', () => {
  const f = cut('function accFixStart(', '// Chang 2: /llm/asr');
  assert.ok(f.includes("museOutcome(fs0.cls, st.museT"));
  assert.ok(f.includes("'dictation')"));
  assert.ok(f.includes("'cls', fs0.cls || '-'"));
});
