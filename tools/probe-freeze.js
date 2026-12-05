'use strict';
const http=require('http');
function getJSON(u){return new Promise((res,rej)=>{const r=http.get(u,(s)=>{let d='';s.on('data',c=>d+=c);s.on('end',()=>{try{res(JSON.parse(d))}catch(e){rej(e)}})});r.on('error',rej);r.setTimeout(8000,()=>r.destroy(new Error('t')));});}
function connect(u){return new Promise((resolve,reject)=>{const ws=new WebSocket(u);let id=0;const p=new Map();const t=setTimeout(()=>reject(new Error('t')),10000);ws.addEventListener('open',()=>{clearTimeout(t);const send=(m,pr)=>new Promise((rs,rj)=>{const i=++id;const to=setTimeout(()=>{if(p.has(i)){p.delete(i);rj(new Error(m+' timeout'))}},20000);p.set(i,{rs,rj,to});ws.send(JSON.stringify({id:i,method:m,params:pr||{}}))});ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&p.has(m.id)){const q=p.get(m.id);p.delete(m.id);clearTimeout(q.to);m.error?q.rj(new Error(JSON.stringify(m.error))):q.rs(m.result)}});ws.addEventListener('error',()=>reject(new Error('e')));resolve({send});});});}
(async()=>{
const l=await getJSON('http://127.0.0.1:9333/json/list');
const h=l.filter(t=>t.type==='page').find(p=>/hub\/index\.html/i.test(p.url));
const {send}=await connect(h.webSocketDebuggerUrl);await send('Runtime.enable');
const r=await send('Runtime.evaluate',{expression:`(() => {
  const d1 = Object.getOwnPropertyDescriptor(window,'mitiApi');
  const d2 = window.mitiApi ? Object.getOwnPropertyDescriptor(window.mitiApi,'invoke') : null;
  let assignWorked = false;
  try {
    const orig = window.mitiApi.invoke;
    window.mitiApi.invoke = function(){ return orig.apply(window.mitiApi, arguments); };
    assignWorked = window.mitiApi.invoke !== orig;
  } catch (e) { assignWorked = 'threw:' + e.message; }
  return {
    mitiApi: d1 ? { writable: d1.writable, configurable: d1.configurable, hasSetter: !!d1.set } : null,
    invoke: d2 ? { writable: d2.writable, configurable: d2.configurable, hasSetter: !!d2.set } : null,
    frozen: window.mitiApi ? Object.isFrozen(window.mitiApi) : null,
    assignWorked,
    hubFrozen: Object.isFrozen(window.MitiHub),
  };
})()`,returnByValue:true});
console.log(JSON.stringify(r.result.value,null,2));
process.exit(0)})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
