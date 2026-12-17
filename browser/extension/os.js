// AudioDive OS: the desktop, dock, windows and the voice assistant.
import { settings, loadSettings, saveSettings, VOICES } from './settings.js';
import { Session, MIC_DENIED } from './live.js';
import { tools, timing } from './tools.js';
import * as wm from './wm.js';
import { fromBase64 } from './audio.js';

const $ = id => document.getElementById(id);

const APPS = [
  ['B站', 'https://www.bilibili.com', '#fb7299'], ['抖音', 'https://www.douyin.com', '#161823'],
  ['小红书', 'https://www.xiaohongshu.com', '#ff2442'], ['知乎', 'https://www.zhihu.com', '#1772f6'],
  ['微博', 'https://weibo.com', '#e6162d'], ['淘宝', 'https://www.taobao.com', '#ff5000'],
  ['京东', 'https://www.jd.com', '#e1251b'], ['网易云', 'https://music.163.com', '#c20c0c'],
  ['高德', 'https://www.amap.com', '#2f7bff'], ['豆瓣', 'https://www.douban.com', '#2e963d'],
  ['GitHub', 'https://github.com', '#24292f'], ['必应', 'https://www.bing.com', '#008373'],
];
const SUGGESTIONS = ['在 B 站搜一下猫咪视频', '打开知乎热榜', '去京东看看机械键盘', '今天北京天气怎么样', '帮我在小红书找咖啡店推荐'];

const params = new URLSearchParams(location.search);
if (params.has('grant')) grantMicrophone();
else if (!params.has('idle')) main();   // ?idle: an empty extension page (development)

// The permission prompt needs a visible page: a small window asks once.
async function grantMicrophone() {
  document.body.className = 'grant';
  document.body.innerHTML = '<div><h2>允许 AudioDive 使用麦克风</h2><p id="msg">在弹出的提示里点“允许”。</p></div>';
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach(t => t.stop());
    $('msg').textContent = '好了，可以说话了。';
    chrome.runtime.sendMessage({ type: 'mic-granted' }).catch(() => {});
    setTimeout(() => window.close(), 1000);
  } catch (e) {
    $('msg').textContent = '没有拿到麦克风权限：' + e.message;
  }
}

