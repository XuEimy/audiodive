// audiodive browser-OS page: mic → server → Qwen Live, model audio → speakers,
// and a live view of what the model is doing in the browser.
const $ = id => document.getElementById(id);
const mini = new URLSearchParams(location.search).has('mini');
if (mini) document.body.classList.add('mini');

const SITES = [
  ['B站', 'bilibili.com', '#fb7299'], ['知乎', 'zhihu.com', '#1772f6'], ['小红书', 'xiaohongshu.com', '#ff2442'],
  ['微博', 'weibo.com', '#e6162d'], ['淘宝', 'taobao.com', '#ff5000'], ['京东', 'jd.com', '#e1251b'],
  ['抖音', 'douyin.com', '#161823'], ['网易云', 'music.163.com', '#c20c0c'], ['高德', 'amap.com', '#2f7bff'],
  ['豆瓣', 'douban.com', '#2e963d'], ['GitHub', 'github.com', '#24292f'], ['必应', 'cn.bing.com', '#008373'],
];

const S = {
  ws: null, ctx: null, mic: null, player: null, stream: null,
  running: false, muted: false, ready: false,
  micLevel: 0, outLevel: 0, pending: new Map(), lastRole: null, lastBubble: null,
  lastEsc: 0,
};

// ---------- server connection ----------
function connect() {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  ws.onmessage = e => {
    if (typeof e.data !== 'string') { if (S.player) S.player.port.postMessage(e.data, [e.data]); return; }
    onEvent(JSON.parse(e.data));
  };
  ws.onclose = () => {
    S.ws = null;
    if (S.running) { stopAudio(); setRunning(false); sys('和本地服务的连接断了，正在重连…'); }
    setTimeout(connect, 1500);
  };
  S.ws = ws;
}
const send = o => S.ws && S.ws.readyState === 1 && S.ws.send(JSON.stringify(o));

// ---------- audio ----------
async function startAudio() {
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  await ctx.audioWorklet.addModule('mic-worklet.js');
  await ctx.audioWorklet.addModule('player-worklet.js');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const src = ctx.createMediaStreamSource(stream);
  const mic = new AudioWorkletNode(ctx, 'mic');
  mic.port.onmessage = e => {
    S.micLevel = S.muted ? 0 : e.data.level;
    if (S.ready && !S.muted && S.ws && S.ws.readyState === 1) S.ws.send(e.data.pcm);
  };
  src.connect(mic);
  // keep the mic node pulled without sending it to the speakers
  const sink = ctx.createGain(); sink.gain.value = 0; mic.connect(sink).connect(ctx.destination);
  const player = new AudioWorkletNode(ctx, 'player', { outputChannelCount: [2] });
  player.port.onmessage = e => { S.outLevel = e.data.level; };
  player.connect(ctx.destination);
  Object.assign(S, { ctx, mic, player, stream });
}
function stopAudio() {
  try { S.stream?.getTracks().forEach(t => t.stop()); } catch {}
  try { S.ctx?.close(); } catch {}
  Object.assign(S, { ctx: null, mic: null, player: null, stream: null, micLevel: 0, outLevel: 0 });
}

async function start() {
  if (S.running) return;
  if (!S.ws || S.ws.readyState !== 1) { sys('本地服务还没连上，稍等一下再试'); return; }
  setRunning(true);
  setStatus('连接中…');
  try { await startAudio(); }
  catch (e) { setRunning(false); setStatus('未开始'); sys('拿不到麦克风：' + e.message + '。请在地址栏左侧允许麦克风。'); return; }
  send({ type: 'start', voice: $('voiceSel').value });
}
function stop() {
  if (!S.running) return;
  send({ type: 'stop' });
  stopAudio();
  setRunning(false);
  setStatus('已结束');
  $('caption').textContent = '按空格键或点“开始”，再次对话';
}
function setRunning(on) {
  S.running = on; S.ready = false;
  const b = $('startBtn');
  b.textContent = on ? '结束' : '开始';
  b.classList.toggle('stop', on);
  $('muteBtn').disabled = !on;
  if (!on) { S.muted = false; $('muteBtn').classList.remove('on'); }
}
function toggleMute() {
  if (!S.running) return;
  S.muted = !S.muted;
  $('muteBtn').classList.toggle('on', S.muted);
  send({ type: S.muted ? 'mute' : 'unmute' });
}

