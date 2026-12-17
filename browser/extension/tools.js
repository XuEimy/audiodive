// The actions the voice model can call. They work on AudioDive OS windows
// (wm.js) and return the page as it is afterwards, so the model can chain the
// next step. Clicks and typing are real input events, like a person's.
import { SITE_SEARCH } from './prompts.js';
import * as wm from './wm.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
export class AgentError extends Error {}
const fail = m => { throw new AgentError(m); };

async function poll(ms, cond) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await sleep(30);
  }
  return !!(await cond());
}

export function netError(e = '') {
  if (e.includes('NAME_NOT_RESOLVED')) return '找不到这个网站，网址可能不对';
  if (e.includes('INTERNET_DISCONNECTED')) return '没有网络连接';
  if (e.includes('TIMED_OUT')) return '网页加载超时，网站可能打不开或网络很慢';
  if (e.includes('CERT') || e.includes('SSL')) return '网站的安全连接失败';
  if (e.includes('BLOCKED')) return '这个网站不让在窗口里打开';
  return '网站打不开（网络或代理连接失败），可以稍后再试或换个网站';
}

const snap = w => ({ ...w.marks });

// ---------- page agent (agent.js inside the window) ----------

async function agent(w, fnName, args = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      [res] = await wm.exec(w, {
        func: (f, a) => (window.__ad && window.__ad[f] ? window.__ad[f](a) : { __noagent: true }),
        args: [fnName, args],
      });
    } catch (e) {
      if (attempt < 2) { await sleep(250); continue; }
      fail('页面还没准备好');
    }
    const v = res?.result;
    if (v && v.__noagent) {
      await wm.exec(w, { files: ['agent.js'] }).catch(() => {});
      continue;
    }
    return v;
  }
  fail('页面还没准备好');
}

// ---------- real input ----------

async function mouseClick(w, x, y) {
  wm.focus(w);
  const p = wm.toScreen(w, x, y);
  await wm.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await wm.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await wm.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
}

function keyNamed(name) {
  const k = (key, code, vk, text, macCommand) => ({ key, code, vk, text, macCommand });
  switch (name.toLowerCase()) {
    case 'enter': case 'return': return k('Enter', 'Enter', 13, '\r');
    case 'escape': case 'esc': return k('Escape', 'Escape', 27);
    case 'tab': return k('Tab', 'Tab', 9);
    case 'backspace': return k('Backspace', 'Backspace', 8);
    case 'delete': return k('Delete', 'Delete', 46);
    case 'space': case ' ': return k(' ', 'Space', 32, ' ');
    case 'arrowup': case 'up': return k('ArrowUp', 'ArrowUp', 38);
    case 'arrowdown': case 'down': return k('ArrowDown', 'ArrowDown', 40);
    case 'arrowleft': case 'left': return k('ArrowLeft', 'ArrowLeft', 37);
    case 'arrowright': case 'right': return k('ArrowRight', 'ArrowRight', 39);
    case 'pageup': return k('PageUp', 'PageUp', 33);
    case 'pagedown': return k('PageDown', 'PageDown', 34);
    case 'home': return k('Home', 'Home', 36);
    case 'end': return k('End', 'End', 35);
  }
  if ([...name].length !== 1) return null;
  const c = name.toLowerCase();
  if (/[a-z]/.test(c)) {
    const cmd = { a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo' }[c];
    return k(c, 'Key' + c.toUpperCase(), c.toUpperCase().charCodeAt(0), c, cmd);
  }
  if (/[0-9]/.test(c)) return k(c, 'Digit' + c, c.charCodeAt(0), c);
  return k(c, '', 0, c);
}

async function key(w, k, modifiers = 0) {
  wm.focus(w);
  const down = { type: k.text ? 'keyDown' : 'rawKeyDown', key: k.key, code: k.code,
    windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers };
  if (k.text && (modifiers & ~8) === 0) { down.text = k.text; down.unmodifiedText = k.text; }
  if (modifiers & 4 && k.macCommand) down.commands = [k.macCommand];
  await wm.cdp('Input.dispatchKeyEvent', down);
  await wm.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code,
    windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers });
}

