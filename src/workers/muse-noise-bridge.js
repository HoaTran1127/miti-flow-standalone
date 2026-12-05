'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process'),readline=require('readline');
let child=null,flight=null,seq=0,idleTimer=null,idleMs=180000;
let ready=false;
// [FIX-NOISE-DIAG] Ly do THAT khi worker khong len duoc (thieu goi python, python sai duong dan,
// worker thoat ngay). Truoc day bridge spawn voi stdio stderr='ignore' nen moi loi deu thanh
// "noise-closed" — Muse chet im lang, khong mot dong log nao noi vi sao.
let lastDiag=null;
function setDiag(code,detail,extra){lastDiag={code:code||'noise-failed',detail:String(detail||'').slice(0,300),at:Date.now(),...(extra||{})};}
function diagnostic(){return lastDiag;}
function isReady(){return !!child && ready;}
function staged(msg,stage,code){const e=new Error(msg);e.noiseStage=stage||'pre';if(code)e.noiseCode=code;return e;}
function close(){ready=false;clearTimeout(idleTimer);const c=child;child=null;if(flight){const f=flight;flight=null;clearTimeout(f.timer);const code=(lastDiag&&lastDiag.code)||(f.stage==='pre'?'closed':'timeout');const e=staged('noise-'+code,f.stage,code);e.noiseDiag=lastDiag;f.reject(e);}if(c)c.kill();}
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
   if(r.event==='readiness'){ready=r.ready===true;return;}
   const f=flight;if(!f||r.id!==f.id)return;
   if(r.stage&&r.ok===undefined){f.stage=r.stage;if(r.stage==='ack')f.ackMs=r.ms;return;}
   flight=null;clearTimeout(f.timer);idleTimer=setTimeout(close,idleMs);idleTimer.unref();
   if(privateMode())return f.reject(staged('private mode',r.stage||f.stage));
   ready=r.ok===true;
   if(r.ok)return f.resolve(r);
   // [MUSE-LATENCY-SEGMENT] ma loi co dinh (vm-not-running, not-assigned, timeout, ...) + moc thoi gian, khong chu.
   const e=staged('noise-'+r.error,r.stage||f.stage);e.noiseCode=typeof r.code==='string'?r.code:'other';
   e.connectMs=typeof r.connectMs==='number'?r.connectMs:null;e.ackMs=typeof r.ackMs==='number'?r.ackMs:f.ackMs;f.reject(e);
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
  const id=++seq;flight={id,resolve,reject,stage:'pre',ackMs:null,timer:setTimeout(()=>close(),timeoutMs||65000)};
  const job={id,cookies,prompt,warm:prompt===null};if(replyMs)job.replyMs=replyMs;
  child.stdin.write(JSON.stringify(job)+'\n',err=>{if(err)close();});
 });
}
module.exports={ask,close,busy,isReady,diagnostic};
