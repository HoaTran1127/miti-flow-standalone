import asyncio,json,sys,time,re
import os,importlib.util
from pathlib import Path

# [FIX-NOISE-RUNTIME] Thu muc goi Python dong goi (requests / websockets / cryptography / protobuf).
# Ban goc chi tro vao MOT duong dan tuyet doi cua app cu; khi doi ten thu muc (MiTiFlow) ma khong
# chep runtime sang, worker chet ngay o `import requests` -> bridge thay tien trinh dong ->
# "noise-closed", va Muse khong bao gio san sang (that bai IM LANG, khong co dong log nao noi ly do).
# Nay thu theo thu tu, CHI DOC, khong ghi vao bat ky thu muc nao khong phai cua MiTi Flow:
#   1. %LOCALAPPDATA%\MiTiFlow\noise-runtime\packages   (runtime cua chinh MiTi Flow)
#   2. <workers>\noise-runtime\packages                  (neu dong goi kem runtime)
#   3. Bat ky <dir>\noise-runtime\packages nao khac trong %LOCALAPPDATA% (runtime con lai tren may,
#      do lan cai dat truoc de lai). Do bang cach liet ke, KHONG hard-code ten thu muc cu.
def _scan_localappdata_runtimes(local, skip):
    found=[]
    try:
        for child in sorted(Path(local).iterdir()):
            if child.name.lower() in skip: continue
            cand=child/'noise-runtime'/'packages'
            if cand.is_dir(): found.append(cand)
    except OSError:
        pass
    return found

def _noise_runtime_dirs():
    here=Path(__file__).resolve().parent
    local=os.environ.get('LOCALAPPDATA','') or ''
    out=[]
    if local: out.append(Path(local)/'MiTiFlow'/'noise-runtime'/'packages')
    out.append(here/'noise-runtime'/'packages')
    if local: out.extend(_scan_localappdata_runtimes(local,{'mitiflow'}))
    seen=set();uniq=[]
    for p in out:
        if not p.is_dir(): continue
        key=str(p).lower()
        if key in seen: continue
        seen.add(key);uniq.append(p)
    return uniq

NOISE_RUNTIME_DIRS=_noise_runtime_dirs()
# insert(0) lan luot theo thu tu NGUOC de thu muc uu tien nhat nam dau sys.path.
for _p in reversed(NOISE_RUNTIME_DIRS):
    sys.path.insert(0,str(_p))

# [MUSE-LATENCY-SEGMENT] error codes + connectMs/firstMs/events. noise-worker.test.py imports this file with
# MITI_NOISE_WORKER_NOMAIN=1 and a fake transport, so the module-level transport load is optional there.
HatchProtocolClient=None
if not os.environ.get('MITI_NOISE_WORKER_NOMAIN'):
 try:
  spec=importlib.util.spec_from_file_location('miti_noise_transport',Path(__file__).with_name('muse-noise-transport.py'))
  transport=importlib.util.module_from_spec(spec);sys.modules[spec.name]=transport;spec.loader.exec_module(transport)
  HatchProtocolClient=transport.HatchProtocolClient
 except Exception as _e:
  # Khong co goi Python -> bao RO ly do cho main (JSON, khong cookie/khong URL), roi thoat ma 3.
  # Truoc day traceback chi ra stderr (bridge bo qua) nen nguoi dung chi thay "Muse chua san sang".
  _missing=getattr(_e,'name',None) or type(_e).__name__
  # 'python' + 'abi': goi dong goi co the duoc build cho ban Python khac (vd _cffi_backend.cp312
  # khong nap duoc tren 3.13). Kem 2 truong nay thi loi ABI hien ra duoc ly do, khong con la
  # "Muse chua san sang" mo ho.
  print(json.dumps({'event':'diag','code':'noise-python-deps','missing':str(_missing),
   'detail':(type(_e).__name__+': '+str(_e))[:200],
   'python':sys.version.split()[0],'abi':'cp'+str(sys.version_info[0])+str(sys.version_info[1]),
   'paths':[str(p) for p in NOISE_RUNTIME_DIRS]},ensure_ascii=False),flush=True)
  sys.exit(3)
# Fixed, content-free codes. Exception messages may include handshake URLs: never print them.
_CODES=(
 ('is not RUNNING','vm-not-running'),('not assigned','not-assigned'),('lacks VM connection','not-assigned'),
 ('returned no token','token'),('hatch/token','token'),('WebSocket connection failed','ws-failed'),
 ('chat.subscribe','subscribe'),('Noise connection closed','closed'),('Noise receive failed','closed'),
 ('stream reset','closed'),('Confidential','confidential'),('confidential','confidential'),
 ('HTTP request failed','network'),('bootstrap response','bootstrap'),
)
def error_code(e):
 name=type(e).__name__;msg=str(e)
 if name=='MuseAuthError':return 'auth'
 if isinstance(e,(TimeoutError,asyncio.TimeoutError)) or name=='TimeoutError':return 'timeout'
 m=re.match(r'^stream-http-(\d{3})$',msg)
 if m:return 'http-'+m.group(1)
 if msg=='generation-failed':return 'generation-failed'
 for needle,code in _CODES:
  if needle in msg:return code
 m=re.search(r'\bHTTP (\d{3})\b',msg)
 if m:return 'http-'+m.group(1)
 return 'other'