// ---------- events from the server ----------
function onEvent(m) {
  switch (m.type) {
    case 'state':
      if (m.state === 'ready') { S.ready = true; setStatus('在听'); $('caption').textContent = '我在听，直接说吧'; }
      else if (m.state === 'closed' && S.running) { stopAudio(); setRunning(false); setStatus('已结束'); if (m.reason && m.reason !== 'close_requested') sys('会话结束：' + m.reason); }
      break;
    case 'transcript': addTranscript(m.role, m.delta); break;
    case 'tool': onTool(m); break;
    case 'delegation':
      if (m.phase === 'start') sys('交给后台执行：' + (m.summary || ''));
      break;
    case 'usage': $('meta').textContent = `本次 ${m.seconds}s · Esc 连按两下结束 · M 静音`; break;
    case 'error': sys('⚠ ' + m.message); break;
  }
}

function addTranscript(role, delta) {
  if (!delta) return;
  if (S.lastRole !== role || !S.lastBubble) {
    const d = document.createElement('div');
    d.className = 'msg ' + role;
    $('convo').appendChild(d);
    S.lastBubble = d; S.lastRole = role;
  }
  S.lastBubble.textContent += delta;
  scrollEnd($('convo'));
  if (role === 'assistant') $('caption').textContent = S.lastBubble.textContent.slice(-60);
  else $('caption').textContent = '“' + S.lastBubble.textContent.slice(-50) + '”';
}
function sys(text) {
  const d = document.createElement('div');
  d.className = 'msg system'; d.textContent = text;
  $('convo').appendChild(d); scrollEnd($('convo'));
  S.lastRole = null; S.lastBubble = null;
}
const scrollEnd = el => { el.scrollTop = el.scrollHeight; };

function describeArgs(name, a = {}) {
  if (name === 'open_url') return a.url;
  if (name === 'web_search') return a.query;
  if (name === 'site_search') return `${a.site}：${a.query}`;
  if (name === 'click') return a.label ? `${a.label}（${a.target}）` : a.target;
  if (name === 'type_text') return `“${a.text}”${a.submit ? ' ⏎' : ''}`;
  if (name === 'press_key') return a.key;
  if (name === 'scroll') return a.direction === 'up' ? '向上' : '向下';
  if (name === 'tabs') return [a.action, a.tab, a.url].filter(Boolean).join(' ');
  if (name === 'read_page') return a.full ? '整页' : '可见部分';
  return '';
}

function onTool(m) {
  if (m.phase === 'start') {
    const li = document.createElement('li');
    li.className = 'action' + (m.by === 'agent' ? ' agent' : '');
    li.innerHTML = '<span class="dot"></span><div class="what"><b></b><div class="sub"></div></div><span class="ms"></span>';
    li.querySelector('b').textContent = m.label || m.name;
    li.querySelector('.sub').textContent = describeArgs(m.name, m.args);
    $('actions').appendChild(li); scrollEnd($('actions'));
    S.pending.set(m.id, li);
    $('caption').textContent = `${m.label || m.name} ${describeArgs(m.name, m.args) || ''}`;
  } else {
    const li = S.pending.get(m.id);
    S.pending.delete(m.id);
    if (!li) return;
    li.classList.add(m.ok ? 'ok' : 'err');
    li.querySelector('.ms').textContent = m.ms != null ? `${m.ms}ms` : '';
    if (m.ok && m.title) li.querySelector('.sub').textContent = m.title;
    if (!m.ok) li.querySelector('.sub').textContent = m.error || '失败';
    refreshTabs();
  }
}

async function tool(name, args) {
  const r = await fetch('/api/tool', { method: 'POST', body: JSON.stringify({ name, args }) });
  return r.json();
}
let tabsTimer = null;
function refreshTabs() {
  clearTimeout(tabsTimer);
  tabsTimer = setTimeout(async () => {
    const r = await tool('tabs', { action: 'list' }).catch(() => null);
    const box = $('tabs');
    box.textContent = '';
    if (!r || !r.ok) return;
    const tabs = r.result.tabs.filter(t => t.tab !== '(用户)');
    $('tabsCount').textContent = tabs.length ? `· ${tabs.length} 个标签` : '';
    for (const t of tabs) {
      const b = document.createElement('button');
      b.className = 'tab' + (t.current ? ' current' : '');
      b.textContent = t.title || t.url;
      b.title = t.url;
      b.onclick = () => tool('tabs', { action: 'switch', tab: t.tab }).then(refreshTabs);
      box.appendChild(b);
    }
  }, 250);
}

