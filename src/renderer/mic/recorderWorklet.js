'use strict';

// AudioWorkletProcessor: captures mono Float32 audio, resamples to 16 kHz if needed,
// and emits 40 ms (640-sample) signed PCM16 little-endian chunks.
const TARGET_SR = 16000;
const CHUNK_SAMPLES = 640; // 40 ms @ 16000 Hz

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
      } else if (msg === 'stop') {
        if (this.active) {
          this.flushFinal();
        } else {
          this.port.postMessage({ type: 'done', totalSamples: this.totalSamples });
        }
      }
    };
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

    // Linear interpolation resampler from srcSampleRate -> 16000 Hz
    const step = this.srcSampleRate / TARGET_SR;
    if (!this.hasPrev) {
      this.prevSample = ch0[0];
      this.hasPrev = true;
      this.phase = 0;
    }

    // Samples conceptually indexed: -1 => prevSample, 0..len-1 => ch0[i]
    let pos = this.phase;
    while (pos < ch0.length) {
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = idx < 0 ? this.prevSample : ch0[idx];
      const b = idx + 1 < ch0.length ? ch0[idx + 1] : ch0[ch0.length - 1];
      this.pushResampledSample(a + (b - a) * frac);
      pos += step;
    }
    this.phase = pos - ch0.length;
    this.prevSample = ch0[ch0.length - 1];
    return true;
  }
}

registerProcessor('recorder-processor', RecorderProcessor);
