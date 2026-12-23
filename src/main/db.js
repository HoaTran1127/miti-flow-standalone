'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_TEAM_ID = '00000000-0000-0000-0000-000000000000';

// [UI6TAB] Ba the prompt mac dinh cua tab "Bien doi & Prompt". `promptId` tro vao slot that
// trong prompt-overrides.json nen sua noi dung the = sua dung chuoi Muse nhan.
// `provider`/`model` la cho cam san Gemini (hien 'muse' la duong chay that).
const DEFAULT_PROMPT_CARDS = [
  {
    id: 'card-polish', title: 'Polish', kind: 'builtin', promptId: 'space2_full',
    body: '', provider: 'muse', model: null, shortcut: 'Win+Alt+1', enabled: true, sortOrder: 1,
  },
  {
    id: 'card-engineer', title: 'Kỹ Sư Prompt', kind: 'builtin', promptId: 'prompt_f10_full',
    body: '', provider: 'muse', model: null, shortcut: 'Win+Alt+2', enabled: true, sortOrder: 2,
  },
  {
    id: 'card-custom', title: 'Tự tạo', kind: 'custom', promptId: null,
    body: '', provider: 'muse', model: null, shortcut: null, enabled: true, sortOrder: 3,
  },
];

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS History (
  transcriptEntityId TEXT PRIMARY KEY NOT NULL,
  asrText TEXT,
  formattedText TEXT,
  editedText TEXT,
  pastedText TEXT,
  timestamp TEXT NOT NULL,
  audio BLOB,
  status TEXT NOT NULL DEFAULT 'raw_transcript',
  app TEXT,
  url TEXT,
  e2eLatency REAL,
  duration REAL,
  speechDuration REAL,
  numWords INTEGER DEFAULT 0,
  numWordsCorrected INTEGER DEFAULT 0,
  numDictionaryReplacements INTEGER DEFAULT 0,
  language TEXT,
  detectedLanguage TEXT,
  micDevice TEXT,
  transcriptCommand TEXT,
  personalizationStyleSettings TEXT,
  isArchived INTEGER NOT NULL DEFAULT 0,
  usedFallbackAsr INTEGER NOT NULL DEFAULT 0,
  needsUploading INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_history_timestamp ON History(timestamp DESC, isArchived, status);
CREATE INDEX IF NOT EXISTS idx_history_app_stats ON History(app, numWords, timestamp) WHERE status != 'no_audio' AND numWords > 0;

CREATE TABLE IF NOT EXISTS Dictionary (
  id TEXT PRIMARY KEY NOT NULL,
  phrase TEXT NOT NULL,
  replacement TEXT,
  teamDictionaryId TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  lastUsed TEXT,
  frequencyUsed INTEGER NOT NULL DEFAULT 0,
  manualEntry INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT NOT NULL,
  modifiedAt TEXT NOT NULL,
  isDeleted INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  isSnippet INTEGER NOT NULL DEFAULT 0,
  isStarred INTEGER NOT NULL DEFAULT 0,
  UNIQUE (phrase, teamDictionaryId)
);
CREATE INDEX IF NOT EXISTS idx_dictionary_active ON Dictionary(isDeleted, isSnippet, modifiedAt DESC);

CREATE TABLE IF NOT EXISTS UserContext (
  id INTEGER PRIMARY KEY,
  writingSamples TEXT,
  polishPrompts TEXT,
  modifiedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS Polish (
  id TEXT PRIMARY KEY NOT NULL,
  polishInitialText TEXT,
  polishedText TEXT,
  polishInitialWordCount INTEGER,
  polishedWordCount INTEGER,
  app TEXT,
  processingTime REAL,
  status TEXT,
  polishUndone INTEGER DEFAULT 0,
  instruction TEXT,
  usedProvider TEXT,
  promptName TEXT,
  shortcutKey TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS UserVoicePreferences (
  id TEXT PRIMARY KEY NOT NULL,
  preference TEXT NOT NULL,
  filter TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS AppMeta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

-- [UI6TAB] The prompt cua tab "Bien doi & Prompt". Moi the la mot prompt doc lap:
--   kind='builtin' -> promptId tro vao slot that trong prompt-overrides.json (Polish = space2_full,
--                     Ky Su Prompt = prompt_f10_full); cot body giu ban sao da sua de hien thi.
--   kind='custom'  -> body la noi dung that cua the do.
-- provider/model la cho cam san luong Gemini: hien tai 'muse' la duong chay that, 'gemini' la slot
-- de sau nay goi Gemini viet/toi uu prompt ma khong phai doi schema.
CREATE TABLE IF NOT EXISTS PromptCard (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'custom',
  promptId TEXT,
  body TEXT,
  provider TEXT NOT NULL DEFAULT 'muse',
  model TEXT,
  shortcut TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  sortOrder INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT NOT NULL,
  modifiedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_promptcard_order ON PromptCard(sortOrder, createdAt);
`;

function toBoolInt(val, fallback = 0) {
  if (val === undefined || val === null) return fallback;
  return val ? 1 : 0;
}

function toFiniteOrNull(val) {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function toIntOrZero(val) {
  return typeof val === 'number' && Number.isFinite(val) ? Math.trunc(val) : 0;
}

function jsonText(val) {
  if (val == null) return null;
  if (typeof val === 'string') return val;
  try { return JSON.stringify(val); } catch { return null; }
}

function parseJsonSafe(val) {
  if (val == null || val === '') return null;
  if (typeof val !== 'string') return val;
  try { return JSON.parse(val); } catch { return null; }
}

class MitiDatabase {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.db = null;
    this._stmts = new Map();
  }

  open() {
    if (this.db) return this;
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA_SQL);
    this.ensurePromptCards();
    return this;
  }

  // Tao 3 the prompt mac dinh neu bang con rong. Chay o ca luc open() nen bat ky consumer nao
  // (app that hay harness) cung thay du the builtin, khong phu thuoc thu tu khoi tao IPC.
  ensurePromptCards() {
    try {
      const n = this._stmt('SELECT COUNT(*) AS n FROM PromptCard').get();
      if (n && Number(n.n) > 0) return 0;
      for (const c of DEFAULT_PROMPT_CARDS) this.upsertPromptCard(c);
      return DEFAULT_PROMPT_CARDS.length;
    } catch { return 0; }
  }

  _stmt(sql) {
    if (!this.db) throw new Error('miti.sqlite is not open');
    let s = this._stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this._stmts.set(sql, s);
    }
    return s;
  }

  isOpen() {
    return !!this.db;
  }

  integrityCheck() {
    if (!this.db) return 'closed';
    const row = this._stmt('PRAGMA integrity_check').get();
    return row ? row.integrity_check : 'unknown';
  }

  // ---------------- History ----------------

  insertHistory(row) {
    const now = new Date().toISOString();
    const id = String(row.transcriptEntityId || crypto.randomUUID());
    const audio = Buffer.isBuffer(row.audio)
      ? row.audio
      : (row.audio instanceof Uint8Array ? Buffer.from(row.audio) : null);

    this._stmt(`
      INSERT INTO History (
        transcriptEntityId, asrText, formattedText, editedText, pastedText,
        timestamp, audio, status, app, url, e2eLatency, duration, speechDuration,
        numWords, numWordsCorrected, numDictionaryReplacements, language, detectedLanguage,
        micDevice, transcriptCommand, personalizationStyleSettings, isArchived,
        usedFallbackAsr, needsUploading
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
      ON CONFLICT(transcriptEntityId) DO UPDATE SET
        asrText = COALESCE(excluded.asrText, History.asrText),
        formattedText = COALESCE(excluded.formattedText, History.formattedText),
        editedText = COALESCE(excluded.editedText, History.editedText),
        pastedText = COALESCE(excluded.pastedText, History.pastedText),
        audio = COALESCE(excluded.audio, History.audio),
        status = excluded.status,
        app = COALESCE(excluded.app, History.app),
        url = COALESCE(excluded.url, History.url),
        e2eLatency = COALESCE(excluded.e2eLatency, History.e2eLatency),
        duration = COALESCE(excluded.duration, History.duration),
        speechDuration = COALESCE(excluded.speechDuration, History.speechDuration),
        numWords = excluded.numWords,
        numWordsCorrected = excluded.numWordsCorrected,
        numDictionaryReplacements = excluded.numDictionaryReplacements,
        language = COALESCE(excluded.language, History.language),
        detectedLanguage = COALESCE(excluded.detectedLanguage, History.detectedLanguage),
        micDevice = COALESCE(excluded.micDevice, History.micDevice),
        transcriptCommand = COALESCE(excluded.transcriptCommand, History.transcriptCommand),
        personalizationStyleSettings = COALESCE(excluded.personalizationStyleSettings, History.personalizationStyleSettings),
        isArchived = excluded.isArchived,
        usedFallbackAsr = excluded.usedFallbackAsr,
        needsUploading = excluded.needsUploading
    `).run(
      id,
      row.asrText ?? null,
      row.formattedText ?? null,
      row.editedText ?? null,
      row.pastedText ?? null,
      String(row.timestamp || now),
      audio,
      String(row.status || 'raw_transcript'),
      row.app ?? null,
      row.url ?? null,
      toFiniteOrNull(row.e2eLatency),
      toFiniteOrNull(row.duration),
      toFiniteOrNull(row.speechDuration),
      toIntOrZero(row.numWords),
      toIntOrZero(row.numWordsCorrected),
      toIntOrZero(row.numDictionaryReplacements),
      row.language ?? null,
      row.detectedLanguage ?? null,
      row.micDevice ?? null,
      row.transcriptCommand ?? null,
      jsonText(row.personalizationStyleSettings),
      toBoolInt(row.isArchived, 0),
      toBoolInt(row.usedFallbackAsr, 0),
      toBoolInt(row.needsUploading, 0),
    );
    return id;
  }

  // [HIST-CAP] Lịch sử chỉ giữ N mục chữ gần nhất (mặc định 30). Mục cũ hơn bị xoá ngay khi có bản ghi mới;
  // dùng rowid để hoà thứ tự khi nhiều dòng cùng timestamp.
  trimHistory(max = 30) {
    const cap = Math.max(1, Math.trunc(Number(max) || 30));
    const res = this._stmt(`
      DELETE FROM History WHERE transcriptEntityId NOT IN (
        SELECT transcriptEntityId FROM History ORDER BY timestamp DESC, rowid DESC LIMIT ?
      )
    `).run(cap);
    return res.changes;
  }

  updateHistoryCorrection(transcriptEntityId, { status = 'formatted', formattedText, pastedText, numWordsCorrected } = {}) {
    const corr = Number.isFinite(numWordsCorrected) ? Math.trunc(numWordsCorrected) : null;
    const res = this._stmt(`
      UPDATE History
      SET status = ?,
          formattedText = COALESCE(?, formattedText),
          pastedText = CASE WHEN ? IS NOT NULL THEN ? ELSE pastedText END,
          numWordsCorrected = COALESCE(?, numWordsCorrected)
      WHERE transcriptEntityId = ?
    `).run(
      String(status),
      formattedText ?? null,
      pastedText === undefined ? null : (pastedText ?? null),
      pastedText === undefined ? null : (pastedText ?? null),
      corr,
      String(transcriptEntityId),
    );
    return res.changes > 0;
  }

  updateHistoryEdited(transcriptEntityId, editedText) {
    const res = this._stmt(`
      UPDATE History SET editedText = ? WHERE transcriptEntityId = ?
    `).run(editedText ?? null, String(transcriptEntityId));
    return res.changes > 0;
  }

  listHistory({ limit = 50, offset = 0, search = '', archived, includeArchived = false } = {}) {
    const lim = Math.max(1, Math.min(500, Number(limit) || 50));
    const off = Math.max(0, Number(offset) || 0);
    const q = String(search || '').trim();
    const where = [];
    const params = [];
    if (archived === true) where.push('isArchived = 1');
    else if (archived === false || !includeArchived) where.push('isArchived = 0');
    if (q) {
      where.push('(formattedText LIKE ? OR asrText LIKE ? OR editedText LIKE ? OR app LIKE ?)');
      const pat = `%${q}%`;
      params.push(pat, pat, pat, pat);
    }
    const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this._stmt(`
      SELECT
        transcriptEntityId, asrText, formattedText, editedText, pastedText,
        timestamp, (audio IS NOT NULL) AS hasAudio, status, app, url,
        e2eLatency, duration, speechDuration, numWords, numWordsCorrected,
        numDictionaryReplacements, language, detectedLanguage, micDevice,
        transcriptCommand, personalizationStyleSettings, isArchived,
        usedFallbackAsr, needsUploading
      FROM History
      ${whereClause}
      ORDER BY timestamp DESC
      LIMIT ? OFFSET ?
    `).all(...params, lim, off);
    return rows.map(r => ({
      ...r,
      hasAudio: Boolean(r.hasAudio),
      isArchived: Boolean(r.isArchived),
      usedFallbackAsr: Boolean(r.usedFallbackAsr),
      needsUploading: Boolean(r.needsUploading),
      personalizationStyleSettings: parseJsonSafe(r.personalizationStyleSettings),
    }));
  }

  getHistoryById(transcriptEntityId) {
    const r = this._stmt(`
      SELECT
        transcriptEntityId, asrText, formattedText, editedText, pastedText,
        timestamp, (audio IS NOT NULL) AS hasAudio, status, app, url,
        e2eLatency, duration, speechDuration, numWords, numWordsCorrected,
        numDictionaryReplacements, language, detectedLanguage, micDevice,
        transcriptCommand, personalizationStyleSettings, isArchived,
        usedFallbackAsr, needsUploading
      FROM History
      WHERE transcriptEntityId = ?
    `).get(String(transcriptEntityId));
    if (!r) return null;
    return {
      ...r,
      hasAudio: Boolean(r.hasAudio),
      isArchived: Boolean(r.isArchived),
      usedFallbackAsr: Boolean(r.usedFallbackAsr),
      needsUploading: Boolean(r.needsUploading),
      personalizationStyleSettings: parseJsonSafe(r.personalizationStyleSettings),
    };
  }

  getHistoryAudio(transcriptEntityId) {
    const r = this._stmt('SELECT audio FROM History WHERE transcriptEntityId = ?').get(String(transcriptEntityId));
    if (!r || !r.audio) return null;
    return Buffer.isBuffer(r.audio) ? r.audio : Buffer.from(r.audio);
  }

  setHistoryArchived(transcriptEntityId, archived) {
    const res = this._stmt('UPDATE History SET isArchived = ? WHERE transcriptEntityId = ?')
      .run(archived ? 1 : 0, String(transcriptEntityId));
    return res.changes > 0;
  }

  deleteHistory(transcriptEntityId) {
    const res = this._stmt('DELETE FROM History WHERE transcriptEntityId = ?')
      .run(String(transcriptEntityId));
    return res.changes > 0;
  }

  deleteAllHistory() {
    const res = this._stmt('DELETE FROM History').run();
    return res.changes;
  }

  purgeOldAudio(days = 14) {
    const cutoff = new Date(Date.now() - Math.max(1, Number(days) || 14) * 86400000).toISOString();
    const res = this._stmt('UPDATE History SET audio = NULL WHERE audio IS NOT NULL AND timestamp < ?').run(cutoff);
    return res.changes;
  }

  listHistoryForStats() {
    return this._stmt(`
      SELECT
        transcriptEntityId, timestamp, app, url, duration, speechDuration,
        numWords, numWordsCorrected, numDictionaryReplacements,
        personalizationStyleSettings, status
      FROM History
      WHERE status != 'no_audio'
      ORDER BY timestamp ASC
    `).all().map(r => ({
      ...r,
      platform: 'desktop',
      personalizationStyleSettings: parseJsonSafe(r.personalizationStyleSettings),
    }));
  }

  // ---------------- Dictionary ----------------

  listDictionary({ includeDeleted = false, isSnippet = null } = {}) {
    const where = [];
    const params = [];
    if (!includeDeleted) where.push('isDeleted = 0');
    if (isSnippet !== null && isSnippet !== undefined) {
      where.push('isSnippet = ?');
      params.push(isSnippet ? 1 : 0);
    }
    const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return this._stmt(`
      SELECT id, phrase, replacement, teamDictionaryId, lastUsed, frequencyUsed,
             manualEntry, createdAt, modifiedAt, isDeleted, source, isSnippet, isStarred
      FROM Dictionary
      ${whereClause}
      ORDER BY isStarred DESC, frequencyUsed DESC, modifiedAt DESC
    `).all(...params).map(r => ({
      ...r,
      manualEntry: Boolean(r.manualEntry),
      isDeleted: Boolean(r.isDeleted),
      isSnippet: Boolean(r.isSnippet),
      isStarred: Boolean(r.isStarred),
    }));
  }

  upsertDictionary(item) {
    const now = new Date().toISOString();
    const phrase = String(item.phrase || item.word || '').trim();
    if (!phrase) throw new Error('Dictionary phrase is required');
    const teamDictionaryId = String(item.teamDictionaryId || DEFAULT_TEAM_ID);
    const existing = item.id
      ? this._stmt('SELECT * FROM Dictionary WHERE id = ?').get(String(item.id))
      : this._stmt('SELECT * FROM Dictionary WHERE phrase = ? AND teamDictionaryId = ?').get(phrase, teamDictionaryId);

    const id = existing ? existing.id : String(item.id || crypto.randomUUID());
    this._stmt(`
      INSERT INTO Dictionary (
        id, phrase, replacement, teamDictionaryId, lastUsed, frequencyUsed,
        manualEntry, createdAt, modifiedAt, isDeleted, source, isSnippet, isStarred
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(phrase, teamDictionaryId) DO UPDATE SET
        replacement = excluded.replacement,
        lastUsed = COALESCE(excluded.lastUsed, Dictionary.lastUsed),
        frequencyUsed = excluded.frequencyUsed,
        manualEntry = excluded.manualEntry,
        modifiedAt = excluded.modifiedAt,
        isDeleted = excluded.isDeleted,
        source = COALESCE(excluded.source, Dictionary.source),
        isSnippet = excluded.isSnippet,
        isStarred = excluded.isStarred
    `).run(
      id,
      phrase,
      item.replacement !== undefined ? item.replacement : (existing ? existing.replacement : null),
      teamDictionaryId,
      item.lastUsed !== undefined ? item.lastUsed : (existing ? existing.lastUsed : null),
      item.frequencyUsed !== undefined ? toIntOrZero(item.frequencyUsed) : (existing ? existing.frequencyUsed : 0),
      item.manualEntry !== undefined ? toBoolInt(item.manualEntry, 1) : (existing ? existing.manualEntry : 1),
      existing ? existing.createdAt : String(item.createdAt || now),
      String(item.modifiedAt || now),
      item.isDeleted !== undefined ? toBoolInt(item.isDeleted, 0) : 0,
      item.source !== undefined ? item.source : (existing ? existing.source : 'manual'),
      item.isSnippet !== undefined ? toBoolInt(item.isSnippet, 0) : (existing ? existing.isSnippet : 0),
      item.isStarred !== undefined ? toBoolInt(item.isStarred, 0) : (existing ? existing.isStarred : 0),
    );
    return this._stmt('SELECT * FROM Dictionary WHERE id = ?').get(id);
  }

  deleteDictionary(id, hard = false) {
    if (hard) {
      return this._stmt('DELETE FROM Dictionary WHERE id = ?').run(String(id)).changes > 0;
    }
    return this._stmt('UPDATE Dictionary SET isDeleted = 1, modifiedAt = ? WHERE id = ?')
      .run(new Date().toISOString(), String(id)).changes > 0;
  }

  starDictionary(id, starred) {
    return this._stmt('UPDATE Dictionary SET isStarred = ?, modifiedAt = ? WHERE id = ?')
      .run(starred ? 1 : 0, new Date().toISOString(), String(id)).changes > 0;
  }

  incrementDictionaryUsage(phrase, teamDictionaryId = DEFAULT_TEAM_ID) {
    const now = new Date().toISOString();
    return this._stmt(`
      UPDATE Dictionary
      SET frequencyUsed = frequencyUsed + 1, lastUsed = ?, modifiedAt = ?
      WHERE phrase = ? AND teamDictionaryId = ? AND isDeleted = 0
    `).run(now, now, String(phrase), String(teamDictionaryId)).changes > 0;
  }

  // ---------------- PromptCard (tab "Biến đổi & Prompt") ----------------

  listPromptCards() {
    return this._stmt(`
      SELECT id, title, kind, promptId, body, provider, model, shortcut,
             enabled, sortOrder, createdAt, modifiedAt
      FROM PromptCard
      ORDER BY sortOrder ASC, createdAt ASC
    `).all().map(r => ({
      ...r,
      enabled: Boolean(r.enabled),
      builtin: r.kind === 'builtin',
      provider: r.provider || 'muse',
    }));
  }

  upsertPromptCard(item) {
    const now = new Date().toISOString();
    const id = String((item && item.id) || crypto.randomUUID());
    const existing = this._stmt('SELECT * FROM PromptCard WHERE id = ?').get(id);
    const title = String((item && item.title) || (existing && existing.title) || 'Thẻ prompt').trim() || 'Thẻ prompt';
    const kind = String((item && item.kind) || (existing && existing.kind) || 'custom');
    const provider = String((item && item.provider) || (existing && existing.provider) || 'muse') === 'gemini' ? 'gemini' : 'muse';
    const body = item && item.body !== undefined ? String(item.body) : (existing ? existing.body : '');
    const promptId = item && item.promptId !== undefined ? item.promptId : (existing ? existing.promptId : null);
    const model = item && item.model !== undefined ? item.model : (existing ? existing.model : null);
    const shortcut = item && item.shortcut !== undefined ? item.shortcut : (existing ? existing.shortcut : null);
    const enabled = item && item.enabled !== undefined ? toBoolInt(item.enabled, 1) : (existing ? existing.enabled : 1);
    const sortOrder = item && item.sortOrder !== undefined
      ? toIntOrZero(item.sortOrder)
      : (existing ? existing.sortOrder : (this.listPromptCards().length + 1));

    this._stmt(`
      INSERT INTO PromptCard (
        id, title, kind, promptId, body, provider, model, shortcut,
        enabled, sortOrder, createdAt, modifiedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        kind = excluded.kind,
        promptId = excluded.promptId,
        body = excluded.body,
        provider = excluded.provider,
        model = excluded.model,
        shortcut = excluded.shortcut,
        enabled = excluded.enabled,
        sortOrder = excluded.sortOrder,
        modifiedAt = excluded.modifiedAt
    `).run(
      id, title, kind, promptId, body, provider, model, shortcut,
      enabled, sortOrder,
      existing ? existing.createdAt : String((item && item.createdAt) || now),
      now,
    );
    const row = this._stmt('SELECT * FROM PromptCard WHERE id = ?').get(id);
    return row ? { ...row, enabled: Boolean(row.enabled), builtin: row.kind === 'builtin' } : null;
  }

  deletePromptCard(id) {
    return this._stmt('DELETE FROM PromptCard WHERE id = ? AND kind != ?')
      .run(String(id), 'builtin').changes > 0;
  }

  // ---------------- UserContext ----------------

  getUserContext() {
    const row = this._stmt('SELECT writingSamples, polishPrompts, modifiedAt FROM UserContext WHERE id = 1').get();
    if (!row) return { writingSamples: null, polishPrompts: null, modifiedAt: null };
    return {
      writingSamples: parseJsonSafe(row.writingSamples),
      polishPrompts: parseJsonSafe(row.polishPrompts),
      modifiedAt: row.modifiedAt,
    };
  }

  saveUserContext({ writingSamples, polishPrompts }) {
    const existing = this._stmt('SELECT writingSamples, polishPrompts FROM UserContext WHERE id = 1').get();
    const now = new Date().toISOString();
    const ws = writingSamples !== undefined ? jsonText(writingSamples) : (existing ? existing.writingSamples : null);
    const pp = polishPrompts !== undefined ? jsonText(polishPrompts) : (existing ? existing.polishPrompts : null);
    this._stmt(`
      INSERT INTO UserContext (id, writingSamples, polishPrompts, modifiedAt)
      VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        writingSamples = excluded.writingSamples,
        polishPrompts = excluded.polishPrompts,
        modifiedAt = excluded.modifiedAt
    `).run(ws, pp, now);
    return this.getUserContext();
  }

  // ---------------- Polish ----------------

  insertPolish(row) {
    const now = new Date().toISOString();
    const id = String(row.id || crypto.randomUUID());
    this._stmt(`
      INSERT INTO Polish (
        id, polishInitialText, polishedText, polishInitialWordCount, polishedWordCount,
        app, processingTime, status, polishUndone, instruction, usedProvider,
        promptName, shortcutKey, createdAt, updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      row.polishInitialText ?? null,
      row.polishedText ?? null,
      row.polishInitialWordCount ?? null,
      row.polishedWordCount ?? null,
      row.app ?? null,
      toFiniteOrNull(row.processingTime),
      row.status ?? null,
      toBoolInt(row.polishUndone, 0),
      row.instruction ?? null,
      row.usedProvider ?? null,
      row.promptName ?? null,
      row.shortcutKey ?? null,
      String(row.createdAt || now),
      String(row.updatedAt || now),
    );
    return id;
  }

  // ---------------- UserVoicePreferences ----------------

  listVoicePreferences() {
    return this._stmt('SELECT * FROM UserVoicePreferences ORDER BY createdAt DESC').all();
  }

  saveVoicePreference(item) {
    const now = new Date().toISOString();
    const id = String(item.id || crypto.randomUUID());
    this._stmt(`
      INSERT INTO UserVoicePreferences (id, preference, filter, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        preference = excluded.preference,
        filter = excluded.filter,
        updatedAt = excluded.updatedAt
    `).run(id, String(item.preference || ''), item.filter ?? null, String(item.createdAt || now), now);
    return id;
  }

  // ---------------- AppMeta ----------------

  getMeta(key, fallback = null) {
    const row = this._stmt('SELECT value FROM AppMeta WHERE key = ?').get(String(key));
    return row ? row.value : fallback;
  }

  setMeta(key, value) {
    this._stmt(`
      INSERT INTO AppMeta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(String(key), String(value));
  }

  // ---------------- Legacy history import (read-only) ----------------

  // Tim file flow.sqlite cua ban cu: uu tien MITI_LEGACY_DB, sau do quet mot cap trong %APPDATA%.
  // Co y KHONG hard-code ten thu muc ban cu trong ma nguon (clean-room: 0 dau vet ban cu).
  static findLegacyFlowDb(appDataDir = process.env.APPDATA || '') {
    const envPath = process.env.MITI_LEGACY_DB;
    if (envPath && fs.existsSync(envPath)) return envPath;
    if (!appDataDir) return null;
    let best = null;
    let bestMtime = -1;
    try {
      for (const name of fs.readdirSync(appDataDir)) {
        if (name === 'MiTi Flow') continue;
        const cand = path.join(appDataDir, name, 'flow.sqlite');
        try {
          const st = fs.statSync(cand);
          if (st.isFile() && st.size > 0 && st.mtimeMs > bestMtime) { best = cand; bestMtime = st.mtimeMs; }
        } catch {}
      }
    } catch {}
    return best;
  }

  // Nhap lich su tu flow.sqlite cua ban cu. CHI DOC file nguon (readOnly), khong ghi/xoa.
  // Tra ve { ok, source, read, inserted, skipped } hoac { ok:false, error }.
  importLegacyHistory(legacyPath = null, { limit = 20000 } = {}) {
    const src = legacyPath || MitiDatabase.findLegacyFlowDb();
    if (!src) return { ok: false, error: 'legacy-db-not-found' };
    if (!fs.existsSync(src)) return { ok: false, error: 'legacy-db-missing', source: src };
    let legacy = null;
    try {
      legacy = new DatabaseSync(src, { readOnly: true });
    } catch (e) {
      return { ok: false, error: 'open-failed', source: src, detail: String((e && e.message) || e) };
    }
    try {
      let cols = [];
      try {
        cols = legacy.prepare('PRAGMA table_info(History)').all().map(r => r.name);
      } catch {
        return { ok: false, error: 'no-history-table', source: src };
      }
      if (!cols.length) return { ok: false, error: 'no-history-table', source: src };

      const has = (c) => cols.includes(c);
      const pick = (r, c, d = null) => (has(c) && r[c] !== undefined ? r[c] : d);
      const order = has('timestamp') ? ' ORDER BY timestamp DESC' : '';
      const rows = legacy.prepare(`SELECT * FROM History${order} LIMIT ${Math.max(1, Math.trunc(limit))}`).all();

      let inserted = 0;
      let skipped = 0;
      const run = this.db.prepare('SELECT 1 AS x FROM History WHERE transcriptEntityId = ?');
      for (const r of rows) {
        const id = pick(r, 'transcriptEntityId');
        if (!id) { skipped++; continue; }
        if (run.get(String(id))) { skipped++; continue; }
        this.insertHistory({
          transcriptEntityId: String(id),
          asrText: pick(r, 'asrText'),
          formattedText: pick(r, 'formattedText'),
          editedText: pick(r, 'editedText'),
          pastedText: pick(r, 'pastedText'),
          timestamp: pick(r, 'timestamp') || new Date().toISOString(),
          audio: has('audio') && r.audio ? Buffer.from(r.audio) : null,
          status: pick(r, 'status', 'raw_transcript'),
          app: pick(r, 'app'),
          url: pick(r, 'url'),
          e2eLatency: pick(r, 'e2eLatency'),
          duration: pick(r, 'duration'),
          speechDuration: pick(r, 'speechDuration'),
          numWords: pick(r, 'numWords', 0),
          numWordsCorrected: pick(r, 'numWordsCorrected', 0),
          numDictionaryReplacements: pick(r, 'numDictionaryReplacements', 0),
          language: pick(r, 'language'),
          detectedLanguage: pick(r, 'detectedLanguage'),
          micDevice: pick(r, 'micDevice'),
          transcriptCommand: pick(r, 'transcriptCommand'),
          personalizationStyleSettings: pick(r, 'personalizationStyleSettings'),
          isArchived: pick(r, 'isArchived', 0),
          usedFallbackAsr: pick(r, 'usedFallbackAsr', 0),
          needsUploading: 0,
        });
        inserted++;
      }
      // [HIST-CAP] Nhập hàng loạt từ bản cũ cũng tuân giới hạn 30 mục gần nhất.
      const trimmed = this.trimHistory(30);
      return { ok: true, source: src, read: rows.length, inserted, skipped, trimmed };
    } catch (e) {
      return { ok: false, error: 'import-failed', source: src, detail: String((e && e.message) || e) };
    } finally {
      try { legacy.close(); } catch {}
    }
  }

  // ---------------- Graceful Shutdown ----------------

  closeGracefully() {
    if (!this.db) return false;
    try {
      this._stmts.clear();
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {}
    try {
      this.db.close();
    } finally {
      this.db = null;
    }
    return true;
  }
}

module.exports = { MitiDatabase, DEFAULT_TEAM_ID, SCHEMA_SQL, DEFAULT_PROMPT_CARDS };
