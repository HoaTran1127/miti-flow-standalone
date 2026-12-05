'use strict';

// AudioWorkletProcessor: captures mono Float32 audio, resamples to 16 kHz if needed,
// and emits 40 ms (640-sample) signed PCM16 little-endian chunks.
const TARGET_SR = 16000;
const CHUNK_SAMPLES = 640; // 40 ms @ 16000 Hz
// [ANTI-ALIAS] Khi driver trả 44.1/48 kHz (Chromium bỏ qua sampleRate yêu cầu), phải lọc thông thấp
// TRƯỚC khi giảm mẫu, nếu không mọi thành phần > 8 kHz gập xuống băng thoại thành méo răng cưa
// (Whisper nghe lẫn). Hai tầng biquad Butterworth, cắt 0.45 × 16 kHz — trên giải thoại, dưới Nyquist.
const AA_CUTOFF_HZ = TARGET_SR * 0.45;
const AA_Q = Math.SQRT1_2;

class RecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.active = false;
    this.stopping = false;
    this.buffer = new Float32Array(CHUNK_SAMPLES);
    this.offset = 0;
    this.totalSamples = 0;
    this.srcSampleRate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : TARGET_SR;
    this.phase = 0;
    this.prevSample = 0;
    this.hasPrev = false;

    // Two cascaded biquads (4th order) when downsampling; direct-form-II-transposed state.
    this.aaOn = this.srcSampleRate > TARGET_SR + 1;
    this.aaB0 = new Float64Array(2);
    this.aaB1 = new Float64Array(2);
    this.aaB2 = new Float64Array(2);
    this.aaA1 = new Float64Array(2);
    this.aaA2 = new Float64Array(2);
    this.aaZ1 = new Float64Array(2);
    this.aaZ2 = new Float64Array(2);
    this.prevFiltered = 0;
    this._designAntiAlias();

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (msg === 'start') {
        this.active = true;
        this.stopping = false;
        this.offset = 0;
        this.totalSamples = 0;
        this.phase = 0;
        this.prevSample = 0;
        this.hasPrev = false;
        this.aaZ1[0] = this.aaZ1[1] = 0;
        this.aaZ2[0] = this.aaZ2[1] = 0;
        this.prevFiltered = 0;
      } else if (msg === 'stop') {
        if (this.active) {
          this.flushFinal();
        } else {
          this.port.postMessage({ type: 'done', totalSamples: this.totalSamples });
        }
      }
    };
  }

  _designAntiAlias() {
    if (!this.aaOn) return;
    const w0 = (2 * Math.PI * AA_CUTOFF_HZ) / this.srcSampleRate;
    const cosw = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * AA_Q);
    const a0 = 1 + alpha;
    for (let s = 0; s < 2; s++) {
      this.aaB0[s] = (1 - cosw) / 2 / a0;
      this.aaB1[s] = (1 - cosw) / a0;
      this.aaB2[s] = this.aaB0[s];
      this.aaA1[s] = (-2 * cosw) / a0;
      this.aaA2[s] = (1 - alpha) / a0;
    }
  }

  _lowpass(x) {
    if (!this.aaOn) return x;
    for (let s = 0; s < 2; s++) {
      const y = this.aaB0[s] * x + this.aaZ1[s];
      this.aaZ1[s] = this.aaB1[s] * x - this.aaA1[s] * y + this.aaZ2[s];
      this.aaZ2[s] = this.aaB2[s] * x - this.aaA2[s] * y;
      x = y;
    }
    return x;
  }

  emitChunk(samples, count) {
    if (count <= 0) return;
    const pcm16 = new Int16Array(count);
    let sumSq = 0;
    for (let i = 0; i < count; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      sumSq += s * s;
      pcm16[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    }
    const rms = Math.sqrt(sumSq / count);
    const volume = rms > 1e-6 ? Math.max(-100, Math.min(0, 20 * Math.log10(rms))) : -100;
    this.totalSamples += count;
    this.port.postMessage(
      { type: 'chunk', pcm16: pcm16.buffer, volume: Math.round(volume * 100) / 100 },
      [pcm16.buffer]
    );
  }

  pushResampledSample(s) {
    this.buffer[this.offset++] = s;
    if (this.offset >= CHUNK_SAMPLES) {
      this.emitChunk(this.buffer, CHUNK_SAMPLES);
      this.offset = 0;
    }
  }

  flushFinal() {
    this.active = false;
    this.stopping = false;
    if (this.offset > 0) {
      this.emitChunk(this.buffer, this.offset);
      this.offset = 0;
    }
    this.port.postMessage({ type: 'done', totalSamples: this.totalSamples });
  }

  process(inputs) {
    if (!this.active) return true;
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) return true;
    const ch0 = input[0];

    if (this.srcSampleRate === TARGET_SR) {
      for (let i = 0; i < ch0.length; i++) {
        this.pushResampledSample(ch0[i]);
      }
      return true;
    }

    // Anti-aliased linear interpolation resampler from srcSampleRate -> 16000 Hz.
    // Outputs whose time falls in [i-1, i) interpolate between the two LOW-PASSED samples.
    const step = this.srcSampleRate / TARGET_SR;
    let pos = this.phase;
    for (let i = 0; i < ch0.length; i++) {
      const y = this._lowpass(ch0[i]);
      while (pos < i) {
        const frac = pos - (i - 1);
        this.pushResampledSample(this.prevFiltered + (y - this.prevFiltered) * frac);
        pos += step;
      }
      this.prevFiltered = y;
    }
    this.phase = pos - ch0.length;
    this.prevSample = ch0[ch0.length - 1];
    return true;
  }
}

registerProcessor('recorder-processor', RecorderProcessor);
