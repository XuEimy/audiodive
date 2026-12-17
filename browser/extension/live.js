// One conversation with Qwen-Audio-Live: microphone in, speech out, and the
// model's browser actions run through tools.js.
import { settings, isConfigured, liveURL, installAuth, LIVE_SESSION_MODEL } from './settings.js';
import { TOOLS, LABELS, LIVE_PROMPT } from './prompts.js';
import { tools, friendly } from './tools.js';
import { runAgent } from './backend-agent.js';
import { AudioIO, toBase64, fromBase64 } from './audio.js';

export const MIC_DENIED = 'MIC_DENIED';

export class Session {
  constructor() {
    this.phase = 'off';          // off | connecting | live | error
    this.error = '';
    this.muted = false;
    this.lines = [];             // {role: user|assistant|notice, text, at}
    this.actions = [];           // {id, name, label, detail, state: running|ok|failed, ms, note, byAgent}
    this.caption = '';
    this.delegating = null;
    this.usageSeconds = 0;
    this.eventCounts = {};
    this.framesSent = 0;

    this.audio = new AudioIO();
    this.ws = null;
    this.open = false;           // session configured: stream the microphone
    this.seen = new Set();
    this.pendingOutputs = new Map();   // event_id -> notice to send if Live rejects the result
    this.queuedTexts = [];
    this.lastRole = null;
    this.lastDelta = 0;
    this.seq = 0;
    this.listeners = new Set();

    this.audio.onFrame = buf => {
      if (!this.open || this.ws?.readyState !== 1) return;
      this.ws.send(`{"type":"session.input_audio.append","audio":"${toBase64(buf)}"}`);
      this.framesSent++;
    };
  }

  get active() { return this.phase === 'connecting' || this.phase === 'live'; }
  onChange(f) { this.listeners.add(f); return () => this.listeners.delete(f); }
  changed() { for (const f of this.listeners) f(this); }

  toggle() { this.active ? this.stop() : this.start(); }

  setMuted(m) { this.muted = m; this.audio.muted = m; this.changed(); }

  async start() {
    if (this.active) return;
    if (!isConfigured()) return this.fail('还没有设置 API Key 和 WorkspaceId（点右上角齿轮）');
    this.phase = 'connecting';
    this.error = '';
    this.changed();
    try {
      await this.audio.start();
    } catch (e) {
      return this.fail(e?.name === 'NotAllowedError' ? MIC_DENIED : '麦克风启动失败：' + (e?.message || e));
    }
    if (this.phase !== 'connecting') { this.audio.stop(); return; }
    this.audio.muted = this.muted;
    await installAuth();
    const ws = new WebSocket(liveURL());
    this.ws = ws;
    // Ignore a stopped session's late replies (its "session.closed" would
    // otherwise read as a failure, or end a session started right after).
    ws.onopen = () => { if (this.ws === ws) this.configure(); };
    ws.onmessage = e => {
      if (this.ws !== ws) return;
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      this.onLive(m);
    };
    ws.onclose = e => { if (this.ws === ws) this.closed(e.code, e.reason); };
  }

  stop() {
    this.open = false;
    const ws = this.ws;
    if (ws) {
      try { ws.send(JSON.stringify({ type: 'session.close', event_id: this.eid('close') })); } catch {}
      setTimeout(() => { try { ws.close(); } catch {} }, 600);
    }
    this.ws = null;
    this.audio.stop();
    if (this.phase !== 'error') this.phase = 'off';
    this.delegating = null;
    this.changed();
  }

  fail(message) {
    this.phase = 'error';
    this.error = message;
    this.stop();
  }

  /** Typed input goes into the same conversation. */
  sendText(text) {
    const t = String(text || '').trim();
    if (!t) return;
    this.append('user', t, true);
    if (this.phase === 'live') this.sendUserText(t);
    else { this.queuedTexts.push(t); this.start(); }
  }

  inject(buf) { this.audio.inject(buf); }

  clearHistory() {
    this.lines = [];
    this.actions = [];
    this.caption = '';
    this.changed();
  }

  // ---------- Live protocol ----------

