'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const workletPath = path.join(ROOT, 'src', 'renderer', 'mic', 'recorderWorklet.js');
const runtimePath = path.join(ROOT, 'src', 'main', 'local-runtime.js');

function loadWorklet(sampleRate) {
  const source = fs.readFileSync(workletPath, 'utf8');
  let RegisteredClass = null;
  let registeredName = null;

  class MockAudioWorkletProcessor {
    constructor() {
      this.posted = [];
      this.port = {
        onmessage: null,
        postMessage: (msg) => {
          this.posted.push(JSON.parse(JSON.stringify(msg)));
          if (msg && msg.pcm16) {
            this.posted[this.posted.length - 1].pcm16 = msg.pcm16;
          }
        },
      };
    }
  }

  const ctx = {
    AudioWorkletProcessor: MockAudioWorkletProcessor,
    sampleRate,
    Float32Array,
    Int16Array,
    Math,
    registerProcessor(name, cls) {
      registeredName = name;
      RegisteredClass = cls;
    },
  };
  vm.runInNewContext(source, ctx, { filename: workletPath, timeout: 1000 });
  assert.equal(registeredName, 'recorder-processor');
  assert.ok(RegisteredClass);
  return new RegisteredClass();
}

test('AudioWorklet: 16kHz captures exact 640-sample (1280-byte) PCM16 chunks and flushes on stop', () => {
  const proc = loadWorklet(16000);
  proc.port.onmessage({ data: 'start' });

  // Feed 11 blocks of 128 samples = 1408 samples -> 2 full chunks (1280 samples) + 128 remainder
  const block = new Float32Array(128);
  for (let i = 0; i < 128; i++) block[i] = 0.5;
  for (let b = 0; b < 11; b++) {
    assert.equal(proc.process([[block]]), true);
  }

  const chunksBeforeStop = proc.posted.filter(m => m.type === 'chunk');
  assert.equal(chunksBeforeStop.length, 2);
  for (const c of chunksBeforeStop) {
    assert.equal(c.pcm16.byteLength, 1280);
    const view = new Int16Array(c.pcm16);
    assert.equal(view.length, 640);
    assert.ok(Math.abs(view[0] - 16384) <= 1, `expected ~16384, got ${view[0]}`);
    assert.ok(c.volume > -7 && c.volume < -5, `expected ~-6.02 dBFS, got ${c.volume}`);
  }

  proc.port.onmessage({ data: 'stop' });
  const allChunks = proc.posted.filter(m => m.type === 'chunk');
  const doneMsg = proc.posted.find(m => m.type === 'done');
  assert.equal(allChunks.length, 3);
  assert.equal(allChunks[2].pcm16.byteLength, 128 * 2);
  assert.deepEqual(doneMsg, { type: 'done', totalSamples: 1408 });
});

test('AudioWorklet: 48kHz resamples linearly to 16kHz', () => {
  const proc = loadWorklet(48000);
  proc.port.onmessage({ data: 'start' });

  // 1 second @ 48kHz = 375 blocks of 128 samples = 48000 samples
  const block = new Float32Array(128);
  for (let b = 0; b < 375; b++) {
    for (let i = 0; i < 128; i++) {
      const n = b * 128 + i;
      block[i] = Math.sin((2 * Math.PI * 440 * n) / 48000) * 0.8;
    }
    proc.process([[block]]);
  }
  proc.port.onmessage({ data: 'stop' });

  const doneMsg = proc.posted.find(m => m.type === 'done');
  assert.ok(doneMsg);
  assert.ok(Math.abs(doneMsg.totalSamples - 16000) <= 2, `expected ~16000 resampled samples, got ${doneMsg.totalSamples}`);
});

test('AudioWorklet: stop before start does not crash and reports 0 samples', () => {
  const proc = loadWorklet(16000);
  proc.port.onmessage({ data: 'stop' });
  assert.deepEqual(proc.posted, [{ type: 'done', totalSamples: 0 }]);
});

test('local-runtime: loopback URL and header validation invariants', () => {
  const rt = require(runtimePath);
  assert.equal(rt.isLocalApiUrl('http://127.0.0.1:18620/healthz'), true);
  assert.equal(rt.isLocalApiUrl('https://127.0.0.1:18620/healthz'), false);
  assert.equal(rt.isLocalApiUrl('http://127.0.0.1:18610/v1/chat'), false);
  assert.equal(rt.isLocalApiUrl('http://user:pass@127.0.0.1:18620/healthz'), false);
  assert.equal(rt.isLocalApiUrl('https://api.example.invalid/'), false);

  assert.equal(rt.isLocalApiRequest({ host: '127.0.0.1:18620' }), true);
  assert.equal(rt.isLocalApiRequest({ host: '127.0.0.1:18620', origin: 'http://127.0.0.1:18620', 'sec-fetch-site': 'same-origin' }), true);
  assert.equal(rt.isLocalApiRequest({ host: '127.0.0.1:18620', 'sec-fetch-site': 'cross-site' }), false);
  assert.equal(rt.isLocalApiRequest({ host: '127.0.0.1:18620', origin: 'https://evil.invalid' }), false);
  assert.equal(rt.isLocalApiRequest({ host: 'localhost:8080' }), false);

  const prof = rt.localProfile(null, { firstName: 'An', lastName: 'Le' }, () => 'uuid-1');
  assert.equal(prof.id, 'uuid-1');
  assert.equal(prof.email, 'local@localhost');
  assert.equal(prof.firstName, 'An');
});
