'use strict';
// [SPACE-X2] Space×2 khong chay khi bam tay: phan backend phai (1) nhan su kien `typing-proofread` tu
// worker kem `shortcut`/`reason`, (2) ghi `typing manual trigger <nguon> seq ... why ...` de log phan biet
// nguon kich hoat, (3) bo qua luot sua cau tu dong dang chay thay vi bao "busy", (4) tach cooldown
// (Gemini thuong / Muse / tu dong) va (5) dua trang thai ra `/status` de kiem bang live.
// Chay: node --test tests/space2-trigger.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const backendSource = fs.readFileSync(path.join(ROOT, 'src', 'main', 'backend.js'), 'utf8').replace(/\r\n/g, '\n');
const workerSource = fs.readFileSync(path.join(ROOT, 'src', 'workers', 'pin_worker.ps1'), 'utf8').replace(/\r\n/g, '\n');

function between(from, to) {
  const a = backendSource.indexOf(from);
  assert.ok(a >= 0, 'missing ' + from);
  const b = backendSource.indexOf(to, a);
  assert.ok(b > a, 'missing end of ' + from);
  return backendSource.slice(a, b);
}

test('worker ghi nguon kich hoat: double-space + phim chua chu, copilot + revision', () => {
  assert.match(workerSource, /SendTabEvent\("typing-proofread", 0, "double-space", "word-" \+ afterWord\)/,
    'DoubleSpace bao double-space kem phim chu ngay truoc');
  assert.match(workerSource, /int afterWord = spaceAfterWordVk;/,
    'phim chu lay tu lúc Space dau, khong phai luc kich hoat');
  assert.match(workerSource, /spaceAfterWord = WordKey\(lastNonSpaceVk\);\s*\n\s*spaceAfterWordVk = lastNonSpaceVk;/,
    'spaceAfterWordVk duoc dat cung luc voi spaceAfterWord');
  assert.match(workerSource, /SendTabEvent\("typing-proofread", previous\.sequence, "copilot", "ok"\)/,
    'HandleManualKey (gesture space-up) bao copilot + revision that');
  assert.match(workerSource, /SendTabEvent\("typing-proofread", 0, "copilot", "focus-lost"\)/);
  assert.match(workerSource, /static void SendTabEvent\(string name, long revision, string shortcut, string reason\)/,
    'SendTabEvent ghi them shortcut/reason');
  assert.ok(workerSource.includes('string extra = shortcut == null ? "" : ",\\"shortcut\\":\\"" + shortcut + "\\",\\"reason\\":\\"" + (reason ?? "") + "\\"";'),
    'su kien mang shortcut + reason, khong co ten app/noi dung o');
});

test('backend giu shortcut/reason cua su kien worker va log ly do bo qua', () => {
  const handler = between('typingLastTrigger = { shortcut:', "log('typing manual trigger', (typingLastTrigger || {}).shortcut || 'double-space', 'ignored'");
  assert.match(handler, /String\(o\.shortcut \|\| 'double-space'\)/, 'mac dinh double-space khi worker cu khong gui');
  assert.match(handler, /String\(o\.reason \|\| ''\)/);
  const ignored = between("log('typing manual trigger', (typingLastTrigger || {}).shortcut || 'double-space', 'ignored'", 'return');
  assert.match(ignored, /private|muse|no-key/, 'log noi ly do: Rieng tu / Muse / chua co khoa');
});

test('bam phim bo luot sua tu dong dang chay, khong con bao busy', () => {
  const head = between('async function typingManualProofread', 'if (typingManualJobs.length >= TYPING_MANUAL_QUEUE_MAX)');
  assert.match(head, /if \(inlineSession\?\.working \|\| inlineFlight\) \{\s*typingRequestController\?\.abort\(\);\s*inlineStop\(\);\s*log\('typing manual superseded automatic'/);
  assert.doesNotMatch(head, /'typing manual busy'/);
  assert.match(head, /log\('typing manual trigger', trigger \? trigger\.shortcut : 'key', 'seq', String\(key\)\.slice\(-6\), 'engine', engine, 'why'/,
    'moi luot ghi nguon + seq + engine + why');
  assert.match(head, /Date\.now\(\) - typingLastTrigger\.at < 5000/, 'su kien worker chi gan voi luot bam ke tiep');
});

test('cooldown tach: Gemini thuong vs Muse vs tu dong', () => {
  const head = between('async function typingManualProofread', 'typingManualHealth.reason = \'reading\';');
  assert.match(head, /engine !== 'muse' && Date\.now\(\) < typingManualRetryAfter/);
  assert.match(head, /engine === 'muse' && Date\.now\(\) < museRetryAfter/);
  assert.match(head, /thử lại sau ' \+ Math\.ceil\(\(typingManualRetryAfter - Date\.now\(\)\) \/ 1000\) \+ ' s'/);
  assert.match(head, /thử lại sau ' \+ Math\.ceil\(\(museRetryAfter - Date\.now\(\)\) \/ 1000\) \+ ' s'/);
  assert.match(backendSource, /typingManualRetryAfter = Date\.now\(\) \+ Math\.max\(8000, error\.retryAfterMs \|\| 0\)/, '429 chi khoa Gemini');
  assert.match(backendSource, /museRetryAfter = Date\.now\(\) \+ 6000/, 'MUSE_REFUSAL/PARSE_FALLBACK chi khoa Muse');
  const auto = between('typingRetryAfter', 'typingManualRetryAfter = 0;');
  assert.match(auto, /typingRetryAfter/, 'cooldown cua luot tu dong van rieng');
});

test('/status dua cooldown + nguon kich hoat ra ngoai (kiem live duoc)', () => {
  assert.match(backendSource, /manualRetryInMs: Math\.max\(0, typingManualRetryAfter - Date\.now\(\)\), museRetryInMs: Math\.max\(0, museRetryAfter - Date\.now\(\)\)/);
  assert.match(backendSource, /lastTrigger: typingLastTrigger \? \{ shortcut: typingLastTrigger\.shortcut, why: typingLastTrigger\.why \} : null/);
});

test('binding 32+32 va doubleSpaceMs do backend day xuong worker (nguon config)', () => {
  assert.match(backendSource, /const scopedShortcut = typingManualScopeKeep\(\) \? '' : \(typingManualAvailable\(\) \? typingShortcuts\.join\(';'\) : ''\)/,
    'binding gui xuong la typingShortcuts.join(";") = "32+32"');
  assert.match(backendSource, /const doubleSpaceMs = scopedShortcut && typingShortcuts\.includes\(DEFAULT_TYPING_SHORTCUT\) \? typingDoubleSpaceMs : 0/);
  assert.match(backendSource, /pinCall\('typingmanualscope', \{ key: scopedShortcut, text: String\(doubleSpaceMs\) \}\)/,
    'worker nhan ca binding lan cua so Space×2');
  assert.match(backendSource, /const DEFAULT_TYPING_SHORTCUT = '32\+32';/);
});
