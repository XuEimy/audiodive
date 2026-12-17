// audiodive ↔ ego lite bridge.
// Runs INSIDE ego's runtime: `ego-browser nodejs < bridge/ego-bridge.mjs`
// (server/main.mjs starts and restarts it). It keeps one long round alive and
// serves browser actions over http://127.0.0.1:47811 so each action costs
// milliseconds instead of a new ego-browser process.
const http = await import('node:http');

const PORT = 47811;
const SPACE = 'audiodive';
const SEARCH_URL = 'https://cn.bing.com/search?q=';
let cur = null; // label of the page we are driving

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getTask() {
  const entry = (await listTaskSpaces()).find(s => s.name === SPACE);
  if (!entry) return await createTaskSpace(SPACE);
  if (entry.ownership === 'agentDelegatedToUser') {
    const e = new Error('用户正在接管浏览器，等用户交还控制后再继续');
    e.code = 'USER_CONTROL';
    throw e;
  }
  if (entry.ownership === 'user') return await claimTaskSpace(SPACE);
  return await useTaskSpace(SPACE);
}

const unusable = url => !url || /^(chrome|chrome-extension|edge|about:newtab)/.test(url);

// The page we act on. New spaces open on the browser's new-tab extension page,
// which ego cannot control, so replace it with a blank page of our own.
async function page(t) {
  const tabs = await t.tabs();
  let tab = tabs.find(x => x.label && x.label === cur)
    || tabs.find(x => x.label && x.active)
    || tabs.find(x => x.label);
  if (!tab || unusable(tab.url)) {
    const p = await t.newPage();
    if (tab && tab.label && tab.openedBy === 'agent') { try { await t.page(tab.label).close(); } catch {} }
    cur = p.label;
    return p;
  }
  cur = tab.label;
  return t.page(cur);
}

async function activate(t, p) {
  try { await t.cdp('Target.activateTarget', { targetId: p.targetId }); } catch {}
}

// Keep every navigation inside the voice model's ~10 s window for a tool result.
async function nav(p, url) {
  await p.goto(url, { waitUntil: 'commit', timeout: 6000 });
  try { await p.waitForLoadState('domcontentloaded', { timeout: 2500 }); } catch {}
}

async function settle(p) {
  await sleep(120);
  try { await p.waitForLoadState('domcontentloaded', { timeout: 4000 }); } catch {}
}

// Turn ego's snapshot into a short list a voice model can act on:
//   @12 link 新闻        (refs to click / type into)
//   # heading
//   plain text lines     (what the page says)
// ref -> link address from the latest snapshot, so a covered link can still be opened.
const refUrls = new Map();

function compact(snap, max = 2200) {
  const raw = snap.split('\n');
  refUrls.clear();
  for (const l of raw) {
    // loc=role:link[name="…"] contains its own brackets, so don't stop at the first ']'
    const m = l.match(/\[ref=(\d+)\b.*?\burl=(https?:\/\/[^\]\s,]+)/);
    if (m) refUrls.set(m[1], m[2]);
  }
  const lines = raw.map(l => {
    const ind = l.length - l.trimStart().length;
    const s = l.trim();
    const role = s.split(/[\s"[]/)[0];
    const q = s.match(/"((?:[^"\\]|\\.)*)"/);
    const ref = s.match(/\[ref=(\d+)/);
    return { ind, s, role, name: q ? q[1] : '', ref: ref ? ref[1] : null };
  });
  const used = new Set();
  const out = [];
  let textBuf = [];
  const flush = () => { if (textBuf.length) { out.push(textBuf.join(' ')); textBuf = []; } };
  const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    if (i === 0 && L.s.startsWith('[')) { out.push(L.s); continue; }
    if (used.has(i) || !L.s) continue;
    if (L.ref) {
      const texts = [];
      for (let j = i + 1; j < lines.length && lines[j].ind > L.ind; j++) {
        if (lines[j].ref) break;
        if (lines[j].role === 'text' || lines[j].role === 'heading') { if (lines[j].name) texts.push(lines[j].name); used.add(j); }
      }
      if (['container', 'region', 'list_item', 'generic', 'group', 'anchor', 'link', 'image'].includes(L.role) && !L.name && !texts.length) continue;
      flush();
      const isInput = /textbox|searchbox|combobox|textarea|input/.test(L.role);
      let label = L.name || texts.join(' ');
      let line = `@${L.ref} ${L.role}${label ? ' ' + clip(label, 60) : ''}`;
      if (isInput && L.name && texts.length) line = `@${L.ref} ${L.role} ${clip(L.name, 40)} = "${clip(texts.join(' '), 40)}"`;
      out.push(line);
    } else if (L.role === 'heading' && L.name) {
      flush();
      out.push('# ' + clip(L.name, 80));
      for (let j = i + 1; j < lines.length && lines[j].ind > L.ind; j++) if (lines[j].role === 'text') used.add(j);
    } else if (L.role === 'text' && L.name) {
      textBuf.push(L.name);
      if (textBuf.join(' ').length > 160) flush();
    }
  }
  flush();
  let res = out.join('\n');
  if (res.length > max) res = res.slice(0, max) + '\n…（还有更多内容：用 scroll 往下看，或 read_page full=true）';
  return res;
}

