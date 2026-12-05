# muse-noise-worker.py unit tests (fake transport, no network).
import asyncio
import importlib.util
import io
import json
import os
import sys
from pathlib import Path

os.environ['MITI_NOISE_WORKER_NOMAIN'] = '1'
spec = importlib.util.spec_from_file_location('w', Path(__file__).resolve().parents[1] / '..' / 'src' / 'workers' / 'muse-noise-worker.py')
w = importlib.util.module_from_spec(spec)
spec.loader.exec_module(w)


class MuseGenerationError(Exception):
    pass


class MuseAuthError(MuseGenerationError):
    pass


class Resp:
    def __init__(self, status=200, body=None):
        self.status = status
        self._b = body or {}

    def json(self):
        return self._b


class Fake:
    connect_error = None
    dead_task = None
    events = []

    def __init__(self, cookies):
        self.node = 'n1'
        self.responses = {1: type('R', (), {'body': bytearray()})()}
        self.closed = False

    async def connect(self):
        if Fake.connect_error:
            raise Fake.connect_error
        if Fake.dead_task:
            task = asyncio.get_running_loop().create_future()
            task.set_result(None)
            setattr(self, Fake.dead_task, task)

    async def subscribe(self):
        return 1, {}

    def new_task_node(self):
        return self.node

    def _mark(self, n):
        pass

    async def request(self, m, p, b, t):
        for e in Fake.events:
            self.responses[1].body.extend((json.dumps(e) + '\n').encode())
        return Resp(200, {'message_id': 'm1'})

    async def wait_update(self, s, t):
        await asyncio.sleep(0.001)

    async def close(self):
        self.closed = True


def run(jobs, client=None):
    w.HatchProtocolClient = client or Fake
    out = io.StringIO()
    sys.stdin = io.StringIO(''.join(json.dumps(j) + '\n' for j in jobs))
    old = sys.stdout
    sys.stdout = out
    try:
        asyncio.run(w.main())
    finally:
        sys.stdout = old
        return [json.loads(l) for l in out.getvalue().splitlines() if l.strip()]


ok = fail = 0


def check(name, cond, info=None):
    global ok, fail
    if cond:
        ok += 1
        print('OK  ', name)
    else:
        fail += 1
        print("FAIL", name, '' if info is None else info)


URL = 'https://muse.ai/api/session?vm_state=live&token=SECRET'
cases = [
    (MuseGenerationError('Muse VM is not RUNNING (state=STOPPED)'), 'vm-not-running'),
    (MuseGenerationError('Muse workspace is not assigned'), 'not-assigned'),
    (MuseGenerationError('Muse session lacks VM connection information'), 'not-assigned'),
    (MuseGenerationError('Muse hatch/token returned no token'), 'token'),
    (MuseGenerationError('Noise WebSocket connection failed (ConnectionError)'), 'ws-failed'),
    (MuseGenerationError('chat.subscribe HTTP 500'), 'subscribe'),
    (MuseGenerationError('Noise connection closed'), 'closed'),
    (MuseGenerationError('Muse HTTP 503 for ' + URL), 'http-503'),
    (MuseAuthError('Muse session authentication failed (HTTP 401)'), 'auth'),
    (TimeoutError(), 'timeout'),
    (RuntimeError('generation-failed'), 'generation-failed'),
    (RuntimeError('stream-http-429'), 'http-429'),
    (ValueError('x ' + URL), 'other'),
]
for e, code in cases:
    check('code %s' % code, w.error_code(e) == code)

w.HatchProtocolClient = Fake
Fake.connect_error = MuseGenerationError('Muse VM is not RUNNING ' + URL)
r = run([{'id': 1, 'cookies': {'hatch_sess': 'a'}, 'prompt': 'câu bí mật'}])[0]
check('connect fail -> ok false, code vm-not-running, stage pre', r['ok'] is False and r['code'] == 'vm-not-running' and r['stage'] == 'pre')
check('connect fail -> connectMs number', isinstance(r['connectMs'], int))
check('no URL / token / prompt in output', 'muse.ai' not in json.dumps(r) and 'SECRET' not in json.dumps(r) and 'bí mật' not in json.dumps(r, ensure_ascii=False))

Fake.connect_error = None
Fake.events = [
    {'event': 'other', 'payload': {'chat_context': {'device_id': 'zz'}}},
    {'event': 'delta.status', 'seq': 1, 'payload': {'reply_to_message_id': 'm1'}},
    {'event': 'delta.message_done', 'seq': 2, 'payload': {'reply_to_message_id': 'm1', 'status': 'completed',
        'transcript': {'messages': [{'content': [{'type': 'text', 'text': 'Bản sửa.'}]}]}}},
]
res = run([{'id': 2, 'cookies': {'hatch_sess': 'a'}, 'warm': True},
           {'id': 3, 'cookies': {'hatch_sess': 'a'}, 'prompt': 'p', 'replyMs': 3000}])