// ---------- status + orb ----------
let baseStatus = '未开始';
function setStatus(s) { baseStatus = s; }
function liveStatus() {
  if (!S.running || !S.ready) return { text: baseStatus, color: S.running ? '#8d93a8' : '#5b6075' };
  if (S.muted) return { text: '已静音', color: '#ff6b7a' };
  if (S.pending.size) return { text: '在操作浏览器', color: '#ffb547' };
  if (S.outLevel > 0.02) return { text: '在说', color: '#b18cff' };
  return { text: '在听', color: '#6ea8ff' };
}
let smoothMic = 0, smoothOut = 0;
function drawOrb(canvas, t, st, small) {
  const g = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height, cx = w / 2, cy = h / 2;
  g.clearRect(0, 0, w, h);
  const energy = Math.min(1, smoothMic * 6 + smoothOut * 5);
  const base = w * (small ? 0.28 : 0.22);
  const r = base * (1 + energy * 0.45);
  const grad = g.createRadialGradient(cx, cy, r * 0.1, cx, cy, r * 1.9);
  grad.addColorStop(0, st.color + 'ee');
  grad.addColorStop(0.45, st.color + '55');
  grad.addColorStop(1, st.color + '00');
  g.fillStyle = grad;
  g.beginPath(); g.arc(cx, cy, r * 1.9, 0, Math.PI * 2); g.fill();
  g.beginPath();
  const n = 96;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    const wob = small ? 0 : Math.sin(a * 3 + t / 420) * 0.05 + Math.sin(a * 5 - t / 300) * 0.04 * (0.3 + energy * 2);
    const rr = r * (1 + wob);
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.closePath();
  g.fillStyle = st.color;
  g.globalAlpha = 0.9; g.fill(); g.globalAlpha = 1;
}
function frame(t) {
  smoothMic += (S.micLevel - smoothMic) * 0.3;
  smoothOut += (S.outLevel - smoothOut) * 0.3;
  const st = liveStatus();
  $('status').textContent = st.text;
  drawOrb($('orb'), t, st, false);
  drawOrb($('barOrb'), t, st, true);
  requestAnimationFrame(frame);
}

// ---------- clock, dock, input ----------
function tick() {
  const d = new Date();
  $('clock').textContent = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  $('date').textContent = d.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
}
for (const [name, url, color] of SITES) {
  const b = document.createElement('button');
  b.className = 'app';
  b.innerHTML = `<i style="background:${color}"></i><span></span>`;
  b.querySelector('i').textContent = name[0];
  b.querySelector('span').textContent = name;
  b.onclick = async () => {
    const id = 'dock_' + Date.now();
    onTool({ phase: 'start', id, name: 'open_url', label: '打开网页', args: { url } });
    const r = await tool('open_url', { url });
    onTool({ phase: 'end', id, name: 'open_url', ok: r.ok, ms: r.ms, title: r.result?.title, error: r.error });
  };
  $('dock').appendChild(b);
}

$('startBtn').onclick = () => (S.running ? stop() : start());
$('muteBtn').onclick = toggleMute;
$('textForm').onsubmit = e => {
  e.preventDefault();
  const t = $('textInput').value.trim();
  if (!t) return;
  if (!S.running || !S.ready) { sys('先点“开始”建立语音会话，打字的话也会走同一个会话'); return; }
  S.lastRole = null; addTranscript('user', t); S.lastRole = null;
  send({ type: 'text', text: t });
  $('textInput').value = '';
};
$('miniBtn').onclick = () => {
  if (S.running) stop();
  window.open('/?mini=1', 'audiodive-mini', `popup,width=400,height=620,left=${screen.availWidth - 420},top=40`);
};
document.addEventListener('keydown', e => {
  const typing = e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT';
  if (e.key === 'Escape') {
    const now = Date.now();
    if (now - S.lastEsc < 1000) { stop(); S.lastEsc = 0; } else S.lastEsc = now;
    return;
  }
  if (typing) return;
  if (e.code === 'Space' && !S.running) { e.preventDefault(); start(); }
  else if (e.key === 'm' || e.key === 'M') toggleMute();
});

fetch('/api/status').then(r => r.json()).then(s => {
  if (!s.bridge) sys('ego 浏览器桥接还没就绪，浏览器操作暂时不可用（服务会自动重试）');
}).catch(() => {});

tick(); setInterval(tick, 10000);
connect();
refreshTabs();
requestAnimationFrame(frame);
