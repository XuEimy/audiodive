// Probe how Qwen Live accepts function results: node tools/fc-probe.mjs <delayMs> <variant>
//   variant: ok | err | errpage
import { readFileSync } from 'node:fs';
const env = Object.fromEntries(readFileSync('.env.local', 'utf8').split('\n').filter(Boolean).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const delay = Number(process.argv[2] || 0), variant = process.argv[3] || 'ok';
const ws = new WebSocket(`wss://${env.WORKSPACE_ID}.${env.REGION}.maas.aliyuncs.com/api-ws/v1/live?model=qwen-audio-3.1-live`, { headers: { Authorization: `Bearer ${env.DASHSCOPE_API_KEY}` } });
const send = o => ws.readyState === 1 && ws.send(JSON.stringify(o));
const t0 = Date.now(); const ts = () => ((Date.now() - t0) / 1000).toFixed(1) + 's';
let silence;
const seen = new Set();
let text = '';
ws.onopen = () => send({ type: 'session.update', event_id: 'u1', session: {
  model: 'qwen-audio-4.0-realtime-preview', turn_detection: { type: 'duplex' }, delegation: { type: 'client' },
  instructions: '用户让你查天气时，必须调用 get_weather 工具，然后根据结果回答。',
  tools: [{ type: 'function', name: 'get_weather', description: '查天气', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } }] } });
ws.onmessage = ev => {
  const m = JSON.parse(ev.data);
  if (m.type === 'session.updated' && !silence) {
    silence = setInterval(() => send({ type: 'session.input_audio.append', audio: Buffer.alloc(640).toString('base64') }), 20);
    setTimeout(() => send({ type: 'session.item.create', event_id: 't1', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '杭州天气怎么样' }] } }), 800);
  }
  if (m.type === 'session.event' && m.event?.item?.type === 'function_call' && !seen.has(m.event.item.call_id)) {
    const id = m.event.item.call_id; seen.add(id);
    console.log(ts(), 'call', m.event.item.name, m.event.item.arguments);
    const out = variant === 'ok' ? { city: '杭州', weather: '多云 3 度' }
      : variant === 'url' ? { error: '超时 https://www.zhihu.com/search?type=content&q=%E6%80%8E%E4%B9%88' }
      : variant === 'quote' ? { error: 'the navigation to "https://x.com" had not committed' }
      : variant === 'c4' ? { page: 'C++ 里的 std::vector 用法' }
      : variant === 'c5' ? { page: '错误码 ERR_CONNECTION_CLOSED' }
      : variant === 'c6' ? { error: '网络失败' , detail: 'x' }
      : variant === 'c1' ? { error: 'ERR_CONNECTION_CLOSED' }
      : variant === 'c2' ? { error: 'net::x' }
      : variant === 'c3' ? { error: 'page.goto failed: x' }
      : variant === 'err2' ? { error: '打开失败：网络连接被关闭' }
      : variant === 'err3' ? { ok: false, message: 'page.goto failed: net::ERR_CONNECTION_CLOSED' }
      : variant === 'err' ? { error: 'page.goto failed: net::ERR_CONNECTION_CLOSED', code: null }
      : { error: 'page.goto failed: net::ERR_CONNECTION_CLOSED', code: null, page_now: '[p2 "x"]\n@1 anchor 首页\n' + '文字 '.repeat(400) };
    if (process.env.RETRY) for (const extra of [2700, 5700]) setTimeout(() => { console.log(ts(), 'retry output'); send({ type: 'session.item.create', event_id: 'fc_r' + Date.now(), item: { type: 'function_call_output', call_id: id, output: JSON.stringify({ city: '杭州', weather: '多云 3 度' }) } }); }, delay + extra);
    setTimeout(() => { console.log(ts(), 'send output', variant); send({ type: 'session.item.create', event_id: 'fc_' + Date.now(), item: { type: 'function_call_output', call_id: id, output: JSON.stringify(out) } }); }, delay);
  }
  if (m.type === 'session.output_transcript.delta') { text += m.delta; if (process.env.VERBOSE) console.log(ts(), 'say', JSON.stringify(m.delta), m.start_ms, m.end_ms); }
  if (m.type === 'error') console.log(ts(), 'ERROR', JSON.stringify(m));
  else if (process.env.VERBOSE && !/audio.delta|transcript.delta|usage/.test(m.type)) console.log(ts(), m.type, JSON.stringify(m).slice(0, 300));
};
setTimeout(() => { console.log(ts(), 'AI said:', text); send({ type: 'session.close', event_id: 'c' }); setTimeout(() => process.exit(0), 300); }, delay + 9000);