warm = res[0]
done = [x for x in res if x.get('id') == 3 and 'ok' in x][0]
check('warm -> connectMs on new connection', warm['ok'] and isinstance(warm['connectMs'], int) and warm['reused'] is False)
check('reply only in transcript -> text', done['ok'] and done['text'] == 'Bản sửa.')
check('firstMs set from first matching event', isinstance(done['firstMs'], (int, float)))
check('events counts matching only', done['events'] == 2 and done['streamed'] is False)
check('reused turn -> connectMs null, reused true', done['connectMs'] is None and done['reused'] is True)
check('stages sent + ack emitted', [x.get('stage') for x in res if x.get('id') == 3 and 'ok' not in x] == ['sent', 'ack'])

Fake.events = [{'event': 'delta.text_append', 'seq': 1, 'payload': {'reply_to_message_id': 'm1', 'text': 'A'}},
               {'event': 'delta.message_done', 'seq': 2, 'payload': {'reply_to_message_id': 'm1', 'status': 'failed'}}]
r = [x for x in run([{'id': 4, 'cookies': {'hatch_sess': 'a'}, 'prompt': 'p'}]) if 'ok' in x][0]
check('generation failed after ack -> code generation-failed, stage ack', r['ok'] is False and r['code'] == 'generation-failed' and r['stage'] == 'ack' and isinstance(r['ackMs'], int))

Fake.events = []
r = [x for x in run([{'id': 5, 'cookies': {'hatch_sess': 'a'}, 'prompt': 'p', 'replyMs': 50}]) if 'ok' in x][0]
check('no reply in replyMs -> code timeout', r['ok'] is False and r['code'] == 'timeout' and r['stage'] == 'ack')

for kind in ('receiver_task', 'heartbeat_task'):
    Fake.dead_task = kind
    res = run([{'id': 6, 'cookies': {'hatch_sess': 'a'}, 'warm': True},
               {'id': 7, 'cookies': {'hatch_sess': 'a'}, 'warm': True}])
    done = [x for x in res if x.get('id') == 7 and x.get('ok')][0]
    check(kind + ' stopped -> reconnect instead of reused warm', done['reused'] is False)
    check(kind + ' stopped -> content-free readiness false', any(x == {'event': 'readiness', 'ready': False} for x in res))
Fake.dead_task = None
w.HatchProtocolClient = Fake

# [MUSE-STALL-FIX] Ket noi im lang ma chet (receiver ket thuc) -> bao `closed` ngay, khong ngong het replyMs.
_conns = {}


class DeadConn(Fake):
    dead = True

    def __init__(self, cookies):
        super().__init__(cookies)
        _conns['dead'] = self

    async def close(self):
        self.closed = True


async def _connect(self):
    await Fake.connect(self)
    if getattr(self, 'dead', False):
        task = asyncio.get_running_loop().create_future()
        task.set_result(None)
        self.receiver_task = task


DeadConn.connect = _connect
Fake.events = []
import time as _time
_t0 = _time.monotonic()
r = [x for x in run([{'id': 8, 'cookies': {'hatch_sess': 'a'}, 'prompt': 'p', 'replyMs': 3000, 'idleMs': 1000}], DeadConn) if 'ok' in x][0]
_elapsed = _time.monotonic() - _t0
check('dead session -> code closed, stage ack', r['ok'] is False and r['code'] == 'closed' and r['stage'] == 'ack')
check('dead session -> no hang (< 2 s, replyMs 3 s)', _elapsed < 2)
check('dead session -> closed so the next turn reconnects', _conns['dead'].closed is True)

# [MUSE-STALL-FIX-2] Da co chu KIN (JSON hop le) roi stream im lang: chot luot theo textIdleMs, KHONG doi
# message_done/hit replyMs (log cu: du 41 ky tu tu 409 ms van doi 18-21 s). Day la vox cua Loi 1.
w.HatchProtocolClient = Fake
Fake.connect_error = None
Fake.events = [{'event': 'delta.text_append', 'seq': 1,
                'payload': {'reply_to_message_id': 'm1', 'text': '{"text":"Bản sửa."}'}}]
_t0 = _time.monotonic()
r = [x for x in run([{'id': 9, 'cookies': {'hatch_sess': 'a'}, 'prompt': 'p', 'replyMs': 8000, 'textIdleMs': 200}]) if 'ok' in x][0]
_elapsed = _time.monotonic() - _t0
check('complete JSON then silence -> ok via text-idle', r['ok'] is True and r['ended'] == 'text-idle')
check('complete JSON then silence -> fast (< 2 s, not replyMs 8 s)', _elapsed < 2)
check('text-idle turn -> text preserved', 'Bản sửa.' in r['text'])

# Chunk dang do (JSON chua dong ngoac) khong duoc cat non: phai doi den replyMs roi timeout.
Fake.events = [{'event': 'delta.text_append', 'seq': 1,
                'payload': {'reply_to_message_id': 'm1', 'text': '{"text":"Bản s'}}]
_t0 = _time.monotonic()
r = [x for x in run([{'id': 10, 'cookies': {'hatch_sess': 'a'}, 'prompt': 'p', 'replyMs': 500, 'textIdleMs': 80}]) if 'ok' in x][0]
_elapsed = _time.monotonic() - _t0
check('partial JSON + textIdle -> NOT cut early, code timeout', r['ok'] is False and r['code'] == 'timeout')
check('partial JSON + textIdle -> waited for replyMs (>= 0,4 s)', _elapsed >= 0.4)

print('%d/%d' % (ok, ok + fail))
sys.exit(1 if fail else 0)
