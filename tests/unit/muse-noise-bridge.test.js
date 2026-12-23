'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const bridgePath = path.resolve(__dirname, '../../src/workers/muse-noise-bridge.js');

// clock: { set: setTimeout, clear: clearTimeout } — mac dinh ghi lai moc ms (gia lap), test bo dao im
// lang truyen dong ho that de timer 50,2 s duoc hen va huy that.
function harness(cfg, clock) {
  const h = { sent: [], spawned: 0, private: false, killed: 0, timers: [], handles: [] };
  let listener;
  const c = {
    fs: {
      readFileSync: () => JSON.stringify(Object.assign({ enabled: true, python: 'python', worker: 'worker' }, cfg)),
    },
    path,
    cp: {
      spawn: () => {
        h.spawned++;
        const child = new EventEmitter();
        // Gia lap stream that: `readline`/`write` co callback va `on` tra lai stream (bridge gan
        // `stdin.on('error')` va goi `write(line, cb)`).
        const stream = () => ({ on: () => stream(), write: (line, cb) => { h.sent.push(JSON.parse(line)); if (cb) cb(null); return true; } });
        child.stdout = Object.assign(stream(), { isStdout: true });
        child.stderr = stream();
        child.stdin = stream();
        child.kill = () => { h.killed++; };
        return child;
      },
    },
    // Bridge mo HAI interface (stdout = dong JSON cua worker, stderr = duoi loi de `diag`).
    // `on` tra lai chinh no de chuoi `.on(...)` cua bridge khong nem loi tren gia lap.
    readline: {
      createInterface: ({ input }) => ({
        on(_, cb) { if (input && input.isStdout) listener = cb; return this; },
      }),
    },
  };
  const context = {
    process: { env: {} },
    module: { exports: {} },
    require: (name) => {
      if (name === 'child_process') return c.cp;
      if (c[name]) return c[name];
      throw Error(name);
    },
    setTimeout: clock ? (fn, ms) => { h.timers.push(ms); const t = clock.set(fn, ms); h.handles.push(t); return t; }
      : (fn, ms) => { h.timers.push(ms); return { unref() {} }; },
    clearTimeout: clock ? t => { clock.clear(t); } : () => {},
  };
  vm.runInNewContext(fs.readFileSync(bridgePath, 'utf8'), context);
  h.bridge = context.module.exports;
  h.reply = (value) => listener(JSON.stringify(value));
  h.ask = () => h.bridge.ask({ configPath: 'config', cookies: { hatch_sess: 'fake' }, prompt: 'text', privateMode: () => h.private });
  return h;
}

test('private mode blocks child and credentials before spawn', async () => {
  const h = harness();
  h.private = true;
  await assert.rejects(h.ask(), /private/);
  assert.equal(h.spawned, 0);
  assert.equal(h.sent.length, 0);
});

test('correlates response IDs, refuses concurrent turns, and closes on privacy transition', async () => {
  const h = harness();
  const p = h.ask();
  await assert.rejects(h.ask(), /busy/);
  h.reply({ id: 999, ok: true, text: 'wrong' });
  h.reply({ id: h.sent[0].id, ok: true, text: 'right' });
  assert.equal((await p).text, 'right');
  const q = h.ask();
  h.private = true;
  h.bridge.close();
  await assert.rejects(q, /closed/);
  assert.equal(h.killed, 1);
});

