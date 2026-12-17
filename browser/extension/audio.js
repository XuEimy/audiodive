// Microphone in (16 kHz PCM16 frames, with the browser's own echo cancellation)
// and the model's 24 kHz PCM16 speech out.
const FRAME_BYTES = 640;   // 20 ms at 16 kHz mono PCM16

export class AudioIO {
  constructor() {
    this.onFrame = null;     // (ArrayBuffer) => void, 50 times a second
    this.muted = false;
    this.inputLevel = 0;
    this.outputLevel = 0;
    this.ctx = null;
    this.stream = null;
    this.player = null;
    this.injected = null;    // test speech that replaces the microphone
    this.injectPos = 0;
    this.fakeMic = false;    // development: silence instead of the microphone (inject speech)
  }

  async start() {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    try {
      await ctx.audioWorklet.addModule('mic-worklet.js');
      await ctx.audioWorklet.addModule('player-worklet.js');
      let stream = null, src;
      if (this.fakeMic) {
        src = ctx.createConstantSource();
        src.offset.value = 0;
        src.start();
      } else {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        });
        src = ctx.createMediaStreamSource(stream);
      }
      const mic = new AudioWorkletNode(ctx, 'mic');
      mic.port.onmessage = e => this.captured(e.data);
      src.connect(mic);
      // Keep the mic node pulled without sending it to the speakers.
      const sink = ctx.createGain();
      sink.gain.value = 0;
      mic.connect(sink).connect(ctx.destination);
      const player = new AudioWorkletNode(ctx, 'player', { outputChannelCount: [2] });
      player.port.onmessage = e => { this.outputLevel = e.data.level; };
      player.connect(ctx.destination);
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
      Object.assign(this, { ctx, stream, player });
    } catch (e) {
      ctx.close().catch(() => {});
      throw e;
    }
  }

  captured({ pcm, level }) {
    let frame = pcm;
    this.inputLevel = this.muted ? 0 : level;
    if (this.muted) frame = new ArrayBuffer(FRAME_BYTES);   // Live wants a steady stream: send silence
    if (this.injected) {
      const end = Math.min(this.injectPos + FRAME_BYTES, this.injected.byteLength);
      const f = new Uint8Array(FRAME_BYTES);
      f.set(this.injected.subarray(this.injectPos, end));
      frame = f.buffer;
      this.injectPos = end;
      if (end >= this.injected.byteLength) this.injected = null;
    }
    this.onFrame?.(frame);
  }

  play(buf) { this.player?.port.postMessage(buf, [buf]); }
  flush() { this.player?.port.postMessage('flush'); }

  /** Speak test audio (16 kHz PCM16 mono) instead of the microphone. */
  inject(buf) { this.injected = new Uint8Array(buf); this.injectPos = 0; }

  stop() {
    try { this.stream?.getTracks().forEach(t => t.stop()); } catch {}
    try { this.ctx?.close(); } catch {}
    Object.assign(this, { ctx: null, stream: null, player: null, inputLevel: 0, outputLevel: 0, injected: null });
  }
}

export function toBase64(buf) {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(s) {
  const bin = atob(s);
  const b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  return b.buffer;
}