async function main() {
  await loadSettings();
  await wm.init($('workspace'));
  const session = new Session();
  let view = 'chat';
  let dirty = true;
  session.onChange(() => { dirty = true; });
  wm.onChange(() => { dirty = true; });

  // ---------- dock ----------
  for (const [name, url, color] of APPS) {
    const b = document.createElement('button');
    b.className = 'app';
    b.style.background = `linear-gradient(160deg, ${color}, ${color}cc)`;
    b.dataset.host = wm.hostOf(url);
    b.innerHTML = '<span class="glyph"></span><span class="tip"></span>';
    b.querySelector('.glyph').textContent = name[0];
    b.querySelector('.tip').textContent = name;
    b.onclick = () => {
      const open = wm.list().find(w => wm.hostOf(w.url).endsWith(b.dataset.host));
      if (open) wm.focus(open);
      else wm.create(url);
    };
    $('apps').appendChild(b);
  }
  const blank = document.createElement('button');
  blank.className = 'app';
  blank.style.background = 'linear-gradient(160deg, #5b6178, #3d4258)';
  blank.innerHTML = '<span class="glyph">＋</span><span class="tip">新窗口</span>';
  blank.onclick = async () => {
    const w = await wm.create('');
    w.el.querySelector('.addr input').focus();
  };
  $('apps').appendChild(blank);

  for (const s of SUGGESTIONS) {
    const b = document.createElement('button');
    b.textContent = s;
    b.onclick = () => session.sendText(s);
    $('suggestions').appendChild(b);
  }

  // ---------- rendering ----------
  function liveStatus() {
    if (session.phase === 'off') return ['未开始', '#5b6075'];
    if (session.phase === 'connecting') return ['连接中…', '#8d93a8'];
    if (session.phase === 'error') return ['出错了', '#ff6b7a'];
    if (session.muted) return ['已静音', '#ff6b7a'];
    if (session.delegating || session.actions.some(a => a.state === 'running')) return ['在操作', '#ffb547'];
    if (session.audio.outputLevel > 0.02) return ['在说', '#b18cff'];
    return ['在听', '#6ea8ff'];
  }

  function renderRunning() {
    const box = $('running');
    const wins = wm.list();
    const act = wm.active();
    const keep = new Set();
    for (const w of wins) {
      keep.add(String(w.id));
      let b = box.querySelector(`[data-id="${w.id}"]`);
      if (!b) {
        b = document.createElement('button');
        b.className = 'app win';
        b.dataset.id = w.id;
        b.innerHTML = '<img alt=""><span class="tip"></span>';
        b.onclick = () => (wm.active() === w && !w.minimized ? wm.minimize(w) : wm.focus(w));
        box.appendChild(b);
      }
      const src = wm.isBlank(w) ? 'icons/32.png' : chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(w.url)}&size=64`);
      const img = b.querySelector('img');
      if (img.dataset.src !== src) { img.dataset.src = src; img.src = src; }
      b.querySelector('.tip').textContent = `${w.label} · ${wm.titleOf(w)}`;
      b.classList.toggle('open', w === act);
      b.classList.toggle('min', w.minimized);
    }
    for (const b of [...box.children]) if (!keep.has(b.dataset.id)) b.remove();
    for (const a of $('apps').children) {
      a.classList.toggle('open', !!a.dataset.host && wins.some(w => wm.hostOf(w.url).endsWith(a.dataset.host)));
    }
    $('home').classList.toggle('hidden', wins.some(w => !w.minimized));
    $('activeTitle').textContent = act ? wm.titleOf(act) : '';
  }

  function render() {
    dirty = false;
    const on = session.active;
    $('startBtn').textContent = on ? '结束' : '开始';
    $('startBtn').classList.toggle('stop', on);
    $('muteBtn').disabled = !on;
    $('muteBtn').classList.toggle('on', session.muted);
    $('muteBtn').textContent = session.muted ? '已静音' : '静音';

    if (session.phase === 'error' && session.error === MIC_DENIED) {
      showBanner('AudioDive 还没有麦克风权限。', '去允许', () =>
        chrome.windows.create({ url: chrome.runtime.getURL('os.html?grant=1'), type: 'popup', width: 420, height: 260 }));
    } else if (session.phase === 'error') {
      showBanner(session.error);
    } else {
      $('banner').hidden = true;
    }

    $('caption').textContent = session.caption ||
      (session.phase === 'live' ? '我在听，直接说吧' : session.phase === 'connecting' ? '正在连接千问 Live…' : '按 ⌥Space 或点上面的球，开始说话');
    const running = session.actions.filter(a => a.state === 'running').pop();
    $('runningAction').textContent = session.delegating ? '后台在做：' + session.delegating : running ? `${running.label} ${running.detail}` : '';

    const chat = $('chat');
    chat.textContent = '';
    for (const l of session.lines) {
      const li = document.createElement('li');
      li.className = l.role;
      li.textContent = l.text;
      chat.appendChild(li);
    }
    const acts = $('actions');
    acts.textContent = '';
    for (const a of session.actions) {
      const li = document.createElement('li');
      li.className = a.state;
      li.innerHTML = '<span class="dot"></span><div class="what"><b></b><div class="sub"></div></div><span class="ms"></span>';
      li.querySelector('b').textContent = a.label;
      if (a.byAgent) li.querySelector('b').insertAdjacentHTML('beforeend', '<small>后台</small>');
      li.querySelector('.sub').textContent = a.state === 'running' ? a.detail : (a.note || a.detail);
      li.querySelector('.ms').textContent = a.ms != null ? `${a.ms}ms` : '';
      acts.appendChild(li);
    }
    $('actionCount').textContent = session.actions.length || '';
    $('empty').hidden = (view === 'chat' ? session.lines : session.actions).length > 0;
    for (const list of [chat, acts]) list.scrollTop = list.scrollHeight;
    renderRunning();
  }

  function showBanner(text, button, action) {
    const b = $('banner');
    b.hidden = false;
    b.textContent = text;
    if (button) {
      const btn = document.createElement('button');
      btn.textContent = button;
      btn.onclick = action;
      b.appendChild(btn);
    }
  }

  // ---------- clock ----------
  function tick() {
    const d = new Date();
    $('clock').textContent = d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
    $('bigClock').textContent = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    $('bigDate').textContent = d.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
  }
  tick();
  setInterval(tick, 5000);

  // ---------- orb + frame loop ----------
  let smoothIn = 0, smoothOut = 0;
  const canvas = $('orb');
  const g = canvas.getContext('2d');
  function frame(t) {
    if (dirty) render();
    wm.paint();
    smoothIn += (session.audio.inputLevel - smoothIn) * 0.3;
    smoothOut += (session.audio.outputLevel - smoothOut) * 0.3;
    const [text, color] = liveStatus();
    $('status').textContent = text;
    const pill = $('voicePill');
    pill.textContent = session.phase === 'off' ? '语音未开启' : '语音 · ' + text;
    pill.className = 'pill' + (session.phase === 'live' ? (text === '在操作' ? ' busy' : ' live') : '');
    const w = canvas.width, h = canvas.height, cx = w / 2, cy = h / 2;
    g.clearRect(0, 0, w, h);
    const energy = Math.min(1, smoothIn * 6 + smoothOut * 5);
    const r = w * 0.22 * (1 + energy * 0.45);
    const grad = g.createRadialGradient(cx, cy, r * 0.1, cx, cy, r * 1.9);
    grad.addColorStop(0, color + 'ee');
    grad.addColorStop(0.45, color + '55');
    grad.addColorStop(1, color + '00');
    g.fillStyle = grad;
    g.beginPath(); g.arc(cx, cy, r * 1.9, 0, Math.PI * 2); g.fill();
    g.beginPath();
    for (let i = 0; i <= 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      const wob = Math.sin(a * 3 + t / 420) * 0.05 + Math.sin(a * 5 - t / 300) * 0.04 * (0.3 + energy * 2);
      const x = cx + Math.cos(a) * r * (1 + wob), y = cy + Math.sin(a) * r * (1 + wob);
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.closePath();
    g.fillStyle = color;
    g.globalAlpha = 0.9; g.fill(); g.globalAlpha = 1;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // ---------- controls ----------
  $('orbBtn').onclick = () => session.toggle();
  $('startBtn').onclick = () => session.toggle();
  $('muteBtn').onclick = () => session.setMuted(!session.muted);
  $('textForm').onsubmit = e => {
    e.preventDefault();
    const t = $('textInput').value.trim();
    if (!t) return;
    $('textInput').value = '';
    session.sendText(t);
  };
  for (const b of document.querySelectorAll('.seg button')) {
    b.onclick = () => {
      view = b.dataset.view;
      for (const x of document.querySelectorAll('.seg button')) x.classList.toggle('on', x === b);
      $('chat').hidden = view !== 'chat';
      $('actions').hidden = view !== 'actions';
      dirty = true;
    };
  }
  let lastEsc = 0;
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (Date.now() - lastEsc < 1000) { session.stop(); lastEsc = 0; } else lastEsc = Date.now();
      return;
    }
    if (e.altKey && e.code === 'Space') { e.preventDefault(); session.toggle(); return; }
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === 'm' || e.key === 'M') session.setMuted(!session.muted);
  });

  // ---------- settings ----------
  for (const [id, name] of VOICES) $('sVoice').add(new Option(name, id));
  function openSettings() {
    $('sApiKey').value = settings.apiKey;
    $('sWorkspace').value = settings.workspaceId;
    $('sRegion').value = settings.region;
    $('sVoice').value = settings.voice;
    $('sAgentModel').value = settings.agentModel;
    $('settings').hidden = false;
  }
  $('settingsBtn').onclick = openSettings;
  $('sCancel').onclick = () => { $('settings').hidden = true; };
  $('sSave').onclick = async () => {
    await saveSettings({
      apiKey: $('sApiKey').value, workspaceId: $('sWorkspace').value, region: $('sRegion').value,
      voice: $('sVoice').value, agentModel: $('sAgentModel').value.trim() || 'qwen3.8-flash',
    });
    $('settings').hidden = true;
    if (session.phase === 'error') { session.phase = 'off'; session.error = ''; dirty = true; }
  };
  if (!settings.apiKey) openSettings();

  // ---------- hotkey (relayed by the service worker) ----------
  chrome.runtime.onMessage.addListener(msg => {
    if (msg?.type === 'toggle-voice') session.toggle();
    if (msg?.type === 'mic-granted' && session.phase === 'error') { session.phase = 'off'; session.error = ''; session.start(); }
    // A page the browser wanted to show in an ordinary window (a link from
    // another app, a new-window shortcut): show it as an OS window instead.
    if (msg?.type === 'open-url' && /^https?:/.test(msg.url || '')) wm.create(msg.url);
  });

  // For development: drive the OS from DevTools.
  globalThis.AD = {
    session, tools, wm, settings, saveSettings, timing,
    injectBase64: b64 => session.inject(fromBase64(b64)),
    state: () => ({
      phase: session.phase, error: session.error, framesSent: session.framesSent, events: session.eventCounts,
      level: [session.audio.inputLevel, session.audio.outputLevel],
      lines: session.lines.slice(-20), actions: session.actions.slice(-10),
      windows: wm.list().map(w => ({ label: w.label, title: wm.titleOf(w), url: w.url, active: w === wm.active(), minimized: w.minimized })),
    }),
  };
  render();
}
