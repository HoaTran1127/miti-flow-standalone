'use strict';
// Kiem chung THAT tren app dang chay: bam 1 phim don (CapsLock 20, F9 120, RightAlt 165)
// vao o ghi phim -> xem co luu duoc khong va co bi chan `no-modifier` khong.
const http = require('http');
const PORT = Number(process.argv[2] || 9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function getJSON(u){return new Promise((res,rej)=>{const q=http.get(u,(r)=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{try{res(JSON.parse(d))}catch(e){rej(e)}})});q.on('error',rej);q.setTimeout(5000,()=>q.destroy(new Error('t')));});}
function connect(wsUrl){return new Promise((resolve,reject)=>{const ws=new WebSocket(wsUrl);let id=0;const p=new Map();const t=setTimeout(()=>reject(new Error('open timeout')),8000);
ws.addEventListener('open',()=>{clearTimeout(t);const send=(m,pr)=>new Promise((rs,rj)=>{const mid=++id;const to=setTimeout(()=>{if(p.has(mid)){p.delete(mid);rj(new Error(m+' timeout'))}},15000);p.set(mid,{rs,rj,to});ws.send(JSON.stringify({id:mid,method:m,params:pr||{}}));});
ws.addEventListener('message',ev=>{const msg=JSON.parse(ev.data);if(msg.id&&p.has(msg.id)){const e=p.get(msg.id);p.delete(msg.id);clearTimeout(e.to);msg.error?e.rj(new Error(JSON.stringify(msg.error))):e.rs(msg.result);}});
resolve({send,close:()=>{try{ws.close()}catch{}}});});
ws.addEventListener('error',()=>{clearTimeout(t);reject(new Error('ws error'));});});}
(async()=>{
  const list=await getJSON(`http://127.0.0.1:${PORT}/json/list`);
  const hub=list.find(x=>/hub\/index\.html/i.test(x.url));
  const {send,close}=await connect(hub.webSocketDebuggerUrl);
  await send('Runtime.enable');
  await send('Runtime.evaluate',{expression:`(()=>{const b=document.querySelector('.nav-btn[data-tab="voice"]');if(b)b.click();return!!b})()`,returnByValue:true});
  await sleep(1500);
  // Goi API cua chinh window.MitiRecorder de kiem tra logic `check` (khong can bam phim that)
  const r=await send('Runtime.evaluate',{expression:`(()=>{
    const R=window.MitiRecorder; if(!R) return {err:'no MitiRecorder'};
    const cases=[
      {name:'CapsLock don', codes:[20]},
      {name:'F9 don',       codes:[120]},
      {name:'RightAlt don', codes:[165]},
      {name:'PrintScreen',  codes:[44]},
      {name:'Mouse middle', codes:[4098]},
      {name:'Ctrl+Win',     codes:[162,91]},
      {name:'Ctrl+Shift+A', codes:[162,160,65]},
    ];
    const strict = cases.map(c=>({ name:c.name, chord:R.toChord(c.codes), res:R.check(c.codes,{allowStandalone:false}) }));
    const standalone = cases.map(c=>({ name:c.name, chord:R.toChord(c.codes), res:R.check(c.codes,{allowStandalone:true}) }));
    return { strict, standalone };
  })()`,returnByValue:true});
  console.log(JSON.stringify(r.result&&r.result.value,null,2));
  close();process.exit(0);
})().catch(e=>{console.error('ERR '+e.message);process.exit(1);});
