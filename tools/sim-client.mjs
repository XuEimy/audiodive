// End-to-end test without a microphone: plays 16 kHz PCM files into the
// audiodive server as if a person were talking, and prints what happens.
//   node tools/sim-client.mjs .cache/a.pcm [.cache/b.pcm ...] [--gap 12] [--tail 25]
import { readFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? Number(argv.splice(i, 2)[1]) : d; };
const gap = opt('--gap', 12), tail = opt('--tail', 25);
const ti = argv.indexOf('--text');
const typed = ti >= 0 ? argv.splice(ti, 2)[1] : null;
const files = argv;
const t0 = Date.now();
const ts = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(5) + 's';
let audioBytes = 0, lastRole = null, line = '';
const flushLine = () => { if (line) { console.log(line); line = ''; } };

const ws = new WebSocket('ws://127.0.0.1:47800/ws');
ws.binaryType = 'arraybuffer';
ws.onopen = () => ws.send(JSON.stringify({ type: 'start' }));
ws.onmessage = e => {
  if (typeof e.data !== 'string') { audioBytes += e.data.byteLength; return; }
  const m = JSON.parse(e.data);
  if (m.type === 'transcript') {
    if (m.role !== lastRole) { flushLine(); line = `${ts()} ${m.role === 'user' ? '你' : 'AI'}: `; lastRole = m.role; }
    line += m.delta;
    return;
  }
  flushLine(); lastRole = null;
  if (m.type === 'tool') console.log(`${ts()} [${m.phase}] ${m.by === 'agent' ? '后台 ' : ''}${m.name} ${m.phase === 'start' ? JSON.stringify(m.args) : (m.ok ? `ok ${m.ms}ms ${m.title || ''}` : 'ERR ' + m.error)}`);
  else if (m.type !== 'usage') console.log(`${ts()} ${JSON.stringify(m)}`);
  if (m.type === 'state' && m.state === 'ready') stream();
};

async function stream() {
  const silence = Buffer.alloc(640);
  const frames = [];
  const sil = s => { for (let i = 0; i < s * 50; i++) frames.push(silence); };
  sil(0.5);
  if (typed) setTimeout(() => { console.log(`${ts()} ---- 打字: ${typed}`); ws.send(JSON.stringify({ type: 'text', text: typed })); }, 1000);
  for (const f of files) {
    const pcm = readFileSync(f);
    frames.push({ mark: f });
    for (let o = 0; o < pcm.length; o += 640) { const b = Buffer.alloc(640); pcm.copy(b, 0, o, Math.min(o + 640, pcm.length)); frames.push(b); }
    frames.push({ mark: 'end' });
    sil(gap);
  }
  sil(tail - gap);
  let i = 0;
  const start = Date.now();
  const tick = () => {
    // keep real-time pace using wall clock, 20 ms per frame
    const due = Math.floor((Date.now() - start) / 20);
    while (i < frames.length && i <= due) {
      const f = frames[i++];
      if (f.mark) { flushLine(); lastRole = null; console.log(`${ts()} ---- ${f.mark === 'end' ? '说完' : '开始说 ' + f.mark}`); continue; }
      if (ws.readyState === 1) ws.send(f);
    }
    if (i < frames.length) setTimeout(tick, 10);
    else { flushLine(); console.log(`${ts()} done, model audio ${(audioBytes / 48000).toFixed(1)}s`); ws.send(JSON.stringify({ type: 'stop' })); setTimeout(() => process.exit(0), 1000); }
  };
  tick();
}
