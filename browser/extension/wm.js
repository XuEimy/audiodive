// AudioDive OS window manager. Every app window is a frame inside the OS page:
// we draw the window (title bar, drag, resize, dock), the frame shows the site.
// The agent reaches a window's page through its frameId (scripting, navigation
// events) and clicks/types into it with real input on the OS page.
const sleep = ms => new Promise(r => setTimeout(r, ms));

const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox ' +
  'allow-modals allow-downloads allow-pointer-lock allow-presentation allow-storage-access-by-user-activation';
const ALLOW = 'autoplay; fullscreen; encrypted-media; picture-in-picture; clipboard-read; clipboard-write; ' +
  'microphone; camera; geolocation; web-share';

export let osTabId = null;
let root = null;            // the workspace element windows live in
let seq = 0, labelSeq = 0, zTop = 10;
const wins = new Map();     // id -> window
const byFrame = new Map();  // frameId -> window
let activeId = null;
const listeners = new Set();

export const onChange = f => listeners.add(f);
const changed = () => { for (const f of listeners) f(); };

export async function init(workspace) {
  root = workspace;
  osTabId = (await chrome.tabs.getCurrent()).id;
  // Sites refuse to be shown inside another page (X-Frame-Options / CSP
  // frame-ancestors). Inside the OS they are top-level apps: drop those headers
  // for our windows only.
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [2],
    addRules: [{
      id: 2, priority: 1,
      action: { type: 'modifyHeaders', responseHeaders: [
        { header: 'x-frame-options', operation: 'remove' },
        { header: 'content-security-policy', operation: 'remove' },
        { header: 'content-security-policy-report-only', operation: 'remove' },
      ] },
      condition: { tabIds: [osTabId], resourceTypes: ['sub_frame'] },
    }],
  });
  new ResizeObserver(() => { for (const w of wins.values()) if (w.maximized) fit(w); }).observe(root);
}

// ---------- navigation milestones (main document of each window) ----------

const frameWin = d => (d.tabId === osTabId ? byFrame.get(d.frameId) : null);
const on = (ev, f) => ev.addListener(d => { const w = frameWin(d); if (w) { f(w, d); } });
on(chrome.webNavigation.onBeforeNavigate, w => { w.marks.nav++; w.loading = true; changed(); });
on(chrome.webNavigation.onCommitted, (w, d) => { w.marks.commit++; w.url = d.url; w.title = ''; changed(); });
on(chrome.webNavigation.onDOMContentLoaded, w => { w.marks.ready++; });
on(chrome.webNavigation.onCompleted, w => { w.marks.finish++; w.loading = false; changed(); });
on(chrome.webNavigation.onHistoryStateUpdated, (w, d) => { w.marks.spa++; w.url = d.url; changed(); });
on(chrome.webNavigation.onReferenceFragmentUpdated, (w, d) => { w.marks.spa++; w.url = d.url; });
on(chrome.webNavigation.onErrorOccurred, (w, d) => {
  w.loading = false;
  if (/ERR_ABORTED/.test(d.error)) return;   // replaced by another navigation
  w.marks.error++;
  w.marks.lastError = d.error;
  changed();
});

// Links that open a new window (target=_blank, window.open): open them as an
// OS window instead of a browser tab.
chrome.webNavigation.onCreatedNavigationTarget.addListener(d => {
  if (d.sourceTabId !== osTabId) return;
  chrome.tabs.remove(d.tabId).catch(() => {});
  create(d.url, { from: byFrame.get(d.sourceFrameId) });
});

// Pages in our windows report their title, and ask for new windows instead of
// letting the browser open a tab (agent.js, frame-main.js).
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (sender.tab?.id !== osTabId) return;
  if (msg?.type === 'ad-open' && /^https?:/.test(msg.url || '')) {
    create(msg.url, { from: byFrame.get(sender.frameId) });
    return;
  }
  if (msg?.type !== 'ad-frame') return;
  const w = byFrame.get(sender.frameId);
  if (!w) return;
  if (msg.title != null) w.title = msg.title;
  if (msg.url) w.url = msg.url;
  changed();
});

// ---------- windows ----------

export const list = () => [...wins.values()].sort((a, b) => a.order - b.order);
export const get = id => wins.get(id);
export const active = () => wins.get(activeId) || null;
export const byLabel = l => {
  l = String(l || '').trim().toLowerCase();
  if (!l.startsWith('p')) l = 'p' + l;
  return list().find(w => w.label === l) || null;
};
export const hostOf = u => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };
export const titleOf = w => w.title || hostOf(w.url) || '新窗口';
export const isBlank = w => !w || !w.url || w.url.startsWith('about:');

