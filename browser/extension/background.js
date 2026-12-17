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
    if (t) {
      await chrome.windows.update(t.windowId, { focused: true });
      return t.windowId;
    }
    const w = await chrome.windows.create({ url: OS_URL, type: 'popup', state, focused: true });
    return w.id;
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
