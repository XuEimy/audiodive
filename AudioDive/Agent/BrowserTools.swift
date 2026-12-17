import AppKit

struct ToolOutcome {
    var ok: Bool
    var ms: Int
    var result: [String: Any] = [:]
    var error: String?
    var pageNow: String?

    /// What the model gets back.
    var json: String {
        let o: [String: Any] = ok ? result : ["error": error ?? "操作没有成功", "page_now": pageNow ?? ""]
        return (try? JSONSerialization.data(withJSONObject: o)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
    }
}

/// The browser actions the voice model can call. Every action returns the page
/// as it is afterwards, so the model can chain the next step.
@MainActor
final class BrowserTools {
    let browser: TabManager
    private var chain: Task<Void, Never>?

    init(browser: TabManager) { self.browser = browser }

    static let siteSearch: [String: String] = [
        "bilibili": "https://search.bilibili.com/all?keyword=",
        "zhihu": "https://www.zhihu.com/search?type=content&q=",
        "xiaohongshu": "https://www.xiaohongshu.com/search_result?keyword=",
        "weibo": "https://s.weibo.com/weibo?q=",
        "douyin": "https://www.douyin.com/search/",
        "taobao": "https://s.taobao.com/search?q=",
        "jd": "https://search.jd.com/Search?enc=utf-8&keyword=",
        "douban": "https://www.douban.com/search?q=",
        "github": "https://github.com/search?type=repositories&q=",
        "music163": "https://music.163.com/#/search/m/?type=1&s=",
        "amap": "https://www.amap.com/search?query=",
        "baidu": "https://www.baidu.com/s?wd=",
        "bing": "https://www.bing.com/search?q=",
        "youtube": "https://www.youtube.com/results?search_query=",
        "google": "https://www.google.com/search?q=",
    ]

    /// One action at a time: two navigations racing on one page confuse both.
    func run(_ name: String, _ args: [String: Any]) async -> ToolOutcome {
        let previous = chain
        let task = Task { @MainActor () -> ToolOutcome in
            await previous?.value
            return await self.execute(name, args)
        }
        chain = Task { _ = await task.value }
        return await task.value
    }

    private func execute(_ name: String, _ args: [String: Any]) async -> ToolOutcome {
        let t0 = Date()
        let ms = { Int(Date().timeIntervalSince(t0) * 1000) }
        do {
            let r = try await dispatch(name, args)
            return ToolOutcome(ok: true, ms: ms(), result: r)
        } catch {
            var pageNow: String?
            if name != "read_page", let t = browser.current, !t.isBlank {
                pageNow = (try? await state(t))?["page"] as? String
            }
            return ToolOutcome(ok: false, ms: ms(), error: Self.friendly(error), pageNow: pageNow)
        }
    }

