# audiodive

用声音操作浏览器。说一句话，它就在 ego lite 里把事做完：打开网站、站内搜索、点链接、填输入框、翻页、切标签页。思路和 Skydive 一样“边听边做”，但不看屏幕：页面通过 ego 的结构化快照读给模型，所以又快又准。

## 启动

双击 `start.command`，或者：

```bash
cd ~/Desktop/audiodive
node server/main.mjs --open
```

浏览器会在 ego lite 里打开 http://127.0.0.1:47800 。第一次点“开始”时允许麦克风。按空格开始，连按两下 Esc 结束，M 静音。建议戴耳机。

## 组成

| 部分 | 作用 |
| --- | --- |
| `web/` | 浏览器 OS 页面：顶部语音条、对话、实时动作、标签页、常用网站。麦克风 16 kHz PCM 上行，24 kHz 回放。 |
| `server/main.mjs` | 本地服务（端口 47800）：转发语音到千问 Live，执行模型的函数调用，复杂任务交给后台模型。 |
| `server/prompt.mjs` | 工具定义和提示词。 |
| `bridge/ego-bridge.mjs` | 跑在 ego 里的常驻桥（端口 47811），每个浏览器动作只要几十毫秒。服务会自动启动它，代码改了会自动换新。 |
| `tools/` | 测试工具：`sim-client.mjs` 用合成语音跑端到端测试，`live-probe.mjs`、`fc-probe.mjs` 探测千问 Live 协议。 |

## 配置

`.env.local`（不要提交）：

```
DASHSCOPE_API_KEY=sk-...
WORKSPACE_ID=llm-...
REGION=cn-beijing
# 可选
LIVE_MODEL=qwen-audio-4.0-realtime-preview
VOICE=zhixia
AGENT_MODEL=qwen3.8-flash
```

## 测试

```bash
say -v Tingting -o .cache/b.wav --data-format=LEI16@16000 '在B站搜一下猫咪视频'
# wav 转成裸 PCM 后：
node tools/sim-client.mjs .cache/b.pcm .cache/c.pcm --gap 12 --tail 13
node tools/sim-client.mjs --text '在知乎搜一下怎么学做饭' --gap 0 --tail 20
```

## 千问 Live 的几个坑（实测）

- 全双工模式要一直推音频（静音也要推），否则不出声。
- 同一个函数调用会推两次（`response.output_item.added` 和 `.done`），结果只能交一次。
- 函数结果偶尔会被 `invalid_value` 拒收，被拒后这个调用再也收不进结果；结果超过约 10 秒才交也会被拒。服务遇到这种情况会改用一条“系统通知”文字把结果告诉模型。
- WorkspaceId 是小写 `llm-` 开头。
