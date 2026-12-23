'use strict';

// Fix 4 regression: long Vietnamese no-diacritic replies must parse, plain-prose replies must be
// accepted as the corrected text (not PARSE_FALLBACK), real refusals stay MUSE_REFUSAL, and the
// Noise worker never closes a turn just because it saw >= 12 prose characters + a short silence.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..');
const backendFile = path.join(ROOT, 'src', 'main', 'backend.js');
const workerFile = path.join(ROOT, 'src', 'workers', 'muse-noise-worker.py');
const backendSource = fs.readFileSync(backendFile, 'utf8').replace(/\r\n/g, '\n');
const workerSource = fs.readFileSync(workerFile, 'utf8').replace(/\r\n/g, '\n');

// Cac ham trong backend.js deu o cot 0 va dong `}` cuoi ham cung o cot 0, nen cat theo
// dong dong-ngoac thay vi dem ngoac (regex nhu /^[{[]/u lam dem ngoac lech). Ham mot dong
// (museReplyClassOf/museClassError) dung ngay dong dau tien.
function extractFn(source, signature) {
  const at = source.indexOf(signature);
  assert.ok(at >= 0, 'missing ' + signature);
  const firstNl = source.indexOf('\n', at);
  const firstLine = source.slice(at, firstNl < 0 ? source.length : firstNl);
  let depth = 0;
  for (const ch of firstLine) {
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
  }
  if (depth === 0) return firstLine;
  const end = source.indexOf('\n}', at + signature.length);
  assert.ok(end > at, 'unbalanced ' + signature);
  return source.slice(at, end + 2);
}

function extractPy(source, signature) {
  const at = source.indexOf(signature);
  assert.ok(at >= 0, 'missing ' + signature);
  const rest = source.slice(at + signature.length);
  const next = rest.match(/\n(?=\S)/);
  return source.slice(at, at + signature.length + (next ? next.index : rest.length));
}

function loadParser() {
  const line = backendSource.split('\n').find(l => l.startsWith('const MUSE_REFUSAL_RE ='));
  assert.ok(line, 'MUSE_REFUSAL_RE not found');
  const pieces = [
    line,
    extractFn(backendSource, 'function correctionFold('),
    extractFn(backendSource, 'function correctionRefused('),
    extractFn(backendSource, 'function correctionClean('),
    extractFn(backendSource, 'function museReplyClassOf('),
    extractFn(backendSource, 'function museClassError('),
    extractFn(backendSource, 'function typingParseReply('),
  ];
  return vm.runInNewContext(
    '(function () { ' + pieces.join('\n') + '\n return { typingParseReply, correctionClean, correctionRefused }; })()',
    {},
    { filename: 'typingParseReply.js', timeout: 2000 },
  );
}

const P = loadParser();

test('parser: a long Vietnamese no-diacritic prose reply is accepted as corrected text', () => {
  const long = 'toi muon kiem tra ban sua cau tieng viet khong dau that dai de xem muse co cat mat chu nao khong va co tra ve dung cau hay khong';
  const r = P.typingParseReply(long, true, 'toi muon kiem tra ban sua cau tieng viet khong dau');
  assert.equal(JSON.stringify(r), JSON.stringify({ corrected: long }), 'plain prose must not be classified PARSE_FALLBACK');
});

test('parser: fenced JSON from Muse is cleaned and parsed', () => {
  const raw = '```json\n{"corrected":"Mình chưa kiểm tra xong."}\n```';
  const r = P.typingParseReply(raw, true, 'minh chua kiem tra xogn');
  assert.equal(JSON.stringify(r), JSON.stringify({ corrected: 'Mình chưa kiểm tra xong.' }));
});

test('parser: real refusals stay MUSE_REFUSAL, malformed JSON stays PARSE_FALLBACK', () => {
  assert.throws(() => P.typingParseReply('Xin lỗi, tôi không thể giúp việc này.', true, 'nội dung gốc'), e => e.museClass === 'MUSE_REFUSAL');
  assert.throws(() => P.typingParseReply('{"corrected": "abc', true, 'nội dung gốc'), e => e.museClass === 'PARSE_FALLBACK');
  assert.throws(() => P.typingParseReply('{"corrected": "abc', false, 'nội dung gốc'), e => !e.museClass);
});

test('parser: "Dưới đây là bản sửa:" lead-in is stripped before accepting prose', () => {
  const r = P.typingParseReply('Dưới đây là bản sửa: Mình đã xong.', true, 'minh da xong');
  assert.equal(JSON.stringify(r), JSON.stringify({ corrected: 'Mình đã xong.' }));
});

test('noise worker: prose >= 12 chars + short silence is NOT a completion signal', () => {
  const body = extractPy(workerSource, 'def _reply_complete(s):');
  assert.doesNotMatch(body, /len\(re\.sub|>= ?12|>=12/, 'the old ">= 12 chars => done" rule must be gone');
  assert.match(body, /DICT/, 'prompt end marker still closes a turn');
  assert.match(body, /json\.loads\(s\);return True/, 'fully closed JSON still closes a turn');
  assert.match(workerSource, /if name=='delta\.message_done':/);
});

test('noise worker: dirty channel is recycled once (fingerprint dropped) with a fixed code', () => {
  assert.match(workerSource, /fingerprint=None/, 'a broken reused session must not be reused again');
  assert.match(workerSource, /client\.close_soon=1/);
  assert.match(workerSource, /'code':code/, 'failure reports a fixed, content-free code');
});
