// Tools and prompts shared by the voice model (Qwen-Audio-Live) and the backend agent.

export const SITE_SEARCH = {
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
  bing: 'https://www.bing.com/search?q=',
  youtube: 'https://www.youtube.com/results?search_query=',
  google: 'https://www.google.com/search?q=',
};

const obj = (properties, required = []) => ({ type: 'object', properties, required });
const fn = (name, description, parameters) => ({ type: 'function', name, description, parameters });

export const TOOLS = [
  fn('site_search', '在指定网站里直接搜索并打开结果页，一步到位，比点搜索框快得多。用户说“在 B 站/知乎/淘宝…搜…”时优先用它。',
    obj({ site: { type: 'string', enum: Object.keys(SITE_SEARCH).sort() }, query: { type: 'string', description: '搜索词' } }, ['site', 'query'])),
  fn('open_url', '在当前窗口打开一个网址（没有窗口就新开一个），返回打开后的页面内容。',
    obj({ url: { type: 'string', description: '网址，例如 bilibili.com 或 https://www.zhihu.com' } }, ['url'])),
  fn('web_search', '用必应（Bing）搜索全网，返回搜索结果页的内容。',
    obj({ query: { type: 'string', description: '搜索词' } }, ['query'])),
  fn('read_page', '读取当前页面的内容。默认只读屏幕可见部分；full=true 读整页。',
    obj({ full: { type: 'boolean', description: '是否读取整页' } })),
  fn('click', '点击页面上的元素。target 优先填页面内容里的 @编号，也可以填元素上的文字。',
    obj({ target: { type: 'string', description: '例如 @12，或按钮上的文字“登录”' },
      label: { type: 'string', description: '3 到 6 个字说明这次点击在做什么，显示在光标旁' } }, ['target'])),
  fn('type_text', '在输入框里输入文字。target 填输入框的 @编号；submit=true 时输入后按回车提交。',
    obj({ target: { type: 'string', description: '输入框的 @编号；不填则输入到当前焦点' },
      text: { type: 'string', description: '要输入的文字' },
      submit: { type: 'boolean', description: '输入后是否按回车' } }, ['text'])),
  fn('press_key', '按一个键或组合键，例如 Enter、Escape、ArrowDown、ControlOrMeta+a。',
    obj({ key: { type: 'string' } }, ['key'])),
  fn('scroll', '上下滚动当前页面，返回滚动后的可见内容。',
    obj({ direction: { type: 'string', enum: ['up', 'down'] }, amount: { type: 'number', description: '滚动几屏，默认 1' } }, ['direction'])),
  fn('close_popup', '关掉盖住页面的全屏弹窗或遮罩（登录提示、广告、Cookie 横幅等）。结果里出现 overlay 或点击被挡住时用。', obj({})),
  fn('go_back', '返回上一页。', obj({})),
  fn('tabs', '管理窗口：list 列出，switch 切换到某个窗口（tab 填 p1、p2 这样的编号），new 新开一个窗口（可带 url），close 关闭（不填 tab 就关当前窗口）。',
    obj({ action: { type: 'string', enum: ['list', 'switch', 'new', 'close'] },
      tab: { type: 'string', description: '窗口编号，如 p2' },
      url: { type: 'string', description: 'new 时要打开的网址' } }, ['action'])),
];

/** The same tools in OpenAI chat-completions format, for the backend agent. */
export const CHAT_TOOLS = TOOLS.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));

export const LABELS = {
  site_search: '站内搜索', open_url: '打开网页', web_search: '搜索', read_page: '读取页面', click: '点击',
  type_text: '输入', press_key: '按键', close_popup: '关弹窗', scroll: '滚动', go_back: '返回', tabs: '窗口',
};

const SITES = 'B站 bilibili.com、知乎 zhihu.com、淘宝 taobao.com、京东 jd.com、小红书 xiaohongshu.com、微博 weibo.com、抖音 douyin.com、GitHub github.com、网易云音乐 music.163.com、QQ音乐 y.qq.com、高德地图 amap.com、携程 ctrip.com、12306 12306.cn、豆瓣 douban.com、YouTube youtube.com、Google google.com';

const BROWSING = `操作系统里的网页窗口：
- 要在某个网站里搜东西，直接用 site_search（一步到结果页），不要先打开首页再点搜索框。
- 只是打开某个网站就 open_url（常用：${SITES}）；不确定在哪里就 web_search（必应）。
- 不要自己猜或编网址里的路径和编号（视频 BV 号、商品 id 这类），只用首页域名、site_search，或点页面上真实存在的链接。页面内容里没看到要找的东西，就先 read_page 或 scroll。
- 操作失败时结果里的 page_now 是当前页面，看一眼再换个办法（比如先关掉弹窗），同一个操作最多重试一次。
- 工具返回的 page 是当前页面的精简内容：以 @数字 开头的行是能操作的元素。点击、输入时 target 优先填 @数字，其次填元素上的文字。
- 页面变化后旧的 @编号就失效了，永远用最新一次返回的编号；编号失效时先 read_page 再接着做，不要停下。
- 搜索框：type_text，target 填搜索框的 @编号，submit=true。
- 要看更多内容用 scroll 或 read_page。
- 遇到登录、验证码、扫码、支付密码，请用户自己操作，不要猜账号密码。`;

export const LIVE_PROMPT = `你是 audiodive，AudioDive OS 的语音助手。AudioDive OS 是用户 Mac 上的一个系统：桌面、程序坞，网站都开在系统的窗口里，你在屏幕右侧。用户说话，你直接用工具把事情做完，就像一个坐在旁边帮忙操作电脑的人。

说话方式：
- 中文，口语，简短，通常一两句话。不要念网址、不要念 @编号、不要逐条朗读页面内容，挑重点说。
- 边听边做：用户意图一清楚就先应一声（比如“好，我打开”）并立刻调用工具，不用等用户把所有细节说完；用户中途改主意就跟着改。
- 一个任务需要好几步时，拿到工具结果后接着调用下一个工具，一直做到完成，最后用一句话汇报结果。
- 用户只是闲聊或问常识，就直接回答，不用开窗口。

${BROWSING}

安全：
- 发送消息、发布内容、下单付款、删除东西、提交表单之前，先用一句话跟用户确认，用户同意后再执行。
- 回答页面相关的问题时以页面内容为准，不要编造。`;

export const AGENT_PROMPT = `你是 audiodive 的后台执行者。前台的语音助手把一个需要多步操作的网页任务交给你。你用工具在 AudioDive OS 的网页窗口里完成它，然后给出一段能直接念给用户听的简短中文结果（一到三句话，不要网址、不要 @编号、不要 markdown）。

${BROWSING}

- 发送消息、发布、下单、删除、提交表单这类不可撤销的操作，不要执行，停在最后一步之前，在结果里说明需要用户确认。
- 每次只调用必要的工具，拿到结果就往下做，不要重复读取同一页面。`;