test('sent stage does not resolve; close after send rejects with noiseStage sent', async () => {
  const h = harness();
  const p = h.ask();
  const id = h.sent[0].id;
  h.reply({ id, stage: 'sent' });
  let settled = false;
  p.then(() => { settled = true; }, () => { settled = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, false);
  assert.equal(h.bridge.busy(), true);
  // [MUSE-LATENCY-SEGMENT] Bridge chi bao `closed` khi worker that su bao loi/thoat; dong chủ dong
  // ma worker da `ack` -> ma loi mac dinh `timeout` (noise-timeout), giong noise-closed deu la loi Noise.
  h.bridge.close();
  await assert.rejects(p, (e) => /^noise-(closed|timeout)$/.test(e.message) && e.noiseStage === 'sent');
  assert.equal(h.bridge.busy(), false);
});

test('worker error before any stage carries noiseStage pre; rejected carries rejected', async () => {
  const h = harness();
  const p = h.ask();
  h.reply({ id: h.sent[0].id, ok: false, error: 'ConnectionError' });
  await assert.rejects(p, (e) => e.noiseStage === 'pre' && /noise-ConnectionError/.test(e.message));
  const q = h.ask();
  const id = h.sent[1].id;
  h.reply({ id, stage: 'sent' });
  h.reply({ id, ok: false, error: 'RuntimeError', stage: 'rejected' });
  await assert.rejects(q, (e) => e.noiseStage === 'rejected');
  const r3 = h.ask();
  await assert.rejects(h.ask(), (e) => e.noiseStage === 'pre' && /busy/.test(e.message));
  h.bridge.close();
  await assert.rejects(r3, (e) => e.noiseStage === 'pre');
});

test('idleMs from config drives idle timer; per-turn timeout and replyMs forwarded', async () => {
  const h = harness({ idleMs: 1800000 });
  const p = h.bridge.ask({ configPath: 'c', cookies: {}, prompt: 't', privateMode: () => false, timeoutMs: 105000, replyMs: 85000 });
  assert.equal(h.sent[0].replyMs, 85000);
  assert.ok(h.timers.includes(105000));
  h.reply({ id: h.sent[0].id, stage: 'ack', ms: 320 });
  h.reply({ id: h.sent[0].id, ok: true, text: 'x', ackMs: 320 });
  assert.equal((await p).text, 'x');
  assert.ok(h.timers.includes(1800000));
  const h2 = harness({ idleMs: 5 });
  const q = h2.ask();
  h2.reply({ id: h2.sent[0].id, ok: true, text: '' });
  await q;
  assert.ok(h2.timers.includes(180000));
  assert.ok(h2.timers.includes(65000));
});

test('[MUSE-STALL-FIX] ack then silence -> reaped as stalled well before timeoutMs; session kept', async () => {
  // Bo dao 50,2 s cua bridge hen that; chi nen no xuong 15 ms de test nhanh (tran timeoutMs 60 s giu that).
  const clock = {
    set: (fn, ms) => setTimeout(fn, ms === 50200 ? 15 : ms),
    clear: t => clearTimeout(t),
  };
  const h = harness({}, clock);
  const q = h.bridge.ask({ configPath: 'c', cookies: {}, prompt: 't', privateMode: () => false, timeoutMs: 60000, replyMs: 8000 });
  assert.equal(h.sent[0].idleMs, 6000, '8000*0,6 = 4800 -> san 6000');
  // Ack phai roi SAU khoang `ask()` chay dong bo: bridge hen bo dao luc tao luot roi hen lai khi nhan dong
  // `ack` (hen lai dem lai tu luc hen), neu ack chay ngay trong `ask()` thi bo dao 15 ms an mat luot.
  setImmediate(() => h.reply({ id: h.sent[0].id, stage: 'ack', ms: 300 }));
  // Worker da ack roi im lang: bo dao phai ket thuc luot (ma timeout -> NOISE_TIMEOUT), khong cho 60 s.
  await assert.rejects(q, (e) => e.noiseCode === 'timeout' && e.ackMs === 300 && /stalled/.test(e.message));
  assert.equal(h.bridge.busy(), false);
  assert.equal(h.killed, 0, 'luot im lang khong giet tien trinh (dung lai duoc cho luot sau)');
  h.bridge.close();
});

test('[MUSE-STALL-FIX] any worker line (stage) pushes the idle reaper back', async () => {
  let armed = 0, cleared = 0;
  const clock = { set: (fn, ms) => { armed++; return { ms, fn }; }, clear: () => { cleared++; } };
  const h = harness({}, clock);
  const p = h.bridge.ask({ configPath: 'c', cookies: {}, prompt: 't', privateMode: () => false, timeoutMs: 60000, replyMs: 8000 });
  p.catch(() => {});
  const armedAfterAsk = armed, clearedAfterAsk = cleared;
  h.reply({ id: h.sent[0].id, stage: 'sent' });
  assert.ok(armed > armedAfterAsk && cleared > clearedAfterAsk, 'dong `sent` hen lai bo dao (clear + set)');
  h.reply({ id: h.sent[0].id, ok: true, text: 'x' });
  assert.equal((await p).text, 'x');
});

test('[MUSE-STALL-FIX] worker idleMs forwarded per reply (0,6 replyMs, 6-20 s); textIdleMs 2 s; warm has none', async () => {
  const h = harness();
  const p = h.bridge.ask({ configPath: 'c', cookies: {}, prompt: 't', privateMode: () => false, timeoutMs: 105000, replyMs: 85000 });
  assert.equal(h.sent[0].replyMs, 85000);
  assert.equal(h.sent[0].idleMs, 20000, '85000*0,6 = 51000 -> tran 20 s');
  assert.equal(h.sent[0].textIdleMs, 2000, 'nguong rieng sau khi da co chu kin');
  h.reply({ id: h.sent[0].id, ok: true, text: 'x' });
  await p;
  const q = h.bridge.ask({ configPath: 'c', cookies: {}, prompt: null, privateMode: () => false, timeoutMs: 25000 });
  assert.equal(q && typeof q.then, 'function');
  assert.equal(h.sent[1].idleMs, undefined, 'luot warm khong cat im lang');
  assert.equal(h.sent[1].textIdleMs, undefined, 'luot warm khong co text-idle');
  h.reply({ id: h.sent[1].id, ok: true, text: '' });
  await q;
  const r = h.bridge.ask({ configPath: 'c', cookies: {}, prompt: 't', privateMode: () => false, timeoutMs: 16000, replyMs: 12000 });
  assert.equal(h.sent[2].idleMs, 7200, '12000*0,6 = 7200 (khong vuot san 6000)');
  assert.equal(h.sent[2].textIdleMs, 2000);
  h.reply({ id: h.sent[2].id, ok: true, text: '' });
  await r;
});

test('busy() reflects in-flight turn', async () => {
  const h = harness();
  assert.equal(h.bridge.busy(), false);
  const p = h.ask();
  assert.equal(h.bridge.busy(), true);
  h.reply({ id: h.sent[0].id, ok: true, text: 'a' });
  await p;
  assert.equal(h.bridge.busy(), false);
});

test('readiness follows successful subscribe/reply, idle disconnect, errors and close', async () => {
  const h = harness();
  assert.equal(h.bridge.isReady(), false);
  const p = h.ask();
  assert.equal(h.bridge.isReady(), false);
  h.reply({ id: h.sent[0].id, ok: true, text: '' });
  await p;
  assert.equal(h.bridge.isReady(), true);
  h.reply({ event: 'readiness', ready: false });
  assert.equal(h.bridge.isReady(), false);
  const q = h.ask();
  h.reply({ id: h.sent[1].id, ok: true, text: 'x' });
  await q;
  assert.equal(h.bridge.isReady(), true);
  const r = h.ask();
  h.reply({ id: h.sent[2].id, ok: false, error: 'TimeoutError', code: 'timeout' });
  await assert.rejects(r);
  assert.equal(h.bridge.isReady(), false);
  h.bridge.close();
  assert.equal(h.bridge.isReady(), false);
});

test('[NOISE-FIRST-WATCHDOG] firstTokenMs/reusedFirstMs forwarded; a reused ack-then-silence marks the session dirty and the next turn sends fresh', async () => {
  const h = harness();
  const p = h.bridge.ask({ configPath: 'c', cookies: {}, prompt: 't', privateMode: () => false, timeoutMs: 60000, replyMs: 20000 });
  assert.equal(h.sent[0].firstTokenMs, 4000, 'fresh channel waits FIRST_TOKEN_MS');
  assert.equal(h.sent[0].reusedFirstMs, 2000, 'reused channel is reaped after 2 s');
  assert.equal(h.sent[0].fresh, undefined);
  // Worker: reused channel, ack then no event -> timeout with reused:true, events 0.
  h.reply({ id: h.sent[0].id, ok: true, text: '', reused: false });
  await p;
  const q = h.bridge.ask({ configPath: 'c', cookies: {}, prompt: 't', privateMode: () => false, timeoutMs: 60000, replyMs: 20000 });
  h.reply({ id: h.sent[1].id, stage: 'ack', ms: 320 });
  h.reply({ id: h.sent[1].id, ok: false, error: 'TimeoutError', code: 'timeout', stage: 'ack', ackMs: 320, reused: true, events: 0 });
  await assert.rejects(q, (e) => e.noiseCode === 'timeout' && e.reused === true && e.events === 0 && e.ackMs === 320);
  const r = h.bridge.ask({ configPath: 'c', cookies: {}, prompt: 't', privateMode: () => false, timeoutMs: 60000, replyMs: 20000 });
  assert.equal(h.sent[2].fresh, true, 'next turn must not reuse the bad channel');
  h.reply({ id: h.sent[2].id, ok: true, text: 'x', reused: false });
  await r;
  const s = h.bridge.ask({ configPath: 'c', cookies: {}, prompt: 't', privateMode: () => false, timeoutMs: 60000, replyMs: 20000 });
  assert.equal(h.sent[3].fresh, undefined, 'a clean new connection clears dirty');
  h.reply({ id: h.sent[3].id, ok: true, text: 'y', reused: true });
  await s;
  h.bridge.close();
});

test('[NOISE-FIRST-WATCHDOG] a channel that answered is not marked dirty on a later stall', async () => {
  const h = harness();
  const p = h.bridge.ask({ configPath: 'c', cookies: {}, prompt: 't', privateMode: () => false, timeoutMs: 60000, replyMs: 20000 });
  h.reply({ id: h.sent[0].id, ok: true, text: 'x', reused: true });
  await p;
  const q = h.bridge.ask({ configPath: 'c', cookies: {}, prompt: 't', privateMode: () => false, timeoutMs: 60000, replyMs: 20000 });
  h.reply({ id: h.sent[1].id, ok: false, error: 'TimeoutError', code: 'timeout', stage: 'ack', ackMs: 9000, reused: true, events: 3 });
  await assert.rejects(q);
  const r = h.bridge.ask({ configPath: 'c', cookies: {}, prompt: 't', privateMode: () => false, timeoutMs: 60000, replyMs: 20000 });
  assert.equal(h.sent[2].fresh, undefined, 'events were received: keep the live session');
  h.reply({ id: h.sent[2].id, ok: true, text: 'z', reused: true });
  await r;
  h.bridge.close();
});

test('worker code/connectMs/ackMs forwarded on error; connectMs/events kept on success', async () => {
  const h = harness();
  const p = h.ask();
  h.reply({ id: h.sent[0].id, ok: false, error: 'MuseGenerationError', code: 'vm-not-running', stage: 'pre', connectMs: 2100 });
  await assert.rejects(p, (e) => e.noiseStage === 'pre' && e.noiseCode === 'vm-not-running' && e.connectMs === 2100 && !/http|muse\.ai/i.test(e.message));
  const q = h.ask();
  const id = h.sent[1].id;
  h.reply({ id, stage: 'ack', ms: 410 });
  h.reply({ id, ok: false, error: 'TimeoutError', code: 'timeout', stage: 'ack' });
  await assert.rejects(q, (e) => e.noiseCode === 'timeout' && e.ackMs === 410);
  const r = h.ask();
  h.reply({ id: h.sent[2].id, ok: true, text: 'x', connectMs: 1900, events: 4, firstMs: 800 });
  const v = await r;
  assert.equal(v.connectMs, 1900);
  assert.equal(v.events, 4);
  const s = h.ask();
  h.reply({ id: h.sent[3].id, ok: false, error: 'X' });
  await assert.rejects(s, (e) => e.noiseCode === 'other');
  const t = h.ask();
  h.bridge.close();
  await assert.rejects(t, (e) => e.noiseCode === 'closed' && e.noiseStage === 'pre');
  const u = h.ask();
  h.reply({ id: h.sent[5].id, stage: 'sent' });
  h.bridge.close();
  await assert.rejects(u, (e) => e.noiseCode === 'timeout');
});