    private func dispatch(_ name: String, _ a: [String: Any]) async throws -> [String: Any] {
        func str(_ k: String) -> String { (a[k] as? String) ?? (a[k].map { "\($0)" } ?? "") }
        func bool(_ k: String) -> Bool { (a[k] as? Bool) ?? ((a[k] as? String) == "true") }
        switch name {
        case "site_search":
            guard let base = Self.siteSearch[str("site").lowercased()] else {
                throw AgentError.message("不支持这个网站，可用：" + Self.siteSearch.keys.sorted().joined(separator: ", "))
            }
            return try await open(base + encode(str("query")))
        case "open_url":
            return try await open(str("url"))
        case "web_search":
            // Google often answers proxy IPs with a CAPTCHA page; Bing doesn't.
            return try await open("https://www.bing.com/search?q=" + encode(str("query")))
        case "read_page":
            return try await state(browser.activeTab(), full: bool("full"))
        case "click":
            return try await click(str("target"), label: a["label"] as? String)
        case "type_text":
            let target = (a["target"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            return try await type(target: target, text: str("text"), submit: bool("submit"))
        case "press_key":
            return try await press(str("key"))
        case "scroll":
            let t = try await browser.activeTab()
            let amount = (a["amount"] as? Double) ?? Double(str("amount")) ?? 1
            let k = (str("direction") == "up" ? -1.0 : 1.0) * max(0.2, amount)
            try await t.agent("scrollPage", ["k": k])
            try? await Task.sleep(nanoseconds: 150_000_000)
            return try await state(t)
        case "close_popup":
            let t = try await browser.activeTab()
            if let esc = CDPKey.named("Escape") { try? await t.key(esc) }
            let n = (try await t.agent("hideOverlay") as? Int) ?? 0
            var s = try await state(t)
            s["note"] = n > 0 ? "已关掉 \(n) 个遮挡层" : "没找到大的弹窗，已按 Esc"
            return s
        case "go_back":
            let t = try await browser.activeTab()
            let m = t.marks
            try await t.goBack()
            await t.settle(from: m)
            return try await state(t)
        case "tabs":
            return try await tabs(action: str("action"), label: str("tab"), url: str("url"))
        default:
            throw AgentError.message("未知操作：\(name)")
        }
    }

    // MARK: - Actions

    private func encode(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=?#"))) ?? s
    }

    private func open(_ raw: String) async throws -> [String: Any] {
        var s = raw.trimmingCharacters(in: .whitespaces)
        if !s.contains("://") { s = "https://" + s }
        guard let url = URL(string: s) else { throw AgentError.message("网址不对：\(raw)") }
        let t = try await browser.activeTab()
        try await t.navigate(to: url)
        // Google's "unusual traffic" CAPTCHA: redo the same query on Bing.
        if t.url?.absoluteString.contains("google.com/sorry") == true,
           let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?
               .queryItems?.first(where: { $0.name == "q" })?.value,
           let bing = URL(string: "https://www.bing.com/search?q=" + encode(q)) {
            try await t.navigate(to: bing)
            var s = try await state(t)
            s["note"] = "Google 要求人机验证，已改用必应搜索"
            return s
        }
        return try await state(t)
    }

    private func resolve(_ t: BrowserTab, _ target: String) async throws -> Int {
        let s = target.trimmingCharacters(in: .whitespaces)
        let digits = s.hasPrefix("@") ? String(s.dropFirst()) : s
        if let n = Int(digits) { return n }
        let text = s.hasPrefix("text=") ? String(s.dropFirst(5)) : s
        if let n = try await t.agent("findText", ["text": text]) as? Int { return n }
        throw AgentError.message("页面上没找到“\(text)”，先 read_page 看看")
    }

    private func prepare(_ t: BrowserTab, _ ref: Int) async throws -> [String: Any] {
        var info = try await t.agent("prepare", ["ref": ref]) as? [String: Any] ?? [:]
        if info["error"] != nil { throw AgentError.message("页面上找不到 @\(ref)，编号可能已经失效，先 read_page") }
        if info["covered"] as? Bool == true, info["href"] == nil {
            try await t.agent("hideOverlay")
            info = try await t.agent("prepare", ["ref": ref]) as? [String: Any] ?? info
        }
        return info
    }

    private func click(_ target: String, label: String?) async throws -> [String: Any] {
        let t = try await browser.activeTab()
        let before = Set(browser.tabs.map(\.id))
        let ref = try await resolve(t, target)
        let info = try await prepare(t, ref)

        // A link under a login wall or popup: open its address directly.
        if info["covered"] as? Bool == true, let href = info["href"] as? String, let url = URL(string: href) {
            if info["blank"] as? Bool == true {
                let nt = try await browser.newTab(url: url)
                await browser.select(nt)
                await nt.waitReady(8)
                var s = try await state(nt); s["note"] = "在新标签页打开了"
                return s
            }
            try await t.navigate(to: url)
            var s = try await state(t); s["note"] = "链接被弹窗挡住了，已直接打开它的地址"
            return s
        }
        let x = (info["x"] as? Double) ?? 0, y = (info["y"] as? Double) ?? 0
        let m = t.marks
        try? await t.agent("cursor", ["x": x, "y": y, "label": label ?? ""])
        try? await Task.sleep(nanoseconds: 120_000_000)
        do { try await t.mouseClick(x: x, y: y) } catch { try await t.agent("jsClick", ["ref": ref]) }
        #if DEBUG
        NSLog("audiodive click dispatched")
        #endif
        await t.settle(from: m)
        #if DEBUG
        NSLog("audiodive click settled, tabs=%d", browser.tabs.count)
        #endif
        return try await follow(from: t, before: before)
    }

    private func type(target: String?, text: String, submit: Bool) async throws -> [String: Any] {
        let t = try await browser.activeTab()
        var ref: Int?
        if let target {
            let r = try await resolve(t, target)
            ref = r
            let info = try await prepare(t, r)
            let x = (info["x"] as? Double) ?? 0, y = (info["y"] as? Double) ?? 0
            try? await t.agent("cursor", ["x": x, "y": y, "label": "输入"])
            try? await t.mouseClick(x: x, y: y)
            try? await Task.sleep(nanoseconds: 60_000_000)
            try await t.agent("focusAndClear", ["ref": r])
        }
        try await t.insertText(text)
        let typed = (try? await t.agent("focusedHas", ["text": text]) as? Bool) ?? false
        if !typed, let ref { try await t.agent("setValue", ["ref": ref, "text": text]) }
        guard submit else { return try await state(t) }

        let before = Set(browser.tabs.map(\.id))
        let m = t.marks
        if let enter = CDPKey.named("Enter") { try await t.key(enter) }
        let started = await t.poll(0.5) { t.navSerial > m.nav || self.browser.tabs.count > before.count }
        if !started, let ref { _ = try? await t.agent("submitForm", ["ref": ref]) }
        await t.settle(from: m)
        return try await follow(from: t, before: before)
    }

    private func press(_ combo: String) async throws -> [String: Any] {
        let t = try await browser.activeTab()
        var mods = 0
        var name = combo
        let parts = combo.split(separator: "+").map(String.init)
        if parts.count > 1 {
            name = parts.last!
            for p in parts.dropLast() {
                switch p.lowercased() {
                case "controlormeta", "meta", "cmd", "command": mods |= 4
                case "control", "ctrl": mods |= 2
                case "alt", "option": mods |= 1
                case "shift": mods |= 8
                default: break
                }
            }
        }
        guard let k = CDPKey.named(name) else { throw AgentError.message("不认识的按键：\(combo)") }
        let before = Set(browser.tabs.map(\.id))
        let m = t.marks
        try await t.key(k, modifiers: mods)
        await t.settle(from: m)
        return try await follow(from: t, before: before)
    }

    private func tabs(action: String, label: String, url: String) async throws -> [String: Any] {
        try await browser.connect()
        switch action {
        case "new":
            let nt = try await browser.newTab(url: nil)
            await browser.select(nt)
            if !url.isEmpty { return try await open(url) }
            return try await state(nt)
        case "switch":
            guard let t = browser.tab(label: label) else { throw AgentError.message("没有标签 \(label)") }
            await browser.select(t)
            return try await state(t)
        case "close":
            if let t = browser.tab(label: label) { await browser.close(t) }
        default: break
        }
        _ = try? await browser.activeTab()
        let list: [[String: Any]] = browser.tabs.map {
            ["tab": $0.label, "title": $0.currentTitle, "url": $0.url?.absoluteString ?? "", "current": $0.id == browser.currentID]
        }
        return ["tabs": list]
    }

    /// If the action opened a new tab, continue there.
    private func follow(from t: BrowserTab, before: Set<String>) async throws -> [String: Any] {
        if let nt = browser.tabs.first(where: { !before.contains($0.id) }) {
            await browser.select(nt)
            await nt.waitReady(6)
            var s = try await state(nt); s["note"] = "打开了新标签页，已切换过去"
            return s
        }
        return try await state(t)
    }

    /// The page as the model sees it.
    func state(_ t: BrowserTab, full: Bool = false) async throws -> [String: Any] {
        guard !t.isBlank, let url = t.url else {
            return ["tab": t.label, "title": "新标签页", "url": "", "page": "（空白的新标签页）"]
        }
        let r = try await t.agent("snapshot", ["full": full, "max": full ? 6000 : 2200]) as? [String: Any] ?? [:]
        if let title = r["title"] as? String, !title.isEmpty { t.title = title }
        var page = "[\(t.label) \"\(t.currentTitle)\"]\n" + ((r["text"] as? String) ?? "")
        if r["truncated"] as? Bool == true { page += "\n…（还有更多：scroll 往下看，或 read_page full=true）" }
        var s: [String: Any] = ["tab": t.label, "title": t.currentTitle, "url": url.absoluteString, "page": page]
        if r["overlay"] as? Bool == true {
            s["overlay"] = "页面上有全屏弹窗或遮罩（多半是登录提示）。点链接会自动绕过，挡住其他操作时用 close_popup。这是内部信息，不用跟用户提"
        }
        return s
    }

    static func friendly(_ error: Error) -> String {
        if let a = error as? AgentError { return a.localizedDescription }
        let s = error.localizedDescription
        return s.range(of: "\\p{Han}", options: .regularExpression) != nil ? String(s.prefix(160)) : "操作没有成功"
    }
}