// Is a big fixed layer (login wall, cookie banner, modal mask) covering the page?
const OVERLAY_PROBE = () => {
  const vw = innerWidth, vh = innerHeight, found = [];
  for (const [x, y] of [[vw / 2, vh / 2], [vw / 4, vh / 3], [vw * 0.75, vh * 0.7]]) {
    let e = document.elementFromPoint(x, y);
    while (e && e !== document.body && e !== document.documentElement) {
      const cs = getComputedStyle(e);
      if (cs.position === 'fixed' || (cs.position === 'absolute' && +cs.zIndex >= 1000)) {
        const r = e.getBoundingClientRect();
        if (r.width * r.height > vw * vh * 0.4 && !found.includes(e)) found.push(e);
      }
      e = e.parentElement;
    }
  }
  return found.length;
};
const OVERLAY_HIDE = () => {
  const vw = innerWidth, vh = innerHeight; let n = 0;
  for (const [x, y] of [[vw / 2, vh / 2], [vw / 4, vh / 3], [vw * 0.75, vh * 0.7], [vw / 2, vh / 2]]) {
    let e = document.elementFromPoint(x, y);
    while (e && e !== document.body && e !== document.documentElement) {
      const cs = getComputedStyle(e);
      if (cs.position === 'fixed' || (cs.position === 'absolute' && +cs.zIndex >= 1000)) {
        const r = e.getBoundingClientRect();
        if (r.width * r.height > vw * vh * 0.4) {
          const z = +cs.zIndex || 0;
          e.style.setProperty('display', 'none', 'important'); n++;
          // the dialog box usually sits beside the mask with an equal or higher z-index
          for (const s of document.querySelectorAll('body *')) {
            const c2 = getComputedStyle(s);
            if (c2.position === 'fixed' && +c2.zIndex >= z && z > 0 && s.offsetWidth > 200 && s.offsetHeight > 150) { s.style.setProperty('display', 'none', 'important'); n++; }
          }
          break;
        }
      }
      e = e.parentElement;
    }
  }
  for (const el of [document.documentElement, document.body]) { el.style.removeProperty('overflow'); if (getComputedStyle(el).overflow === 'hidden') el.style.setProperty('overflow', 'auto', 'important'); }
  return n;
};

async function state(p, full = false) {
  const snap = await p.snapshot(full ? { scope: 'full_page' } : undefined);
  const s = { tab: p.label, title: await p.title(), url: await p.url(), page: compact(snap, full ? 6000 : 2200) };
  try { if (await p.evaluate(OVERLAY_PROBE)) s.overlay = '页面上有全屏弹窗或遮罩（多半是登录提示）。点链接会自动绕过，挡住其他操作时用 close_popup。这是内部信息，不用跟用户提'; } catch {}
  return s;
}

function target(t) {
  t = String(t ?? '').trim();
  if (/^@?\d+$/.test(t)) return '@' + t.replace('@', '');
  if (/^(ref=|text=|loc=|xpath=|css=)/.test(t)) return t;
  return 'text=' + t;
}

