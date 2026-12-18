// Drive the built AudioDive.app (start it with --remote-debugging-port=9333).
//   node browser/dev/apptest.mjs targets
//   node browser/dev/apptest.mjs eval '<expr>'            (in os.html, awaited)
//   node browser/dev/apptest.mjs frame <url-part> '<expr>' (in an OS iframe / page target)
//   node browser/dev/apptest.mjs shot <file.jpg>
//   node browser/dev/apptest.mjs setkey                   (copy .env.local settings in; prints key length only)
//   node browser/dev/apptest.mjs window                   (window state of the OS)
import fs from 'node:fs';
const base = 'http://127.0.0.1:9333';
const [cmd, a1, a2] = process.argv.slice(2);
const ver = await (await fetch(base + '/json/version')).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pend = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const send = (method, params = {}, sessionId) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
const targets = async () => (await send('Target.getTargets')).result.targetInfos;
const attach = async t => (await send('Target.attachToTarget', { targetId: t.targetId, flatten: true })).result.sessionId;
const osTarget = async () => (await targets()).find(t => t.type === 'page' && t.url.endsWith('/os.html'));
async function evalIn(t, expr) {
  const sid = await attach(t);
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, sid);
  if (r.result?.exceptionDetails) return { error: r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text };
  return r.result?.result?.value;
}
let out;
if (cmd === 'targets') out = (await targets()).map(t => [t.type, t.url.slice(0, 110)]);
else if (cmd === 'eval') out = await evalIn(await osTarget(), a1);
else if (cmd === 'frame') { const t = (await targets()).find(t => t.type !== 'service_worker' && t.url.includes(a1)); out = t ? await evalIn(t, a2) : 'no target'; }
else if (cmd === 'sw') { const t = (await targets()).find(t => t.type === 'service_worker' && t.url.includes('cojdcog')); out = t ? await evalIn(t, a1) : 'no sw'; }
else if (cmd === 'shot') { const sid = await attach(await osTarget()); const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 70 }, sid); fs.writeFileSync(a1, Buffer.from(r.result.data, 'base64')); out = 'saved ' + a1; }
else if (cmd === 'window') { const t = await osTarget(); const r = await send('Browser.getWindowForTarget', { targetId: t.targetId }); out = r.result; }
else if (cmd === 'setkey') {
  const env = {};
  for (const line of fs.readFileSync(new URL('../../.env.local', import.meta.url), 'utf8').split('\n')) {
    const m = line.trim().match(/^([^#=]+)=(.*)$/); if (m) env[m[1].trim()] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  const patch = { apiKey: env.DASHSCOPE_API_KEY || '', workspaceId: env.WORKSPACE_ID || '', region: env.REGION || 'cn-beijing' };
  if (env.VOICE) patch.voice = env.VOICE; if (env.AGENT_MODEL) patch.agentModel = env.AGENT_MODEL;
  out = await evalIn(await osTarget(), `AD.saveSettings(${JSON.stringify(patch)}).then(() => { const s = document.getElementById('settings'); if (s) s.hidden = true; return [AD.settings.region, AD.settings.voice, AD.settings.agentModel, AD.settings.apiKey.length] })`);
}
console.log(JSON.stringify(out, null, 1));
ws.close(); process.exit(0);
