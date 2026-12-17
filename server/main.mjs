// audiodive server: serves the browser-OS page, relays voice between the page
// and Qwen-Audio-Live, and runs the model's browser actions through the ego bridge.
//   node server/main.mjs [--open]
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { acceptUpgrade } from './ws.mjs';
import { TOOLS, TOOL_LABELS, LIVE_INSTRUCTIONS, AGENT_PROMPT } from './prompt.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 47800;
const BRIDGE = 'http://127.0.0.1:47811';

// ---------- config ----------
const envFile = join(ROOT, '.env.local');
if (!existsSync(envFile)) { console.error('缺少 .env.local（DASHSCOPE_API_KEY / WORKSPACE_ID / REGION）'); process.exit(1); }
const env = Object.fromEntries(readFileSync(envFile, 'utf8').split('\n').map(l => l.trim())
  .filter(l => l && !l.startsWith('#') && l.includes('=')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const KEY = env.DASHSCOPE_API_KEY;
const REGION = env.REGION || 'cn-beijing';
const HOST = `${env.WORKSPACE_ID}.${REGION}.maas.aliyuncs.com`;
const LIVE_ENTRY = env.LIVE_ENTRY_MODEL || 'qwen-audio-3.1-live';
const SESSION_MODEL = env.LIVE_MODEL || 'qwen-audio-4.0-realtime-preview';
const DEFAULT_VOICE = env.VOICE || 'zhixia';
const AGENT_MODEL = env.AGENT_MODEL || 'qwen3.8-flash';

const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);

// ---------- ego bridge (runs inside ego lite) ----------
// The bridge lives inside ego's own Node helper and outlives this process, so a
// restarted server may find an older bridge still listening: compare versions.
let bridgeChild = null;
const bridgeSource = () => readFileSync(join(ROOT, 'bridge/ego-bridge.mjs'), 'utf8');
const BRIDGE_VERSION = createHash('sha1').update(bridgeSource()).digest('hex').slice(0, 12);
async function bridgeHealth() {
  try { const r = await fetch(BRIDGE + '/health', { signal: AbortSignal.timeout(1500) }); return r.ok ? await r.json() : null; } catch { return null; }
}
async function bridgeHealthy() { const h = await bridgeHealth(); return !!h && h.version === BRIDGE_VERSION; }
function startBridge() {
  const src = `const BRIDGE_VERSION = ${JSON.stringify(BRIDGE_VERSION)};\n` + bridgeSource();
  const childEnv = { ...process.env, PATH: `${homedir()}/.local/bin:${process.env.PATH}` };
  const child = spawn('ego-browser', ['nodejs'], { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
  bridgeChild = child;
  child.stdin.end(src);
  child.stdout.on('data', d => process.stdout.write(d));
  child.stderr.on('data', d => process.stderr.write(d));
  child.on('error', e => log('[server] 无法启动 ego-browser：', e.message));
  child.on('exit', code => { log('[server] ego 桥接退出', code); if (bridgeChild === child) bridgeChild = null; });
}
let supervising = false;
async function superviseBridge() {
  if (supervising) return;
  supervising = true;
  try {
    const h = await bridgeHealth();
    if (h && h.version !== BRIDGE_VERSION) {
      log('[server] 发现旧版 ego 桥接，先让它退出');
      try { await fetch(BRIDGE + '/shutdown', { method: 'POST', signal: AbortSignal.timeout(2000) }); } catch {}
      await new Promise(r => setTimeout(r, 1200));
      try { bridgeChild?.kill(); } catch {}
      bridgeChild = null;
    }
    if (!h || h.version !== BRIDGE_VERSION) {
      if (!bridgeChild && !(await bridgeHealth())) { log('[server] 启动 ego 桥接', BRIDGE_VERSION); startBridge(); }
    }
  } finally { supervising = false; }
}
setInterval(superviseBridge, 3000);
superviseBridge();

async function callBridge(name, args) {
  try {
    const r = await fetch(BRIDGE + '/tool', {
      method: 'POST', body: JSON.stringify({ name, args }), signal: AbortSignal.timeout(30000),
    });
    return await r.json();
  } catch (e) {
    return { ok: false, error: 'ego 浏览器桥接不可用：' + e.message };
  }
}

// ---------- backend agent for delegated (multi-step) tasks ----------
const OAI_TOOLS = TOOLS.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
async function runAgent(goal, context, onProgress, onTool) {
  const messages = [
    { role: 'system', content: AGENT_PROMPT },
    { role: 'user', content: `任务：${goal}\n\n最近的对话：\n${context || '（无）'}` },
  ];
  for (let step = 0; step < 16; step++) {
    const r = await fetch(`https://${HOST}/compatible-mode/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: AGENT_MODEL, messages, tools: OAI_TOOLS, enable_thinking: false }),
      signal: AbortSignal.timeout(60000),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
    const msg = j.choices[0].message;
    messages.push({ role: 'assistant', content: msg.content || '', ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}) });
    if (!msg.tool_calls || !msg.tool_calls.length) return msg.content || '做完了。';
    for (const tc of msg.tool_calls) {
      let args = {};
      try { args = JSON.parse(tc.function.arguments || '{}'); } catch {}
      const id = 'agent_' + tc.id;
      onTool({ type: 'tool', id, phase: 'start', name: tc.function.name, label: TOOL_LABELS[tc.function.name], args, by: 'agent' });
      onProgress(`${TOOL_LABELS[tc.function.name] || tc.function.name}中`);
      const res = await callBridge(tc.function.name, args);
      onTool({ type: 'tool', id, phase: 'end', name: tc.function.name, ok: res.ok, ms: res.ms, title: res.result?.title, url: res.result?.url, error: res.error, by: 'agent' });
      messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(res.ok ? res.result : { error: res.error, page_now: res.page_now?.page }) });
    }
  }
  return '步骤有点多，我先停在这里，你看看要不要继续。';
}

function friendlyError(e) {
  const s = String(e || '');
  if (/ERR_(CONNECTION|NAME_NOT_RESOLVED|TIMED_OUT|INTERNET|NETWORK|PROXY|SSL|CERT)/.test(s)) return '网站打不开（网络或代理连接失败），可以稍后再试或换个网站';
  if (/intercepts pointer/.test(s)) return '要点的东西被弹窗挡住了，可以先 close_popup';
  if (/goto.*timed out|navigation.*not committed/i.test(s)) return '网页加载超时，网站可能打不开或网络很慢';
  if (/matched 0|No element|not found|resolve/i.test(s)) return '页面上找不到这个元素，编号可能已经失效，先 read_page 看看';
  if (/zero-sized|not visible|cannot receive input|outside/i.test(s)) return '这个元素现在看不见或不能操作，换一个元素或先滚动';
  if (/timed out|timeout|超时/i.test(s)) return '操作超时了';
  if (/USER_CONTROL|接管/.test(s)) return '用户正在自己操作浏览器，等用户交还控制';
  if (/[一-龥]/.test(s) && !/[a-z]{4,}\s+[a-z]{4,}/i.test(s)) return s.slice(0, 160);
  return '操作没有成功';
}

// ---------- one voice session per connected page ----------
let seq = 0;
const eid = p => `${p}_${Date.now().toString(36)}_${(seq++).toString(36)}`;

class Session {
  constructor(ui) {
    this.ui = ui;
    this.live = null;
    this.ready = false;
    this.seen = new Set();
    this.outputs = new Map(); // event_id -> function result waiting to be accepted
  }
  sendLive(o) { if (this.live && this.live.readyState === 1) this.live.send(JSON.stringify(o)); }
  start({ voice } = {}) {
    if (this.live) return;
    this.ui.json({ type: 'state', state: 'connecting' });
    const ws = new WebSocket(`wss://${HOST}/api-ws/v1/live?model=${LIVE_ENTRY}`, { headers: { Authorization: `Bearer ${KEY}` } });
    this.live = ws;
    ws.onopen = () => {
      this.sendLive({
        type: 'session.update', event_id: eid('update'),
        session: {
          model: SESSION_MODEL,
          modalities: ['text', 'audio'],
          turn_detection: { type: 'duplex' },
          delegation: { type: 'client' },
          voice: voice || DEFAULT_VOICE,
          instructions: LIVE_INSTRUCTIONS,
          tools: TOOLS,
        },
      });
    };
    ws.onmessage = ev => { try { this.onLive(JSON.parse(ev.data)); } catch (e) { log('[live] bad message', e.message); } };
    ws.onerror = () => this.ui.json({ type: 'error', message: '连接千问 Live 失败，检查网络和 .env.local' });
    ws.onclose = ev => {
      if (this.live === ws) { this.live = null; this.ready = false; }
      this.ui.json({ type: 'state', state: 'closed', code: ev.code });
    };
  }
  stop() {
    if (!this.live) return;
    this.sendLive({ type: 'session.close', event_id: eid('close') });
    const ws = this.live;
    setTimeout(() => { try { ws.close(); } catch {} }, 800);
    this.ready = false;
  }
  audio(buf) { if (this.ready) this.sendLive({ type: 'session.input_audio.append', audio: buf.toString('base64') }); }
  text(t) {
    this.sendLive({ type: 'session.item.create', event_id: eid('text'), item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: t }] } });
  }
  onLive(m) {
    switch (m.type) {
      case 'session.output_audio.delta':
        this.ui.send(Buffer.from(m.delta, 'base64'));
        return;
      case 'session.output_transcript.delta':
        this.ui.json({ type: 'transcript', role: 'assistant', delta: m.delta, start_ms: m.start_ms });
        return;
      case 'session.input_transcript.delta':
        this.ui.json({ type: 'transcript', role: 'user', delta: m.delta, start_ms: m.start_ms });
        return;
      case 'session.updated':
        if (!this.ready) { this.ready = true; this.ui.json({ type: 'state', state: 'ready', voice: m.session?.voice }); }
        return;
      case 'session.event': {
        const item = m.event?.item;
        if (item?.type === 'function_call' && item.call_id) this.onFunctionCall(item);
        return;
      }
      case 'session.delegation.created':
        this.onDelegation(m);
        return;
      case 'session.usage.updated':
        this.ui.json({ type: 'usage', seconds: m.usage?.seconds });
        return;
      case 'session.closed':
        this.ui.json({ type: 'state', state: 'closed', reason: m.reason });
        return;
      case 'error': {
        if (m.error?.details?.code === 'CALL_ENDED') return;
        // Live sometimes refuses a function result (invalid_value), and after that
        // the call accepts nothing. Tell the model the outcome as a notice instead.
        const pend = this.outputs.get(m.error?.event_id);
        if (pend) {
          this.outputs.delete(m.error.event_id);
          log('[live] 函数结果被拒收，改用文字通知', pend.callId);
          if (pend.notice) this.text(pend.notice);
          return;
        }
      }
        log('[live] error', JSON.stringify(m.error));
        if (this.ready || !this.live) this.ui.json({ type: 'error', message: m.error?.message || '千问 Live 报错' });
        else this.ui.json({ type: 'error', message: '会话配置失败：' + (m.error?.message || '') });
        return;
    }
  }
  submitOutput(pend) {
    const id = eid('fc');
    this.outputs.set(id, pend);
    setTimeout(() => this.outputs.delete(id), 4000);
    this.sendLive({ type: 'session.item.create', event_id: id, item: { type: 'function_call_output', call_id: pend.callId, output: pend.output } });
  }
  async onFunctionCall(item) {
    if (this.seen.has(item.call_id)) return; // the call arrives as both .added and .done
    this.seen.add(item.call_id);
    const calledAt = Date.now();
    let args = {};
    try { args = JSON.parse(item.arguments || '{}'); } catch {}
    const id = item.call_id;
    const label = TOOL_LABELS[item.name] || item.name;
    this.ui.json({ type: 'tool', id, phase: 'start', name: item.name, label, args });
    // Live only accepts a result within ~10 s of the call. If the browser is
    // slower, answer "still loading" now and report the outcome when it lands.
    let late = false;
    const lateTimer = setTimeout(() => {
      late = true;
      this.submitOutput({ callId: id, calledAt, output: JSON.stringify({ status: 'still_working', note: `${label}还在进行（网页加载慢），完成后会告诉你；可以先跟用户说一声稍等` }) });
    }, 7500);
    const res = await callBridge(item.name, args);
    clearTimeout(lateTimer);
    log(`[tool] ${item.name} ${JSON.stringify(args).slice(0, 120)} -> ${res.ok ? 'ok' : res.error} ${res.ms ?? ''}ms${late ? ' (late)' : ''}`);
    this.ui.json({ type: 'tool', id, phase: 'end', name: item.name, ok: res.ok, ms: res.ms, title: res.result?.title, url: res.result?.url, error: res.error });
    const result = res.ok ? res.result : { error: friendlyError(res.error), page_now: res.page_now?.page };
    const brief = res.ok ? `已完成，当前页面《${res.result?.title || ''}》` : `没有成功：${friendlyError(res.error)}`;
    const page = (res.ok ? res.result?.page : res.page_now?.page) || '';
    const notice = `（系统通知，不是用户说的话）刚才的「${label}」${brief}。${page ? '页面内容：\n' + page.slice(0, 1500) : ''}`;
    if (!late) { this.submitOutput({ callId: id, calledAt, output: JSON.stringify(result), notice }); return; }
    this.text(notice);
  }
  async onDelegation(m) {
    const key = m.event_id || m.delegation_id;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const did = m.delegation_id;
    const goal = m.summary || m.context?.summary || '';
    const context = (m.context?.messages || []).slice(-12)
      .map(x => `${x.role}: ${typeof x.content === 'string' ? x.content : JSON.stringify(x.content)}`).join('\n');
    log('[delegation]', goal);
    this.ui.json({ type: 'delegation', phase: 'start', summary: goal });
    let answer;
    try {
      answer = await runAgent(goal, context,
        p => this.sendLive({ type: 'session.thinking.append', event_id: eid('think'), delegation_id: did, content: p }),
        ev => this.ui.json(ev));
    } catch (e) {
      answer = '这个任务没做成：' + e.message;
    }
    this.ui.json({ type: 'delegation', phase: 'end', summary: goal, answer });
    this.sendLive({ type: 'session.commentary.append', event_id: eid('done'), delegation_id: did, content: answer });
  }
}

// ---------- HTTP: page + small API ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };
const WEB = join(ROOT, 'web');
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/tool' && req.method === 'POST') {
    let body = '';
    for await (const c of req) body += c;
    let msg = {};
    try { msg = JSON.parse(body); } catch {}
    const r = await callBridge(msg.name, msg.args);
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(r));
    return;
  }
  if (url.pathname === '/api/status') {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ bridge: await bridgeHealthy(), model: SESSION_MODEL, voice: DEFAULT_VOICE, agent: AGENT_MODEL }));
    return;
  }
  let p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  if (p === '/' || p === '') p = '/index.html';
  const file = join(WEB, p);
  if (!file.startsWith(WEB) || !existsSync(file) || statSync(file).isDirectory()) { res.statusCode = 404; res.end('not found'); return; }
  res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream');
  res.setHeader('cache-control', 'no-store');
  res.end(await readFile(file));
});

