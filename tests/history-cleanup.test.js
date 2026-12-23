'use strict';
// [HIST-CAP]/[HIST-CLEAN] Lịch sử đọc chính tả:
//   - SQLite không giữ âm thanh (audio = null -> hasAudio = false).
//   - Chỉ giữ 30 mục chữ gần nhất, mục cũ bị xoá khi có bản ghi mới.
//   - Riêng tư / câu rỗng không ghi lịch sử.
//   - Hub có nút "Xóa tất cả" đầu danh sách, ẩn "Nghe lại" khi không có audio.
// Chạy: node --test tests/history-cleanup.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { MitiDatabase } = require('../src/main/db');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

function makeTempDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miti-hist-test-'));
  const db = new MitiDatabase(path.join(dir, 'miti.sqlite')).open();
  t.after(() => {
    try { db.closeGracefully(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

const row = (i, ts) => ({
  transcriptEntityId: 'h-' + i,
  asrText: 'cau ' + i,
  formattedText: 'Câu ' + i + '.',
  timestamp: ts,
  audio: null,
  status: 'formatted',
  numWords: 2,
});

test('history: khong luu audio -> hasAudio=false, getHistoryAudio=null', (t) => {
  const db = makeTempDb(t);
  db.insertHistory(row(1, new Date().toISOString()));
  const list = db.listHistory();
  assert.equal(list.length, 1);
  assert.equal(list[0].hasAudio, false);
  assert.equal(db.getHistoryAudio('h-1'), null);
});

test('history: trim ve 30 muc gan nhat, xoa muc cu theo timestamp', (t) => {
  const db = makeTempDb(t);
  const base = Date.now();
  for (let i = 0; i < 35; i++) db.insertHistory(row(i, new Date(base + i * 1000).toISOString()));
  assert.equal(db.listHistory({ includeArchived: true }).length, 35);
  assert.equal(db.trimHistory(30), 5, 'phai xoa dung 5 muc cu');
  const kept = db.listHistory({ includeArchived: true });
  assert.equal(kept.length, 30);
  const ids = new Set(kept.map((h) => h.transcriptEntityId));
  for (let i = 0; i < 5; i++) assert.ok(!ids.has('h-' + i), 'muc cu h-' + i + ' phai bi xoa');
  assert.ok(ids.has('h-34'), 'muc moi nhat phai con');
  // Gọi lại khi đủ 30 không xoá gì.
  assert.equal(db.trimHistory(30), 0);
});

test('history: cung timestamp van giu thu tu rowid khi trim', (t) => {
  const db = makeTempDb(t);
  const ts = new Date().toISOString();
  for (let i = 0; i < 32; i++) db.insertHistory(row(i, ts));
  assert.equal(db.trimHistory(30), 2);
  const ids = new Set(db.listHistory({ includeArchived: true }).map((h) => h.transcriptEntityId));
  assert.ok(!ids.has('h-0') && !ids.has('h-1'));
  assert.ok(ids.has('h-31'));
});

test('history: cap duoi 1 van giu it nhat 1 muc', (t) => {
  const db = makeTempDb(t);
  db.insertHistory(row(1, new Date().toISOString()));
  db.insertHistory(row(2, new Date().toISOString()));
  assert.equal(db.trimHistory(-5), 1);
  assert.equal(db.listHistory({ includeArchived: true }).length, 1);
});

test('backend: ghi lich su khong audio, bo qua Rieng tu/rỗng, trim 30', () => {
  const src = read('src/main/backend.js');
  assert.match(src, /\[HIST-CLEAN\]/);
  // Khối insertHistory chỉ chạy khi có chữ và không Riêng tư.
  assert.match(src, /if \(numWords > 0 && !accIsPrivate\(\)\)\s*\{?[\s\S]{0,900}insertHistory\(\{/);
  assert.match(src, /audio: null/, 'khong duoc ghi BLOB am thanh vao lich su');
  assert.match(src, /trimHistory\(30\)/);
  // Không còn đường ghi audio cũ.
  assert.doesNotMatch(src, /insertHistory\(\{[\s\S]{0,600}audio:\s*(extra|wav|body\.audio|buf)/);
});

test('dictation page: nut Xoa tat ca o dau, An nghe lai khi khong co audio', () => {
  const src = read('src/renderer/hub/pages/dictation.js');
  assert.match(src, /miti-history-clear-all/);
  assert.match(src, /history:deleteAll/);
  assert.match(src, /miti-history-clear-confirm/);
  assert.match(src, /item\.hasAudio\s*&&\s*el\('button'[\s\S]{0,200}Nghe lại/);
  assert.match(src, /tối đa 30 mục gần nhất, không lưu âm thanh/);
  assert.doesNotMatch(src, /14 ngày/);
});

test('mic-coordinator: WAV chi trong bo nho, khong ghi file tam', () => {
  const src = read('src/main/mic-coordinator.js');
  assert.doesNotMatch(src, /writeFileSync\([^)]*\.wav/);
  assert.doesNotMatch(src, /createWriteStream\([^)]*\.wav/);
});
