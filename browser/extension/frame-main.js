// Runs in the page's own world, in the page of every AudioDive OS window:
// window.open() for a new window becomes a new OS window (agent.js relays it).
(() => {
  const OS = 'chrome-extension://cojdcogigbdblakjjnedeefhepbneami';
  try {
    if (window.top === window || window.parent !== window.top || location.ancestorOrigins?.[0] !== OS) return;
  } catch { return; }
  const open = window.open;
  window.open = function (url, target, features) {
    const t = String(target || '').toLowerCase();
    // Sized popups (sign-in, payment) keep their opener; same-window targets
    // and blank windows a script writes into stay with the browser.
    if (features || url == null || url === '' || t === '_self' || t === '_parent' || t === '_top') {
      return open.apply(this, arguments);
    }
    let abs;
    try { abs = new URL(String(url), location.href).href; } catch { return open.apply(this, arguments); }
    if (!/^https?:/.test(abs)) return open.apply(this, arguments);
    dispatchEvent(new CustomEvent('__ad_open', { detail: abs }));
    return null;
  };
})();
