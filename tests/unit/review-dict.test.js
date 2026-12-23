const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm');
const src=fs.readFileSync(path.join(__dirname,'..','..','src/main/backend.js'),'utf8');
function setup(){
 const s={prefs:{},dictionary:{}}; const c={private:false,pairs:[],saved:0,words:[],storeGet:()=>s,storeSave:()=>c.saved++,accIsPrivate:()=>c.private,
 approved:[],accAutoLearnFromFix:e=>c.approved.push(e),
 swapDiffSpan:()=>({fromTok:['gít','hấp'],toTok:['GitHub.']}),swapPairOk:()=>true,
 crypto:require('crypto'),LEARN_CONFIRM:2,STOP_WORDS:new Set(),HOTWORDS_MAX:400,
 learnGate:(w,ctx)=>ctx.n>=ctx.confirm?null:'pending',dictUpsert:(d,rows)=>{for(const r of rows)d[r.id]=r;return true;},
 accLearnNotify:w=>c.words.push(...w),accLearnStat:{events:0,words:0},log(){}};
 vm.runInNewContext(src.slice(src.indexOf('function accDictNote(e)'),src.indexOf('// Bao mot lan moi luot hoc.'))+';this.note=accDictNote;',c);return {c,s};
}
test('approved review without DICT records pair and persists pending term, then commits on another sentence',()=>{
 const {c,s}=setup();c.note({ok:true,review:true,asr:'mở gít hấp',fix:'mở GitHub.'});
 assert.equal(c.saved,1);assert.equal(s.accDictSuggest[0].w,'GitHub');assert.equal(c.words.length,0);
 c.note({ok:true,review:true,asr:'vào gít hấp',fix:'vào GitHub.'});assert.deepEqual(c.words,['GitHub']);assert.equal(Object.values(s.dictionary)[0].word,'GitHub');
});
test('private and unaccepted/non-review results never enter approved-pair learning',()=>{
 const {c}=setup();c.private=true;c.note({ok:true,review:true,asr:'x',fix:'y'});c.private=false;c.note({ok:false,review:true,asr:'x',fix:'y'});c.note({ok:true,asr:'x',fix:'y'});assert.equal(c.pairs.length,0);assert.equal(c.saved,0);
});

test('accepted review activates persistent learning for a real Muse result',()=>{
 const {c}=setup();
 const entry={ok:true,review:true,learnApproved:true,asr:'mở gít hấp',fix:'mở GitHub.'};
 c.note(entry);
 assert.deepEqual(c.approved,[entry]);
});

test('auto-learn on fix: multi-error sentence saves technical and phonetic corrections with SQLite schema',()=>{
 const s={prefs:{},dictionary:{},asrSwaps:[],learnLog:[],hotWords:{}};
 const ctx={private:false,notified:[],asrContextRevision:0,crypto:require('crypto'),storeGet:()=>s,storeSave(){},archiveHotWords(){},
  accIsPrivate:()=>ctx.private,HOTWORDS_MAX:400,LEARN_JUNK:new Set(['ok','lol']),
  STOP_WORDS:new Set(['và','của','cho','mà','cái','một','để','hơn','không','có']),
  secretLike:x=>/sk-/.test(x),hotwordOk:x=>x.length>=2&&!/\d/.test(x),learnDraftJunk:()=>null,
  WORD_NORM:x=>String(x).toLowerCase().replace(/[^\p{L}\p{N}]/gu,''),
  SWAP_DEACCENT:x=>String(x||'').toLowerCase().replace(/đ/g,'d').normalize('NFD').replace(/[\u0300-\u036f]/g,''),
  levDist:(a,b)=>{const n=a.length,m=b.length;const d=Array.from({length:m+1},(_,j)=>j);for(let i=1;i<=n;i++){let p=d[0];d[0]=i;for(let j=1;j<=m;j++){const cur=d[j];d[j]=Math.min(d[j]+1,d[j-1]+1,p+(a[i-1]===b[j-1]?0:1));p=cur;}}return d[m];},
  accLearnNotify:w=>ctx.notified.push(...w),accLearnStat:{events:0,words:0,last:[],at:0},log(){}};
 const dictBlock=src.slice(src.indexOf('const NIL_TEAM_DICT_ID ='),src.indexOf('const STOP_WORDS ='));
 const autoBlock=src.slice(src.indexOf('// --- AUTO-DICT ON FIX'),src.indexOf('function accFixStart('));
 vm.runInNewContext(dictBlock+'\n'+autoBlock+'\nthis.learn=accAutoLearnFromFix;this.list=dictList;',ctx);

 const asr='Phần duyệt và thay đoạn không có thay được ngay và chính xác cái đoại nên dùng kiểu mà sợt cho một thay thế chính xắc luôn và cái đuạn mà mình cần đó để cho cái tựa hơn.';
 const fix='Phần duyệt và thay đoạn không thay được ngay và chính xác cái đoạn nên dùng kiểu mà search cho một thay thế chính xác luôn và cái đoạn mà mình cần đó để cho tiện hơn.';
 const entry={ok:true,asr,fix,durSec:9};
 ctx.learn(entry);
 const items=ctx.list(s.dictionary);
 const words=items.map(x=>x.word);
 assert.ok(words.includes('search'),'must auto-learn lowercase English tech word search: '+words);
 assert.ok(words.includes('đoạn'),'must auto-learn phonetic fix đoại->đoạn: '+words);
 assert.ok(words.includes('xác'),'must auto-learn phonetic fix xắc->xác: '+words);
 assert.equal(words.includes('tiện'),false,'paraphrase cái tựa->tiện must not pollute dictionary');
 const searchItem=items.find(x=>x.word==='search');
 assert.equal(searchItem.observed_source,'sợt');
 assert.equal(searchItem.team_dictionary_id,'00000000-0000-0000-0000-000000000000');
 assert.ok(searchItem.created_at && searchItem.modified_at);
 const swapPairs=s.asrSwaps.map(r=>r.from+'->'+r.to);
 assert.ok(swapPairs.includes('cái đoại->cái đoạn'),swapPairs.join('; '));
 assert.ok(swapPairs.includes('mà sợt->mà search'),swapPairs.join('; '));
 assert.ok(swapPairs.includes('chính xắc->chính xác'),swapPairs.join('; '));
 assert.ok(swapPairs.includes('cái đuạn->cái đoạn'),swapPairs.join('; '));

 assert.equal(entry.learned.words,items.length);
 assert.equal(entry.learned.swaps,swapPairs.length);

 const multi={ok:true,asr:'Tiến hành già xác xác sếp lại logic của web console.',
  fix:'Tiến hành rà soát sắp xếp lại logic của web console.'};
 ctx.learn(multi);
 assert.equal(multi.learned,undefined);
 ctx.learn(multi,true);
 assert.equal(multi.learned.swaps,1);
 assert.ok(ctx.list(s.dictionary).some(x=>x.word==='rà soát sắp xếp'&&x.observed_source==='già xác xác sếp'));
 assert.ok(s.asrSwaps.some(r=>r.from==='già xác xác sếp'&&r.to==='rà soát sắp xếp'&&r.src==='approved-review'));
});

