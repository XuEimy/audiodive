// AudioDive service worker: opens AudioDive OS and relays the voice hotkey.
const OS_URL = chrome.runtime.getURL('os.html');

async function osTab() {
  const [t] = await chrome.tabs.query({ url: OS_URL });
  return t || null;
}

let opening = null;

/** Show AudioDive OS: focus it if it's open, otherwise open it full screen. */
export function openOS({ state = 'fullscreen' } = {}) {
  // Startup can ask several times at once (onStartup, onInstalled, a window
  // being taken over): open one OS window only.
  opening ||= (async () => {
    const t = await osTab();
    const id = t ? t.windowId : (await chrome.windows.create({ url: OS_URL, type: 'popup', state, focused: true })).id;
    if (t) await chrome.windows.update(id, { focused: true });
    // The window can come back from the last session as an ordinary window,
    // and macOS can drop the full-screen state of a window made while the app
    // is still starting up: for the first few seconds, ask again if it lapses.
    for (let i = 0; i < 6 && state === 'fullscreen'; i++) {
      const now = await chrome.windows.get(id).catch(() => null);
      if (!now) break;
      if (now.state !== 'fullscreen') await chrome.windows.update(id, { state: 'fullscreen', focused: true }).catch(() => {});
      await new Promise(r => setTimeout(r, 500));
    }
    return id;
  })().finally(() => { opening = null; });
  return opening;
}
globalThis.openOS = openOS;

/**
 * Running as AudioDive's built-in OS (not as an unpacked extension in a
 * development browser): the OS is the whole browser, so ordinary browser
 * windows are folded into it.
 */
const builtIn = chrome.management.getSelf().then(s => s.installType !== 'development').catch(() => false);

chrome.action.onClicked.addListener(() => openOS());
chrome.runtime.onStartup.addListener(() => openOS());
chrome.runtime.onInstalled.addListener(async () => { if (await builtIn) openOS(); });

chrome.windows.onCreated.addListener(async w => {
  if (w.type !== 'normal' || !(await builtIn)) return;
  // Let the window's first tab commit its URL.
  await new Promise(r => setTimeout(r, 150));
  const os = await osTab();
  const tabs = await chrome.tabs.query({ windowId: w.id }).catch(() => []);
  const urls = tabs
    .filter(t => !os || t.openerTabId !== os.id)   // links opened from OS windows: wm.js moves those
    .map(t => t.pendingUrl || t.url || '').filter(u => /^https?:/.test(u));
  await openOS();
  for (const url of urls) chrome.runtime.sendMessage({ type: 'open-url', url }).catch(() => {});
  chrome.windows.remove(w.id).catch(() => {});
});

chrome.commands.onCommand.addListener(async command => {
  if (command !== 'toggle-voice') return;
  await openOS();
  chrome.runtime.sendMessage({ type: 'toggle-voice' }).catch(() => {});
});