/** Open a window. Resolves once the page can be driven (frame known); loading continues. */
export async function create(url = '', { from = null, activate = true } = {}) {
  const id = ++seq;
  const el = document.createElement('div');
  el.className = 'win';
  el.innerHTML = `
    <div class="bar">
      <span class="lights"><i class="close" title="关闭"></i><i class="min" title="最小化"></i><i class="max" title="放大"></i></span>
      <button class="nav back" title="返回">‹</button><button class="nav reload" title="刷新">↻</button>
      <img class="fav" alt=""><span class="title"></span>
      <form class="addr"><input placeholder="输入网址或搜索" spellcheck="false"></form>
    </div>
    <div class="body"><iframe></iframe><div class="shield"></div><div class="loadbar"></div></div>
    <div class="grip"></div>`;
  const iframe = el.querySelector('iframe');
  iframe.setAttribute('sandbox', SANDBOX);
  iframe.setAttribute('allow', ALLOW);
  iframe.allowFullscreen = true;
  const w = {
    id, label: 'p' + ++labelSeq, el, iframe, frameId: null, order: id,
    url: '', title: '', loading: false, minimized: false, maximized: false,
    marks: { nav: 0, commit: 0, spa: 0, ready: 0, finish: 0, error: 0, lastError: '' },
  };
  wins.set(id, w);
  place(w, from);
  wireChrome(w);
  root.appendChild(el);

  // Find the frame's id: give it a unique blank address first.
  iframe.src = 'about:blank#adwin-' + id;
  for (let i = 0; i < 80 && w.frameId == null; i++) {
    const frames = (await chrome.webNavigation.getAllFrames({ tabId: osTabId })) || [];
    const f = frames.find(x => x.parentFrameId === 0 && x.url.endsWith('#adwin-' + id) && !byFrame.has(x.frameId));
    if (f) { w.frameId = f.frameId; byFrame.set(f.frameId, w); }
    else await sleep(25);
  }
  if (w.frameId == null) { close(w); throw new Error('窗口没建好'); }
  if (activate) focus(w);
  if (url) load(w, url);
  changed();
  return w;
}

export function load(w, url) {
  w.url = url;
  w.title = '';
  w.iframe.src = url;
  changed();
}

export function focus(w) {
  if (!w) return;
  w.minimized = false;
  w.el.hidden = false;
  w.el.style.zIndex = ++zTop;
  activeId = w.id;
  for (const x of wins.values()) x.el.classList.toggle('active', x === w);
  changed();
}

export function close(w) {
  if (!w || !wins.has(w.id)) return;
  wins.delete(w.id);
  if (w.frameId != null) byFrame.delete(w.frameId);
  w.el.remove();
  if (activeId === w.id) {
    const next = list().filter(x => !x.minimized).sort((a, b) => (+b.el.style.zIndex) - (+a.el.style.zIndex))[0];
    activeId = null;
    if (next) focus(next);
  }
  changed();
}

export function minimize(w) {
  w.minimized = true;
  w.el.hidden = true;
  if (activeId === w.id) {
    activeId = null;
    const next = list().filter(x => !x.minimized).sort((a, b) => (+b.el.style.zIndex) - (+a.el.style.zIndex))[0];
    if (next) focus(next);
  }
  changed();
}

export function toggleMaximize(w) {
  if (w.maximized) {
    w.maximized = false;
    Object.assign(w.el.style, w.restore);
  } else {
    w.restore = { left: w.el.style.left, top: w.el.style.top, width: w.el.style.width, height: w.el.style.height };
    w.maximized = true;
    fit(w);
  }
  w.el.classList.toggle('maximized', w.maximized);
}

function fit(w) {
  Object.assign(w.el.style, { left: '0px', top: '0px', width: root.clientWidth + 'px', height: root.clientHeight + 'px' });
}

/** New windows open large, cascading from the window they came from. */
function place(w, from) {
  const W = root.clientWidth, H = root.clientHeight;
  const width = Math.max(480, Math.round(W * 0.86)), height = Math.max(360, Math.round(H * 0.9));
  const n = from ? (parseInt(from.el.style.left) || 0) / 28 + 1 : (wins.size - 1) % 6;
  const left = Math.min(W - width, Math.round((W - width) / 2 + n * 28 - 40));
  const top = Math.min(H - height, Math.round((H - height) / 2 + n * 24));
  Object.assign(w.el.style, { left: Math.max(0, left) + 'px', top: Math.max(0, top) + 'px', width: width + 'px', height: height + 'px' });
}

