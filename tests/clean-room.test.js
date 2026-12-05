'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const FORBIDDEN_RE = new RegExp(
  ['wi' + 'spr', 'wi' + 'sprflow', 'ult' + 'imate', 'sen' + 'try'].join('|'),
  'i'
);

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '__pycache__', '.cache']);
const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.ico', '.icns', '.gif', '.webp',
  '.woff', '.woff2', '.ttf', '.eot',
  '.exe', '.dll', '.pyd', '.pyc', '.pyo', '.node', '.asar',
  '.wav', '.mp3', '.ogg', '.onnx', '.bin', '.sqlite', '.sqlite-wal', '.sqlite-shm',
]);

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function scanTree(baseDir, { includeTests = true } = {}) {
  const hits = [];
  for (const file of walkFiles(baseDir)) {
    const rel = path.relative(baseDir, file).replace(/\\/g, '/');
    if (!includeTests && (rel === 'tests' || rel.startsWith('tests/'))) continue;
    if (rel === 'ARCHITECTURE.md') continue; // Design doc describing isolation rules; not packaged in build.files
    // Check file and directory names themselves
    if (FORBIDDEN_RE.test(rel)) {
      hits.push({ file: rel, line: 0, match: rel.match(FORBIDDEN_RE)[0], kind: 'filename' });
    }
    const ext = path.extname(file).toLowerCase();
    if (BINARY_EXTS.has(ext)) continue;
    let content;
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = FORBIDDEN_RE.exec(lines[i]);
      if (m) {
        hits.push({
          file: rel,
          line: i + 1,
          match: m[0],
          snippet: lines[i].trim().slice(0, 140),
        });
      }
    }
  }
  return hits;
}

test('clean-room: standalone source tree has 0 forbidden references', () => {
  const hits = scanTree(ROOT, { includeTests: true });
  assert.deepEqual(hits, [], `Forbidden clean-room references found:\n${JSON.stringify(hits, null, 2)}`);
});

test('clean-room: package.json metadata uses standalone MiTi Flow identity', () => {
  const pkgPath = path.join(ROOT, 'package.json');
  assert.ok(fs.existsSync(pkgPath), 'package.json must exist');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, 'miti-flow');
  assert.equal(pkg.productName, 'MiTi Flow');
  assert.equal(pkg.build?.appId, 'vn.miti.flow');
  assert.equal(pkg.build?.productName, 'MiTi Flow');
  assert.equal(pkg.build?.win?.executableName, 'MiTi Flow');
  assert.equal(pkg.build?.nsis?.shortcutName, 'MiTi Flow');
  assert.equal(pkg.build?.nsis?.uninstallDisplayName, 'MiTi Flow');
  assert.equal(FORBIDDEN_RE.test(JSON.stringify(pkg)), false);
});

test('clean-room: packaged resources and extracted app.asar (when dist exists)', () => {
  const resDir = path.join(ROOT, 'dist', 'win-unpacked', 'resources');
  if (!fs.existsSync(resDir)) return; // Skipped before packaging; enforced by package-smoke.js

  const resHits = scanTree(resDir, { includeTests: false });
  assert.deepEqual(resHits, [], `Forbidden hits in dist/win-unpacked/resources:\n${JSON.stringify(resHits, null, 2)}`);

  const asarFile = path.join(resDir, 'app.asar');
  assert.ok(fs.existsSync(asarFile), 'dist/win-unpacked/resources/app.asar must exist');
  const asar = require('@electron/asar');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'miti-asar-scan-'));
  try {
    asar.extractAll(asarFile, tmpDir);
    const asarHits = scanTree(tmpDir, { includeTests: false });
    assert.deepEqual(asarHits, [], `Forbidden hits inside extracted app.asar:\n${JSON.stringify(asarHits, null, 2)}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
