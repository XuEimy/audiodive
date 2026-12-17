// audiodive page agent. Runs in every page in an isolated world ("audiodive").
// Reads the page into a short text the voice model can act on (@ref lines,
// # headings, plain text) and helps the app click and type like a person.
(() => {
  const VERSION = 3;
  if (window.__ad && window.__ad.v >= VERSION) return;

  const elRef = new WeakMap();   // element -> ref (stable while the page lives)
  const byRef = new Map();       // ref -> WeakRef(element)
  let nextRef = 1;

  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'svg', 'SVG', 'HEAD', 'META', 'LINK',
    'CANVAS', 'VIDEO', 'AUDIO', 'IFRAME', 'OBJECT', 'PICTURE', 'IMG']);
  const INTERACTIVE = 'a[href],button,input:not([type=hidden]),textarea,select,summary,' +
    '[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=option],' +
    '[role=checkbox],[role=radio],[role=switch],[role=combobox],[role=searchbox],[role=textbox],' +
    '[role=treeitem],[contenteditable=""],[contenteditable="true"],[onclick]';
  const STRONG = /^(A|BUTTON|INPUT|TEXTAREA|SELECT|SUMMARY)$/;
  const BLOCK = /^(block|flex|grid|list-item|table|table-row|flow-root|table-cell)$/;

  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);

  function roleOf(el) {
    const r = el.getAttribute('role');
    if (r) return r;
    const t = el.tagName;
    if (t === 'A') return 'link';
    if (t === 'INPUT') {
      const ty = (el.type || 'text').toLowerCase();
      if (['button', 'submit', 'reset', 'image'].includes(ty)) return 'button';
      if (ty === 'checkbox' || ty === 'radio') return ty;
      if (ty === 'search') return 'searchbox';
      return 'textbox';
    }
    if (t === 'TEXTAREA' || el.isContentEditable) return 'textbox';
    if (t === 'SELECT') return 'combobox';
    return 'button';
  }

  function nameOf(el) {
    let n = el.getAttribute('aria-label') || '';
    if (!n && el.getAttribute('aria-labelledby')) {
      n = el.getAttribute('aria-labelledby').split(/\s+/).map(id => document.getElementById(id)?.innerText || '').join(' ');
    }
    const t = el.tagName;
    if (!n && (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT')) {
      if (['button', 'submit', 'reset'].includes(el.type)) n = el.value;
      if (!n && el.id) n = document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.innerText || '';
      if (!n) n = el.placeholder || el.getAttribute('aria-placeholder') || el.title || el.name || '';
    }
    if (!n && t !== 'INPUT' && t !== 'TEXTAREA') n = el.innerText || '';
    if (!n) n = el.title || el.querySelector?.('img[alt]')?.alt || el.getAttribute('alt') || '';
    return clip(clean(n), 70);
  }

  function refFor(el) {
    let r = elRef.get(el);
    if (!r) { r = nextRef++; elRef.set(el, r); byRef.set(r, new WeakRef(el)); }
    return r;
  }
  function el(ref) {
    const w = byRef.get(Number(String(ref).replace('@', '')));
    const e = w && w.deref();
    return e && e.isConnected ? e : null;
  }

  function describe(e, role) {
    let line = '@' + refFor(e) + ' ' + role;
    const name = nameOf(e);
    if (name) line += ' ' + name;
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox') {
      const v = clean(e.isContentEditable ? e.innerText : (e.value || ''));
      if (v && v !== name) line += ' = "' + clip(v, 40) + '"';
    }
    if (role === 'checkbox' || role === 'radio' || role === 'switch' || e.hasAttribute('aria-checked')) {
      line += (e.checked || e.getAttribute('aria-checked') === 'true') ? ' [已选]' : ' [未选]';
    }
    if (e.getAttribute('aria-selected') === 'true') line += ' [当前]';
    if (e.disabled || e.getAttribute('aria-disabled') === 'true') line += ' [不可用]';
    return line;
  }

  function snapshot({ full = false, max = 2200 } = {}) {
    const vw = innerWidth, vh = innerHeight;
    const lines = [];
    let size = 0, buf = '', truncated = false;
    const inView = r => r.width > 1 && r.height > 1 && (full || (r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw));
    const flush = () => { const t = clean(buf); if (t) { lines.push(t); size += t.length + 1; } buf = ''; };
    const push = l => { flush(); lines.push(l); size += l.length + 1; };

    function walk(node, parentPointer) {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (size > max) { truncated = true; return; }
        if (c.nodeType === 3) {
          if (!c.data.trim()) continue;
          const p = c.parentElement;
          if (p && inView(p.getBoundingClientRect())) { buf += c.data; if (buf.length > 160) flush(); }
          continue;
        }
        if (c.nodeType !== 1 || SKIP.has(c.tagName)) continue;
        const cs = getComputedStyle(c);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const block = BLOCK.test(cs.display);
        if (block) flush();
        const pointer = cs.cursor === 'pointer';

        let role = null;
        if (c.matches(INTERACTIVE)) role = roleOf(c);
        else if (pointer && !parentPointer && (c.getAttribute('aria-label') || clean(c.innerText))) role = 'button';
        if (role) {
          const nested = !STRONG.test(c.tagName) && c.querySelector(INTERACTIVE);
          if (!nested) {
            const r = c.getBoundingClientRect();
            if (inView(r) && (nameOf(c) || /box/.test(role))) push(describe(c, role));
            continue;
          }
        }
        if (/^H[1-6]$/.test(c.tagName) && !c.querySelector(INTERACTIVE)) {
          if (inView(c.getBoundingClientRect())) { const t = clean(c.innerText); if (t) push('# ' + clip(t, 80)); }
          continue;
        }
        if (c.shadowRoot) walk(c.shadowRoot, pointer || parentPointer);
        walk(c, pointer || parentPointer);
        if (block) flush();
      }
    }
    walk(document.body || document.documentElement, false);
    flush();
    return { text: lines.join('\n'), truncated, overlay: overlay(), title: document.title };
  }

  // A big fixed layer (login wall, modal mask, cookie banner) covering the page?
  function overlayLayers() {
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
    return found;
  }
  function overlay() { try { return overlayLayers().length > 0; } catch { return false; } }
  function hideOverlay() {
    let n = 0;
    for (const e of overlayLayers()) {
      const z = +getComputedStyle(e).zIndex || 0;
      e.style.setProperty('display', 'none', 'important'); n++;
      if (z > 0) for (const s of document.querySelectorAll('body *')) {
        const c2 = getComputedStyle(s);
        if (c2.position === 'fixed' && +c2.zIndex >= z && s.offsetWidth > 200 && s.offsetHeight > 150) { s.style.setProperty('display', 'none', 'important'); n++; }
      }
    }
    for (const r of [document.documentElement, document.body]) {
      if (r && getComputedStyle(r).overflow === 'hidden') r.style.setProperty('overflow', 'auto', 'important');
    }
    return n;
  }

  // Scroll the element into view and report where to click.
  function prepare({ ref }) {
    const e = el(ref);
    if (!e) return { error: 'gone' };
    e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = e.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + Math.min(r.height / 2, 24);
    const top = document.elementFromPoint(x, y);
    const covered = !!top && top !== e && !e.contains(top) && !top.contains(e);
    const a = e.closest('a[href]');
    const href = a && /^https?:/i.test(a.href) ? a.href : null;
    return {
      x, y, w: r.width, h: r.height, covered, href,
      blank: !!(a && (a.target === '_blank' || a.target === '_new')),
      editable: e.isContentEditable || /^(INPUT|TEXTAREA)$/.test(e.tagName),
    };
  }

  // Find an element by its visible text: interactive ones first, then any element.
  function findText({ text }) {
    const q = clean(text).toLowerCase();
    if (!q) return null;
    let best = null, bestLen = 1e9, bestInView = false;
    const consider = (e) => {
      const n = (nameOf(e) || clean(e.innerText)).toLowerCase();
      if (!n.includes(q)) return;
      const r = e.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      const iv = r.bottom > 0 && r.top < innerHeight;
      if ((iv && !bestInView) || (iv === bestInView && n.length < bestLen)) { best = e; bestLen = n.length; bestInView = iv; }
    };
    document.querySelectorAll(INTERACTIVE).forEach(consider);
    if (!best) document.querySelectorAll('body *').forEach(e => { if (!e.children.length) consider(e); });
    return best ? refFor(best) : null;
  }

  function jsClick({ ref }) {
    const e = el(ref);
    if (!e) return false;
    const r = e.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    e.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerType: 'mouse', isPrimary: true }));
    e.dispatchEvent(new MouseEvent('mousedown', o));
    e.focus?.({ preventScroll: true });
    e.dispatchEvent(new PointerEvent('pointerup', { ...o, pointerType: 'mouse', isPrimary: true }));
    e.dispatchEvent(new MouseEvent('mouseup', o));
    e.click();
    return true;
  }

  function focusAndClear({ ref }) {
    const e = el(ref);
    if (!e) return false;
    e.focus?.({ preventScroll: true });
    if (e.isContentEditable) {
      const range = document.createRange(); range.selectNodeContents(e);
      const s = getSelection(); s.removeAllRanges(); s.addRange(range);
    } else if (typeof e.select === 'function') {
      e.select();
    }
    return document.activeElement === e || e.contains(document.activeElement);
  }

  function focusedHas({ text }) {
    const a = document.activeElement;
    if (!a) return false;
    const v = a.isContentEditable ? a.innerText : a.value;
    return typeof v === 'string' && v.includes(text);
  }

  // Fallback typing for fields that ignore native text input.
  function setValue({ ref, text }) {
    const e = el(ref);
    if (!e) return false;
    e.focus?.();
    if (e.isContentEditable) {
      document.execCommand('selectAll', false); document.execCommand('insertText', false, text);
    } else {
      const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, text);
      e.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return true;
  }

  function submitForm({ ref }) {
    const e = el(ref) || document.activeElement;
    const f = e && e.form;
    if (!f) return false;
    if (f.requestSubmit) f.requestSubmit(); else f.submit();
    return true;
  }

  function scrollPage({ k }) {
    window.scrollBy({ top: k * innerHeight * 0.85, behavior: 'instant' });
    return { y: scrollY, max: document.documentElement.scrollHeight - innerHeight };
  }

  // The agent's own pointer, drawn on the page so you can watch it work.
  function cursor({ x, y, label }) {
    let c = document.getElementById('__ad_cursor');
    if (!c) {
      c = document.createElement('div');
      c.id = '__ad_cursor';
      c.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M3 2l7.5 19 2.6-7.6L21 11z" fill="#7c8cff" stroke="white" stroke-width="1.5" stroke-linejoin="round"/></svg><span></span>';
      Object.assign(c.style, { position: 'fixed', zIndex: 2147483647, pointerEvents: 'none', left: '0', top: '0',
        transition: 'transform .22s cubic-bezier(.2,.8,.2,1), opacity .3s', display: 'flex', alignItems: 'flex-start', gap: '4px',
        filter: 'drop-shadow(0 2px 6px rgba(0,0,0,.35))' });
      const s = c.querySelector('span');
      Object.assign(s.style, { marginTop: '16px', background: '#7c8cff', color: 'white', font: '12px -apple-system, "PingFang SC", sans-serif',
        padding: '2px 8px', borderRadius: '10px', whiteSpace: 'nowrap' });
      document.documentElement.appendChild(c);
    }
    c.style.opacity = '1';
    c.style.transform = `translate(${x - 3}px, ${y - 2}px)`;
    c.querySelector('span').textContent = label || '';
    c.querySelector('span').style.display = label ? 'block' : 'none';
    clearTimeout(c.__t);
    c.__t = setTimeout(() => { c.style.opacity = '0'; }, 2500);
    return true;
  }

  // Many sites render their content with JavaScript after the document is
  // ready: wait until elements stop being added (quiet), at most `max` ms.
  function settleDom({ max = 1500, quiet = 250 } = {}) {
    return new Promise(resolve => {
      let timer = null, done = false;
      const finish = () => {
        if (done) return;
        done = true;
        obs.disconnect();
        clearTimeout(timer);
        clearTimeout(cap);
        resolve(true);
      };
      const obs = new MutationObserver(list => {
        if (!list.some(r => r.addedNodes.length)) return;   // ignore attribute/style churn
        clearTimeout(timer);
        timer = setTimeout(finish, quiet);
      });
      obs.observe(document.documentElement, { childList: true, subtree: true });
      timer = setTimeout(finish, quiet);
      const cap = setTimeout(finish, max);
    });
  }

  // Inside an AudioDive OS window: keep the OS told of this page's title.
  try {
    const os = 'chrome-extension://' + chrome.runtime.id;
    if (window.top !== window && window.parent === window.top && location.ancestorOrigins?.[0] === os && !window.__adReporting) {
      window.__adReporting = true;
      let last = null;
      const report = () => {
        const t = document.title;
        if (t === last) return;
        last = t;
        chrome.runtime.sendMessage({ type: 'ad-frame', title: t, url: location.href }).catch(() => {});
      };
      document.addEventListener('DOMContentLoaded', report);
      addEventListener('load', report);
      setInterval(report, 1000);

      // Links meant for a new window open as a new OS window. Left to the
      // browser they'd open a tab first, which the OS then has to move.
      const openInOS = url => chrome.runtime.sendMessage({ type: 'ad-open', url }).catch(() => {});
      addEventListener('click', e => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
        if (!a) return;
        const t = (a.getAttribute('target') || document.querySelector('base[target]')?.getAttribute('target') || '').toLowerCase();
        if (!t || t === '_self' || t === '_parent' || t === '_top' || !/^https?:/.test(a.href)) return;
        e.preventDefault();
        openInOS(a.href);
      });
      // window.open() from the page's own scripts (frame-main.js).
      addEventListener('__ad_open', e => {
        if (typeof e.detail === 'string' && /^https?:/.test(e.detail)) openInOS(e.detail);
      });
    }
  } catch {}

  window.__ad = { v: VERSION, snapshot, overlay, hideOverlay, prepare, findText, jsClick, focusAndClear, focusedHas, setValue, submitForm, scrollPage, cursor, settleDom };
})();
