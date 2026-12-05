'use strict';
// [CHANG-3] Smoke test tren BAN DONG GOI THAT (dist\win-unpacked\MiTi Flow.exe).
//
// Phu:
//   1. Metadata file .exe (FileVersion / ProductName / CompanyName / OriginalFilename) sach.
//   2. Audit clean-room (ma nguon + resources\ + app.asar da giai nen).
//   3. Khoi dong that: /healthz 200, tray.loaded === true, pin/asr worker ready tu ban dong goi
//      (khong ENOENT / sai duong dan asar), khong tu mo cua so Web DOM Muse.
//   4. Che do Rieng tu: 0 request Muse/Gemini/Groq, chan /muse/job, /muse/show, chan Host/Origin
//      ngoai; sau do khoi phuc 'accurate'.
//   5. --quit-app: ma 0, dong cong 18620, 0 tien trinh mo coi, miti.sqlite nguyen ven (khong -wal/-shm).
//
// Chay: npm run test:package

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist');
const UNPACKED_DIR = path.join(DIST_DIR, 'win-unpacked');
const EXE_PATH = path.join(UNPACKED_DIR, 'MiTi Flow.exe');
const FORBIDDEN_RE = new RegExp(['wi' + 'spr', 'ult' + 'imate', 'sen' + 'try'].join('|'), 'i');

