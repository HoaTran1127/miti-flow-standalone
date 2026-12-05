'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadPreload(relPath) {
  const fullPath = path.join(ROOT, relPath);
  const code = fs.readFileSync(fullPath, 'utf8');
  const exposed = {};
  const invokes = [];
  const sends = [];
  const ipc = new EventEmitter();

  const mockElectron = {
    contextBridge: {
      exposeInMainWorld(key, api) {
        exposed[key] = api;
      },
    },
    ipcRenderer: {
      invoke(ch, payload) {
        invokes.push([ch, payload]);
        return Promise.resolve({ ok: true, ch });
      },
      send(ch, payload) {
        sends.push([ch, payload]);
      },
      on(ch, fn) {
        ipc.on(ch, fn);
      },
      removeListener(ch, fn) {
        ipc.removeListener(ch, fn);
      },
    },
  };

  vm.runInNewContext(code, {
    require(id) {
      if (id === 'electron') return mockElectron;
      throw new Error(`Disallowed preload require: ${id}`);
    },
    Set,
    Promise,
    Error,
    Object,
  }, { filename: fullPath, timeout: 1000 });

  return { exposed, invokes, sends, ipc };
}

test('hub-preload: enforces allowlist on invoke and on, strips IPC event object', async () => {
  const { exposed, invokes, ipc } = loadPreload('src/preload/hub-preload.js');
  assert.ok(exposed.mitiApi);
  assert.equal(exposed.mitiApi.ipcRenderer, undefined);

  await assert.rejects(
    () => exposed.mitiApi.invoke('shell:exec', { cmd: 'calc' }),
    /Unauthorized IPC channel/
  );
  assert.equal(invokes.length, 0);

  const res = await exposed.mitiApi.invoke('history:list', { limit: 10 });
  assert.equal(res.ch, 'history:list');
  assert.equal(invokes.length, 1);

  const got = [];
  const offUnauthorized = exposed.mitiApi.on('arbitrary:channel', d => got.push(d));
  ipc.emit('arbitrary:channel', { sender: {} }, 'bad');
  assert.equal(got.length, 0);
  offUnauthorized();

  const offOk = exposed.mitiApi.on('miti:mode-changed', d => got.push(d));
  ipc.emit('miti:mode-changed', { sender: 'internal' }, { mode: 'private' });
  assert.deepEqual(got, [{ mode: 'private' }]);
  offOk();
  ipc.emit('miti:mode-changed', { sender: 'internal' }, { mode: 'accurate' });
  assert.equal(got.length, 1);
});

test('mic-preload: exposes only micApi dictation channels and unsubscribes cleanly', () => {
  const { exposed, sends, ipc } = loadPreload('src/preload/mic-preload.js');
  assert.ok(exposed.micApi);
  assert.equal(exposed.micApi.ipcRenderer, undefined);

  const events = [];
  const offStart = exposed.micApi.onStart(p => events.push(['start', p]));
  const offStop = exposed.micApi.onStop(p => events.push(['stop', p]));
  const offCue = exposed.micApi.onCue(k => events.push(['cue', k]));

  ipc.emit('dictation:audioStart', {}, { sessionId: 's1' });
  ipc.emit('media:playCue', {}, 'start');
  ipc.emit('dictation:audioStop', {}, { sessionId: 's1' });
  assert.deepEqual(events, [
    ['start', { sessionId: 's1' }],
    ['cue', 'start'],
    ['stop', { sessionId: 's1' }],
  ]);

  offStart();
  offStop();
  offCue();
  ipc.emit('dictation:audioStart', {}, { sessionId: 's2' });
  assert.equal(events.length, 3);

  exposed.micApi.sendStarted({ sessionId: 's1' });
  exposed.micApi.sendChunk({ sessionId: 's1', index: 0 });
  exposed.micApi.sendDone({ sessionId: 's1', totalSamples: 640 });
  exposed.micApi.sendError({ error: 'denied' });
  assert.deepEqual(sends.map(x => x[0]), [
    'dictation:recordingStarted',
    'dictation:audioChunk',
    'dictation:recordingDone',
    'dictation:micAcquisitionFailed',
  ]);
});

test('overlay-preload: exposes only overlay/radial channels', async () => {
  const { exposed, invokes, ipc } = loadPreload('src/preload/overlay-preload.js');
  assert.ok(exposed.mitiOverlayApi);

  await exposed.mitiOverlayApi.sendAction({ id: '1', action: 'apply' });
  await exposed.mitiOverlayApi.sendUiEvent({ type: 'hover', value: true });
  await exposed.mitiOverlayApi.sendRadialEvent({ type: 'pick', payload: { idx: 0 } });
  assert.deepEqual(invokes.map(x => x[0]), ['overlay:action', 'overlay:uiEvent', 'radial:uiEvent']);

  const states = [];
  const off = exposed.mitiOverlayApi.onState(s => states.push(s));
  ipc.emit('overlay:state', {}, { visible: true });
  assert.deepEqual(states, [{ visible: true }]);
  off();
  ipc.emit('overlay:state', {}, { visible: false });
  assert.equal(states.length, 1);
});