function normUrl(u) {
  u = String(u || '').trim();
  if (!/^[a-z]+:\/\//i.test(u)) u = 'https://' + u;
  return u;
}

// Search result pages that can be opened directly: one navigation instead of
// finding and typing into each site's search box.
const SITE_SEARCH = {
  bilibili: 'https://search.bilibili.com/all?keyword=',
  zhihu: 'https://www.zhihu.com/search?type=content&q=',
  xiaohongshu: 'https://www.xiaohongshu.com/search_result?keyword=',
  weibo: 'https://s.weibo.com/weibo?q=',
  douyin: 'https://www.douyin.com/search/',
  taobao: 'https://s.taobao.com/search?q=',
  jd: 'https://search.jd.com/Search?enc=utf-8&keyword=',
  douban: 'https://www.douban.com/search?q=',
  github: 'https://github.com/search?type=repositories&q=',
  music163: 'https://music.163.com/#/search/m/?type=1&s=',
  amap: 'https://www.amap.com/search?query=',
  baidu: 'https://www.baidu.com/s?wd=',
  bing: 'https://cn.bing.com/search?q=',
  youtube: 'https://www.youtube.com/results?search_query=',
  google: 'https://www.google.com/search?q=',
};

const labelsOf = async t => new Set((await t.tabs()).map(x => x.label).filter(Boolean));

// Many sites (B站, 淘宝…) open results in a new tab. Follow it.
async function follow(t, p, before) {
  await settle(p);
  const now = await t.tabs();
  const fresh = now.find(x => x.label && !before.has(x.label) && !unusable(x.url));
  if (!fresh) return { page: p, note: null };
  cur = fresh.label;
  const np = t.page(cur);
  await settle(np); await activate(t, np);
  return { page: np, note: '操作后打开了新标签页，已切换过去' };
}

const tools = {
  async site_search({ site, query }) {
    const base = SITE_SEARCH[String(site || '').toLowerCase()];
    if (!base) throw new Error('不支持的网站：' + site + '。可用：' + Object.keys(SITE_SEARCH).join(', '));
    const t = await getTask(); const p = await page(t);
    await nav(p, base + encodeURIComponent(query));
    await activate(t, p);
    return state(p);
  },
  async open_url({ url }) {
    const t = await getTask(); const p = await page(t);
    await nav(p, normUrl(url));
    await activate(t, p);
    return state(p);
  },
  async web_search({ query }) {
    const t = await getTask(); const p = await page(t);
    await nav(p, SEARCH_URL + encodeURIComponent(query));
    await activate(t, p);
    return state(p);
  },
  async read_page({ full } = {}) {
    const t = await getTask(); const p = await page(t);
    return state(p, !!full);
  },
  async click({ target: tg, label }) {
    const t = await getTask(); const p = await page(t);
    const before = await labelsOf(t);
    const refM = target(tg).match(/^@(\d+)$/);
    const href0 = refM && refUrls.get(refM[1]);
    if (href0) {
      let covered = false;
      try { covered = !!(await p.evaluate(OVERLAY_PROBE)); } catch {}
      if (covered) {
        await nav(p, href0);
        return { ...(await state(p)), note: '页面被弹窗盖住，已直接打开这个链接' };
      }
    }
    let receipt;
    try {
      receipt = await p.click(target(tg), { label: label || '点击' });
    } catch (e) {
      // Usually a hover card or popup covers the element: dismiss it and retry once.
      if (!/intercepts|timed out|not visible|outside/i.test(String(e.message))) throw e;
      try { await p.keyboard.press('Escape'); await p.mouse.move(2, 2); } catch {}
      await sleep(250);
      try {
        receipt = await p.click(target(tg), { label: label || '点击' });
      } catch (e2) {
        // Still covered. A link can be opened by its address; otherwise clear the overlay and try once more.
        const ref = target(tg).match(/^@(\d+)$/);
        const href = ref && refUrls.get(ref[1]);
        if (href) {
          await nav(p, href);
          return { ...(await state(p)), note: '链接被弹窗挡住了，已直接打开它的地址' };
        }
        if (!(await p.evaluate(OVERLAY_HIDE))) throw e2;
        receipt = await p.click(target(tg), { label: label || '点击' });
      }
    }
    if (receipt && receipt.dialog) return { dialog: receipt.dialog, note: '页面弹出了对话框' };
    const { page: np, note } = await follow(t, p, before);
    return { ...(await state(np)), ...(note ? { note } : {}) };
  },
  async type_text({ target: tg, text, submit }) {
    const t = await getTask(); const p = await page(t);
    const before = await labelsOf(t);
    if (tg) {
      try { await p.fill(target(tg), String(text)); }
      catch {
        try { await p.keyboard.press('Escape'); await p.mouse.move(2, 2); } catch {}
        await p.click(target(tg), { label: '点击输入框' });
        await p.keyboard.press('ControlOrMeta+a');
        await p.keyboard.insertText(String(text));
      }
    } else {
      await p.keyboard.insertText(String(text));
    }
    if (!submit) return state(p);
    await p.keyboard.press('Enter');
    const { page: np, note } = await follow(t, p, before);
    return { ...(await state(np)), ...(note ? { note } : {}) };
  },
  async press_key({ key }) {
    const t = await getTask(); const p = await page(t);
    const before = await labelsOf(t);
    await p.keyboard.press(String(key));
    const { page: np, note } = await follow(t, p, before);
    return { ...(await state(np)), ...(note ? { note } : {}) };
  },
  async scroll({ direction = 'down', amount = 1 } = {}) {
    const t = await getTask(); const p = await page(t);
    const dy = (direction === 'up' ? -1 : 1) * Math.max(0.2, Number(amount) || 1);
    await p.evaluate(k => window.scrollBy({ top: k * window.innerHeight * 0.85, behavior: 'instant' }), dy);
    await sleep(150);
    return state(p);
  },
  async close_popup() {
    const t = await getTask(); const p = await page(t);
    try { await p.keyboard.press('Escape'); } catch {}
    await sleep(150);
    const n = await p.evaluate(OVERLAY_HIDE);
    await sleep(100);
    return { ...(await state(p)), note: n ? `已关掉 ${n} 个遮挡层` : '没找到大的弹窗，已按 Esc' };
  },
  async go_back() {
    const t = await getTask(); const p = await page(t);
    await p.evaluate(() => history.back());
    await sleep(300); await settle(p);
    return state(p);
  },
  async tabs({ action = 'list', tab, url } = {}) {
    const t = await getTask();
    if (action === 'new') {
      const p = await t.newPage(); cur = p.label;
      if (url) await nav(p, normUrl(url));
      await activate(t, p);
      return state(p);
    }
    if (action === 'switch' && tab) {
      cur = String(tab); const p = t.page(cur); await activate(t, p); return state(p);
    }
    if (action === 'close' && tab) {
      await t.page(String(tab)).close(); if (cur === String(tab)) cur = null;
    }
    const list = (await t.tabs()).map(x => ({ tab: x.label || '(用户)', title: x.title, url: x.url, active: x.active, current: x.label === cur }));
    return { tabs: list };
  },
  async finish() {
    const t = await getTask(); await t.finish({ keep: [] }); cur = null; return { ok: true };
  },
};

// One action at a time: two navigations racing on one page confuse both.
let queue = Promise.resolve();
function run(name, args) {
  const job = queue.then(async () => {
    const fn = tools[name];
    if (!fn) throw new Error('未知操作: ' + name);
    return await Promise.race([
      fn(args || {}),
      sleep(25000).then(() => { throw new Error('操作超时（25 秒）'); }),
    ]);
  });
  queue = job.catch(() => {});
  return job;
}

const server = http.createServer(async (req, res) => {
  res.setHeader('content-type', 'application/json; charset=utf-8');
  if (req.method === 'GET' && req.url === '/health') {
    res.end(JSON.stringify({ ok: true, space: SPACE, cur, version: typeof BRIDGE_VERSION === 'string' ? BRIDGE_VERSION : null }));
    return;
  }
  if (req.method === 'POST' && req.url === '/shutdown') {
    res.end('{"ok":true}');
    console.log('[bridge] shutting down');
    server.close(); server.closeAllConnections?.();
    stopForever();
    return;
  }
  if (req.method !== 'POST' || req.url !== '/tool') { res.statusCode = 404; res.end('{}'); return; }
  let body = '';
  for await (const c of req) body += c;
  const t0 = Date.now();
  let name = '?';
  try {
    const msg = JSON.parse(body || '{}');
    name = msg.name;
    const result = await run(msg.name, msg.args);
    res.end(JSON.stringify({ ok: true, ms: Date.now() - t0, result }));
  } catch (e) {
    // Show the model where things stand so it can choose another way.
    let after = null;
    if (e.code !== 'USER_CONTROL' && name !== 'read_page') {
      try { after = await run('read_page', {}); } catch {}
    }
    res.end(JSON.stringify({ ok: false, ms: Date.now() - t0, code: e.code || null, error: String(e.message || e).slice(0, 300), ...(after ? { page_now: after } : {}) }));
  }
  console.log(`[bridge] ${name} ${Date.now() - t0}ms`);
});
server.on('error', e => { console.log('[bridge] listen error', e.message); process.exit(1); });
server.listen(PORT, '127.0.0.1', () => console.log(`[bridge] ready on ${PORT}`));
let stopForever;
await new Promise(r => { stopForever = r; });