const log = (...a) => console.log('[package-smoke]', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Moi tien trinh con phai chay trong moi truong da go co cua shell.
function cleanEnv(extra) {
  const env = { ...process.env, ...(extra || {}) };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  return env;
}

function request(method, urlPath, { body, headers, timeoutMs = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1',
      port: 18620,
      path: urlPath,
      method,
      timeout: timeoutMs,
      headers: Object.assign(
        payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {},
        headers || {}
      ),
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', c => { raw += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch {}
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout ' + method + ' ' + urlPath)));
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitForHealthz(maxWaitMs = 45000) {
  const deadline = Date.now() + maxWaitMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const res = await request('GET', '/healthz', { timeoutMs: 1500 });
      if (res.status === 200 && res.json && res.json.status === 'ok') return res;
    } catch (e) { lastErr = e; }
    await sleep(500);
  }
  throw lastErr || new Error('healthz did not become ready');
}

async function waitForLog(logFile, patterns, maxWaitMs = 90000) {
  const deadline = Date.now() + maxWaitMs;
  let text = '';
  while (Date.now() < deadline) {
    try { text = fs.readFileSync(logFile, 'utf8'); } catch { text = ''; }
    if (patterns.every(p => p.test(text))) return text;
    await sleep(700);
  }
  return text;
}

// Dump moi tien trinh kem CommandLine roi loc o Node: ban than lenh PowerShell khong chua
// 'pin_worker.ps1' / 'asr_worker.py' nen khong tu khop chinh no.
function dumpProcesses() {
  try {
    const out = execFileSync('powershell.exe', [
      '-NoProfile', '-Command',
      'Get-CimInstance Win32_Process | Select-Object ProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress',
    ], { encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024, env: cleanEnv() });
    const parsed = JSON.parse(out || '[]');
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

function findOrphans() {
  const procs = dumpProcesses();
  const isMiti = p => String(p.ExecutablePath || '').toLowerCase() === EXE_PATH.toLowerCase();
  const isPin = p => /pin_worker\.ps1/i.test(String(p.CommandLine || ''));
  const isAsr = p => /asr_worker\.py|muse-noise-worker\.py|muse-noise-transport\.py/i.test(String(p.CommandLine || ''));
  return procs.filter(p => isMiti(p) || isPin(p) || isAsr(p))
    .map(p => ({ pid: p.ProcessId, name: p.Name, cmd: String(p.CommandLine || '').slice(0, 160) }));
}

function portListening() {
  try {
    const out = execFileSync('powershell.exe', [
      '-NoProfile', '-Command',
      '(Get-NetTCPConnection -LocalPort 18620 -State Listen -ErrorAction SilentlyContinue | Measure-Object).Count',
    ], { encoding: 'utf8', timeout: 15000, env: cleanEnv() });
    return Number(String(out).trim()) || 0;
  } catch {
    return 0;
  }
}

function exeMetadata() {
  const ps = `$v = (Get-Item -LiteralPath '${EXE_PATH.replace(/'/g, "''")}').VersionInfo; ` +
    `[pscustomobject]@{ FileVersion=$v.FileVersion; ProductVersion=$v.ProductVersion; ` +
    `ProductName=$v.ProductName; CompanyName=$v.CompanyName; ` +
    `OriginalFilename=$v.OriginalFilename; FileDescription=$v.FileDescription; ` +
    `LegalCopyright=$v.LegalCopyright; InternalName=$v.InternalName } | ConvertTo-Json -Compress`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps],
    { encoding: 'utf8', timeout: 20000, env: cleanEnv() });
  return JSON.parse(out);
}

function assertNoForbidden(label, value) {
  assert.equal(FORBIDDEN_RE.test(String(value || '')), false,
    `${label} must not contain legacy keywords, got: ${value}`);
}

(async () => {
  // ---------- 0. Hien dien artifact ----------
  log('checking build artifacts...');
  assert.ok(fs.existsSync(EXE_PATH), `Missing unpacked executable: ${EXE_PATH}`);
  const nsis = fs.readdirSync(DIST_DIR).filter(f => /^MiTi Flow Setup .*\.exe$/i.test(f));
  assert.ok(nsis.length >= 1, `Missing NSIS installer under ${DIST_DIR}`);
  const nsisPath = path.join(DIST_DIR, nsis[0]);
  log('exe:', EXE_PATH);
  log('nsis:', nsisPath);

  // ---------- 1. Metadata .exe ----------
  const meta = exeMetadata();
  log('exe metadata:', JSON.stringify(meta));
  for (const key of ['FileVersion', 'ProductVersion', 'ProductName', 'CompanyName',
    'OriginalFilename', 'FileDescription', 'LegalCopyright', 'InternalName']) {
    assertNoForbidden(`exe ${key}`, meta[key]);
  }
  assert.equal(meta.ProductName, 'MiTi Flow', `ProductName must be "MiTi Flow", got ${meta.ProductName}`);
  assert.match(String(meta.FileVersion || ''), /^\d+\.\d+\.\d+/, 'FileVersion must look like x.y.z');
  const original = String(meta.OriginalFilename || '');
  assert.ok(original === '' || /^MiTi Flow\.exe$/i.test(original),
    `OriginalFilename must be empty or "MiTi Flow.exe", got ${original}`);

  // ---------- 2. Clean-room (source + resources + app.asar) ----------
  log('running clean-room audit (source + dist/resources + app.asar)...');
  execFileSync(process.execPath, ['--test', path.join(__dirname, 'clean-room.test.js')],
    { stdio: 'inherit', env: cleanEnv() });

  // ---------- 3. Khoi dong ban dong goi ----------
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'miti-pkg-smoke-'));
  const appData = path.join(tmpRoot, 'AppData', 'Roaming');
  fs.mkdirSync(appData, { recursive: true });
  // Giu LOCALAPPDATA that de tim thay Python co faster-whisper; chi co lap APPDATA (userData).
  // [SMOKE-HF] `USERPROFILE` bi doi sang tmpRoot de co lap, nhung `huggingface_hub` tim cache model qua
  // `~/.cache/huggingface` (Windows: %USERPROFILE%\.cache) -> worker ASR se TAI LAI 464 MB model vao
  // tmp va khong kip bat "asr worker ready" truoc 90 s. Tro thang HF_HOME ve cache that cua may:
  // day la duong DOC model co san, khong lien quan dinh tuyen mang cua san pham.
  const realHome = process.env.USERPROFILE || os.homedir();
  const realHf = path.join(realHome, '.cache', 'huggingface');
  const env = cleanEnv(fs.existsSync(realHf)
    ? { APPDATA: appData, USERPROFILE: tmpRoot, HF_HOME: realHf }
    : { APPDATA: appData, USERPROFILE: tmpRoot });

  let appProc;
  let logFile;
  const smokeOut = path.join(tmpRoot, 'smoke-stdout.log');
  const smokeErr = path.join(tmpRoot, 'smoke-stderr.log');
  const smokeOutStream = fs.createWriteStream(smokeOut);
  const smokeErrStream = fs.createWriteStream(smokeErr);
  try {
    log('launching MiTi Flow.exe with isolated AppData...');
    appProc = spawn(EXE_PATH, [], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    appProc.stdout.pipe(smokeOutStream);
    appProc.stderr.pipe(smokeErrStream);
    let earlyExit = null;
    appProc.on('error', e => { earlyExit = String(e); log('spawn error:', earlyExit); });
    const exitPromise = new Promise(resolve => appProc.once('exit', (code, sig) => {
      earlyExit = { code, sig };
      log('child exited', code, sig);
      resolve({ code, sig });
    }));

    const hz = await waitForHealthz(45000);
    log('/healthz ->', hz.status, JSON.stringify(hz.json));

    const mitiDir = path.join(appData, 'MiTi Flow');
    assert.ok(fs.existsSync(mitiDir), 'Expected %APPDATA%\\MiTi Flow to be created');
    assert.ok(fs.existsSync(path.join(mitiDir, 'miti.sqlite')), 'Expected miti.sqlite to be created');
    assert.equal(fs.existsSync(path.join(appData, ['Wi' + 'spr Flow'].join(''))), false,
      'Legacy directory must NEVER be created');
    logFile = path.join(mitiDir, 'muse-backend.log');

    // 3a. tray.loaded that
    const st = await request('GET', '/muse/acc/status');
    assert.equal(st.status, 200, 'GET /muse/acc/status must return 200');
    assert.equal(st.json?.tray?.loaded, true, `tray.loaded must be true, got ${JSON.stringify(st.json?.tray)}`);
    log('tray.loaded =', st.json.tray.loaded, '| items =', st.json.tray.items);

    // 3b. worker ready tu ban dong goi
    const logText = await waitForLog(logFile, [/pin worker ready/, /asr worker ready/], 90000);
    assert.match(logText, /pin worker ready/, 'log must confirm "pin worker ready"');
    assert.match(logText, /asr worker ready/, 'log must confirm "asr worker ready"');
    assert.doesNotMatch(logText, /ENOENT|thieu pin_worker|thieu .*asr_worker|Cannot find module/,
      'packaged build must not fail with ENOENT / missing worker');

    const pathsLine = logText.split(/\r?\n/).find(l => l.includes('resolved paths')) || '';
    assert.ok(pathsLine, 'log must contain the "resolved paths" line');
    const pathsJson = JSON.parse(pathsLine.slice(pathsLine.indexOf('{')));
    assert.equal(pathsJson.packaged, true, 'app.isPackaged must be true in the packaged build');
    for (const [name, info] of Object.entries(pathsJson.workers || {})) {
      assert.equal(info.ok, true, `worker ${name} must resolve to an existing file, got ${info.path}`);
      assert.match(String(info.path).toLowerCase(), /\\resources\\workers\\/,
        `worker ${name} must resolve under resources\\workers, got ${info.path}`);
    }
    assert.equal(pathsJson.workers['pin_worker.ps1'].ok, true);
    assert.equal(pathsJson.workers['asr_worker.py'].ok, true);
    assert.equal(pathsJson.workers['hatch_pb2.py'].ok, true);
    log('workers resolved under resources\\workers (packaged =', pathsJson.packaged, ')');

    // 3b-bis. [FIX-ICON] Icon phai la .ico that trong resources\assets, du 6 khung, khong rong.
    // Thieu icon thi Windows ve cua so/taskbar bang icon mac dinh cua Electron.
    const iconInfo = pathsJson.icon;
    assert.ok(iconInfo && typeof iconInfo === 'object', 'log "resolved paths" must carry an icon summary');
    assert.equal(iconInfo.empty, false, `packaged icon must decode to a non-empty image, got ${JSON.stringify(iconInfo)}`);
    assert.equal(iconInfo.ico, 'miti.ico', `packaged icon must be miti.ico, got ${iconInfo.ico}`);
    assert.equal(iconInfo.dir, 'assets', `packaged icon must live under resources\\assets, got ${iconInfo.dir}`);
    for (const size of [16, 32, 48, 64, 128, 256]) {
      assert.ok((iconInfo.sizes || []).includes(size),
        `miti.ico must embed a ${size}x${size} frame, got ${JSON.stringify(iconInfo.sizes)}`);
    }
    log('icon: assets\\miti.ico sizes =', (iconInfo.sizes || []).join('/'), '| empty =', iconInfo.empty);

    // 3b-ter. [FIX-ACL] Chromium sandbox (AppContainer) phai doc+chay duoc thu muc ban dong goi
    // NGAY SAU BUILD, khong sua bang `icacls` tay. Hook `tools/after-pack.js` cap quyen luc dong goi.
    const aclOut = execFileSync('icacls', [UNPACKED_DIR], { encoding: 'utf8', timeout: 30000, env: cleanEnv() });
    assert.match(aclOut, /ALL APPLICATION PACKAGES/i,
      'after-pack must grant ALL APPLICATION PACKAGES (S-1-15-2-1) RX on win-unpacked without manual icacls');
    log('acl: win-unpacked has ALL APPLICATION PACKAGES (from after-pack)');

    // 3c. khong tu mo cua so Web DOM Muse khi khoi dong am
    const st2 = await request('GET', '/muse/acc/status');
    assert.equal(st2.json?.museVisible, false, 'Muse web window must not auto-open on warm start');
    assert.doesNotMatch(logText, /muse window loaded/, 'log must not show a Muse web window loading at startup');

    // ---------- 4. Che do Rieng tu ----------
    const prefs = await request('POST', '/muse/prefs', { body: { accMode: 'private' } });
    assert.equal(prefs.status, 200, `POST /muse/prefs must return 200, got ${prefs.status}`);
    await sleep(1200);

    const priv = await request('GET', '/muse/acc/status');
    assert.equal(priv.json?.mode, 'private', `mode must be private, got ${priv.json?.mode}`);

    const job = await request('POST', '/muse/job', { body: { id: 'smoke', task: 'x', files: [] } });
    assert.equal(job.status, 409, `POST /muse/job must be blocked in private mode (409), got ${job.status}`);

    const show = await request('GET', '/muse/show');
    assert.equal(show.status, 200, '/muse/show must answer');
    assert.equal(show.json?.shown, false, '/muse/show must not open Muse in private mode');
    assert.equal(show.json?.mode, 'private', '/muse/show must report private mode');

    const museStatus = await request('GET', '/muse/status');
    assert.equal(museStatus.json?.mode, 'private', '/muse/status must report private');
    assert.equal(museStatus.json?.authed, false, '/muse/status must not probe auth in private mode');

    // Chan URL ngoai: Host la, Origin la, Sec-Fetch-Site: cross-site
    const badHost = await request('GET', '/healthz', { headers: { Host: 'evil.example.com' } });
    assert.equal(badHost.status, 403, `foreign Host must be rejected (403), got ${badHost.status}`);
    const badOrigin = await request('GET', '/healthz', {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(badOrigin.status, 403, `foreign Origin must be rejected (403), got ${badOrigin.status}`);
    const badSite = await request('GET', '/healthz', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(badSite.status, 403, `cross-site request must be rejected (403), got ${badSite.status}`);

    // 0 request Muse/Gemini/Groq trong suot cua so Rieng tu
    const privStart = fs.readFileSync(logFile, 'utf8').length;
    await sleep(2500);
    const privLog = fs.readFileSync(logFile, 'utf8').slice(privStart);
    const outbound = privLog.split(/\r?\n/).filter(l =>
      /muse http|muse wake|muse noise|muse coldstart|noise connect|gemini|groq|hatch|metaaivm/i.test(l));
    assert.deepEqual(outbound, [], `private mode must emit 0 outbound Muse/Gemini/Groq attempt, got:\n${outbound.join('\n')}`);
    log('private mode: 0 outbound Muse/Gemini/Groq attempt');

    // Khoi phuc
    const back = await request('POST', '/muse/prefs', { body: { accMode: 'accurate' } });
    assert.equal(back.status, 200, 'restoring accurate mode must return 200');
    await sleep(600);
    const acc = await request('GET', '/muse/acc/status');
    assert.equal(acc.json?.mode, 'accurate', `mode must be accurate again, got ${acc.json?.mode}`);
    log('restored mode =', acc.json.mode);

    // ---------- 5. Thoat sach ----------
    log('sending --quit-app...');
    execFileSync(EXE_PATH, ['--quit-app'], { env, windowsHide: true, timeout: 20000 });

    const exited = await Promise.race([
      exitPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('App did not exit within 20s after --quit-app')), 20000)),
    ]);
    assert.equal(exited.code, 0, `Expected clean exit code 0, got ${JSON.stringify(exited)}`);

    await sleep(1200);
    const listening = portListening();
    assert.equal(listening, 0, `Port 18620 must be closed after quit, still listening: ${listening}`);

    const orphans = findOrphans();
    assert.deepEqual(orphans, [], `Orphan processes remain: ${JSON.stringify(orphans, null, 2)}`);

    const dbFiles = fs.readdirSync(mitiDir).filter(f => /^miti\.sqlite/.test(f));
    assert.deepEqual(dbFiles.sort(), ['miti.sqlite'],
      `miti.sqlite must be checkpointed with no -wal/-shm, found: ${dbFiles.join(', ')}`);

    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(mitiDir, 'miti.sqlite'), { readOnly: true });
    const integrity = db.prepare('PRAGMA integrity_check;').get();
    db.close();
    assert.equal(integrity.integrity_check, 'ok');

    log('PASS');
    log(JSON.stringify({ exe: EXE_PATH, nsis: nsisPath, meta, workers: pathsJson.workers }, null, 2));
  } finally {
    if (appProc && appProc.exitCode === null) {
      try { appProc.kill('SIGKILL'); } catch {}
    }
    try { smokeOutStream.end(); smokeErrStream.end(); } catch {}
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
})().catch(err => {
  console.error('[package-smoke] FAIL:', err && err.stack || err);
  process.exit(1);
});
