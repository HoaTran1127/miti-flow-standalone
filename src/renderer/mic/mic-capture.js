(function () {
  'use strict';

  const TARGET_SAMPLE_RATE = 16000;
  const CHUNK_DURATION_MS = 40;
  // [TAIL-PAD] Bản gốc giữ thêm ~7 khung (≈280 ms) sau khi nhả phím, để không cụt âm cuối từ.
  // Giữ thu thêm đúng 250 ms rồi mới flush: trễ thêm không đáng kể, nhưng cứu phụ âm cuối.
  const TAIL_PAD_MS = 250;
  const STOP_FLUSH_TIMEOUT_MS = 850; // đủ cho TAIL_PAD_MS + flush worklet; coordinator chờ 1100 ms
  // [DOIT2] Port từ bản gốc (`z_()` trong `ORIG-HUB` offset 1.338.598):
  //  - `STARTUP_WORKLET_TIMEOUT_MS` = 3000 khi mở song song (bản gốc: `workletTimeoutMs: a ? 3e3 : void 0`);
  //  - số lần thử lại khi thiết bị mặc định NHẢY LIÊN TỤC = 3 (bản gốc: `for (let r = 0; r < 3; r++)`);
  //  - cờ `isWindows` để bật phép dò nhãn "VB-Audio Virtual Cable" (bản gốc: `isWindows: ir.H8`).
  const STARTUP_WORKLET_TIMEOUT_MS = 3000;
  const STREAM_ACQUIRE_ATTEMPTS = 3;
  // Nhãn trình điều khiển của VB-Audio Virtual Cable: `"CABLE Output (VB-Audio Virtual Cable)"`.
  // Bản gốc so khớp ĐÚNG chuỗi `\bVB-Audio Virtual Cable\b` (không phân biệt hoa thường).
  const VB_CABLE_RE = /\bVB-Audio Virtual Cable\b/i;
  const IS_WINDOWS = typeof navigator !== 'undefined' && /^Win/i.test(String(navigator.platform || navigator.userAgent || ''));

  let audioCtx = null;
  let workletReady = false;
  let workletNode = null;
  let sourceNode = null;
  let silentGain = null;
  let mediaStream = null;

  let currentSessionId = null;
  let chunkIndex = 0;
  let totalSamples = 0;
  let isCapturing = false;
  let stopPromiseResolve = null;
  let stopTimer = null;
  let tailTimer = null;
  // Bản gốc đếm số lần gọi `getUserMedia` cho MỘT phiên (`micAcquisitionAttempts` trong log).
  let micAcquisitionAttempts = 0;

  // ---------------------------------------------------------------------------------------
  // [DOIT2] `loadWorkletWithTimeout` — port từ nhánh `a ? 3e3 : void 0` của `z_` trong bản gốc:
  // dựng worklet và luồng mic SONG SONG, worklet có hạn 3 s, nếu một nhánh lỗi thì nhả luồng mic vừa mở
  // (`Promise.all` + `track.stop()`), để lần bấm mic đầu tiên sau khi khởi động không cộng dồn độ trễ.
  // ---------------------------------------------------------------------------------------
  function withTimeout(promise, ms, message) {
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => { if (timer !== null) clearTimeout(timer); });
  }

  // ---------------------------------------------------------------------------------------
  // [STARTUP-CONTENTION] Chống tranh chấp thiết bị khi mở mic lúc khởi động.
  // Hai nguồn tranh chấp thật đã gặp trên máy Windows:
  //   1) Windows đổi "thiết bị mặc định" ngay sau khi mở luồng (người dùng vừa cắm tai nghe / chọn
  //      VB-Audio lúc MiTi vừa mở). Chrome trả luồng của thiết bị CŨ → không có tiếng.
  //   2) Vừa chọn "Mặc định" vừa chọn đúng CABLE Output (VB-Audio Virtual Cable) làm đầu vào.
  // Bản gốc xử lý bằng vòng lặp 3 lần: đã mở luồng, đọc nhãn track; nếu là VB-Audio Virtual Cable thì
  // BẬT echo cancellation, ngược lại TẮT; nếu giá trị vừa đặt bằng giá trị đang có thì nhận luồng,
  // khác thì đóng luồng thử lại. Hết 3 lần mà vẫn nhảy → ném lỗi
  // "Default microphone changed repeatedly during capture startup".
  // ---------------------------------------------------------------------------------------
  function streamLooksLikeVbCable(stream) {
    try {
      const track = stream.getAudioTracks()[0];
      return !!(IS_WINDOWS && track && VB_CABLE_RE.test(String(track.label || '')));
    } catch { return false; }
  }

  async function acquireStreamStable(deviceId, wantAec) {
    let aec = !!wantAec;
    let lastError = null;
    for (let attempt = 0; attempt < STREAM_ACQUIRE_ATTEMPTS; attempt++) {
      let stream = null;
      try {
        stream = await openStream(deviceId, aec);
      } catch (err) { lastError = err; break; }
      micAcquisitionAttempts += 1;
      // Bản gốc: `o = !(!isWindows || !/\bVB-Audio Virtual Cable\b/i.test(label)) || echoCancellation`
      // → idempotent với đúng luồng đã mở.
      const target = streamLooksLikeVbCable(stream) ? true : aec;
      if (aec === target) return stream;
      try { stream.getTracks().forEach((tr) => tr.stop()); } catch {}
      aec = target;
    }
    if (lastError) throw lastError;
    throw new Error('Default microphone changed repeatedly during capture startup');
  }

  async function openStream(deviceId, echoCancellation) {
    // [ASR-PARITY] Bản gốc (`mediaOptions` trong app.asar 1.6.1297) yêu cầu thẳng
    // `sampleRate:16000, channelCount:1` và TẮT cả 3 bộ xử lý (echo/noise/AGC) — trừ khi
    // thiết bị là VB-Audio Virtual Cable (vòng dò bên trên bật AEC cho đúng luồng đó).
    // Thiếu `sampleRate` khiến Chromium tự chọn 44.1/48 kHz rồi nội suy tuyến tính trong worklet,
    // vừa hạ chất lượng vừa thêm méo răng cưa cho Whisper.
    const baseConstraints = {
      sampleRate: TARGET_SAMPLE_RATE,
      channelCount: 1,
      echoCancellation: !!echoCancellation,
      noiseSuppression: false,
      autoGainControl: false,
    };
    if (deviceId && deviceId !== 'default') {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: { ...baseConstraints, deviceId: { exact: deviceId } },
        });
      } catch {
        // [STARTUP-CONTENTION] Thiết bị đã chọn bị rút ra / đang bị ứng dụng khác giữ:
        // rơi về thiết bị mặc định, nhưng VẪN qua vòng dò VB-Audio ở trên.
      }
    }
    return await navigator.mediaDevices.getUserMedia({ audio: baseConstraints });
  }

  async function acquireMicStream(deviceId) {
    // Preflight: nếu Chrome đang giữ thiết bị (thiết bị đã chọn không tồn tại), `enumerateDevices`
    // trả danh sách rỗng mà KHÔNG ném lỗi — khi đó `openStream` tự rơi về "mặc định".
    // Không gọi `enumerateDevices` ở đây: nó tốn ~40 ms trên Windows và làm lệch cửa sổ tranh chấp
    // khởi động (bản gốc cũng không gọi trước `getUserMedia`).
    return acquireStreamStable(deviceId, false);
  }

  async function ensureAudioContext(preferredRate) {
    if (audioCtx && audioCtx.state !== 'closed' && workletReady) {
      if (audioCtx.state === 'suspended') {
        try { await audioCtx.resume(); } catch {}
      }
      return audioCtx;
    }
    if (audioCtx && audioCtx.state !== 'closed') {
      try { await audioCtx.close(); } catch {}
    }
    workletReady = false;
    try {
      audioCtx = new AudioContext({ sampleRate: preferredRate || TARGET_SAMPLE_RATE, latencyHint: 'interactive' });
    } catch {
      audioCtx = new AudioContext({ latencyHint: 'interactive' });
    }
    if (audioCtx.state === 'suspended') {
      try { await audioCtx.resume(); } catch {}
    }
    await audioCtx.audioWorklet.addModule('./recorderWorklet.js');
    workletReady = true;
    return audioCtx;
  }

  function teardownStreamAndNodes() {
    try {
      if (sourceNode) { sourceNode.disconnect(); sourceNode = null; }
    } catch {}
    try {
      if (workletNode) {
        workletNode.port.onmessage = null;
        workletNode.disconnect();
        workletNode = null;
      }
    } catch {}
    try {
      if (silentGain) { silentGain.disconnect(); silentGain = null; }
    } catch {}
    if (mediaStream) {
      for (const track of mediaStream.getTracks()) {
        try { track.stop(); } catch {}
      }
      mediaStream = null;
    }
  }

  function finishSession(sessionId, errorMsg) {
    if (stopTimer) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
    if (tailTimer) {
      clearTimeout(tailTimer);
      tailTimer = null;
    }
    const doneResolve = stopPromiseResolve;
    stopPromiseResolve = null;
    const samples = totalSamples;
    isCapturing = false;
    if (currentSessionId === sessionId) currentSessionId = null;
    teardownStreamAndNodes();
    if (window.micApi && typeof window.micApi.sendDone === 'function') {
      window.micApi.sendDone({
        sessionId,
        totalSamples: samples,
        sampleRate: TARGET_SAMPLE_RATE,
        ...(errorMsg ? { error: errorMsg } : {}),
      });
    }
    if (doneResolve) doneResolve();
  }

  async function handleStart(opts) {
    const { sessionId, deviceId, sampleRate } = opts || {};
    if (!sessionId) return;
    if (isCapturing) {
      await handleStop({ sessionId: currentSessionId });
    }
    currentSessionId = sessionId;
    chunkIndex = 0;
    totalSamples = 0;
    isCapturing = true;

    try {
      // [STARTUP] Worklet đã sẵn (pre-warm) → mở luồng qua vòng dò VB-Audio 3 lần.
      // Worklet CHƯA sẵn (lần đầu sau khi khởi động) → dựng SONG SONG worklet + luồng, đúng
      // `z_({concurrent:true})` của bản gốc, để lần bấm mic đầu tiên không cộng dồn hai độ trễ.
      // [HEAD-RACE] Mọi nhánh đều lấy AudioContext từ `ensureAudioContext` — không tự `new AudioContext`
      // rồi để `ensureAudioContext` đóng nó sau lưng: khi đó sourceNode nối vào ctx đã đóng và
      // worklet không bao giờ chạy (mất trắng ~300 ms đầu của lần nói đầu tiên).
      const ready = !!(audioCtx && audioCtx.state !== 'closed' && workletReady);
      let ctx = null;
      let stream = null;
      if (ready) {
        ctx = await ensureAudioContext(sampleRate || TARGET_SAMPLE_RATE);
        if (currentSessionId !== sessionId || !isCapturing) return;
        micAcquisitionAttempts = 0;
        stream = await acquireMicStream(deviceId);
      } else {
        micAcquisitionAttempts = 0;
        const workletP = withTimeout(
          ensureAudioContext(sampleRate || TARGET_SAMPLE_RATE),
          STARTUP_WORKLET_TIMEOUT_MS, 'meeting audio worklet load timed out');
        const mediaP = acquireMicStream(deviceId);
        try {
          [ctx, stream] = await Promise.all([workletP, mediaP]);
          workletReady = true;
        } catch (err) {
          // Bản gốc: nhả luồng mic vừa mở nếu nhánh kia lỗi (`l.then(e => e.getTracks().forEach(...))`).
          mediaP.then((s) => { try { s.getTracks().forEach((t) => t.stop()); } catch {} }).catch(() => {});
          throw err;
        }
      }
      if (!ctx || currentSessionId !== sessionId || !isCapturing) {
        try { stream && stream.getTracks().forEach((t) => t.stop()); } catch {}
        return;
      }
      mediaStream = stream;

      sourceNode = ctx.createMediaStreamSource(mediaStream);
      workletNode = new AudioWorkletNode(ctx, 'recorder-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
      });
      silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      workletNode.port.onmessage = (ev) => {
        const data = ev.data;
        if (!data || currentSessionId !== sessionId) return;
        if (data.type === 'chunk') {
          const samplesCount = data.pcm16 ? data.pcm16.byteLength / 2 : 0;
          totalSamples += samplesCount;
          if (window.micApi && typeof window.micApi.sendChunk === 'function') {
            window.micApi.sendChunk({
              sessionId,
              index: chunkIndex++,
              pcm16: data.pcm16,
              volume: data.volume,
              durationMs: CHUNK_DURATION_MS,
              sampleRate: TARGET_SAMPLE_RATE,
            });
          }
        } else if (data.type === 'done') {
          finishSession(sessionId, null);
        }
      };

      sourceNode.connect(workletNode);
      workletNode.connect(silentGain);
      silentGain.connect(ctx.destination);
      workletNode.port.postMessage('start');
    } catch (err) {
      const message = err && err.message ? String(err.message) : String(err || 'mic-error');
      finishSession(sessionId, message);
    }
  }

  function handleStop(opts) {
    const reqSessionId = opts && opts.sessionId ? opts.sessionId : currentSessionId;
    if (!isCapturing || !currentSessionId || (reqSessionId && reqSessionId !== currentSessionId)) {
      if (reqSessionId && window.micApi && typeof window.micApi.sendDone === 'function') {
        window.micApi.sendDone({ sessionId: reqSessionId, totalSamples: 0, sampleRate: TARGET_SAMPLE_RATE });
      }
      return Promise.resolve();
    }
    const sid = currentSessionId;
    return new Promise((resolve) => {
      stopPromiseResolve = resolve;
      stopTimer = setTimeout(() => {
        finishSession(sid, null);
      }, STOP_FLUSH_TIMEOUT_MS);
      const postStop = () => {
        try {
          if (workletNode) {
            workletNode.port.postMessage('stop');
          } else {
            finishSession(sid, null);
          }
        } catch {
          finishSession(sid, null);
        }
      };
      // [TAIL-PAD] Nhả phím → vẫn thu thêm 250 ms rồi mới flush. Nếu trong lúc chờ có phiên
      // mới bắt đầu (finishSession/teardown), tailTimer bị huỷ trong finishSession.
      if (tailTimer) clearTimeout(tailTimer);
      tailTimer = setTimeout(() => {
        tailTimer = null;
        if (currentSessionId !== sid) { if (stopPromiseResolve) { const r = stopPromiseResolve; stopPromiseResolve = null; r(); } return; }
        postStop();
      }, TAIL_PAD_MS);
    });
  }

  // Synthesized local Web Audio cues (zero external sound assets)
  function playCue(kind) {
    try {
      const ctx = audioCtx && audioCtx.state !== 'closed' ? audioCtx : new AudioContext();
      if (ctx.state === 'suspended') void ctx.resume();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      if (kind === 'start') {
        osc.frequency.setValueAtTime(520, now);
        osc.frequency.exponentialRampToValueAtTime(760, now + 0.08);
      } else {
        osc.frequency.setValueAtTime(680, now);
        osc.frequency.exponentialRampToValueAtTime(440, now + 0.09);
      }
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.06, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.12);
    } catch {}
  }

  window.__micPlayCue = playCue;

  // [UI5TAB] Do muc am THUC: mo dung mic nguoi dung chon, doc tung khung PCM16 40 ms tu chinh
  // recorderWorklet (cung duong ong voi luc doc giong), tra ve dinh/RMS/dBFS moi 100 ms.
  // Khong gui chunk, khong luu am thanh, khong di mang. Dung cho thanh do o tab "Giong noi".
  const probe = { active: false, stream: null, raf: 0, t0: 0, peak: 0, sum: 0, n: 0, last: 0, secs: 3 };
  function probeStop() {
    probe.active = false;
    if (probe.raf) { cancelAnimationFrame(probe.raf); probe.raf = 0; }
    if (probe.stream) { for (const t of probe.stream.getTracks()) { try { t.stop(); } catch {} } probe.stream = null; }
  }
  async function handleProbe(opts) {
    const o = opts || {};
    const id = String(o.id || '');
    probeStop();
    probe.active = true;
    probe.t0 = performance.now();
    probe.peak = 0; probe.sum = 0; probe.n = 0; probe.last = 0;
    probe.secs = Math.max(0.5, Math.min(10, Number(o.seconds) || 3));
    const reply = (p) => { if (window.micApi && typeof window.micApi.probeReply === 'function') window.micApi.probeReply(p); };
    try {
      probe.stream = await acquireMicStream(o.deviceId);
      const ctx = await ensureAudioContext(TARGET_SAMPLE_RATE);
      const src = ctx.createMediaStreamSource(probe.stream);
      const node = new AudioWorkletNode(ctx, 'recorder-processor', { numberOfInputs: 1, numberOfOutputs: 1 });
      const mute = ctx.createGain();
      mute.gain.value = 0;
      node.port.onmessage = (ev) => {
        const d = ev.data;
        if (!probe.active || !d || d.type !== 'chunk' || !d.pcm16) return;
        const pcm = new Int16Array(d.pcm16.buffer, d.pcm16.byteOffset, d.pcm16.byteLength / 2);
        let pk = 0, sq = 0;
        for (let i = 0; i < pcm.length; i++) {
          const v = pcm[i] / 32768;
          const a = v < 0 ? -v : v;
          if (a > pk) pk = a;
          sq += v * v;
        }
        if (pk > probe.peak) probe.peak = pk;
        probe.sum += sq; probe.n += pcm.length;
        const now = performance.now();
        if (now - probe.last >= 100) {
          probe.last = now;
          const rms = probe.n ? Math.sqrt(probe.sum / probe.n) : 0;
          reply({ id, type: 'level', peak: probe.peak, rms, db: rms > 0 ? 20 * Math.log10(rms) : -100,
            remaining: Math.max(0, probe.secs - (now - probe.t0) / 1000) });
        }
        if (now - probe.t0 >= probe.secs * 1000) {
          const rms = probe.n ? Math.sqrt(probe.sum / probe.n) : 0;
          probeStop();
          reply({ id, type: 'done', ok: true, peak: probe.peak, rms, db: rms > 0 ? 20 * Math.log10(rms) : -100 });
        }
      };
      src.connect(node); node.connect(mute); mute.connect(ctx.destination);
      node.port.postMessage('start');
      // Cho nguoi dung thay duong dan am: gui ngay mot moc 0 de UI khong treo.
      reply({ id, type: 'level', peak: 0, rms: 0, db: -100, remaining: probe.secs });
    } catch (err) {
      probeStop();
      reply({ id, type: 'done', ok: false, error: (err && err.message) ? String(err.message) : 'mic-error', peak: 0, rms: 0, db: -100 });
    }
  }

  if (window.micApi) {
    if (typeof window.micApi.onStart === 'function') {
      window.micApi.onStart((opts) => { void handleStart(opts); });
    }
    if (typeof window.micApi.onStop === 'function') {
      window.micApi.onStop((opts) => { void handleStop(opts); });
    }
    if (typeof window.micApi.onCue === 'function') {
      window.micApi.onCue((kind) => { playCue(kind); });
    }
    if (typeof window.micApi.onProbe === 'function') {
      window.micApi.onProbe((opts) => { void handleProbe(opts); });
    }
  }

  // Pre-warm AudioContext + recorderWorklet silently at startup
  void ensureAudioContext(TARGET_SAMPLE_RATE).catch(() => {});
})();
