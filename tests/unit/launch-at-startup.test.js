'use strict';

// [LAUNCH-AT-STARTUP] Regression: Settings "Khởi động cùng Windows" must drive the real Windows
// Login Item (setLoginItemSettings), run THIS exe with `--autostart`, start hidden to tray, and
// re-read the true OS state on every Settings load (persists across restarts).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..');
const indexFile = path.join(ROOT, 'src', 'main', 'index.js');
const preloadFile = path.join(ROOT, 'src', 'preload', 'hub-preload.js');
const settingsFile = path.join(ROOT, 'src', 'renderer', 'hub', 'pages', 'settings.js');
const indexSource = fs.readFileSync(indexFile, 'utf8').replace(/\r\n/g, '\n');
const preloadSource = fs.readFileSync(preloadFile, 'utf8').replace(/\r\n/g, '\n');
const settingsSource = fs.readFileSync(settingsFile, 'utf8').replace(/\r\n/g, '\n');

function extractFn(source, signature) {
  const at = source.indexOf(signature);
  assert.ok(at >= 0, 'missing ' + signature);
  const open = source.indexOf('{', at + signature.length);
  assert.ok(open > at, 'missing body for ' + signature);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(at, i + 1);
    }
  }
  throw new Error('unbalanced body for ' + signature);
}

test('startup: packaged build runs this exe with --autostart (no app path argument)', () => {
  const src = extractFn(indexSource, 'function loginItemOptions(');
  const exe = 'C:\\Users\\me\\AppData\\Local\\MiTi Flow\\MiTi Flow.exe';
  const fakeProcess = { defaultApp: false, execPath: exe, argv: [exe] };
  const factory = vm.runInNewContext(
    '(function (path, AUTOSTART_ARGS, process) { ' + src + '; return loginItemOptions; })(path, AUTOSTART_ARGS, process)',
    { path, AUTOSTART_ARGS: ['--autostart'], process: fakeProcess },
    { filename: 'loginItemOptions.js' },
  );
  const packaged = factory(true);
  // Vat the tao trong vm realm co prototype khac -> so sanh qua JSON.
  assert.equal(JSON.stringify(packaged), JSON.stringify({ openAtLogin: true, path: exe, args: ['--autostart'] }));
  const off = factory(false);
  assert.equal(off.path, exe, 'login item must point at process.execPath, not electron.exe');
  assert.equal(off.openAtLogin, false, 'disabling must write openAtLogin:false so Windows removes the entry');
});

test('startup: dev build (electron.exe + app path) keeps working login item args', () => {
  const src = extractFn(indexSource, 'function loginItemOptions(');
  const fakeProcess = {
    defaultApp: true,
    execPath: 'C:\\dev\\node_modules\\electron\\dist\\electron.exe',
    argv: ['C:\\dev\\node_modules\\electron\\dist\\electron.exe', 'C:\\dev\\app'],
  };
  const factory = vm.runInNewContext(
    '(function (path, AUTOSTART_ARGS, process) { ' + src + '; return loginItemOptions; })(path, AUTOSTART_ARGS, process)',
    { path, AUTOSTART_ARGS: ['--autostart'], process: fakeProcess },
    { filename: 'loginItemOptions.js' },
  );
  const dev = factory(true);
  assert.equal(JSON.stringify(dev.args), JSON.stringify([path.resolve('C:\\dev\\app'), '--autostart']));
  assert.equal(dev.path, 'C:\\dev\\node_modules\\electron\\dist\\electron.exe');
});

test('startup: IPC reads the true Windows state and saves/removes the Login Item', () => {
  assert.match(indexSource, /app\.getLoginItemSettings\(loginItemOptions\(false\)\)/, 'read must query Windows, not a cached pref');
  assert.match(indexSource, /ipcMain\.handle\('settings:getStartup',\s*\(\)\s*=>\s*startupState\(\)\)/);
  assert.match(indexSource, /ipcMain\.handle\('settings:setStartup'[\s\S]{0,500}app\.setLoginItemSettings\(loginItemOptions\(enabled\)\)/);
  assert.match(indexSource, /setLoginItemSettings\(loginItemOptions\(enabled\)\)[\s\S]{0,400}db\.setMeta\('launchAtStartup'/, 'toggle must persist the choice');
  assert.match(indexSource, /return startupState\(\);/, 'set must answer with the state Windows actually applied');
});

test('startup: --autostart starts hidden (tray only), normal launch opens the Hub', () => {
  assert.match(indexSource, /const autostartRequested = process\.argv\.includes\('--autostart'\)/);
  assert.match(indexSource, /if \(!process\.argv\.includes\('--hidden'\) && !autostartRequested\) \{\s*await openHubWindow\(\);/);
});

test('startup: preload whitelists both channels and Settings page wires the toggle', () => {
  assert.match(preloadSource, /'settings:getStartup'/);
  assert.match(preloadSource, /'settings:setStartup'/);
  assert.match(settingsSource, /['"]data-testid['"]: 'miti-launch-at-startup'/);
  assert.match(settingsSource, /invoke\('settings:getStartup'\)/, 'Settings load must re-read the OS state');
  assert.match(settingsSource, /invoke\('settings:setStartup', \{ enabled \}\)/, 'toggle must save immediately');
  assert.match(settingsSource, /startup\.known = true;/, 'checkbox stays disabled until the real state is known');
});

test('mouse 4/5: Hub never navigates history on Back/Forward buttons', () => {
  assert.match(indexSource, /w\.on\('app-command', \(e, command\) => \{[\s\S]{0,200}browser-backward[\s\S]{0,120}browser-forward/);
});
