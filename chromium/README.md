# AudioDive 内核（Chromium 159 一次性分叉）

AudioDive.app 是我们自己编译的 Chromium。打开就进入全屏的 **AudioDive OS**（桌面、程序坞、窗口、右侧语音助手），没有 Chrome 的界面，也没有可见的插件。

- 基线：Chromium `159.0.8154.59`（提交 `feb46ee8`）
- 一次性分叉，不跟随 Chrome 更新

## 三步

```bash
chromium/fetch.sh     # 拉源码（无历史，约 30 GB）+ runhooks，日志 fetch.log
chromium/build.sh     # 打补丁 + 编译 Release arm64（带 H.264/AAC），日志 build.log
chromium/package.sh   # 装上 OS、图标，签名 → build/AudioDive.app
```

`chromium/chain.sh` 会等 fetch 结束后自动跑 build 和 package。

## 补丁（`patches/audiodive.patch`，每处都带 `AudioDive:` 注释）

| 文件 | 作用 |
|---|---|
| `chrome/app/theme/chromium/BRANDING` | 产品名 AudioDive，bundle id `app.audiodive.AudioDive` |
| `chrome/common/chrome_paths_mac.mm` | 用户数据放在 `~/Library/Application Support/AudioDive` |
| `chrome/app/chrome_main_delegate.cc` | 启动不开默认浏览器窗口（由 OS 自己开全屏窗口）；不显示「正在调试」提示条；媒体可自动播放 |
| `chrome/browser/extensions/component_loader.{h,cc}` | 把 AudioDive OS 作为内置组件加载：开发时用 `--audiodive-os-dir=<目录>`，否则从 `AudioDive.app/Contents/Resources/audiodive_os` 加载 |
| `chrome/browser/extensions/api/tabs/windows_api.cc` | OS 自己的窗口不显示地址栏 |
| `chrome/browser/chrome_content_browser_client.cc`、`chrome/browser/net/profile_network_context_service.cc`、`services/network/cookie_settings.cc` | OS 窗口里的网页照常带 SameSite cookie（不然很多网站登录会丢） |

内置 OS 的扩展 ID 固定为 `cojdcogigbdblakjjnedeefhepbneami`。它由 `browser/extension/manifest.json` 里的 `key` 决定；私钥 `patches/os_key.pem` 不进 git。

## 开发

不用重新编译就能改 OS：

```bash
build/AudioDive.app/Contents/MacOS/AudioDive --audiodive-os-dir=$PWD/browser/extension
```

要打开一个普通浏览器窗口来排查问题，加上 `--audiodive-browser-window`。
