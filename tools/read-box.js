'use strict';
const http=require('http');const PORT=9333;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const getJSON=u=>new Promise((res,rej)=>{const q=http.get(u,r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{try{res(JSON.parse(d))}catch(e){rej(e)}})});q.on('error',rej);q.setTimeout(5000,()=>q.destroy(new Error('t')));});
function connect(wsUrl){return new Promise((resolve,reject)=>{const ws=new WebSocket(wsUrl);let id=0;const p=new Map();const t=setTimeout(()=>reject(new Error('open timeout')),8000);
ws.addEventListener('open',()=>{clearTimeout(t);const send=(m,pr)=>new Promise((rs,rj)=>{const mid=++id;const to=setTimeout(()=>{if(p.has(mid)){p.delete(mid);rj(new Error(m+' timeout'))}},15000);p.set(mid,{rs,rj,to});ws.send(JSON.stringify({id:mid,method:m,params:pr||{}}));});
ws.addEventListener('message',ev=>{const msg=JSON.parse(ev.data);if(msg.id&&p.has(msg.id)){const e=p.get(msg.id);p.delete(msg.id);clearTimeout(e.to);msg.error?e.rj(new Error(JSON.stringify(msg.error))):e.rs(msg.result);}});
resolve({send,close:()=>{try{ws.close()}catch{}}});});ws.addEventListener('error',()=>{clearTimeout(t);reject(new Error('ws error'));});});}
(async()=>{
  const list=await getJSON(`http://127.0.0.1:${PORT}/json/list`);
  const hub=list.find(x=>/hub\/index\.html/i.test(x.url));
  const {send,close}=await connect(hub.webSocketDebuggerUrl);
  await send('Runtime.enable');
  await sleep(1000);
  const r=await send('Runtime.evaluate',{expression:`(async()=>{
    const b=document.querySelector('[data-testid="miti-hotkey-hold"]');
    const set=await window.mitiApi.invoke('settings:getShortcuts');
    return { boxText:b&&b.textContent.trim(), holdChord:set.holdChord, holdKey:set.holdKey };
  })()`,awaitPromise:true,returnByValue:true});
  console.log(JSON.stringify(r.result&&r.result.value,null,2));
  close();process.exit(0);
})().catch(e=>{console.error('ERR '+e.message);process.exit(1);});
