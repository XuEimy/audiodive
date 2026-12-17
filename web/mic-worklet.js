// Microphone → 16 kHz PCM16, 20 ms (320-sample) frames. Resamples from the
// context rate with a box filter, so it works whatever rate the device uses.
class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;
    this.acc = 0; this.accN = 0; this.t = 0;
    this.frame = new Int16Array(320); this.n = 0;
    this.sq = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i]; this.accN++; this.t += 1;
      if (this.t >= this.step) {
        this.t -= this.step;
        let s = this.acc / this.accN;
        this.acc = 0; this.accN = 0;
        s = s < -1 ? -1 : s > 1 ? 1 : s;
        this.sq += s * s;
        this.frame[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this.n === 320) {
          this.port.postMessage({ pcm: this.frame.buffer, level: Math.sqrt(this.sq / 320) }, [this.frame.buffer]);
          this.frame = new Int16Array(320); this.n = 0; this.sq = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('mic', MicProcessor);
