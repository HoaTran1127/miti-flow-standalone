#!/usr/bin/env node
'use strict';

// Pre-commit guard: blocks secrets, oversized files and personal paths from being committed.
// Run manually with `npm run check:secrets`; wired into .githooks/pre-commit.

const { execFileSync } = require('node:child_process');

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const MAX_BYTES = 5 * 1024 * 1024;

function git(args, opts = {}) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
}

const FORBIDDEN_PATH_RES = [
  { re: /(^|\/)\.env($|\.)/i, allow: (p) => /(^|\/)\.env\.(example|sample)$/i.test(p), label: '.env file' },
  { re: /\.(exe|msi|dmg|asar)$/i, label: 'binary artifact' },
  { re: /\.sqlite($|-)/i, label: 'sqlite database' },
  { re: /\.db($|-)/i, label: 'database file' },
  { re: /\.log$/i, label: 'log file' },
  { re: /\.(pem|key|pfx|p12|crt)$/i, label: 'key/cert file' },
  { re: /(^|\/)(dist|node_modules|userData|Partitions|noise-runtime)\//i, label: 'runtime/build dir' },
  { re: /(^|\/)(Session Storage|Local Storage|Network)\//i, label: 'browser profile dir' },
  { re: /(^|\/)Cookies/i, label: 'cookie store' },
  { re: /(^|\/)Login Data$/i, label: 'login data' },
  { re: /(^|\/)Local State$/i, label: 'Local State' },
];

const CONTENT_RULES = [
  { name: 'Google/Gemini API key', re: /AIza[0-9A-Za-z\-_]{35}/ },
  { name: 'Groq API key', re: /gsk_[0-9A-Za-z]{20,}/ },
  { name: 'OpenAI/secret key', re: /\bsk-[0-9A-Za-z\-_]{20,}\b/ },
  { name: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[0-9A-Za-z]{20,}\b/ },
  { name: 'GitHub fine-grained token', re: /\bgithub_pat_[0-9A-Za-z_]{20,}\b/ },
  { name: 'private key block', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { name: 'Muse session cookie', re: /hatch_sess=[A-Za-z0-9%._\-]{16,}/ },
  {
    name: 'personal Windows user path',
    re: /[A-Za-z]:[\\/]Users[\\/](?!Public[\\/]|Default[\\/]|<user>[\\/])[A-Za-z0-9._-]+[\\/]/i,
  },
];

const SKIP_CONTENT = /(^|\/)package-lock\.json$/i;

function stagedFiles() {
  const out = git(['diff', '--cached', '--name-only', '--diff-filter=ACM', '-z']);
  return out.split('\0').filter(Boolean);
}

function stagedSize(file) {
  const out = git(['cat-file', '-s', `:${file}`], { stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  return Number(out);
}

// Returns [{ file, line, name, text }] for added lines only.
function stagedAddedLines() {
  const diff = git(['diff', '--cached', '--no-color', '-U0']);
  const hits = [];
  let file = null;
  let newLine = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      const p = raw.slice(4).trim();
      file = p === '/dev/null' ? null : p.replace(/^b\//, '');
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      newLine = Number(hunk[1]);
      continue;
    }
    if (raw.startsWith('+') && !raw.startsWith('+++')) {
      if (file && !SKIP_CONTENT.test(file) && !/secret-guard:allow/.test(raw)) {
        const text = raw.slice(1);
        for (const rule of CONTENT_RULES) {
          const m = rule.re.exec(text);
          if (m) {
            hits.push({ file, line: newLine, name: rule.name, text: m[0] });
          }
        }
      }
      newLine += 1;
    } else if (raw.startsWith(' ')) {
      newLine += 1;
    }
  }
  return hits;
}

function main() {
  const files = stagedFiles();
  const problems = [];

  for (const file of files) {
    for (const rule of FORBIDDEN_PATH_RES) {
      if (rule.re.test(file) && !(rule.allow && rule.allow(file))) {
        problems.push(`[FORBIDDEN] ${rule.label}: ${file}`);
        break;
      }
    }
    let size = 0;
    try {
      size = stagedSize(file);
    } catch {
      continue;
    }
    if (size > MAX_BYTES) {
      problems.push(`[TOO-LARGE] ${(size / 1024 / 1024).toFixed(2)} MB > 5 MB: ${file}`);
    }
  }

  for (const hit of stagedAddedLines()) {
    const shown = hit.text.length > 60 ? `${hit.text.slice(0, 12)}…(${hit.text.length} chars)` : hit.text;
    problems.push(`[SECRET] ${hit.name} in ${hit.file}:${hit.line} -> ${shown}`);
  }

  if (problems.length) {
    console.error('[SECRET-GUARD] BLOCKED commit — fix the following:');
    for (const p of problems) console.error('  ' + p);
    console.error('[SECRET-GUARD] If a value is a known fake/test fixture, append a `secret-guard:allow` comment on that line.');
    process.exit(1);
  }

  console.log(`[SECRET-GUARD] OK (${files.length} staged file(s) checked)`);
  process.exit(0);
}

main();
