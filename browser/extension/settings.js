// User settings, kept in the profile (chrome.storage.local).
export const LIVE_ENTRY_MODEL = 'qwen-audio-3.1-live';
export const LIVE_SESSION_MODEL = 'qwen-audio-4.0-realtime-preview';
export const VOICES = [
  ['zhixia', '知夏'], ['yunshu', '云舒'], ['xiaoman', '小满'], ['wanfeng', '晚风'], ['qingyou', '青柚'],
  ['poxiao', '破晓'], ['maiya', '麦芽'], ['wulong', '乌龙'], ['xuesong', '雪松'],
];

export const settings = {
  apiKey: '',
  workspaceId: '',
  region: 'cn-beijing',
  voice: 'zhixia',
  agentModel: 'qwen3.8-flash',
};

/** Workspace ids start with a lowercase "llm-"; a capital I looks the same and breaks the handshake. */
export function fixWorkspace(s) {
  let w = (s || '').trim();
  if (/^(Ilm|ILM|LLM)-/.test(w)) w = 'llm-' + w.slice(4);
  return w;
}

export async function loadSettings() {
  const { settings: saved } = await chrome.storage.local.get('settings');
  Object.assign(settings, saved || {});
  settings.workspaceId = fixWorkspace(settings.workspaceId);
}

export async function saveSettings(patch) {
  Object.assign(settings, patch);
  settings.apiKey = (settings.apiKey || '').trim();
  settings.workspaceId = fixWorkspace(settings.workspaceId);
  await chrome.storage.local.set({ settings: { ...settings } });
}

export const isConfigured = () => !!(settings.apiKey && settings.workspaceId);
export const host = () => `${settings.workspaceId}.${settings.region}.maas.aliyuncs.com`;
export const liveURL = () => `wss://${host()}/api-ws/v1/live?model=${LIVE_ENTRY_MODEL}`;
export const chatURL = () => `https://${host()}/compatible-mode/v1/chat/completions`;

/**
 * A page can't set headers on a WebSocket: add the API key to the Live
 * handshake with a session rule instead (only for Bailian's host).
 */
export async function installAuth() {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1],
    addRules: [{
      id: 1,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [{ header: 'Authorization', operation: 'set', value: 'Bearer ' + settings.apiKey }],
      },
      condition: { requestDomains: [host()], resourceTypes: ['websocket'] },
    }],
  });
}
