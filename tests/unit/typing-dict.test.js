'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const source=fs.readFileSync(path.join(__dirname,'../../src/main/backend.js'),'utf8').replace(/\r\n/g,'\n');
const core=source.slice(source.indexOf('// >>> TYPING_DICT_CORE'),source.indexOf('// <<< TYPING_DICT_CORE'));
const helpers=source.slice(source.indexOf('// >>> ACC_HELPERS'),source.indexOf('// <<< ACC_HELPERS'));
const norms=source.slice(source.indexOf('const WORD_NORM'),source.indexOf('function dictFix'))+source.slice(source.indexOf('const SWAP_DEACCENT'),source.indexOf('function asrSwapFix'));
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'typing-dict-syllables.json'),'utf8'));
function harness(store={}) {
  const h={store,saves:0,sync:[],logs:[],badges:[],private:false,now:1000,timers:[],upserts:0};
  const c={crypto,storeGet:()=>h.store,storeSave:()=>h.saves++,accIsPrivate:()=>h.private,
    dictUpsert:(b,items)=>{h.upserts++;for(const x of items)b[x.id]=x;return items.length;},
    dictChangeListeners:[],log:(...x)=>h.logs.push(x),proofBadgeHere:(...x)=>h.badges.push(x),
    pinProc:{},pinCall:async(cmd,args)=>{h.sync.push({cmd,args,at:h.now});return {ok:h.syncOk!==false};},
    typingIsEnabled:()=>false,Date:{now:()=>h.now},module:{exports:{typingDictEnabled:()=>true}},typingControl:()=>{},
    setTimeout:(fn,ms)=>{const t={fn,at:h.now+ms,unref(){}};h.timers.push(t);return t;},clearTimeout:t=>{if(t)t.off=true;},
    setInterval:()=>({unref(){}}),clearInterval:()=>{}};
  vm.createContext(c);vm.runInContext(helpers+'\n'+norms+'\n'+core,c);h.c=c;h.run=x=>vm.runInContext(x,c);
  h.tick=async ms=>{h.now+=ms;for(const t of h.timers.splice(0)){if(!t.off&&t.at<=h.now)t.fn();else if(!t.off)h.timers.push(t);}await Promise.resolve();await Promise.resolve();};
  return h;
}
const plain=x=>JSON.parse(JSON.stringify(x));
test('fields preserve legacy keys; sources, one save, ratio and hysteresis',()=>{
  const h=harness(),p={from:'pomt',to:'prompt',n:2};h.c.p=p;
  assert.equal(h.run('typingDictFields(p).score'),0);assert.deepEqual(p,{from:'pomt',to:'prompt',n:2});
  assert.equal(h.run('typingDictRatio(typingDictFields(p))'),1);
  assert.equal(h.run("typingDictApplySource(typingDictApplySource(p,'telex'),'telex').score"),40);
  assert.equal(h.run("typingDictApplySource(p,'undo').score"),0);
  for(const [src,score] of [['accept',20],['ai-fix',50],['auto-hit',10],['dismiss',0],['read',0]])assert.equal(h.run(`typingDictApplySource(p,'${src}').score`),score);
  assert.equal(h.run("typingDictTier({scope:'type',score:100,aiFixCount:0,hits:0,undone:0,dismissed:0,auto:false},false)"),true);
  assert.equal(h.run("typingDictTier({scope:'type',score:200,aiFixCount:0,hits:2,undone:2,dismissed:0,auto:true},false)"),false);
  h.run("typingDictScoreAndLearn('ai-fix',[p])");assert.equal(h.saves,1);
  assert.equal(h.store.swapSuggest[0].score,100); // a known seed starts at its suggestion score
  assert.equal(h.store.swapSuggest[0].scope,'type');
});
test('syllable and raw-rescue shared fixture, case and collision',()=>{
  const h=harness();for(const x of fixture.syllables){h.c.w=x.w;assert.equal(h.run('isInvalidVietnameseSyllable(w)'),x.invalid,x.w);}
  for(const x of fixture.rescue){h.c.x=x;assert.equal(h.run('isRawRescue(x.raw,x.word,x.hasTarget,x.ide)'),x.expect,JSON.stringify(x));}
  assert.equal(h.run("typingDictMatchCase('ĐUOC','được')"),'ĐƯỢC');
  assert.equal(h.run("isTelexCollision('brow','brơ',new Set(['brow']))"),true);
  assert.equal(h.run("isTelexCollision('brow','brơ',new Set())"),false);
});
test('typing tables use only typing scope; seeds safe, bounds, ambiguous and valid Vietnamese excluded from auto',()=>{
  const h=harness({dictionary:{a:{word:'Muse'}},asrSwaps:[{from:'wrong',to:'right'}],swapSuggest:[
    {from:'ban',to:'bạn',scope:'type',score:150,auto:true},
    {from:'zzx',to:'Muse',scope:'type',score:50},
    {from:'zzx',to:'Kiro',scope:'type',score:100,auto:true},
    {from:'fff',to:'secret\nword',scope:'type',score:50}]});
  const t=plain(h.run('typingDictTables(storeGet(),true)'));
  assert.equal(t.auto.length,0);assert.ok(!t.suggest.some(x=>x.from==='wrong'));assert.ok(t.suggest.some(x=>x.from==='pomt'));
  assert.ok(!t.suggest.some(x=>x.from==='fff'));assert.ok(t.words.includes('Muse'));
  assert.deepEqual(plain(h.run('typingDictTables(storeGet(),false)')),{auto:[],suggest:[],words:[]});
  assert.equal(h.run("typingDictEncode(7,{auto:[{from:'đuoc',to:'được'}],suggest:[],words:['Muse']},true)"),'v\t7\t1\na\tđuoc\tđược\nw\tMuse\n');
  const big=Array.from({length:700},(_,i)=>({from:'z'+String.fromCharCode(97+i%26)+String.fromCharCode(97+Math.floor(i/26)),to:'prompt',scope:'type',score:50}));
  h.store.swapSuggest=big;assert.ok(h.run('typingDictTables(storeGet(),true).suggest.length')<=500);
});
test('AI LCS learning, read/type join, valid source ignored, private never learns AI/read',()=>{
  const h=harness({asrSwaps:[{from:'pomt',to:'prompt'}],dictionary:{}});
  assert.equal(h.run("typingDictLearnAiFix('toi pomt hom nay','toi prompt hom nay')"),1);
  assert.equal(h.store.asrSwaps[0].scope,'both');assert.equal(h.store.asrSwaps[0].aiFixCount,1);
  h.run("typingDictLearnAiFix('toi pomt hom nay','toi prompt hom nay')");assert.equal(h.store.asrSwaps[0].auto,true);assert.equal(h.upserts,1);
  h.run("typingDictLearnAiFix('pomt','prompt')");assert.equal(h.upserts,1);
  assert.equal(h.run("typingDictDiffPairs('ban','bạn').length"),0);
  assert.equal(h.run("typingDictDiffPairs('abc xxx def yyy end','abc prompt def UIA end').length"),2);
  const before=JSON.stringify(h.store);h.private=true;
  assert.equal(h.run("typingDictLearnAiFix('uua','UIA')"),0);h.run("typingDictNoteRead('pomt','prompt')");assert.equal(JSON.stringify(h.store),before);
  h.run("typingDictScoreAndLearn('auto-hit',[{from:'pomt',to:'prompt'}])");
  assert.equal(JSON.stringify(h.store),before);
  h.private=false;
  h.run("typingDictScoreAndLearn('auto-hit',[{from:'pomt',to:'prompt'}])");
  assert.equal(h.store.asrSwaps[0].hits,1);
});
test('debounce max wait 500ms, no worker spawn, ready force, failed sync retry, on/off signature',async()=>{
  const h=harness();for(let i=0;i<5;i++){h.run('typingDictScheduleSync()');await h.tick(80);}await h.tick(100);
  assert.equal(h.sync.length,1);assert.ok(h.sync[0].at<=1500);
  await h.run('typingDictSyncNow(false)');assert.equal(h.sync.length,1);
  await h.run('typingDictSyncNow(true)');assert.equal(h.sync.length,2);
  h.run('typingDictOn=false');await h.run('typingDictSyncNow(false)');assert.match(h.sync.at(-1).args.text,/^v\t\d+\t0\n$/);
  h.c.pinProc=null;assert.equal((await h.run('typingDictSyncNow(true)')).reason,'no-worker');assert.equal(h.sync.length,3);
  h.c.pinProc={};h.syncOk=false;await h.run('typingDictSyncNow(true)');h.syncOk=true;await h.run('typingDictSyncNow(false)');assert.equal(h.sync.length,5);
});
test('read learned after typing transfers evidence to the primary ASR row without resetting scores',()=>{
  const h=harness({asrSwaps:[{from:'pomt',to:'prompt'}],swapSuggest:[{from:'pomt',to:'prompt',scope:'type',score:50,aiFixCount:1,hits:0}]});
  h.run("typingDictNoteRead('pomt','prompt')");
  assert.equal(h.store.asrSwaps[0].scope,'both');assert.equal(h.store.asrSwaps[0].score,50);assert.equal(h.store.asrSwaps[0].aiFixCount,1);
  h.run("typingDictScoreAndLearn('accept',[{from:'pomt',to:'prompt'}])");
  h.run("typingDictNoteRead('pomt','prompt')");assert.equal(h.store.asrSwaps[0].score,70);assert.equal(h.store.asrSwaps[0].hits,1);
});
test('events: pill fallback, accept, boundary/enter, undo, dismiss and silent expiry; raw accept never learns',()=>{
  const h=harness();h.run("typingDictSentPush(1,{auto:[{from:'zzx',to:'Muse'}],suggest:[{from:'pomt',to:'prompt'}],words:['Muse']})");
  h.c.ev={event:'typing-dict-suggest',v:1,t:'s',i:0};h.run('typingDictOnEvent(ev)');assert.deepEqual(h.badges[0],['Space → prompt','info',4000]);assert.equal(h.saves,0);
  // Expiry/nav/click emit nothing, so no writes or dismissal inferred at backend.
  const before=JSON.stringify(h.store);h.c.ev={event:'typing-dict-accept',v:1,t:'r',i:0,raw:'brow',out:'brơ'};h.run('typingDictOnEvent(ev)');assert.equal(JSON.stringify(h.store),before);assert.equal(h.saves,0);
  h.c.ev={event:'typing-dict-accept',v:1,t:'s',i:0};h.run('typingDictOnEvent(ev)');assert.equal(h.store.swapSuggest[0].hits,1);
  const score=h.store.swapSuggest[0].score;h.c.ev.event='typing-dict-dismiss';h.run('typingDictOnEvent(ev)');assert.equal(h.store.swapSuggest[0].dismissed,1);assert.equal(h.store.swapSuggest[0].score,score);
  h.c.ev={event:'typing-dict-applied',v:1,i:0,k:'enter'};h.run('typingDictOnEvent(ev)');assert.ok(!h.badges.at(-1)[0].includes('Backspace'));assert.equal(h.store.swapSuggest[1].hits,1);
  h.c.ev.k='b';h.run('typingDictOnEvent(ev)');assert.ok(h.badges.at(-1)[0].includes('Backspace'));
  h.c.ev.event='typing-dict-undo';h.run('typingDictOnEvent(ev)');assert.equal(h.store.swapSuggest[1].undone,1);
  h.c.ev={event:'typing-dict-accept',v:1,t:'w',i:0};h.run('typingDictOnEvent(ev)');assert.equal(h.run('typingDictStat.wordAccepts'),1);
  h.c.ev.event='typing-dict-dismiss';h.run('typingDictOnEvent(ev)');assert.equal(h.run('typingDictStat.wordDismiss'),1);
  h.c.ev.v=99;h.run('typingDictOnEvent(ev)');assert.equal(h.run('typingDictStat.stale'),1);
  assert.ok(!JSON.stringify(h.logs).includes('brow'));assert.ok(!JSON.stringify(h.logs).includes('prompt'));
});
test('Standalone tray exposes one dictionary toggle immediately after fast paste',()=>{
  const code=fs.readFileSync(path.join(__dirname,'../../src/main/tray.js'),'utf8');
  const actions=[];
  const ctx={module:{exports:{}},require:id=>id==='electron'?{Menu:{buildFromTemplate:t=>t}}:{}};
  vm.runInNewContext(code,ctx);
  ctx.options={backend:{storeGet:()=>({prefs:{}}),accModeOf:()=> 'accurate'},onTypingControl:x=>actions.push(x)};
  for(let i=0;i<2;i++){
    const menu=vm.runInNewContext('deps=options;buildMenu()',ctx).flatMap(x=>x.submenu||[]);
    const at=menu.findIndex(x=>x.id==='miti-typing-dict');
    assert.equal(menu.filter(x=>x.id==='miti-typing-dict').length,1);
    assert.ok(at>0);
    assert.match(menu[at-1].label,/Dán nhanh đoạn dài/);
    menu[at].click();
  }
  assert.deepEqual(actions,['dict-toggle','dict-toggle']);
});
test('only paint acknowledgement may call the worker from suggestion handling',()=>{
  const events=core.slice(core.indexOf('function typingDictOnEvent'),core.indexOf('function typingDictStatus'));
  assert.equal((events.match(/pinCall\(/g)||[]).length,1);assert.match(events,/pinCall\('typingdictshown',\{key:o.k\}\)/);
});

test('store read normalizes only existing numeric fields, preserving every legacy pair',()=>{
  const legacy={from:'pomt',to:'prompt',enabled:true};
  const c={store:null,fs:{readFileSync:()=>JSON.stringify({asrSwaps:[legacy,{from:'uua',to:'UIA',score:-4,hits:'4',undone:2.9}]})},storePath:()=>''};
  vm.runInNewContext(source.slice(source.indexOf('function storeGet()'),source.indexOf('let storeTimer'))+';this.result=storeGet();',c);
  assert.deepEqual(plain(c.result.asrSwaps[0]),legacy);
  assert.deepEqual(plain(c.result.asrSwaps[1]),{from:'uua',to:'UIA',score:0,hits:0,undone:2});
});

test('Space accepts score by prior hits: 20 / 35 / 50, promotion at 100 and undo demotion',()=>{
  const h=harness({swapSuggest:[{from:'zzx',to:'Muse',scope:'both',score:0}]});
  const p=h.store.swapSuggest[0];
  for(const [score,hits,auto] of [[20,1,false],[55,2,false],[105,3,true],[155,4,true]]){
    h.run("typingDictScoreAndLearn('accept',[{from:'zzx',to:'Muse'}])");
    assert.equal(p.score,score);assert.equal(p.hits,hits);assert.equal(p.auto,auto);
  }
  assert.equal(h.upserts,1); // reverse dictionary sync preserved
  h.run("typingDictScoreAndLearn('undo',[{from:'zzx',to:'Muse'}])");assert.equal(p.score,95);
  h.run("typingDictScoreAndLearn('undo',[{from:'zzx',to:'Muse'}])");assert.equal(p.score,35);assert.equal(p.auto,false);
  h.run("typingDictScoreAndLearn('undo',[{from:'zzx',to:'Muse'}])");assert.equal(p.score,0);
  assert.equal(h.run("typingDictTier({scope:'type',score:99,aiFixCount:0,hits:0,undone:0,dismissed:0,auto:false},false)"),false);
});
test('undo suggestion uses s table; w undo restores text without learning or penalty',()=>{
  const h=harness({swapSuggest:[{from:'pomt',to:'prompt',scope:'type',score:80,hits:1}]});
  h.run("typingDictSentPush(1,{auto:[],suggest:[{from:'pomt',to:'prompt'}],words:['Muse']})");
  h.c.ev={event:'typing-dict-undo',v:1,t:'s',i:0};h.run('typingDictOnEvent(ev)');
  assert.equal(h.store.swapSuggest[0].score,20);assert.equal(h.store.swapSuggest[0].undone,1);
  const saves=h.saves;h.c.ev.t='w';h.run('typingDictOnEvent(ev)');assert.equal(h.saves,saves);
});

test('suggestion arms Space only after successful pill paint; failed paint sends no ack',async()=>{
  const h=harness();h.run("typingDictSentPush(1,{auto:[],suggest:[{from:'pomt',to:'prompt'}],words:[]})");
  let paint;h.c.proofBadgeHere=(...x)=>{h.badges.push(x);return new Promise(r=>paint=r);};
  h.c.ev={event:'typing-dict-suggest',v:1,t:'s',i:0,k:'42'};
  const work=h.run('typingDictOnEvent(ev)');assert.equal(h.sync.length,0);
  paint(true);await work;assert.equal(h.sync[0].cmd,'typingdictshown');assert.equal(h.sync[0].args.key,'42');
  const fail=h.run('typingDictOnEvent(ev)');paint(false);await fail;assert.equal(h.sync.length,1);
});
