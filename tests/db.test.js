'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { MitiDatabase } = require('../src/main/db');

function makeTempDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miti-db-test-'));
  const dbPath = path.join(dir, 'miti.sqlite');
  const db = new MitiDatabase(dbPath).open();
  t.after(() => {
    try { db.closeGracefully(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, dbPath, db };
}

test('db: creates all 7 tables in WAL mode and passes integrity_check', (t) => {
  const { db } = makeTempDb(t);
  assert.equal(db.isOpen(), true);
  assert.equal(db.integrityCheck(), 'ok');

  const tables = db.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all()
    .map(r => r.name);
  for (const name of ['AppMeta', 'Dictionary', 'History', 'Polish', 'PromptCard', 'UserContext', 'UserVoicePreferences']) {
    assert.ok(tables.includes(name), `Missing table: ${name}`);
  }
  const mode = db.db.prepare('PRAGMA journal_mode;').get();
  assert.equal(mode.journal_mode.toLowerCase(), 'wal');
});

test('db: History CRUD, deferred correction, search, archive, and 14-day audio retention', (t) => {
  const { db } = makeTempDb(t);
  const wav = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'ascii');
  const oldTs = new Date(Date.now() - 20 * 86400000).toISOString();
  const newTs = new Date().toISOString();

  db.insertHistory({
    transcriptEntityId: 'h-old',
    asrText: 'xin chao the gioi',
    formattedText: 'Xin chào thế giới.',
    timestamp: oldTs,
    audio: wav,
    status: 'formatted',
    app: 'Telegram',
    numWords: 4,
    numWordsCorrected: 2,
    personalizationStyleSettings: { tone: 'casual' },
  });

  db.insertHistory({
    transcriptEntityId: 'h-new',
    asrText: 'ban nhap moi',
    timestamp: newTs,
    audio: wav,
    status: 'raw_transcript',
    app: 'Kiro',
    numWords: 3,
  });

  const list = db.listHistory();
  assert.equal(list.length, 2);
  assert.equal(list[0].transcriptEntityId, 'h-new');
  assert.equal(list[0].hasAudio, true);
  assert.deepEqual(list[1].personalizationStyleSettings, { tone: 'casual' });

  // Deferred correction update
  assert.equal(
    db.updateHistoryCorrection('h-new', {
      status: 'formatted',
      formattedText: 'Bản nháp mới.',
      pastedText: 'Bản nháp mới.',
      numWordsCorrected: 3,
    }),
    true
  );
  const updated = db.getHistoryById('h-new');
  assert.equal(updated.status, 'formatted');
  assert.equal(updated.formattedText, 'Bản nháp mới.');
  assert.equal(updated.numWordsCorrected, 3);

  // Edit tracking & search
  assert.equal(db.updateHistoryEdited('h-new', 'Bản nháp đã sửa.'), true);
  assert.equal(db.listHistory({ search: 'Telegram' }).length, 1);
  assert.equal(db.listHistory({ search: 'đã sửa' }).length, 1);

  // Audio retention (>14 days cleared, recent kept, row text preserved)
  const purged = db.purgeOldAudio(14);
  assert.equal(purged, 1);
  assert.equal(db.getHistoryAudio('h-old'), null);
  assert.equal(db.getHistoryById('h-old').formattedText, 'Xin chào thế giới.');
  assert.deepEqual(db.getHistoryAudio('h-new'), wav);

  // Archive & stats
  assert.equal(db.setHistoryArchived('h-old', true), true);
  assert.equal(db.listHistory().length, 1);
  assert.equal(db.listHistory({ archived: true }).length, 1);
  assert.equal(db.listHistoryForStats().length, 2);

  assert.equal(db.deleteHistory('h-old'), true);
  assert.equal(db.getHistoryById('h-old'), null);
  assert.equal(db.deleteAllHistory(), 1);
  assert.equal(db.listHistory({ includeArchived: true }).length, 0);
});

test('db: Dictionary upsert, uniqueness, star, usage count, soft/hard delete', (t) => {
  const { db } = makeTempDb(t);
  const row1 = db.upsertDictionary({ phrase: 'MiTi Flow', replacement: 'MiTi Flow', source: 'manual' });
  assert.equal(row1.phrase, 'MiTi Flow');

  // Upserting same phrase updates in place instead of duplicating
  const row2 = db.upsertDictionary({ phrase: 'MiTi Flow', replacement: 'MiTi Flow App' });
  assert.equal(row2.id, row1.id);
  assert.equal(row2.replacement, 'MiTi Flow App');

  db.upsertDictionary({ phrase: 'sig', replacement: 'Best regards', isSnippet: true });
  assert.equal(db.listDictionary({ isSnippet: false }).length, 1);
  assert.equal(db.listDictionary({ isSnippet: true }).length, 1);

  assert.equal(db.starDictionary(row1.id, true), true);
  assert.equal(db.incrementDictionaryUsage('MiTi Flow'), true);
  const active = db.listDictionary({ isSnippet: false });
  assert.equal(active[0].isStarred, true);
  assert.equal(active[0].frequencyUsed, 1);

  assert.equal(db.deleteDictionary(row1.id, false), true);
  assert.equal(db.listDictionary({ isSnippet: false }).length, 0);
  assert.equal(db.listDictionary({ includeDeleted: true, isSnippet: false }).length, 1);
  assert.equal(db.deleteDictionary(row1.id, true), true);
  assert.equal(db.listDictionary({ includeDeleted: true, isSnippet: false }).length, 0);
});

test('db: UserContext, Polish, UserVoicePreferences, AppMeta, and graceful WAL checkpoint close', (t) => {
  const { dbPath, db } = makeTempDb(t);
  const ctx = db.saveUserContext({ writingSamples: ['a', 'b'], polishPrompts: [{ name: 'p', text: 'x' }] });
  assert.deepEqual(ctx.writingSamples, ['a', 'b']);
  assert.deepEqual(db.getUserContext().polishPrompts, [{ name: 'p', text: 'x' }]);

  const pid = db.insertPolish({
    polishInitialText: 'chua sua',
    polishedText: 'Chưa sửa.',
    usedProvider: 'muse',
    status: 'completed',
  });
  assert.ok(pid);

  const vid = db.saveVoicePreference({ preference: 'Ngắn gọn', filter: 'Telegram' });
  assert.ok(vid);
  assert.equal(db.listVoicePreferences().length, 1);

  db.setMeta('schema_v', '1');
  assert.equal(db.getMeta('schema_v'), '1');

  assert.equal(db.closeGracefully(), true);
  assert.equal(db.isOpen(), false);

  const checkDb = new DatabaseSync(dbPath, { readOnly: true });
  const res = checkDb.prepare('PRAGMA integrity_check;').get();
  checkDb.close();
  assert.equal(res.integrity_check, 'ok');
});