def ms_since(t):return round((time.perf_counter()-t)*1000)
async def main():
 for s in (sys.stdout,sys.stdin):
  if hasattr(s,'reconfigure'):s.reconfigure(encoding='utf-8')
 client=None;sub=None;offset=0;fingerprint=None
 try:
  while True:
   line=await asyncio.to_thread(sys.stdin.readline)
   if not line:break
   job=json.loads(line);start=time.perf_counter();rid=job['id'];diary={};stage='pre';ack_ms=None;connect_ms=None
   try:
    cookies=job['cookies'];reused=client is not None and cookies.get('hatch_sess')==fingerprint
    if reused and any(task is not None and task.done() for task in
     (getattr(client,'receiver_task',None),getattr(client,'heartbeat_task',None))):reused=False
    if not reused:
     if client:await client.close()
     client=None
     c0=time.perf_counter()
     client=HatchProtocolClient(cookies);await client.connect();sub,_=await client.subscribe();fingerprint=cookies.get('hatch_sess');offset=len(client.responses[sub].body)
     connect_ms=ms_since(c0)
     # Report idle disconnects immediately; an old connection cannot invalidate its replacement.
     def disconnected(task,owner=client):
      if client is owner:print(json.dumps({'event':'readiness','ready':False}),flush=True)
     for task in (getattr(client,'receiver_task',None),getattr(client,'heartbeat_task',None)):
      if task is not None:task.add_done_callback(disconnected)
    if job.get('warm'):
     print(json.dumps({'id':rid,'ok':True,'text':'','ms':ms_since(start),'reused':reused,'connectMs':connect_ms}),flush=True);continue
    node=client.new_task_node();offset=len(client.responses[sub].body)
    stage='sent';print(json.dumps({'id':rid,'stage':'sent'}),flush=True)
    ack=await client.request('POST','/chat/stream',{'items':[{'type':'text','text':job['prompt']}],'node_id':node,'capabilities':{}},20)
    if ack.status!=200:
     stage='rejected';raise RuntimeError('stream-http-'+str(ack.status))
    stage='ack';ack_ms=ms_since(start);print(json.dumps({'id':rid,'stage':'ack','ms':ack_ms}),flush=True)
    ack_id=ack.json().get('message_id') or ack.json().get('id');client._mark('stream_ack');text=[];first=None;events=0;deadline=time.monotonic()+float(job.get('replyMs') or 25000)/1000;seen=set()
    while time.monotonic()<deadline:
     raw=bytes(client.responses[sub].body);end=raw.rfind(b'\n',offset)
     if end>=offset:
      lines=raw[offset:end+1].splitlines();offset=end+1
      for line in lines:
       if not line.strip():continue
       e=json.loads(line);payload=e.get('payload') or {};ctx=payload.get('chat_context') or {}
       name=e.get('event') or e.get('type') or 'none'
       signature=str(name)+'-'+str(ctx.get('device_id')==node)+'-'+str(bool(ack_id and payload.get('reply_to_message_id')==ack_id))
       diary[signature]=diary.get(signature,0)+1
       if ctx.get('device_id')!=node and not (ack_id and payload.get('reply_to_message_id')==ack_id):continue
       seq=e.get('seq')
       if seq is not None and seq in seen:continue
       if seq is not None:seen.add(seq)
       name=e.get('event') or e.get('type')
       events+=1
       # firstMs = first event of this reply (text delta or any other), not only text_append: the reply
       # often arrives only in message_done.transcript, which left firstMs null before.
       if first is None:first=(time.perf_counter()-start)*1000
       if name=='delta.text_append':
        text.append(str(payload.get('text') or ''))
       if name=='delta.message_done':
        if payload.get('status') not in (None,'completed'):raise RuntimeError('generation-failed')
        out=''.join(text)
        if not out:
         for m in (payload.get('transcript') or {}).get('messages',[]):
          for part in m.get('content',[]):
           if part.get('type')=='text':out+=str(part.get('text') or '')
        print(json.dumps({'id':rid,'ok':True,'text':out,'ms':ms_since(start),'firstMs':first,'ackMs':ack_ms,'reused':reused,
         'connectMs':connect_ms,'events':events,'streamed':bool(text)},ensure_ascii=False),flush=True)
        break
      else:continue
      break
     try: await client.wait_update(sub,1)
     except asyncio.TimeoutError: pass
    else:raise TimeoutError()
   except Exception as e:
    # Exception messages may include handshake URL; expose class + fixed code only.
    if connect_ms is None and stage=='pre':connect_ms=ms_since(start)
    print(json.dumps({'id':rid,'ok':False,'error':type(e).__name__,'code':error_code(e),'stage':stage,'connectMs':connect_ms,'ackMs':ack_ms}),flush=True)
    if client:await client.close()
    client=None;fingerprint=None
 finally:
  if client:await client.close()
if __name__=='__main__' and not os.environ.get('MITI_NOISE_WORKER_NOMAIN'):
 asyncio.run(main())