server.on('upgrade', (req, socket, head) => {
  if (!req.url.startsWith('/ws')) { socket.destroy(); return; }
  const ui = acceptUpgrade(req, socket, head);
  if (!ui) return;
  const s = new Session(ui);
  log('[server] 页面已连接');
  ui.on('binary', b => s.audio(b));
  ui.on('text', t => {
    let m; try { m = JSON.parse(t); } catch { return; }
    if (m.type === 'start') s.start(m);
    else if (m.type === 'stop') s.stop();
    else if (m.type === 'text' && m.text) s.text(String(m.text));
    else if (m.type === 'mute') s.sendLive({ type: 'session.input_audio.mute', event_id: eid('mute') });
    else if (m.type === 'unmute') s.sendLive({ type: 'session.input_audio.unmute', event_id: eid('unmute') });
  });
  ui.on('close', () => { log('[server] 页面已断开'); s.stop(); });
});

server.listen(PORT, '127.0.0.1', () => {
  log(`[server] audiodive 已启动：http://127.0.0.1:${PORT}`);
  if (process.argv.includes('--open')) spawn('open', ['-a', 'ego lite', `http://127.0.0.1:${PORT}`], { stdio: 'ignore' });
});

const shutdown = () => { try { bridgeChild?.kill(); } catch {} process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