// ---------- navigation ----------

export const timing = [];   // development: steps of the last navigation, in ms

/** Load a page and wait until it can be read (bounded, so a voice reply is never late). */
async function navigate(w, url) {
  const t0 = performance.now();
  timing.length = 0;
  const at = what => timing.push(what + ' ' + Math.round(performance.now() - t0));
  const m0 = snap(w);
  const m = w.marks;
  const sameDoc = url.includes('#') && url.split('#')[0] === (w.url || '').split('#')[0];
  wm.focus(w);
  wm.load(w, url);
  const committed = await poll(6000, () => m.commit > m0.commit || m.error > m0.error || (sameDoc && m.spa > m0.spa));
  at('commit');
  if (m.error > m0.error) fail(netError(m.lastError));
  if (!committed) fail('网页加载超时，网站可能打不开或网络很慢');
  await poll(2500, () => m.ready > m0.ready || m.finish > m0.finish || m.error > m0.error);
  at('ready');
  if (m.error > m0.error) fail(netError(m.lastError));
}

/** After a click or key press: if it started a navigation, wait for the new page. Returns whether the page changed. */
async function settle(w, m0) {
  const m = w.marks;
  const started = await poll(400, () => m.nav > m0.nav || m.commit > m0.commit || m.spa > m0.spa);
  if (!started) return false;
  if (m.nav > m0.nav || m.commit > m0.commit) {
    await poll(5000, () => m.commit > m0.commit || m.error > m0.error);
    await poll(2500, () => m.ready > m0.ready || m.finish > m0.finish || m.error > m0.error);
  }
  return true;
}

/** A window that just opened: wait until its document is parsed. */
async function waitReady(w, ms) {
  await poll(ms, () => w.marks.ready || w.marks.finish || w.marks.error);
}

// ---------- the tools ----------

const encode = s => encodeURIComponent(s);

/** The page as the model sees it. `fresh`: it just loaded or changed, let it finish rendering first. */
async function state(w, full = false, fresh = false) {
  if (wm.isBlank(w)) return { tab: w.label, title: '新窗口', url: '', page: '（空白的新窗口）' };
  if (fresh) await agent(w, 'settleDom', { max: 1500, quiet: 250 }).catch(() => {});
  const read = async () => (await agent(w, 'snapshot', { full, max: full ? 6000 : 2200 })) || {};
  let r = await read();
  // Results lists often arrive by a separate request after the page frame:
  // while a fresh page still looks thin, give it a little longer.
  for (let i = 0; fresh && i < 6 && (r.text || '').split('\n').length < 20; i++) {
    await sleep(300);
    r = await read();
  }
  if (r.title) w.title = r.title;
  const title = wm.titleOf(w);
  let page = `[${w.label} "${title}"]\n` + (r.text || '');
  if (r.truncated) page += '\n…（还有更多：scroll 往下看，或 read_page full=true）';
  const s = { tab: w.label, title, url: w.url, page };
  if (r.overlay) s.overlay = '页面上有全屏弹窗或遮罩（多半是登录提示）。点链接会自动绕过，挡住其他操作时用 close_popup。这是内部信息，不用跟用户提';
  return s;
}

async function current() {
  const w = wm.active();
  if (w) return w;
  fail('现在没有打开的窗口，先用 open_url、site_search 或 web_search 打开一个');
}

async function open(raw, { newWindow = false } = {}) {
  let s = String(raw || '').trim();
  if (!s.includes('://')) s = 'https://' + s;
  let url;
  try { url = new URL(s); } catch { fail('网址不对：' + raw); }
  let w = newWindow ? null : wm.active();
  if (!w) w = await wm.create('');
  await navigate(w, url.href);
  // Google's "unusual traffic" CAPTCHA: redo the same query on Bing.
  const q = url.searchParams.get('q');
  if ((w.url || '').includes('google.com/sorry') && q) {
    await navigate(w, SITE_SEARCH.bing + encode(q));
    return { ...(await state(w, false, true)), note: 'Google 要求人机验证，已改用必应搜索' };
  }
  return state(w, false, true);
}

