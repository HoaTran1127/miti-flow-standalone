'use strict';
// Dat phim micro that = CapsLock (VK 20) qua CDP, kiem tra API tra ve ok va khong bi chan.
const http = require('http');
const PORT = 9333;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const getJSON = u => new Promise((res,rej)=>{const q=http.get(u,r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{try{res(JSON.parse(d))}catch(e){rej(e)}})});q.on('error',rej);q.setTimeout(5000,()=>q.destroy(new Error('t')));});
function connect(wsUrl){return new Promise((resolve,reject)=>{const ws=new WebSocket(wsUrl);let id=0;const p=new Map();const t=setTimeout(()=>reject(new Error('open timeout')),8000);
ws.addEventListener('open',()=>{clearTimeout(t);const send=(m,pr)=>new Promise((rs,rj)=>{const mid=++id;const to=setTimeout(()=>{if(p.has(mid)){p.delete(mid);rj(new Error(m+' timeout'))}},15000);p.set(mid,{rs,rj,to});ws.send(JSON.stringify({id:mid,method:m,params:pr||{}}));});
ws.addEventListener('message',ev=>{const msg=JSON.parse(ev.data);if(msg.id&&p.has(msg.id)){const e=p.get(msg.id);p.delete(msg.id);clearTimeout(e.to);msg.error?e.rj(new Error(JSON.stringify(msg.error))):e.rs(msg.result);}});
resolve({send,close:()=>{try{ws.close()}catch{}}});});ws.addEventListener('error',()=>{clearTimeout(t);reject(new Error('ws error'));});});}
(async()=>{
  const list=await getJSON(`http://127.0.0.1:${PORT}/json/list`);
  const hub=list.find(x=>/hub\/index\.html/i.test(x.url));
  const {send,close}=await connect(hub.webSocketDebuggerUrl);
  await send('Runtime.enable');
  // Mo phong user nhan vao o PTT roi bam CapsLock
  const r=await send('Runtime.evaluate',{expression:`(async()=>{
    const b=document.querySelector('[data-testid="miti-hotkey-hold"]'); if(!b) return {err:'no hold box'};
    b.click(); // bat dau ghi
    await new Promise(r=>setTimeout(r,150));
    // Dispatch keydown/keyup CapsLock (code CapsLock, keyCode 20)
    b.dispatchEvent(new KeyboardEvent('keydown',{code:'CapsLock',key:'CapsLock',keyCode:20,location:0,bubbles:true}));
    await new Promise(r=>setTimeout(r,80));
    b.dispatchEvent(new KeyboardEvent('keyup',{code:'CapsLock',key:'CapsLock',keyCode:20,location:0,bubbles:true}));
    await new Promise(r=>setTimeout(r,200));
    // Doc lai chuoi luu (hold text) qua DOM
    const txt=b.textContent.trim();
    return { boxTag:b.tagName, boxText:txt };
  })()`,awaitPromise:true,returnByValue:true});
  console.log(JSON.stringify(r.result&&r.result.value,null,2));
  // Sau do query API app de lay setting thuc su
  const s=await send('Runtime.evaluate',{expression:`(async()=>{
    const set=await window.mitiApi.invoke('settings:getShortcuts');
    return { holdChord:set.holdChord, holdKey:set.holdKey, mode:set.mode };
  })()`,awaitPromise:true,returnByValue:true});
  console.log('SAVED:', JSON.stringify(s.result&&s.result.value,null,2));
  close();process.exit(0);
})().catch(e=>{console.error('ERR '+e.message);process.exit(1);});
