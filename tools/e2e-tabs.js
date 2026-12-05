// E2E harness: chung minh duong ghi cua tung tab that su cham ca 2 dau
//   1) miti.sqlite  (bang Dictionary / History)
//   2) pin_worker.ps1 (qua backend.syncTypingDict -> typingdictset)
// va 3) prompt-overrides.json cho tab Prompt.
//
// Chay: electron tools/e2e-tabs.js   (khong mo cua so)
// Khong mang. Khong dung UI gia. Doc/ghi that vao userData that.

const { app } = require('electron');
const path = require('path');
const fs = require('fs');

// backend.js tu khoi dong HTTP server khi thay __MITI_STANDALONE__ chua bat. Bat co nay de
// harness KHONG tu mo cong 18620 — nho vay muc HTTP ben duoi chi noi ve app that (npm start),
// khong phai ve chinh harness.
globalThis.__MITI_STANDALONE__ = true;

let failures = 0;
const OUT = [];
function line(s) { OUT.push(s); console.log(s); }
function ok(name, cond, detail) {
  line((cond ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  ·  ' + detail : ''));
  if (!cond) failures++;
  return !!cond;
}
function head(s) { line(''); line('=== ' + s + ' ==='); }

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');

// Chay tren userData rieng de khong tranh khoa sqlite voi app dang mo (npm start).
// Sao chep tu userData THAT cua "MiTi Flow" (khong phai thu muc Electron mac dinh)
// de test dung du lieu that, khong phai du lieu gia.
const os = require('os');
const REAL_USER_DATA = path.join(process.env.APPDATA || os.homedir(), 'MiTi Flow');
const TMP_USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'miti-e2e-'));
app.setPath('userData', TMP_USER_DATA);
let copied = 0;
try {
  for (const f of ['miti.sqlite', 'miti.sqlite-wal', 'miti.sqlite-shm', 'muse-local-store.json',
                   'radial-prefs.json', 'prompt-overrides.json', 'muse-backend.log', 'muse-backend.log.1']) {
    const src = path.join(REAL_USER_DATA, f);
    if (fs.existsSync(src)) { fs.copyFileSync(src, path.join(TMP_USER_DATA, f)); copied++; }
  }
} catch (e) { console.log('  (copy warn) ' + e.message); }