async function resolve(w, target) {
  const s = String(target || '').trim();
  const digits = s.startsWith('@') ? s.slice(1) : s;
  if (/^\d+$/.test(digits)) return Number(digits);
  const text = s.startsWith('text=') ? s.slice(5) : s;
  const n = await agent(w, 'findText', { text });
  if (typeof n === 'number') return n;
  fail(`页面上没找到“${text}”，先 read_page 看看`);
}

async function prepare(w, ref) {
  let info = (await agent(w, 'prepare', { ref })) || {};
  if (info.error) fail(`页面上找不到 @${ref}，编号可能已经失效，先 read_page`);
  if (info.covered && !info.href) {
    await agent(w, 'hideOverlay');
    info = (await agent(w, 'prepare', { ref })) || info;
  }
  return info;
}

const windowIds = () => new Set(wm.list().map(w => w.id));

/** If the action opened a new window, continue there. */
async function follow(w, before, changed = true) {
  await sleep(50);
  const nw = wm.list().find(x => !before.has(x.id));
  if (nw) {
    wm.focus(nw);
    await waitReady(nw, 6000);
    return { ...(await state(nw, false, true)), note: '打开了新窗口，已切换过去' };
  }
  return state(w, false, changed);
}

async function click(target, lbl) {
  const w = await current();
  const before = windowIds();
  const ref = await resolve(w, target);
  const info = await prepare(w, ref);

  // A link under a login wall or popup: open its address directly.
  if (info.covered && info.href) {
    if (info.blank) {
      const nw = await wm.create(info.href, { from: w });
      await waitReady(nw, 8000);
      return { ...(await state(nw, false, true)), note: '在新窗口打开了' };
    }
    await navigate(w, info.href);
    return { ...(await state(w, false, true)), note: '链接被弹窗挡住了，已直接打开它的地址' };
  }
  const m0 = snap(w);
  await agent(w, 'cursor', { x: info.x, y: info.y, label: lbl || '' }).catch(() => {});
  await sleep(120);
  try { await mouseClick(w, info.x, info.y); }
  catch { await agent(w, 'jsClick', { ref }); }
  const changed = await settle(w, m0);
  return follow(w, before, changed);
}

async function type(target, text, submit) {
  const w = await current();
  let ref = null;
  if (target) {
    ref = await resolve(w, target);
    const info = await prepare(w, ref);
    await agent(w, 'cursor', { x: info.x, y: info.y, label: '输入' }).catch(() => {});
    await mouseClick(w, info.x, info.y).catch(() => {});
    await sleep(60);
    await agent(w, 'focusAndClear', { ref });
  }
  await wm.cdp('Input.insertText', { text });
  const typed = await agent(w, 'focusedHas', { text }).catch(() => false);
  if (!typed && ref != null) await agent(w, 'setValue', { ref, text });
  if (!submit) return state(w);

  const before = windowIds();
  const m0 = snap(w);
  await key(w, keyNamed('Enter'));
  const m = w.marks;
  const started = await poll(500, () => m.nav > m0.nav || m.commit > m0.commit || m.spa > m0.spa || wm.list().length > before.size);
  if (!started && ref != null) await agent(w, 'submitForm', { ref }).catch(() => {});
  const changed = await settle(w, m0);
  return follow(w, before, changed);
}

async function press(combo) {
  const w = await current();
  let mods = 0, name = combo;
  const parts = String(combo).split('+');
  if (parts.length > 1) {
    name = parts.pop();
    for (const p of parts) {
      const q = p.toLowerCase();
      if (['controlormeta', 'meta', 'cmd', 'command'].includes(q)) mods |= 4;
      else if (q === 'control' || q === 'ctrl') mods |= 2;
      else if (q === 'alt' || q === 'option') mods |= 1;
      else if (q === 'shift') mods |= 8;
    }
  }
  const k = keyNamed(name);
  if (!k) fail('不认识的按键：' + combo);
  const before = windowIds();
  const m0 = snap(w);
  await key(w, k, mods);
  const changed = await settle(w, m0);
  return follow(w, before, changed);
}

