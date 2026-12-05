#!/usr/bin/env node
'use strict';
/**
 * audit-wiring.js — Rà soát "đứt dây" UI <-> Backend cho 2 tab Hub.
 *
 * Cách làm: với mỗi điều khiển (data-testid), lần theo CHUỖI GỌI thật:
 *   UI handler -> (hàm trung gian trong page) -> invoke('kênh') / museOp('op')
 *   -> ipcMain handler trong main/index.js
 *   -> (backend.<fn> ... đệ quy) -> primitive ghi đĩa/DB.
 *
 * Trạng thái:
 *   WIRED   — tìm được đường tới một primitive ghi bền vững.
 *   SHALLOW — có handler nhưng không chạm đĩa (chỉ trả dữ liệu; hợp lệ với nút "đọc/kiểm tra").
 *   BROKEN  — không có handler, hoặc op không tồn tại.
 *   N/A     — khối bố cục (section/div), không phải điều khiển.
 *
 * Chỉ ĐỌC mã nguồn.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const HUB = path.join(ROOT, 'src', 'renderer', 'hub');
const MAIN = path.join(ROOT, 'src', 'main');

const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

const indexJs = read(path.join(MAIN, 'index.js'));
const backendJs = read(path.join(MAIN, 'backend.js'));
const micJs = read(path.join(MAIN, 'mic-coordinator.js'));
const dbJs = read(path.join(MAIN, 'db.js'));

// ---------- Primitive ghi bền vững (thật sự chạm đĩa/DB) ----------
const PERSIST_PRIMS = [
  'writeFileSync', 'appendFileSync', 'renameSync', 'copyFileSync',
  'radialWrite', 'saveGroqSettings', 'saveTypingSettings', 'saveMicSettings',
  'storeSave', 'savePrefs', 'corpusSave', 'promptSave',
  'prepare(', 'exec(', // sqlite
];
const PERSIST_RE = new RegExp(
  '(' + PERSIST_PRIMS.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')'
);

// ---------- Trích thân hàm theo tên trong một file ----------
// Hỗ trợ cả 4 dạng:
//   function f(a) { }            async function f(a) { }
//   const f = (a) => { }         const f = async (a) => { }
//   const f = a => { }           f(a) { }  (method shorthand — không dùng ở đây)
function fnBody(src, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    // function f(...) {  /  async function f(...) {
    new RegExp(`(?:^|\\n)\\s{0,6}(?:async\\s+)?function\\s+${esc}\\s*\\([^)]*\\)\\s*\\{`),
    // const f = async (...) => {  /  const f = (...) => {
    new RegExp(`(?:^|\\n)\\s{0,6}(?:const|let|var)\\s+${esc}\\s*=\\s*(?:async\\s*)?\\([^)]*\\)\\s*=>\\s*\\{`),
    // const f = async a => {
    new RegExp(`(?:^|\\n)\\s{0,6}(?:const|let|var)\\s+${esc}\\s*=\\s*(?:async\\s*)?[A-Za-z_$][\\w$]*\\s*=>\\s*\\{`),
    // Phương thức rút gọn trong object/class: `f(a, b = {}) {`
    new RegExp(`(?:^|\\n)\\s{0,6}(?:async\\s+)?${esc}\\s*\\([^)]*\\)\\s*\\{`),
    // gán: obj.f = (...) => {  hoặc  f = function (...) {
    new RegExp(`(?:^|\\n)\\s{0,6}${esc}\\s*=\\s*(?:async\\s*)?(?:function\\s*)?\\([^)]*\\)\\s*=>\\s*\\{`),
  ];
  let hit = null;
  for (const re of patterns) {
    hit = re.exec(src);
    if (hit) break;
  }
  if (!hit) return null;
  const start = hit.index + hit[0].length;
  let d = 1, i = start;
  while (i < src.length && d > 0) {
    const ch = src[i];
    if (ch === '{') d++;
    else if (ch === '}') d--;
    i++;
  }
  return src.slice(start, i);
}

// ---------- Handler IPC ----------
const handlers = new Map();
{
  const re = /ipcMain\.(?:handle|on)\(\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(indexJs))) {
    const rest = indexJs.slice(m.index);
    const end = rest.search(/\n\s{4}\}\);/);
    handlers.set(m[1], end > 0 ? rest.slice(0, end) : rest.slice(0, 2500));
  }
}

// ---------- Ops mà miti:muse / correctionIpc chấp nhận ----------
const OPS = new Set();
{
  let x;
  const r1 = /message\.op\s*===\s*'([a-z0-9-]+)'/g;
  while ((x = r1.exec(backendJs))) OPS.add(x[1]);
  const r2 = /op\s*===\s*'([a-z0-9-]+)'/g;
  while ((x = r2.exec(backendJs))) OPS.add(x[1]);
}

// ---------- Theo chuỗi gọi từ một thân hàm/handler tới primitive ----------
function reachesIO(src, body, depth = 0, seen = new Set()) {
  if (!body) return false;
  if (PERSIST_RE.test(body)) return true;
  // Ủy quyền sang module khác: phải soi cả backend.js và mic-coordinator.js.
  if (depth >= 4) return false;

  const calls = new Set();
  let x;
  const reCall = /\b(?:backend\.|micCoordinator\.|db\.|this\.)?([A-Za-z_$][\w$]*)\s*\(/g;
  while ((x = reCall.exec(body))) calls.add(x[1]);

  for (const name of calls) {
    if (seen.has(name)) continue;
    if (/^(el|invoke|ipcInvoke|String|Number|Boolean|Array|Object|JSON|Math|Date|parseInt|parseFloat|setTimeout|clearTimeout|setInterval|clearInterval|log|warn|error|toast|console|require|if|for|while|switch|catch|return)$/.test(name)) continue;
    seen.add(name);
    // Tìm trong MỌI file main, không chỉ file đang xét
    for (const source of [src, indexJs, backendJs, micJs, dbJs]) {
      const b = fnBody(source, name);
      if (b && reachesIO(source, b, depth + 1, seen)) return true;
    }
  }
  return false;
}

// ---------- Kênh mà một đoạn mã gọi ----------
function channelsIn(text) {
  const out = new Set();
  let x;
  for (const r of [/invoke\(\s*'([^']+)'/g, /ipcInvoke\(\s*'([^']+)'/g]) {
    while ((x = r.exec(text))) out.add(x[1]);
  }
  const opRe = /(?:museOp|asrAct|groqRun|corrAct)\(\s*'([a-z0-9-]+)'/g;
  while ((x = opRe.exec(text))) out.add('miti:muse:' + x[1]);
  return out;
}

// Mở rộng: đi theo hàm trung gian cùng file (2 cấp) để bắt kênh gián tiếp.
// `changeShortcut(...)` -> `save(...)` -> `invoke('typing:save')`.
const EXPAND_CACHE = new Map();
function expandChannels(fileSrc, text, depth = 0) {
  const out = new Set(channelsIn(text));
  if (depth >= 2) return out;
  const names = new Set();
  let x;
  const reCall = /\b([A-Za-z_$][\w$]*)\s*\(/g;
  while ((x = reCall.exec(text))) names.add(x[1]);
  for (const n of names) {
    if (/^(el|invoke|ipcInvoke|String|Number|Boolean|Array|Object|JSON|Math|Date|setTimeout|clearTimeout|setInterval|clearInterval|toast|console|require|if|for|while|switch|catch|return|Rec)$/.test(n)) continue;
    const b = fnBody(fileSrc, n);
    if (!b || b === text) continue;
    for (const c of channelsIn(b)) out.add(c);
    // Đi thêm 1 cấp
    for (const c of expandChannels(fileSrc, b, depth + 1)) out.add(c);
  }
  return out;
}

// Lấy đoạn mã của MỘT lần gọi `el('button'|'input'|'select', { ... })` chứa data-testid.
// Quan trọng: phải cắt đúng ranh giới khối, không lấy cả vùng 30 dòng (dễ lẫn control khác).
function controlBlock(lines, startLine) {
  // Lùi về dòng mở `el('...'`
  let s = startLine;
  for (let k = startLine; k >= Math.max(0, startLine - 6); k--) {
    if (/el\('(button|input|select)'/.test(lines[k])) { s = k; break; }
  }
  // Tiến tới khi ngoặc đã cân bằng
  let depth = 0, started = false;
  for (let k = s; k < Math.min(lines.length, s + 60); k++) {
    for (const ch of lines[k]) {
      if (ch === '(') { depth++; started = true; }
      else if (ch === ')') depth--;
    }
    if (started && depth <= 0) return lines.slice(s, k + 1).join('\n');
  }
  return lines.slice(s, Math.min(lines.length, s + 30)).join('\n');
}

// ---------- Điều khiển ----------
function extractControls(fileSrc) {
  const lines = fileSrc.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const tid = /'data-testid':\s*'([^']+)'/.exec(lines[i]);
    if (!tid) continue;
    const ctx = controlBlock(lines, i);
    const hasButton = /el\('button'/.test(ctx) || /el\('input'/.test(ctx) || /el\('select'/.test(ctx);
    const isContainer = /el\('section'|el\('div'/.test(ctx) && !hasButton;
    const kind = /el\('button'/.test(ctx) ? 'button'
      : /el\('select'/.test(ctx) ? 'select'
      : /el\('input'/.test(ctx) ? 'input'
      : isContainer ? 'container' : 'other';
    const hasHandler = /onClick|onChange|onInput|onChord/.test(ctx) || /createRecorder/.test(ctx);
    out.push({
      testid: tid[1],
      kind,
      ctx,
      hasHandler,
      chans: [...expandChannels(fileSrc, ctx)],
      line: i + 1,
    });
  }
  return out;
}

// ---------- Chấm điểm ----------
// Mẫu "bản nháp + nút Lưu": điều khiển chỉ sửa biến cục bộ (`r.trigger = ...`), rồi nút
// "Lưu" gửi cả cụm qua IPC. Đây là dây ĐÚNG (không phải đứt) — bản gốc React cũng vậy.
// Nhận diện: onChange chỉ gán thuộc tính của một biến cục bộ, và trong file có nút Lưu
// gửi cùng các trường đó.
const DRAFT_MUTATION = /on(?:Change|Click|Input)\s*:\s*(?:\([^)]*\)|\w+)\s*=>\s*\{?\s*([A-Za-z_$][\w$]*)\.[A-Za-z_$][\w$]*\s*=/;

// Trường mà nút Lưu gửi đi (dò trong thân của `onClick` có `invoke('typing:radialSave'`).
function savedFieldsFor(fileSrc, varName) {
  const fields = new Set();
  const re = new RegExp(`\\b${varName}\\.([A-Za-z_$][\\w$]*)`, 'g');
  let x;
  while ((x = re.exec(fileSrc))) fields.add(x[1]);
  return fields;
}

function grade(ctrl, fileSrc) {
  if (ctrl.kind === 'container') return { s: 'N/A', why: '' };

  // 1) Mẫu "bản nháp + nút Lưu": onChange chỉ gán thuộc tính của biến cục bộ.
  //    Kiểm tra TRƯỚC mọi thứ khác vì các điều khiển này cố tình không gọi IPC ngay.
  const dm = DRAFT_MUTATION.exec(ctrl.ctx);
  if (dm) {
    const v = dm[1];
    const saved = savedFieldsFor(fileSrc, v);
    // Biến nháp này có được một nút "Lưu" gửi đi không?
    const commitRe = new RegExp(`invoke\\(\\s*'[^']+'\\s*,\\s*\\{[\\s\\S]{0,500}\\b${v}\\.`);
    const fieldCommitRe = new RegExp(`${v}\\.(?:enabled|trigger|theme|autoEnterAll|cards)`);
    const hasSaveBtn = /'data-testid':\s*'miti-radial-save'/.test(fileSrc);
    if (saved.size >= 1 && (commitRe.test(fileSrc) || fieldCommitRe.test(fileSrc) || hasSaveBtn)) {
      return { s: 'DEFERRED', why: `bản nháp \`${v}\` — nút "Lưu" gửi ${[...saved].slice(0, 4).join('/')}` };
    }
  }

  // 2) Khối chỉ để hiển thị (không phải điều khiển)
  if (!ctrl.hasHandler) {
    if (ctrl.kind === 'other') return { s: 'DISPLAY', why: 'chỉ hiển thị, không phải điều khiển' };
    // Ô nhập có handler nhưng handler chỉ gán biến nháp thì đã bắt ở (1);
    // còn lại là ô nhập "nháp chờ nút Lưu" phổ biến (vd ô khóa Groq -> nút "Lưu khóa").
    if (ctrl.kind === 'input' || ctrl.kind === 'select') {
      const sibling = /'data-testid':\s*'[^']*(save|add|apply|test)[^']*'/.test(fileSrc);
      if (sibling) return { s: 'DEFERRED', why: 'ô nhập nháp — nút Lưu/Thêm cùng thẻ đọc giá trị lúc bấm' };
    }
    return { s: 'BROKEN', why: 'không có onClick/onChange/onInput' };
  }
  if (!ctrl.chans.length) {
    // Có handler nhưng chưa thấy kênh: có thể handler gọi hàm trong file mà ta chưa lần ra.
    if (ctrl.kind === 'input' || ctrl.kind === 'select') {
      const sibling = /'data-testid':\s*'[^']*(save|add|apply|test)[^']*'/.test(fileSrc);
      if (sibling) return { s: 'DEFERRED', why: 'ô nhập nháp — nút Lưu/Thêm cùng thẻ đọc giá trị lúc bấm' };
    }
    return { s: 'BROKEN', why: 'không gọi IPC/op nào' };
  }

  let ioOk = false;
  const notes = [];
  for (const ch of ctrl.chans) {
    if (ch.startsWith('miti:muse:')) {
      const op = ch.split(':')[2];
      if (!OPS.has(op)) return { s: 'BROKEN', why: `op "${op}" không tồn tại trong backend` };
      const lineRe = new RegExp(`message\\.op\\s*===\\s*'${op}'[^;]*;`);
      const hit = lineRe.exec(backendJs);
      if (hit) {
        const fnName = (/return\s+([A-Za-z0-9_]+)\s*\(/.exec(hit[0]) || [])[1];
        if (fnName && reachesIO(backendJs, fnBody(backendJs, fnName))) ioOk = true;
        else notes.push(op);
      }
      continue;
    }
    if (!handlers.has(ch)) return { s: 'BROKEN', why: `kênh "${ch}" không có ipcMain handler` };
    const body = handlers.get(ch);
    if (/^\s*return\s*\{\s*ok:\s*true\s*\}\s*;?\s*$/.test((body || '').trim())) {
      return { s: 'STUB', why: `kênh "${ch}" chỉ trả {ok:true}` };
    }
    if (reachesIO(indexJs, body) || reachesIO(backendJs, body)) ioOk = true;
    else notes.push(ch);
  }
  if (ioOk) return { s: 'WIRED', why: 'ghi bền vững' };
  return { s: 'SHALLOW', why: 'chỉ đọc/kiểm tra: ' + notes.join(', ') };
}

// ---------- In bảng ----------
const TABS = [
  { file: path.join(HUB, 'pages', 'voice.js'), title: 'Đọc & Sửa giọng nói' },
  { file: path.join(HUB, 'pages', 'typing.js'), title: 'Viết & Sửa chữ' },
];

const rows = [];
for (const tab of TABS) {
  const src = read(tab.file);
  for (const c of extractControls(src)) {
    const g = grade(c, src);
    rows.push({ tab: tab.title, ...c, status: g.s, why: g.why });
  }
}

const W = 40;
console.log('='.repeat(130));
console.log('END-TO-END WIRING AUDIT — 2 tab Hub  (UI -> IPC -> handler -> kho lưu)');
console.log('='.repeat(130));
let cur = '';
for (const r of rows) {
  if (r.tab !== cur) {
    cur = r.tab;
    console.log('');
    console.log('### ' + cur);
    console.log('-'.repeat(130));
    console.log('STATUS | ' + 'CONTROL'.padEnd(W) + ' | ' + 'KIND'.padEnd(9) + ' | CHANNEL / OP');
  }
  if (r.status === 'N/A' || r.status === 'DISPLAY') continue;
  const ch = r.chans.map((c) => c.replace('miti:muse:', 'muse:')).join(', ') || '—';
  console.log(
    r.status.padEnd(8) + ' | ' + r.testid.padEnd(W) + ' | ' + r.kind.padEnd(9) + ' | ' +
    (ch.length > 58 ? ch.slice(0, 55) + '...' : ch)
  );
  if (r.why && r.status !== 'WIRED') console.log('         └ ' + r.why);
}

const tally = (s) => rows.filter((r) => r.status === s).length;
console.log('');
console.log('='.repeat(130));
console.log(`WIRED ${tally('WIRED')}  |  DEFERRED ${tally('DEFERRED')}  |  SHALLOW ${tally('SHALLOW')}  |  BROKEN ${tally('BROKEN')}  |  STUB ${tally('STUB')}  |  DISPLAY/N-A ${tally('DISPLAY') + tally('N/A')}`);
console.log('  WIRED    = gọi IPC -> handler -> ghi đĩa/DB (đủ dây)');
console.log('  DEFERRED = sửa bản nháp cục bộ, nút "Lưu" gửi cả cụm (đúng thiết kế)');
console.log('  SHALLOW  = chỉ đọc/kiểm tra, không ghi (hợp lệ với nút Test/Tải danh sách)');
console.log('  BROKEN   = không có handler / op không tồn tại  <-- phải sửa');
console.log('='.repeat(130));
process.exit(tally('BROKEN') + tally('STUB') === 0 ? 0 : 1);
