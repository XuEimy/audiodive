// Runs a delegated multi-step browser task with a text model (OpenAI-compatible
// endpoint on Bailian) while the voice model keeps talking to the user.
import { settings, chatURL } from './settings.js';
import { AGENT_PROMPT, CHAT_TOOLS, LABELS } from './prompts.js';
import { tools } from './tools.js';

export async function runAgent(goal, context, { onProgress, onTool }) {
  const messages = [
    { role: 'system', content: AGENT_PROMPT },
    { role: 'user', content: `任务：${goal}\n\n最近的对话：\n${context || '（无）'}` },
  ];
  for (let step = 0; step < 16; step++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 60000);
    let j;
    try {
      const r = await fetch(chatURL(), {
        method: 'POST',
        signal: ctl.signal,
        headers: { Authorization: 'Bearer ' + settings.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: settings.agentModel, messages, tools: CHAT_TOOLS, enable_thinking: false }),
      });
      j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error?.message || '后台模型请求失败');
    } finally {
      clearTimeout(timer);
    }
    const msg = j.choices?.[0]?.message;
    if (!msg) throw new Error('后台模型请求失败');
    const calls = msg.tool_calls || [];
    const assistant = { role: 'assistant', content: msg.content || '' };
    if (calls.length) assistant.tool_calls = calls;
    messages.push(assistant);
    if (!calls.length) return msg.content || '做完了。';

    for (const call of calls) {
      const name = call.function?.name || '';
      let args = {};
      try { args = JSON.parse(call.function?.arguments || '{}'); } catch {}
      const id = 'agent_' + (call.id || Math.random().toString(36).slice(2));
      onTool(id, name, args, null);
      onProgress(`${LABELS[name] || name}中`);
      const out = await tools.run(name, args);
      onTool(id, name, args, out);
      messages.push({ role: 'tool', tool_call_id: call.id, content: out.json });
    }
  }
  return '步骤有点多，我先停在这里，你看看要不要继续。';
}