  eid(p) { return `${p}_${Date.now()}_${++this.seq}`; }
  send(o) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(o)); }

  configure() {
    this.send({
      type: 'session.update', event_id: this.eid('update'),
      session: {
        model: LIVE_SESSION_MODEL,
        modalities: ['text', 'audio'],
        turn_detection: { type: 'duplex' },
        delegation: { type: 'client' },
        voice: settings.voice,
        instructions: LIVE_PROMPT,
        tools: TOOLS,
      },
    });
  }

  sendUserText(t) {
    this.send({ type: 'session.item.create', event_id: this.eid('text'),
      item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: t }] } });
  }

  onLive(m) {
    const type = m.type || '?';
    this.eventCounts[type] = (this.eventCounts[type] || 0) + 1;
    switch (type) {
      case 'session.output_audio.delta':
        if (m.delta) this.audio.play(fromBase64(m.delta));
        break;
      case 'session.output_transcript.delta':
        if (m.delta) this.append('assistant', m.delta);
        break;
      case 'session.input_transcript.delta':
        if (m.delta) this.append('user', m.delta);
        break;
      case 'session.updated':
        if (this.phase !== 'live') {
          this.phase = 'live';
          this.open = true;
          this.changed();
          const q = this.queuedTexts.splice(0);
          // Text is only taken while audio flows: give it a moment.
          if (q.length) setTimeout(() => q.forEach(t => this.sendUserText(t)), 400);
        }
        break;
      case 'session.event': {
        const item = m.event?.item;
        if (item?.type === 'function_call' && item.call_id) this.onFunctionCall(item);
        break;
      }
      case 'session.delegation.created':
        this.onDelegation(m);
        break;
      case 'session.usage.updated':
        if (typeof m.usage?.seconds === 'number') this.usageSeconds = m.usage.seconds;
        break;
      case 'session.closed':
        this.closed(1000, m.reason || '');
        break;
      case 'error': {
        const err = m.error || {};
        if (err.details?.code === 'CALL_ENDED') return;
        // Live sometimes refuses a function result; tell the model the outcome as a notice instead.
        if (err.event_id && this.pendingOutputs.has(err.event_id)) {
          const notice = this.pendingOutputs.get(err.event_id);
          this.pendingOutputs.delete(err.event_id);
          this.sendUserText(notice);
          return;
        }
        console.warn('audiodive live error', err);
        const msg = err.message || '千问 Live 报错';
        if (this.phase === 'connecting') this.fail('会话配置失败：' + msg);
        else this.append('notice', 'Live：' + msg, true);
        break;
      }
    }
  }

  closed(code, reason) {
    const wasLive = this.phase === 'live';
    this.ws = null;
    this.open = false;
    if (!wasLive) {
      // The browser hides the HTTP status of a refused handshake (it reports 1006).
      if (code === 1006) this.fail('连不上千问 Live：多半是 API Key 或 WorkspaceId 不对（WorkspaceId 以小写 llm- 开头），也可能是网络问题');
      else this.fail(`连不上千问 Live（${reason || '错误 ' + code}）`);
      return;
    }
    this.phase = 'off';
    this.append('notice', '语音会话已结束', true);
    this.stop();
  }

  append(role, delta, fresh = false) {
    const now = Date.now();
    const last = this.lines[this.lines.length - 1];
    if (!fresh && last && last.role === role && this.lastRole === role && now - this.lastDelta < 3000) {
      last.text += delta;
    } else {
      this.lines.push({ role, text: delta, at: now });
      if (this.lines.length > 200) this.lines.splice(0, this.lines.length - 200);
    }
    this.lastRole = role;
    this.lastDelta = now;
    if (role === 'assistant') this.caption = this.lines[this.lines.length - 1].text;
    if (role === 'user') this.caption = '';
    this.changed();
  }

  // ---------- tools ----------

  detail(name, a = {}) {
    const s = a.query ?? a.url ?? a.label ?? a.text ?? a.target ?? a.key ?? a.direction ?? a.action ?? '';
    return name === 'site_search' && a.site ? `${a.site}：${s}` : String(s);
  }

  submitOutput(callId, output, notice) {
    const id = this.eid('fc');
    if (notice) {
      this.pendingOutputs.set(id, notice);
      setTimeout(() => this.pendingOutputs.delete(id), 4000);
    }
    this.send({ type: 'session.item.create', event_id: id, item: { type: 'function_call_output', call_id: callId, output } });
  }

  async onFunctionCall(item) {
    const callId = item.call_id;
    if (this.seen.has(callId)) return;   // arrives as .added and .done
    this.seen.add(callId);
    const name = item.name || '';
    let args = {};
    try { args = JSON.parse(item.arguments || '{}'); } catch {}
    const label = LABELS[name] || name;
    const action = { id: callId, name, label, detail: this.detail(name, args), state: 'running' };
    this.actions.push(action);
    this.lastRole = null;
    this.changed();

    // Live only takes a result within ~10 s of the call: if the page is slow,
    // say "still working" now and report the outcome when it lands.
    let late = false;
    const lateTimer = setTimeout(() => {
      late = true;
      this.submitOutput(callId, JSON.stringify({ status: 'still_working', note: `${label}还在进行（网页加载慢），完成后会告诉你；可以先跟用户说一声稍等` }));
    }, 7500);
    const r = await tools.run(name, args);
    clearTimeout(lateTimer);
    console.debug('audiodive tool', name, args, r.ok ? 'ok' : r.error, r.ms + 'ms', late ? '(late)' : '');
    this.finishAction(callId, r);
    const brief = r.ok ? `已完成，当前页面《${r.result.title || ''}》` : `没有成功：${r.error || ''}`;
    const page = (r.ok ? r.result.page : r.pageNow) || '';
    const notice = `（系统通知，不是用户说的话）刚才的「${label}」${brief}。` + (page ? '页面内容：\n' + page.slice(0, 1500) : '');
    if (late) this.sendUserText(notice);
    else this.submitOutput(callId, r.json, notice);
  }

  finishAction(id, r) {
    const a = this.actions.find(x => x.id === id);
    if (!a) return;
    a.state = r.ok ? 'ok' : 'failed';
    a.ms = r.ms;
    a.note = r.ok ? r.result.title : r.error;
    this.changed();
  }

  async onDelegation(m) {
    const key = m.event_id || m.delegation_id || String(Math.random());
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const did = m.delegation_id || '';
    const ctx = m.context || {};
    const goal = m.summary || ctx.summary || '';
    const context = (ctx.messages || []).slice(-12)
      .map(x => `${x.role || ''}: ${typeof x.content === 'string' ? x.content : JSON.stringify(x.content ?? '')}`).join('\n');
    this.delegating = goal;
    this.changed();
    let answer;
    try {
      answer = await runAgent(goal, context, {
        onProgress: p => this.send({ type: 'session.thinking.append', event_id: this.eid('think'), delegation_id: did, content: p }),
        onTool: (id, name, args, out) => {
          if (out) this.finishAction(id, out);
          else {
            this.actions.push({ id, name, label: LABELS[name] || name, detail: this.detail(name, args), state: 'running', byAgent: true });
            this.changed();
          }
        },
      });
    } catch (e) {
      answer = '这个任务没做成：' + friendly(e);
    }
    this.delegating = null;
    this.changed();
    this.send({ type: 'session.commentary.append', event_id: this.eid('done'), delegation_id: did, content: answer });
  }
}
