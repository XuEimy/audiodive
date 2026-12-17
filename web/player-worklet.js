// Plays the model's 24 kHz PCM16 stream at the context rate.
// Qwen Live sends a continuous, real-time-paced stream (silence included), so a
// small jitter buffer is enough; if we fall behind we skip ahead to stay live.
const SRC = 24000;
const CAP = SRC * 30;
class PlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.q = new Float32Array(CAP);
    this.r = 0; this.w = 0; this.frac = 0;
    this.playing = false;
    this.sq = 0; this.sqN = 0; this.blocks = 0;
    this.port.onmessage = e => {
      if (e.data === 'flush') { this.r = this.w; this.frac = 0; this.playing = false; return; }
      const pcm = new Int16Array(e.data);
      for (let i = 0; i < pcm.length; i++) { this.q[this.w % CAP] = pcm[i] / 32768; this.w++; }
    };
  }
  process(_, outputs) {
    const out = outputs[0];
    const L = out[0];
    const step = SRC / sampleRate;
    const avail = this.w - this.r;
    if (!this.playing && avail >= SRC * 0.08) this.playing = true;
    if (this.playing && avail > SRC * 0.6) { this.r = this.w - Math.floor(SRC * 0.15); this.frac = 0; }
    for (let i = 0; i < L.length; i++) {
      if (!this.playing || this.w - this.r < 2) { L[i] = 0; if (this.playing) this.playing = false; continue; }
      const a = this.q[this.r % CAP], b = this.q[(this.r + 1) % CAP];
      const v = a + (b - a) * this.frac;
      L[i] = v; this.sq += v * v; this.sqN++;
      this.frac += step;
      while (this.frac >= 1) { this.frac -= 1; this.r++; }
    }
    for (let c = 1; c < out.length; c++) out[c].set(L);
    if (++this.blocks % 6 === 0) {
      this.port.postMessage({ level: this.sqN ? Math.sqrt(this.sq / this.sqN) : 0, buffered: (this.w - this.r) / SRC });
      this.sq = 0; this.sqN = 0;
    }
    return true;
  }
}
registerProcessor('player', PlayerProcessor);