async function windows(action, lbl, url) {
  if (action === 'new') {
    if (url) return open(url, { newWindow: true });
    const w = await wm.create('');
    return state(w);
  }
  if (action === 'switch') {
    const w = wm.byLabel(lbl);
    if (!w) fail('没有窗口 ' + lbl);
    wm.focus(w);
    return state(w, false, true);
  }
  if (action === 'close') {
    const w = wm.byLabel(lbl) || (lbl ? null : wm.active());
    if (w) wm.close(w);
  }
  const act = wm.active();
  return { tabs: wm.list().map(w => ({ tab: w.label, title: wm.titleOf(w), url: w.url, current: w === act, minimized: w.minimized })) };
}

async function dispatch(name, a) {
  const str = k => (a[k] == null ? '' : String(a[k]));
  const bool = k => a[k] === true || a[k] === 'true';
  switch (name) {
    case 'site_search': {
      const base = SITE_SEARCH[str('site').toLowerCase()];
      if (!base) fail('不支持这个网站，可用：' + Object.keys(SITE_SEARCH).sort().join(', '));
      return open(base + encode(str('query')));
    }
    case 'open_url': return open(str('url'));
    // Google often answers proxy IPs with a CAPTCHA page; Bing doesn't.
    case 'web_search': return open(SITE_SEARCH.bing + encode(str('query')));
    case 'read_page': return state(await current(), bool('full'));
    case 'click': return click(str('target'), a.label);
    case 'type_text': return type(a.target ? str('target') : null, str('text'), bool('submit'));
    case 'press_key': return press(str('key'));
    case 'scroll': {
      const w = await current();
      const amount = Number(a.amount) || 1;
      await agent(w, 'scrollPage', { k: (str('direction') === 'up' ? -1 : 1) * Math.max(0.2, amount) });
      await sleep(150);
      return state(w);
    }
    case 'close_popup': {
      const w = await current();
      await key(w, keyNamed('Escape')).catch(() => {});
      const n = (await agent(w, 'hideOverlay')) || 0;
      return { ...(await state(w)), note: n > 0 ? `已关掉 ${n} 个遮挡层` : '没找到大的弹窗，已按 Esc' };
    }
    case 'go_back': {
      const w = await current();
      const m0 = snap(w);
      await wm.exec(w, { func: () => history.back() });
      if (!(await settle(w, m0))) fail('已经是第一页了，没法再返回');
      return state(w, false, true);
    }
    case 'tabs': return windows(str('action'), str('tab'), str('url'));
    default: fail('未知操作：' + name);
  }
}

export function friendly(e) {
  if (e instanceof AgentError) return e.message;
  const s = String(e?.message || e || '');
  return /\p{Script=Han}/u.test(s) ? s.slice(0, 160) : '操作没有成功';
}

function outcome(o) {
  o.json = JSON.stringify(o.ok ? o.result : { error: o.error || '操作没有成功', page_now: o.pageNow || '' });
  return o;
}

let chain = Promise.resolve();

export const tools = {
  /** One action at a time: two navigations racing on one page confuse both. */
  run(name, args = {}) {
    const p = chain.then(() => execute(name, args));
    chain = p.catch(() => {});
    return p;
  },
  state,
};

async function execute(name, args) {
  const t0 = performance.now();
  const ms = () => Math.round(performance.now() - t0);
  try {
    const result = await dispatch(name, args);
    return outcome({ ok: true, ms: ms(), result });
  } catch (e) {
    if (!(e instanceof AgentError)) console.warn('audiodive tool', name, e);
    let pageNow;
    const w = wm.active();
    if (name !== 'read_page' && w && !wm.isBlank(w)) {
      try { pageNow = (await state(w)).page; } catch {}
    }
    return outcome({ ok: false, ms: ms(), error: friendly(e), pageNow });
  }
}
