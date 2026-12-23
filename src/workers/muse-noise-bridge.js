'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process'),readline=require('readline');
let child=null,flight=null,seq=0,idleTimer=null,idleMs=180000,idleWatch=null,turnTimer=null;
let ready=false;
// [NOISE-FIRST-WATCHDOG] Da `ack` ma chua co su kien khop nao trong FIRST_TOKEN_MS -> worker tu bao
// `first-timeout` va dong phien. Kenh TAI DUNG chi cho REUSED_FIRST_MS (nghi kenh hong ngay, khong doi
// idleMs 6-20 s). Loi 1 (log 06/12 14:05:37): kenh tai dung tra ack 327-356 ms roi im -> NOISE_TIMEOUT 12,5 s.
const FIRST_TOKEN_MS=4000;
const REUSED_FIRST_MS=2000;
// [NOISE-FIRST-WATCHDOG] `dirty` = lan tra loi gan nhat cua worker la first-timeout/stalled tren kenh tai
// dung (khong su kien nao): worker da tu dong phien, bridge gui `fresh` o luot ke tiep de mo ket noi moi.
// Chi xoa khi mot lan tai dung tra ve binh thuong.
let dirty=false;
// [NOISE-SESSION-AGE] Bridge tu dem tu luc worker bao phien san sang: kenh song duoc coi la mo hoi sau
// 20 phut (danh thuc VM / doi wifi / tai khoan) -> worker nhan `fresh` de chot phien truoc khi gui.
let sessionAt=0;
// [MUSE-STALL-FIX] Cat im lang: worker tu bao `stalled` theo job.idleMs (ghi dong ho khi co su kien), bridge
// giu them mot luoi an toan — khong co dong nao (ke ca `stage`) trong IDLE_HARD_MS ke tu su kien cuoi cua
// luot thi tu dong ket noi va bao `stalled` (giu ma `timeout` de backend coi la NOISE_TIMEOUT). Truoc day
// luot chi chet khi timeoutMs (toi 105 s) hoac worker treo ca tien trinh.
const IDLE_HARD_MS=50000;
// [MUSE-STALL-FIX-2] Sau khi da co chu kin: worker chot luot sau 2 s khong co text moi (xem
// muse-noise-worker.py `_text_done`). Khong dung chung voi nguong "truoc khi co chu" (idleMs 6-20 s).
const TEXT_IDLE_MS=2000;
// [FIX-NOISE-DIAG] Ly do THAT khi worker khong len duoc (thieu goi python, python sai duong dan,
// worker thoat ngay). Truoc day bridge spawn voi stdio stderr='ignore' nen moi loi deu thanh
// "noise-closed" — Muse chet im lang, khong mot dong log nao noi vi sao.
let lastDiag=null;
function setDiag(code,detail,extra){lastDiag={code:code||'noise-failed',detail:String(detail||'').slice(0,300),at:Date.now(),...(extra||{})};}
function diagnostic(){return lastDiag;}
function isReady(){return !!child && ready;}
function staged(msg,stage,code){const e=new Error(msg);e.noiseStage=stage||'pre';if(code)e.noiseCode=code;return e;}
function close(){ready=false;sessionAt=0;dirty=false;clearTimeout(idleTimer);clearTimeout(idleWatch);if(turnTimer)clearTimeout(turnTimer);turnTimer=null;const c=child;child=null;if(flight){const f=flight;flight=null;clearTimeout(f.timer);const code=(lastDiag&&lastDiag.code)||(f.stage==='pre'?'closed':'timeout');const e=staged('noise-'+code,f.stage,code);e.noiseDiag=lastDiag;f.reject(e);}if(c)c.kill();}
// Chi ket thuc luot dang bay, giu tien trinh: worker o trang thai la van dung lai duoc cho luot sau.
function reap(){const f=flight;if(!f)return;flight=null;clearTimeout(f.timer);turnTimer=null;clearTimeout(idleWatch);idleWatch=null;idleTimer=setTimeout(close,idleMs);unref(idleTimer);const e=staged('noise-stalled',f.stage,'timeout');e.connectMs=null;e.ackMs=f.ackMs;f.reject(e);}
// Bo dao dem tu luc HEN lai (khong so `Date.now()` o luc hen voi luc chay — dong ho test khong trung voi
// gio that thi bo dao chay sai). Hen lai moi khi co bat ky dong nao cua worker cho luot dang bay.
function armIdle(){clearTimeout(idleWatch);idleWatch=setTimeout(()=>{if(flight)reap();},IDLE_HARD_MS+200);unref(idleWatch);}
// Electron timer co unref(); mot so dong ho thay the (test, sandbox) khong co -> khong duoc nem.
function unref(t){try{if(t&&typeof t.unref==='function')t.unref();}catch{}}
function busy(){return !!flight;}
async function ask({configPath,config:given,cookies,prompt,privateMode,timeoutMs,replyMs}){
 if(privateMode())throw staged('private mode','pre');
 clearTimeout(idleTimer);
 if(flight)throw staged('noise-busy','pre');
 // [A1] caller co the truyen config da cache (muse-backend museNoiseRead); khong truyen thi doc dia nhu cu.
 const config=given&&typeof given==='object'?given:JSON.parse(fs.readFileSync(configPath,'utf8'));
 if(config.enabled!==true)throw staged('noise-disabled','pre');
 idleMs=Number.isInteger(config.idleMs)&&config.idleMs>=30000&&config.idleMs<=7200000?config.idleMs:180000;
 if(!child){
  if(!config.python||!config.worker)throw staged('noise-python-missing','pre','noise-python-missing');
  child=cp.spawn(config.python,['-u',config.worker],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8'}});
  const current=child;
  readline.createInterface({input:current.stdout}).on('line',line=>{
   let r;try{r=JSON.parse(line)}catch{return;}
   if(child!==current)return;
   // [FIX-NOISE-DIAG] worker bao ro ly do khong nap duoc transport (vd thieu `requests`) roi thoat.
   if(r.event==='diag'){setDiag(r.code||'noise-diag',r.detail||r.missing||'',{paths:r.paths});ready=false;return;}
   if(r.event==='readiness'){ready=r.ready===true;if(ready)sessionAt=Date.now();return;}
   const f=flight;if(!f||r.id!==f.id)return;
   if(r.stage&&r.ok===undefined){f.stage=r.stage;if(r.stage==='ack')f.ackMs=r.ms;armIdle();return;}
   flight=null;clearTimeout(f.timer);turnTimer=null;clearTimeout(idleWatch);idleWatch=null;idleTimer=setTimeout(close,idleMs);unref(idleTimer);
   if(privateMode())return f.reject(staged('private mode',r.stage||f.stage));
   ready=r.ok===true;if(ready){sessionAt=Date.now();if(r.reused!==true)dirty=false;}else if(r.reused!==true)dirty=false;
   if(r.ok)return f.resolve(r);
   // Ket noi da chet (worker bao `closed` sau bo dao): tran timeoutMs cua luot het tac dung, dung lai duoc ngay.
   if(r.code==='closed')turnTimer=null;
   // [NOISE-FIRST-WATCHDOG] Worker vua dong phien hong (first-timeout/stalled tren kenh tai dung, khong su
   // kien nao) -> luot sau khong tai dung phien nay nua.
   if(r.reused===true&&(r.code==='timeout'||r.code==='closed')&&!(r.events>0))dirty=true;
   // [MUSE-LATENCY-SEGMENT] ma loi co dinh (vm-not-running, not-assigned, timeout, ...) + moc thoi gian, khong chu.
   const e=staged('noise-'+r.error,r.stage||f.stage);e.noiseCode=typeof r.code==='string'?r.code:'other';
   e.connectMs=typeof r.connectMs==='number'?r.connectMs:null;e.ackMs=typeof r.ackMs==='number'?r.ackMs:f.ackMs;
   e.reused=r.reused===true;e.events=typeof r.events==='number'?r.events:0; // [NOISE-FAST-RECYCLE] backend chi thu lai khi kenh tai dung ack roi im.
   f.reject(e);
  });
  // stderr: giu lai dong cuoi (khong cookie/khong URL — worker khong in chung) de main ghi log that.
  let errTail='';
  readline.createInterface({input:current.stderr}).on('line',line=>{
   if(child!==current)return;
   errTail=(errTail+' '+String(line||'').trim()).trim().slice(-300);
   if(!lastDiag)setDiag('noise-stderr',errTail);
  });
  if(current.stdin&&typeof current.stdin.on==='function')current.stdin.on('error',()=>{if(child===current)close();}); // [P3] EPIPE khi worker da thoat: dong, khong nem loi
  current.on('error',(e)=>{if(child===current){setDiag('noise-spawn',String((e&&e.message)||e));close();}});
  current.on('exit',(code)=>{if(child===current){if(!lastDiag)setDiag('noise-exit','exit '+code);close();}});
 }
 return new Promise((resolve,reject)=>{
  const id=++seq;const f={id,resolve,reject,stage:'pre',ackMs:null,timer:null};
  // [MUSE-STALL-FIX] Tran cu (timeoutMs) chi con la luoi cuoi: bo dao im lang (50 s khong dong nao) va
  // worker tu bao `stalled` (idleMs theo tung phan hoi) deu ket thuc luot truoc no rat lau.
  f.timer=setTimeout(()=>close(),timeoutMs||65000);
  turnTimer=f.timer;
  flight=f;
  const job={id,cookies,prompt,warm:prompt===null};if(replyMs)job.replyMs=replyMs;
  if(prompt!==null&&replyMs)job.idleMs=Math.min(20000,Math.max(6000,Math.round(replyMs*0.6)));
  // [MUSE-STALL-FIX-2] Nguong RIENG cho "da co chu": worker chot luot sau TEXT_IDLE_MS ke tu lan text
  // cuoi khi chu da kin (JSON hop le / dong DICT / het cau). Truoc day dung chung idleMs 6-20 s nen mot
  // luot co du 41 ky tu tu 409 ms van phai doi message_done 18-21 s.
  if(prompt!==null)job.textIdleMs=TEXT_IDLE_MS;
  // [NOISE-FIRST-WATCHDOG] Worker huy luot som khi ack ma khong co su kien khop (xem FIRST_TOKEN_MS).
  if(prompt!==null)job.firstTokenMs=Math.min(FIRST_TOKEN_MS,Math.max(1500,Math.round((replyMs||20000)*0.25)));
  if(prompt!==null)job.reusedFirstMs=REUSED_FIRST_MS;
  // [NOISE-SESSION-AGE] Phien da song qua 20 phut: chot truoc khi gui de mo ket noi sach, khong tai dung
  // kenh da mo hoi (VM danh thuc lai / doi mang trong luc cho).
  if(prompt!==null&&(dirty||(sessionAt&&Date.now()-sessionAt>20*60000)))job.fresh=true;
  armIdle();
  child.stdin.write(JSON.stringify(job)+'\n',err=>{if(err)close();});
 });
}
module.exports={ask,close,busy,isReady,diagnostic};