// ---------- window chrome: buttons, address, drag, resize ----------

function wireChrome(w) {
  const el = w.el;
  el.addEventListener('pointerdown', () => { if (activeId !== w.id) focus(w); }, true);
  el.querySelector('.close').onclick = () => close(w);
  el.querySelector('.min').onclick = () => minimize(w);
  el.querySelector('.max').onclick = () => toggleMaximize(w);
  el.querySelector('.back').onclick = () => exec(w, { func: () => history.back() }).catch(() => {});
  el.querySelector('.reload').onclick = () => exec(w, { func: () => location.reload() }).catch(() => load(w, w.url));
  const form = el.querySelector('.addr');
  form.onsubmit = e => {
    e.preventDefault();
    const v = form.querySelector('input').value.trim();
    if (!v) return;
    const url = /^[a-z]+:\/\//i.test(v) ? v : (/^[^\s]+\.[a-z]{2,}(\/|$)/i.test(v) ? 'https://' + v : 'https://www.bing.com/search?q=' + encodeURIComponent(v));
    load(w, url);
    form.querySelector('input').blur();
  };
  const bar = el.querySelector('.bar');
  bar.addEventListener('dblclick', e => { if (e.target === bar || e.target.classList.contains('title')) toggleMaximize(w); });
  drag(bar, (dx, dy, start) => {
    if (w.maximized) return;
    w.el.style.left = Math.max(-start.w + 120, Math.min(root.clientWidth - 120, start.x + dx)) + 'px';
    w.el.style.top = Math.max(0, Math.min(root.clientHeight - 40, start.y + dy)) + 'px';
  }, w);
  drag(el.querySelector('.grip'), (dx, dy, start) => {
    w.el.style.width = Math.max(360, start.w + dx) + 'px';
    w.el.style.height = Math.max(240, start.h + dy) + 'px';
  }, w);
}

function drag(handle, move, w) {
  handle.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('button, input, i')) return;
    e.preventDefault();
    const start = { x: w.el.offsetLeft, y: w.el.offsetTop, w: w.el.offsetWidth, h: w.el.offsetHeight, px: e.clientX, py: e.clientY };
    document.body.classList.add('dragging');   // shields stop frames from eating the pointer
    const mv = ev => move(ev.clientX - start.px, ev.clientY - start.py, start);
    const up = () => {
      document.body.classList.remove('dragging');
      removeEventListener('pointermove', mv);
      removeEventListener('pointerup', up);
    };
    addEventListener('pointermove', mv);
    addEventListener('pointerup', up);
  });
}

/** Keep the window chrome (title, address, favicon, loading bar) current. */
export function paint() {
  for (const w of wins.values()) {
    const t = titleOf(w);
    const titleEl = w.el.querySelector('.title');
    if (titleEl.textContent !== t) titleEl.textContent = t;
    const input = w.el.querySelector('.addr input');
    if (document.activeElement !== input && input.value !== (isBlank(w) ? '' : w.url)) input.value = isBlank(w) ? '' : w.url;
    const fav = w.el.querySelector('.fav');
    const favSrc = isBlank(w) ? '' : chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(w.url)}&size=32`);
    if (fav.dataset.src !== favSrc) { fav.dataset.src = favSrc; fav.src = favSrc || 'icons/16.png'; }
    w.el.classList.toggle('loading', w.loading);
  }
}

// ---------- reaching into a window's page ----------

export function exec(w, opts) {
  if (w.frameId == null) return Promise.reject(new Error('窗口还没准备好'));
  return chrome.scripting.executeScript({ target: { tabId: osTabId, frameIds: [w.frameId] }, injectImmediately: true, ...opts });
}

let attached = false;
chrome.debugger.onDetach.addListener(src => { if (src.tabId === osTabId) attached = false; });

/** DevTools command on the OS page (real mouse and keyboard input). */
export async function cdp(method, params = {}) {
  if (!attached) {
    try { await chrome.debugger.attach({ tabId: osTabId }, '1.3'); }
    catch (e) { if (!/already attached/i.test(e.message)) throw e; }
    attached = true;
  }
  return chrome.debugger.sendCommand({ tabId: osTabId }, method, params);
}

/** Where a point inside a window's page is on the OS page. */
export function toScreen(w, x, y) {
  const r = w.iframe.getBoundingClientRect();
  return { x: r.left + x, y: r.top + y };
}
