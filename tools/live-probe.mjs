// Probe: connect to Qwen-Audio-Live, send one text turn, log event types.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), '..');
const env = Object.fromEntries(
  readFileSync(join(root, '.env.local'), 'utf8').split('\n').filter(Boolean).map(l => {
    const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)];
  }));
const url = `wss://${env.WORKSPACE_ID}.${env.REGION || 'cn-beijing'}.maas.aliyuncs.com/api-ws/v1/live?model=qwen-audio-3.1-live`;
const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${env.DASHSCOPE_API_KEY}` } });
const t0 = Date.now();
const counts = {};
let audioBytes = 0, text = '';
const send = o => ws.send(JSON.stringify(o));
ws.onopen = () => {
  console.log('open', Date.now() - t0, 'ms');
  send({ type: 'session.update', event_id: 'evt_update', session: {
    model: 'qwen-audio-4.0-realtime-preview', modalities: ['text', 'audio'],
    turn_detection: { type: 'duplex' }, delegation: { type: 'client' }, voice: 'zhixia',
    instructions: '你是 audiodive，一个简洁的中文语音助手。',
    tools: [{ type: 'function', name: 'open_url', description: '在浏览器中打开网址',
      parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } }],
  } });
};
let sentText = false, tText = 0;
ws.onmessage = ev => {
  const m = JSON.parse(ev.data);
  counts[m.type] = (counts[m.type] || 0) + 1;
  if (m.type === 'session.output_audio.delta' && !audioBytes) console.log(Date.now() - t0, 'first reply audio, after speech end +', Date.now() - tText, 'ms');
  if (m.type === 'session.output_audio.delta') audioBytes += Buffer.from(m.delta, 'base64').length;
  else if (m.type === 'session.output_transcript.delta') { if (!text) console.log(Date.now() - t0, 'first reply text, after speech end +', Date.now() - tText, 'ms'); text += m.delta; }
  else if (m.type !== 'session.input_transcript.delta') console.log(Date.now() - t0, m.type, JSON.stringify(m).slice(0, 600));
  if (m.type === 'session.updated' && !sentText) {
    sentText = true;
    // Stream audio at real-time pace: 0.5s silence, speech file (if given), then silence.
    const speech = process.argv[3] && process.argv[3].endsWith('.pcm') ? readFileSync(process.argv[3]) : null;
    const silence = Buffer.alloc(640);
    const frames = [];
    for (let i = 0; i < 25; i++) frames.push(silence);
    if (speech) for (let o = 0; o < speech.length; o += 640) { const f = Buffer.alloc(640); speech.copy(f, 0, o, Math.min(o + 640, speech.length)); frames.push(f); }
    const speechEndFrame = frames.length;
    let i = 0;
    const timer = setInterval(() => {
      const f = i < frames.length ? frames[i] : silence;
      if (i === speechEndFrame) { tText = Date.now(); console.log(Date.now() - t0, '-- speech ended'); }
      i++;
      if (ws.readyState === 1) send({ type: 'session.input_audio.append', audio: f.toString('base64') }); else clearInterval(timer);
    }, 20);
    if (!speech) { tText = Date.now(); send({ type: 'session.item.create', event_id: 'evt_text1', item: { type: 'message', role: 'user',
      content: [{ type: 'input_text', text: process.argv[3] || '你好，一句话介绍你自己。然后帮我打开百度。' }] } }); }
  }
  if (m.type === 'session.input_transcript.delta') console.log(Date.now() - t0, 'USER:', m.delta);
  if (m.type === 'session.event' && m.event?.item?.type === 'function_call') {
    const it = m.event.item;
    send({ type: 'session.item.create', event_id: 'evt_fc_' + it.call_id, item: { type: 'function_call_output', call_id: it.call_id, output: JSON.stringify({ ok: true, title: '百度一下，你就知道' }) } });
  }
};
ws.onerror = e => console.log('error', e.message || e);
ws.onclose = e => console.log('close', e.code, e.reason);
setTimeout(() => {
  console.log('counts', counts); console.log('text:', text); console.log('audio sec:', (audioBytes / 48000).toFixed(2));
  send({ type: 'session.close', event_id: 'evt_close' });
  setTimeout(() => process.exit(0), 500);
}, Number(process.argv[4] || 12000));