test('manual textbox post-edit & edited-words signal update Dictionary immediately + fire notifyDictChange',()=>{
 const s={prefs:{},dictionary:{},asrSwaps:[],learnLog:[],hotWords:{}};
 let synced=0;
 const ctx={private:false,notified:[],asrContextRevision:0,crypto:require('crypto'),storeGet:()=>s,storeSave(){},archiveHotWords(){},
  notifyDictChange:()=>{synced++;},
  accIsPrivate:()=>ctx.private,HOTWORDS_MAX:400,LEARN_JUNK:new Set(['ok','lol']),
  STOP_WORDS:new Set(['và','của','cho','mà','cái','một','để','hơn','không','có']),
  secretLike:x=>/sk-/.test(x),hotwordOk:x=>x.length>=2&&!/\d/.test(x),learnDraftJunk:()=>null,
  WORD_NORM:x=>String(x).toLowerCase().replace(/[^\p{L}\p{N}]/gu,''),
  SWAP_DEACCENT:x=>String(x||'').toLowerCase().replace(/đ/g,'d').normalize('NFD').replace(/[\u0300-\u036f]/g,''),
  levDist:(a,b)=>a===b?0:3,
  accLearnNotify:w=>ctx.notified.push(...w),accLearnStat:{events:0,words:0,last:[],at:0},log(){}};
 const dictBlock=src.slice(src.indexOf('const NIL_TEAM_DICT_ID ='),src.indexOf('const STOP_WORDS ='));
 const autoBlock=src.slice(src.indexOf('// --- AUTO-DICT ON FIX'),src.indexOf('function accFixStart('));
 vm.runInNewContext(dictBlock+'\n'+autoBlock+'\nthis.userEdit=accLearnFromUserEdit;this.sig=accLearnEditedSignal;this.list=dictList;',ctx);

 const legacy = ctx.list({old:{id:'old',word:'MiTi Flow',source:'MANUAL'}});
 assert.equal(legacy[0].source,'manual','legacy manual terms must use the Hub source enum');

 const n1=ctx.userEdit('Mở tệ lệ giảm gửi cho Nam','Mở Telegram gửi cho Nam');
 assert.equal(n1,1);
 assert.equal(synced,1);
 const words1=ctx.list(s.dictionary).map(x=>x.word);
 assert.ok(words1.includes('Telegram'),words1.join(','));
 assert.ok(s.asrSwaps.some(r=>r.from==='tệ lệ giảm'&&r.to==='Telegram'));
 const n2=ctx.sig({candidates:['QoderIDE']},['QoderIDE']);
 assert.equal(n2,1);
 assert.equal(synced,2);
 assert.ok(ctx.list(s.dictionary).map(x=>x.word).includes('QoderIDE'));

 ctx.sig({before:'Mở tư điển và web phần sông.',after:'Mở từ điển và web console.'},[]);
 assert.ok(s.asrSwaps.some(r=>r.from==='tư'&&r.to==='từ'&&r.after==='điển'));
 assert.ok(s.asrSwaps.some(r=>r.from==='phần sông'&&r.to==='console'&&r.before==='web'));
 ctx.userEdit('Sắp xếp lại ra miết của Quát Hàn Sơn.','Sắp xếp lại giao diện của web console.');
 assert.ok(s.asrSwaps.some(r=>r.from==='ra miết của Quát Hàn Sơn'&&r.to==='giao diện của web console'&&r.before==='lại'));
 const count=s.asrSwaps.length;
 ctx.userEdit('Sắp xếp lại ra miết của Quát Hàn Sơn.','Sắp xếp lại giao diện của web console.');
 assert.equal(s.asrSwaps.length,count);
 ctx.private=true;
 ctx.userEdit('Xem nguồn chữ.','Xem nguồn khác.');
 assert.equal(s.asrSwaps.length,count);
});
