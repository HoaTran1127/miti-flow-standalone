'use strict';

// Khoi dong Electron o che do dev voi moi truong da lam sach.
//
// Ly do ton tai: neu shell/IDE dat ELECTRON_RUN_AS_NODE=1, Electron se chay nhu Node thuan,
// `require('electron').app` la undefined va app chet ngay dong dau. Script nay xoa co do
// (va NODE_OPTIONS cua shim ben thu ba) truoc khi spawn, de `npm start` luon mo app that.

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const electron = require('electron'); // duong dan toi electron.exe khi chay bang Node

const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;

// Mac dinh: mo app (thu muc goc). Neu tham so dau la mot file .js co that thi chay file do
// nhu entry cua Electron (dung cho tools/check-renderer.js).
const extra = process.argv.slice(2);
const scriptArg = extra.length ? path.resolve(extra[0]) : '';
const isScript = !!scriptArg && /\.c?js$/.test(scriptArg) && fs.existsSync(scriptArg);
const args = (isScript ? [scriptArg].concat(extra.slice(1)) : [path.resolve(__dirname, '..')].concat(extra));

const child = spawn(electron, args, { stdio: 'inherit', env, windowsHide: false });

child.on('error', (err) => {
  process.stderr.write('Khong mo duoc Electron: ' + ((err && err.message) || err) + '\n');
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.stderr.write('Electron bi dung boi tin hieu ' + signal + '\n');
    process.exit(1);
  }
  process.exit(code == null ? 0 : code);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { try { child.kill(); } catch {} });
}