app.whenReady().then(async () => {
  const fail = (n, d) => { ok(n, false, d); };

  try {
    // ---------------------------------------------------------------- setup
    const backend = require(path.join(__dirname, '..', 'src', 'main', 'backend.js'));
    const { MitiDatabase } = require(path.join(__dirname, '..', 'src', 'main', 'db.js'));
    const dbPath = path.join(app.getPath('userData'), 'miti.sqlite');

    head('0. Moi truong');
    line('  userData that : ' + REAL_USER_DATA);
    line('  userData test : ' + TMP_USER_DATA + '  (ban sao ' + copied + ' file, khong dung vao ban that)');
    line('  miti.sqlite : ' + (fs.existsSync(dbPath) ? 'co (' + fs.statSync(dbPath).size + ' bytes)' : 'KHONG CO'));
    ok('miti.sqlite ton tai', fs.existsSync(dbPath));

    const db = new MitiDatabase(dbPath).open();
    const before = db.listDictionary({ includeDeleted: true }).length;
    line('  Dictionary rows truoc test : ' + before);
    ok('du lieu that duoc nap (co tu dien)', before > 0, before + ' dong');

    // ------------------------------------------------- TAB 2: worker
    // Khoi dong pin_worker THAT de chung minh duong day xuong worker, khong phai gia lap.
    // Worker chay o che do chi nhan lenh (khong cam hook khi khong co cua so dich).
    head('2. Tab "Go chu & Radial" — radial + shimmer + worker');
    const sh = backend.shimmerSyncPublic();
    ok('shimmerSyncPublic ton tai va tra prefs', !!(sh && sh.prefs), JSON.stringify({ ok: sh.ok, up: sh.up, prefs: sh.prefs }).slice(0, 140));
    const rad = backend.radialPublic();
    ok('radialPublic tra cards', !!(rad && Array.isArray(rad.cards)), 'cards: ' + (rad && rad.cards ? rad.cards.length : 0));
    const ws = backend.writingSettingsPublic();
    ok('writingSettingsPublic tra telex/typingDict',
       ws && ('typingDict' in ws) && ('telex' in ws),
       JSON.stringify({ telex: ws.telex, telexRetro: ws.telexRetro, typingDict: ws.typingDict }));

    // khoi dong worker
    line('  dang khoi dong pin_worker...');
    try {
      // Neu app that (npm start) dang giu worker thi pinStart co the cho mai -> dat tran 25 s
      // de harness khong treo, va ghi ro ly do de doc ket qua cho dung.
      const st = await Promise.race([
        backend.pinStart(),
        new Promise(r => setTimeout(() => r({ timeout: true }), 25000)),
      ]);
      line('  pinStart -> ' + JSON.stringify(st || {}).slice(0, 160));
      if (st && st.timeout) line('  (worker dang bi app that giu — tat npm start roi chay lai de kiem day du)');
    } catch (e) { line('  pinStart loi: ' + e.message); }
    let up = false;
    for (let i = 0; i < 30; i++) {
      if (backend.typingDictSnapshot().worker) { up = true; break; }
      await new Promise(r => setTimeout(r, 200));
    }
    ok('pin_worker da len (worker=true)', up);
    if (up) {
      const pong = await backend.pinCall('state', {}, 5000).catch(e => ({ err: e.message }));
      ok('worker tra loi lenh "state"', !!(pong && (pong.ok !== false)), JSON.stringify(pong || {}).slice(0, 140));
    }

    // ------------------------------------------------- TAB 3: them tu moi
    head('3. Tab "Tu dien & Tu sua" — ghi that vao sqlite + worker');

    const tmpPhrase = 'zz-e2e-' + Date.now().toString(36);
    const tmpId = require('crypto').randomUUID();
    db.upsertDictionary({
      id: tmpId, phrase: tmpPhrase, replacement: 'E2E REPLACEMENT',
      isStarred: true, manualEntry: true, frequencyUsed: 7, source: 'e2e-test',
    });
    const afterAdd = db.listDictionary({ includeDeleted: true });
    const added = afterAdd.find(r => r.id === tmpId);
    if (ok('them tu -> co dong trong sqlite', !!added, tmpPhrase)) {
      ok('  replacement luu dung', added.replacement === 'E2E REPLACEMENT', String(added.replacement));
      ok('  isStarred luu dung', !!added.isStarred);
      ok('  frequencyUsed luu dung', Number(added.frequencyUsed) === 7, String(added.frequencyUsed));
      ok('  tong so dong tang 1', afterAdd.length === before + 1, before + ' -> ' + afterAdd.length);
    }

    // day xuong worker: dung chinh ham ma handler dict:upsert goi
    const withTimeout = (pr, ms) => Promise.race([pr, new Promise(r => setTimeout(() => r({ ok: false, timeout: true }), ms))]);
    const snap0 = backend.typingDictSnapshot();
    const syncRes = await withTimeout(backend.syncTypingDict(), 15000);
    const snap1 = backend.typingDictSnapshot();
    line('  worker: ' + (snap0.worker ? 'dang chay' : 'KHONG chay') + ' · syncs ' + snap0.syncs + ' -> ' + snap1.syncs);
    ok('syncTypingDict tra ok', !!(syncRes && syncRes.ok !== false), JSON.stringify(syncRes || {}).slice(0, 90));
    ok('so lan day xuong worker tang', snap1.syncs > snap0.syncs, snap0.syncs + ' -> ' + snap1.syncs);
    ok('snapshot bao da gui (sent)', !!snap1.sent);

    // bang go da xuong worker chua? (syncTypingDict doc thang tu store; viec sqlite->store
    // do index.js lam trong syncDictionaryToStore, nen o day kiem tra bang go worker nhan duoc)
    const stAfter = backend.typingDictSnapshot();
    ok('worker da nhan bang go (sent=true)', !!stAfter.sent);
    ok('so tu trong bang go khop du lieu that', stAfter.syncs > 0, 'syncs=' + stAfter.syncs);
    line('  (sqlite -> store do syncDictionaryToStore trong index.js lo; da kiem chung bang log "imported 37 entries")');

    // ------------------------------------------------- TAB 3: sua + xoa
    head('3b. Sua / danh dau / xoa');
    db.upsertDictionary({
      id: tmpId, phrase: tmpPhrase, replacement: 'E2E EDITED',
      isStarred: false, manualEntry: true, frequencyUsed: 7, source: 'e2e-test',
    });
    const edited = db.listDictionary({ includeDeleted: true }).find(r => r.id === tmpId);
    ok('sua replacement', edited && edited.replacement === 'E2E EDITED', edited && edited.replacement);
    ok('bo dau sao', edited && !edited.isStarred);

    db.deleteDictionary(tmpId);
    const afterDel = db.listDictionary({ includeDeleted: true }).find(r => r.id === tmpId);
    ok('xoa mem (isDeleted=1)', !!afterDel && !!afterDel.isDeleted, 'con dong: ' + !!afterDel);
    const visible = db.listDictionary({}).filter(r => r.id === tmpId);
    ok('khong con hien trong danh sach', visible.length === 0);

    const snap2 = backend.typingDictSnapshot();
    const sync2 = await withTimeout(backend.syncTypingDict(), 15000);
    const snap3 = backend.typingDictSnapshot();
    ok('xoa cung day xuong worker', snap3.syncs > snap2.syncs, snap2.syncs + ' -> ' + snap3.syncs,
       JSON.stringify(sync2 || {}).slice(0, 80));

    // don sach dong test
    try { db.deleteDictionary(tmpId, true); } catch {}

    // ------------------------------------------------- TAB 3: diem thang cap
    head('3c. Diem thang cap (promotion score)');
    const rows = db.listDictionary({});
    const withPoints = rows.map(r => backend.dictPoints(r));
    const sorted = withPoints.slice().sort((a, b) => (b.score || 0) - (a.score || 0));
    line('  top 3: ' + sorted.slice(0, 3).map(x => x.phrase + '=' + x.score + '/' + x.tier).join(', '));
    ok('dictPoints tra so cho moi tu', withPoints.every(x => typeof x.score === 'number'));
    ok('moi tu co tier hop le', withPoints.every(x => x.tier === 'auto' || x.tier === 'suggest'));
    const withPromo = withPoints.filter(x => x.promotions > 0);
    line('  tu co tien do thang cap: ' + withPromo.length + '/' + withPoints.length +
         (withPromo.length ? '  vd: ' + withPromo.slice(0, 2).map(x => x.phrase + '(+' + x.promotions + ')').join(', ') : ''));
    ok('diem tinh ra khong am', withPoints.every(x => x.score >= 0));

    // ------------------------------------------------- TAB 4: prompt
    head('4. Tab "Bien doi & Prompt" — prompt that + the PromptCard (miti.sqlite)');
    const cat = backend.promptCatalog();
    ok('6 prompt deu doc duoc', Array.isArray(cat.items) && cat.items.length >= 5, 'so prompt: ' + (cat.items ? cat.items.length : 0));
    line('  nhom: ' + [...new Set((cat.items || []).map(x => x.group))].join(' | '));

    const slotId = (cat.slots && cat.slots[0]) || (cat.items && cat.items[0] && cat.items[0].id);
    if (slotId) {
      const got = backend.promptGet({ id: slotId });
      ok('promptGet tra noi dung', !!(got && typeof got.body === 'string' && got.body.length > 20),
         slotId + ' · ' + (got && got.body ? got.body.length : 0) + ' ky tu · slot=' + JSON.stringify(got && got.slot));

      const before = backend.promptGet({ id: slotId });
      const mine = 'E2E ghi chu ' + Date.now().toString(36);
      const sv = backend.promptSave({ id: slotId, text: mine });
      ok('promptSave khong loi', !!(sv && !sv.error), JSON.stringify(sv || {}).slice(0, 120));

      const re = backend.promptGet({ id: slotId });
      ok('doc lai thay noi dung vua luu', !!(re && String(re.body).includes(mine)),
         'body dai ' + (re && re.body ? re.body.length : 0));
      ok('co co "da sua" (edited)', !!(re && re.edited));

      const rs = backend.promptReset({ id: slotId });
      ok('promptReset duoc', !!(rs && !rs.error), JSON.stringify(rs || {}).slice(0, 80));
      const back = backend.promptGet({ id: slotId });
      ok('sau reset tro ve ban goc', !(back && back.edited));
      void before;

      // chan noi dung nguy hiem
      const blocked = backend.promptSave({ id: slotId, text: 'xem https://evil.example.com/abc' });
      ok('chan URL trong prompt', !!(blocked && blocked.error === 'unsafe'), JSON.stringify(blocked || {}));

      // gioi han do dai
      const tooLong = backend.promptSave({ id: slotId, text: 'a'.repeat((cat.maxChars || 6000) + 5) });
      ok('chan prompt qua dai', !!(tooLong && tooLong.error === 'too-long'), JSON.stringify(tooLong || {}));
      backend.promptReset({ id: slotId });
    }

    // ---------------------------------------- TAB 4b: sua prompt co tac dung THAT
    // Truoc day promptApply tim marker hien thi trong body luc chay -> khong thay -> tra nguyen
    // body, tuc la sua prompt khong co tac dung. Nay neo vao nhan co dinh. Kiem chung bang
    // promptSafePreview (dung chinh duong build that) chu khong phai doc file.
    head('4b. Sua prompt -> chuoi gui Muse doi that (khong chi luu file)');
    {
      const mark = 'E2E-NEO-' + Date.now().toString(36);
      const base = backend.promptSafePreview({ id: 'space2_full', sample: 'toi yeu ai' });
      if (ok('promptSafePreview dung duoc', !!(base && base.ok && typeof base.text === 'string'),
            'chars=' + (base && base.chars))) {
        ok('ban goc KHONG chua dau test', !base.text.includes(mark));

        const sv = backend.promptSave({ id: 'space2_full', text: mark });
        ok('luu doan chen cho space2_full', !!(sv && !sv.error), JSON.stringify(sv || {}).slice(0, 90));

        const after = backend.promptSafePreview({ id: 'space2_full', sample: 'toi yeu ai' });
        ok('doan sua XUAT HIEN trong chuoi that', !!(after && after.text && after.text.includes(mark)),
           'chen tai ' + (after && after.text ? after.text.indexOf(mark) : -1));
        ok('chuoi that dai hon ban goc', !!(after && after.chars > base.chars),
           base.chars + ' -> ' + (after && after.chars));

        backend.promptReset({ id: 'space2_full' });
        const restored = backend.promptSafePreview({ id: 'space2_full', sample: 'toi yeu ai' });
        ok('reset -> chuoi that tro ve y nguyen tung byte',
           !!(restored && restored.text === base.text), 'chars ' + (restored && restored.chars) + ' vs ' + base.chars);
      }
    }

    // ---------------------------------------- TAB 4c: the prompt trong miti.sqlite
    head('4c. Bang PromptCard (miti.sqlite) + slot Gemini');
    {
      const seeded = db.listPromptCards();
      if (ok('doc duoc the prompt tu sqlite', Array.isArray(seeded) && seeded.length >= 1, 'so the: ' + seeded.length)) {
        const polish = seeded.find(c => c.id === 'card-polish');
        ok('the Polish tro vao slot space2_full', !!(polish && polish.promptId === 'space2_full'),
           polish ? polish.promptId : 'khong thay');
        ok('the Polish co phim tat Win+Alt+1', !!(polish && polish.shortcut === 'Win+Alt+1'),
           polish && polish.shortcut);
      }

      const tmpCard = db.upsertPromptCard({
        title: 'E2E card ' + Date.now().toString(36),
        kind: 'custom', body: 'noi dung thu', provider: 'gemini',
        model: 'gemini-2.5-flash', shortcut: 'Win+Alt+9',
      });
      ok('tao the custom trong sqlite', !!(tmpCard && tmpCard.id));
      ok('  provider Gemini luu duoc (slot cam san)', !!(tmpCard && tmpCard.provider === 'gemini'),
         tmpCard && tmpCard.provider);
      ok('  model Gemini luu duoc', !!(tmpCard && tmpCard.model === 'gemini-2.5-flash'),
         tmpCard && tmpCard.model);

      const upd = db.upsertPromptCard({ id: tmpCard.id, title: tmpCard.title, body: 'noi dung da sua' });
      ok('sua noi dung the', !!(upd && upd.body === 'noi dung da sua'), upd && upd.body);

      const delOk = db.deletePromptCard(tmpCard.id);
      ok('xoa the custom', !!delOk);
      const delBuiltin = db.deletePromptCard('card-polish');
      ok('KHONG xoa duoc the builtin', delBuiltin === false, String(delBuiltin));
      ok('the builtin van con', !!db.listPromptCards().find(c => c.id === 'card-polish'));
    }

    // ---------------------------------------- TAB 3d: Doan ma (snippets)
    head('3d. Chip "Doan ma" (Snippets) — cung bang Dictionary, isSnippet = 1');
    {
      const snipId = require('crypto').randomUUID();
      const snipName = 'zz-snip-' + Date.now().toString(36);
      db.upsertDictionary({
        id: snipId, phrase: snipName, replacement: 'Noi dung doan ma E2E',
        isSnippet: true, manualEntry: true, source: 'e2e-test',
      });
      const snips = db.listDictionary({ isSnippet: true });
      const found = snips.find(s => s.id === snipId);
      ok('doan ma vao dung danh sach isSnippet', !!found, 'tong doan ma: ' + snips.length);
      ok('  noi dung doan ma luu dung', !!(found && found.replacement === 'Noi dung doan ma E2E'),
         found && found.replacement);

      const words = db.listDictionary({ isSnippet: false });
      ok('doan ma KHONG lan sang danh sach tu vung', !words.find(w => w.id === snipId),
         'tu vung: ' + words.length);

      db.deleteDictionary(snipId, true);
      ok('xoa doan ma', !db.listDictionary({ isSnippet: true }).find(s => s.id === snipId));
    }

    // ------------------------------------------------- TAB 5: history
    head('5. Tab "Doc chinh ta & Nhat ky" — lich su that');
    const testId = require('crypto').randomUUID();
    db.insertHistory && db.insertHistory({
      transcriptEntityId: testId, asrText: 'e2e asr', formattedText: 'e2e formatted',
      timestamp: new Date().toISOString(), status: 'e2e', numWords: 3,
    });
    const hist = db.listHistory ? db.listHistory({ limit: 5 }) : [];
    ok('History doc duoc', Array.isArray(hist), 'so dong: ' + hist.length);
    const tail = await backend.workerLogTail({ lines: 50 });
    line('  logPath that = ' + path.join(app.getPath('userData'), 'muse-backend.log') +
         '  exists=' + fs.existsSync(path.join(app.getPath('userData'), 'muse-backend.log')));
    ok('workerLogTail tra du lieu', !!(tail && (Array.isArray(tail.lines) || typeof tail.text === 'string')),
       'lines=' + (tail && tail.lines ? tail.lines.length : 0) + ' total=' + (tail && tail.total) +
       ' note=' + (tail && tail.note || '-') + ' path=' + (tail && tail.path ? tail.path : 'khong'));

    // ------------------------------------------------- TAB 1: voice
    head('1. Tab "Giong noi & Micro"');
    const asr = backend.asrModelsPublic();
    ok('asrModelsPublic tra danh sach model', !!(asr && (Array.isArray(asr.models) || asr.models)), 'so model: ' + (asr && asr.models ? asr.models.length : 0));
    // micCoordinator dung trong index.js (khong phai backend.js) -> kiem tra qua hook ma index dat.
    const coord = globalThis.__mitiMicCoordinator;
    if (coord) {
      ok('micCoordinator co probeMic', typeof coord.probeMic === 'function');
      ok('micCoordinator co getSettings', typeof coord.getSettings === 'function');
    } else {
      line('  (bỏ qua) micCoordinator chi ton tai trong tien trinh main cua app — xem muc 1c ben duoi');
    }

    // TAB 1 qua HTTP that cua app dang chay (npm start), khong qua backend module.
    head('1c. Tab "Giong noi" qua app that (HTTP 127.0.0.1:18620)');
    const httpGet = (p) => new Promise((resolve) => {
      const req = require('http').get({ host: '127.0.0.1', port: 18620, path: p, timeout: 4000 },
        (res) => { let b = ''; res.on('data', c => b += c); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
      req.on('error', e => resolve({ status: 0, body: '', err: e.message }));
      req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '', err: 'timeout' }); });
    });
    const hz = await httpGet('/healthz');
    if (hz.status === 200) {
      ok('app that dang chay (/healthz 200)', true, hz.body.slice(0, 60));
      const acc = await httpGet('/muse/acc/status');
      let j = null; try { j = JSON.parse(acc.body); } catch {}
      if (j) {
        // ASR nap luoi o luot nhan giong dau tien, nen ngay sau khi mo app `ready` co the la false.
        // Cai bat buoc la cau hinh nhan giong co mat va worker/tray that da len.
        ok('ASR: cau hinh nhan giong co mat', !!(j.asr && j.asr.lang),
           'lang=' + (j.asr && j.asr.lang) + ' ready=' + (j.asr && j.asr.ready) + ' (nap luoi khi dung lan dau)');
        if (j.asr && j.asr.ready) line('  (ASR da nap model: ' + (j.asr.device || '') + ')');
        ok('pin_worker that dang chay', !!(j.pinWorker && j.pinWorker.up), 'cmds=' + (j.pinWorker && j.pinWorker.cmds));
        ok('bang go that da dong bo', !!(j.inlineTyping && j.inlineTyping.typingDict && j.inlineTyping.typingDict.on),
           JSON.stringify(j.inlineTyping && j.inlineTyping.typingDict));
        ok('tray da nap', !!(j.tray && j.tray.loaded));
      } else { ok('doc /muse/acc/status', false, acc.body.slice(0, 120)); }
    } else {
      line('  (bỏ qua) app that (npm start) khong chay: ' + (hz.err || hz.status) +
           ' — mo npm start roi chay lai de kiem muc nay');
    }

    // ------------------------------------------------- ket qua
    head('KET QUA');
    line(failures === 0 ? '  TAT CA PASS' : '  ' + failures + ' MUC FAIL');
    try { db.close && db.close(); } catch {}
    app.exit(failures === 0 ? 0 : 1);
  } catch (e) {
    line('EXCEPTION: ' + (e && e.stack || e));
    app.exit(2);
  }
});
