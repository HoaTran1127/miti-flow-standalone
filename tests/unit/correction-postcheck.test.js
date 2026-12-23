'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../../src/main/backend.js'), 'utf8');
const ctx = {};
vm.runInNewContext(source.slice(source.indexOf('// >>> ACC_HELPERS'), source.indexOf('// <<< ACC_HELPERS')) +
  '\nthis.H = {correctionClean, correctionRejectWhy, parseFixReply, parsePromptModeReply};', ctx);
const H = ctx.H;

test('quick corrections accept missing, transposed and Telex letters', () => {
  for (const [before, after] of [['pomt', 'prompt'], ['suaw', 'sửa'], ['uua', 'UIA'], ['ai', 'AI'], ['api', 'API']]) {
    assert.equal(H.correctionRejectWhy(after, before), '', before);
    assert.equal(H.parseFixReply(JSON.stringify({ text: after }), before).text, after);
    assert.equal(H.parseFixReply(JSON.stringify({ text: after }), before).ok, true);
  }
});

test('quick corrections reject empty, refusal, chatbot residue and catastrophic loss', () => {
  for (const [candidate, original, why] of [
    ['', 'sua cau nay', 'empty'],
    ['Xin lỗi, tôi không thể giúp sửa đoạn này.', 'sua cau nay', 'refusal'],
    ["I'm sorry, I cannot help with that.", 'fix this sentence', 'refusal'],
    ['Tôi đã sửa chính tả như sau. Câu mới.', 'sua cau nay', 'chatbot'],
    ['OK', 'Tôi muốn sửa toàn bộ đoạn văn dài này nhưng vẫn giữ đủ các ý đã viết ở phần đầu và phần cuối.', 'truncated'],
    ['a\u0000b', 'ab', 'control'],
  ]) assert.equal(H.correctionRejectWhy(candidate, original), why);
});

test('quick corrections preserve URL, Windows/Unix/relative paths and backtick literals exactly', () => {
  for (const literal of [
    'https://example.com/a?x=1&y=2', 'www.example.com/a',
    'C:\\work\\draft.txt', 'C:/work/draft.txt', '"C:\\Program Files\\MiTi\\draft.txt"',
    '/workspace/draft.txt', './src/draft.js', '..\\src\\draft.js', 'src\\draft.js',
    '`api.call("v1")`', '`const x = 1;`',
  ]) {
    const original = 'mo ' + literal + ' de sua';
    assert.equal(H.correctionRejectWhy('Mở ' + literal + ' để sửa.', original), '', literal);
    assert.equal(H.correctionRejectWhy('Mở ' + literal.replace(/a|x|1|t/, 'z') + ' để sửa.', original), 'literal', literal);
    assert.equal(H.correctionRejectWhy('Mở để sửa.', original), 'literal', literal);
  }
  assert.equal(H.correctionRejectWhy('Mở https://example.com/ab', 'mo https://example.com/a'), 'literal');
  assert.equal(H.correctionRejectWhy('Mở [trang này](https://example.com/a).', 'mo https://example.com/a'), '');
  assert.equal(H.correctionRejectWhy('Mở https://example.com/a', 'mo https://example.com/a?'), 'literal');
});

test('known chatbot lead-ins are stripped; legitimate user labels stay intact', () => {
  assert.equal(H.correctionClean('Dưới đây là bản sửa: Tôi đang sửa.', 'toi dang sua'), 'Tôi đang sửa.');
  assert.equal(H.correctionClean('Here is the corrected text: I am writing.', 'i am writing'), 'I am writing.');
  assert.equal(H.correctionClean('Kết quả dự kiến của tôi là tốt.', 'ket qua du kien cua toi la tot'), 'Kết quả dự kiến của tôi là tốt.');
  assert.equal(H.correctionClean('Kết quả: đúng.', 'Kết quả: dung.'), 'Kết quả: đúng.');
  assert.equal(H.correctionClean('Kết quả: đúng.', 'ket qua dung'), 'Kết quả: đúng.');
  assert.equal(H.correctionRejectWhy('Xin lỗi, tôi không thể giúp.', 'xin loi toi khong the giup'), '');
  assert.equal(H.correctionClean('```text\nĐã sửa.\n```', 'da sua'), 'Đã sửa.');
});

test('prompt mode accepts expansion, many lines, new terminology and changed word structure', () => {
  const prompt = Array.from({ length: 40 }, (_, i) => '- Mục ' + i + ': ' + 'Nội dung prompt chi tiết. '.repeat(12).trimEnd()).join('\n');
  const result = H.parsePromptModeReply(JSON.stringify({ text: 'Dưới đây là prompt đã sửa: ' + prompt }), 'viết prompt');
  assert.equal(result.ok, true);
  assert.equal(result.text, prompt);
  assert.equal(H.parsePromptModeReply(JSON.stringify({ text: 'Mục tiêu mới với UIA.' }), 'suaw pomt').ok, true);
  for (const text of ['', 'Xin lỗi, tôi không thể giúp việc này.', 'Tôi đã sửa prompt cho bạn.'])
    assert.equal(H.parsePromptModeReply(JSON.stringify({ text }), 'viet prompt').ok, false);
});

test('no upper length or overlap threshold rejects a useful quick correction', () => {
  const text = 'Tôi muốn viết một prompt. '.repeat(250).trim();
  assert.equal(H.correctionRejectWhy(text, 'toi muon viet pomt'), '');
  assert.equal(H.parseFixReply(JSON.stringify({ text }), 'toi muon viet pomt').ok, true);
});

test('worker output capacity does not reinstate the former 4800-character content cap', () => {
  const worker = fs.readFileSync(path.join(__dirname, '../../src/workers/pin_worker.ps1'), 'utf8');
  assert.match(worker, /InlineReplacementLimit = 200000/);
});
