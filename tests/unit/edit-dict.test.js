'use strict';
// extract_edited_words: client that gui {potential_words, candidates, source} va tu them accepted vao
// Tu dien. Backend chi loc rac (secretLike that, hotwordOk, stop-word, so don, trung). Offline, 0 luot Muse.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src/main/backend.js'), 'utf8');
function cut(re, end) { const a = src.search(re); assert.ok(a >= 0, String(re)); const b = src.indexOf(end, a); assert.ok(b > a); return src.slice(a, b); }
const secret = cut(/const ACC_SECRET_RE = /, '\nfunction hotwordOk');
const hot = cut(/function hotwordOk\(/, '\n// --- ACC-AX');
const stop = cut(/const STOP_WORDS = /, '\n// Muc dich'.replace('Muc dich', 'Mục đích'));
const handler = cut(/'\/llm\/extract_edited_words': async b => \{/, "  '/llm/voice_profile/latest'");
const ctx = { swapped: 0 };
vm.runInNewContext([secret, hot, stop,
  'function swapLearnSignal(b){swapped++;} function log(){}',
  'this.h = ({' + handler + '}) ["/llm/extract_edited_words"];'].join('\n'), ctx, { timeout: 1000 });
const run = async cands => Array.from((await ctx.h({ potential_words: [], candidates: cands, source: 'x' })).accepted_candidates);
test('giu ten rieng/thuat ngu, bo trung', async () => {
  assert.deepEqual(await run(['MiTi', 'Meet', 'meet', 'Google Meet']), ['MiTi', 'Meet', 'Google Meet']);
});
test('loc secretLike that (sk-, ghp_, chuoi dai 32+), URL, email, so don, stop-word', async () => {
  const out = await run(['sk-abcdefghijklmnop1234', 'ghp_' + 'a'.repeat(24), 'A'.repeat(40), // secret-guard:allow fake test fixture
    'https://x.com', 'a@b.com', '12345', 'the', 'và', 'ok1', 'Zed']);
  assert.deepEqual(out, ['ok1', 'Zed']);
});
test('bo qua phan tu khong phai chuoi/rong va chan o 15', async () => {
  assert.deepEqual(await run([null, 3, '  ', 'Alpha']), ['Alpha']);
  const many = Array.from({ length: 30 }, (_, i) => 'Word' + String.fromCharCode(97 + (i % 26)) + i);
  assert.equal((await run(many)).length, 15);
});
test('khong con nhanh swapDictLearn chet (client tu ghi Tu dien)', () => {
  assert.equal(/swapDictLearn/.test(src), false);
});
