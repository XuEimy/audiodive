import AppKit
import Combine

enum AgentScript {
    static let source: String = {
        guard let url = Bundle.main.url(forResource: "agent", withExtension: "js"),
              let s = try? String(contentsOf: url, encoding: .utf8) else { return "" }
        return s
    }()
}

/// One Chrome tab, driven through its DevTools session. Clicks and typing are
/// real input events, the same as a person using Chrome.
@MainActor
final class BrowserTab: ObservableObject, Identifiable {
    let id: String          // Chrome target id
    let label: String       // p1, p2 … for the model
    let sessionId: String
    weak var manager: TabManager?
    let openerId: String?

    @Published var title = ""
    @Published var url: URL?
    @Published var isLoading = false

    // Navigation milestones: actions compare them before and after to see what happened.
    private(set) var navSerial = 0      // main frame started loading
    private(set) var commitSerial = 0   // main frame committed (navigated)
    private(set) var readySerial = 0    // DOMContentLoaded
    private(set) var finishSerial = 0   // load event / stopped loading
    private(set) var errorSerial = 0
    private(set) var lastError: String?

    private var mainFrameId: String?
    private var agentContext: Int?
    private var agentLoadedIn: Int?

    init(id: String, label: String, sessionId: String, openerId: String?, manager: TabManager) {
        self.id = id
        self.label = label
        self.sessionId = sessionId
        self.openerId = openerId
        self.manager = manager
    }

    var currentTitle: String { title.isEmpty ? (url?.host ?? "新标签页") : title }
    var isBlank: Bool { url == nil || url?.scheme == "chrome" || url?.absoluteString == "about:blank" }

    struct Marks { let nav, commit, ready, finish, error: Int }
    var marks: Marks { Marks(nav: navSerial, commit: commitSerial, ready: readySerial, finish: finishSerial, error: errorSerial) }

    func cdp(_ method: String, _ params: [String: Any] = [:], timeout: Double = 8) async throws -> [String: Any] {
        guard let c = manager?.connection else { throw AgentError.message("没有连上 Chrome") }
        return try await c.send(method, params, session: sessionId, timeout: timeout)
    }

    func setup() async {
        _ = try? await cdp("Page.enable")
        _ = try? await cdp("Runtime.enable")
        _ = try? await cdp("Emulation.setFocusEmulationEnabled", ["enabled": true])
        _ = try? await cdp("Page.addScriptToEvaluateOnNewDocument", ["source": AgentScript.source, "worldName": "audiodive", "runImmediately": true])
        await refreshFrameId()
    }

    private func refreshFrameId() async {
        if let tree = try? await cdp("Page.getFrameTree"),
           let frame = (tree["frameTree"] as? [String: Any])?["frame"] as? [String: Any] {
            mainFrameId = frame["id"] as? String
        }
    }

    // MARK: - Navigation

    /// Load a page and wait until it can be read (bounded, so a voice reply is never late).
    func navigate(to target: URL) async throws {
        let m = marks
        lastError = nil
        url = target
        let r: [String: Any]
        do {
            r = try await cdp("Page.navigate", ["url": target.absoluteString], timeout: 6)
        } catch {
            _ = try? await cdp("Page.stopLoading", timeout: 2)
            throw AgentError.message("网页加载超时，网站可能打不开或网络很慢")
        }
        if let e = r["errorText"] as? String, !e.isEmpty { throw AgentError.message(Self.netError(e)) }
        _ = await poll(2.5) { self.readySerial > m.ready || self.finishSerial > m.finish || self.errorSerial > m.error }
        if errorSerial > m.error { throw AgentError.message(Self.netError(lastError ?? "")) }
    }

    /// After a click or key press: if it started a navigation, wait for the new page.
    func settle(from m: Marks) async {
        let started = await poll(0.4) { self.navSerial > m.nav || self.commitSerial > m.commit }
        guard started else { return }
        _ = await poll(5) { self.commitSerial > m.commit || self.errorSerial > m.error }
        _ = await poll(2.5) { self.readySerial > m.ready || self.finishSerial > m.finish || self.errorSerial > m.error }
    }

    func poll(_ seconds: Double, _ cond: @escaping () -> Bool) async -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if cond() { return true }
            try? await Task.sleep(nanoseconds: 30_000_000)
        }
        return cond()
    }

    static func netError(_ e: String) -> String {
        if e.contains("NAME_NOT_RESOLVED") { return "找不到这个网站，网址可能不对" }
        if e.contains("INTERNET_DISCONNECTED") { return "没有网络连接" }
        if e.contains("TIMED_OUT") { return "网页加载超时，网站可能打不开或网络很慢" }
        if e.contains("CERT") || e.contains("SSL") { return "网站的安全连接失败" }
        if e.contains("ABORTED") { return "页面加载被中断了" }
        return "网站打不开（网络或代理连接失败），可以稍后再试或换个网站"
    }

    // MARK: - agent.js

    /// The isolated JavaScript world ("audiodive") of the main frame, with agent.js loaded.
    private func agentWorld() async throws -> Int {
        if agentContext == nil {
            if mainFrameId == nil { await refreshFrameId() }
            guard let frame = mainFrameId else { throw AgentError.message("页面还没准备好") }
            let r = try await cdp("Page.createIsolatedWorld", ["frameId": frame, "worldName": "audiodive"])
            agentContext = r["executionContextId"] as? Int
        }
        guard let ctx = agentContext else { throw AgentError.message("页面还没准备好") }
        if agentLoadedIn != ctx {
            let r = try await cdp("Runtime.evaluate", ["expression": "typeof window.__ad", "contextId": ctx, "returnByValue": true])
            if ((r["result"] as? [String: Any])?["value"] as? String) != "object" {
                _ = try await cdp("Runtime.evaluate", ["expression": AgentScript.source + "\n;true", "contextId": ctx])
            }
            agentLoadedIn = ctx
        }
        return ctx
    }

    /// Call a function of agent.js in the page and return its value.
    @discardableResult
    func agent(_ fn: String, _ args: [String: Any] = [:]) async throws -> Any? {
        let argJSON = String(decoding: try JSONSerialization.data(withJSONObject: args), as: UTF8.self)
        for attempt in 0..<2 {
            do {
                let ctx = try await agentWorld()
                let r = try await cdp("Runtime.evaluate", [
                    "expression": "window.__ad.\(fn)(\(argJSON))", "contextId": ctx,
                    "awaitPromise": true, "returnByValue": true,
                ])
                if let ex = r["exceptionDetails"] as? [String: Any] {
                    let text = ((ex["exception"] as? [String: Any])?["description"] as? String) ?? (ex["text"] as? String) ?? ""
                    if attempt == 0, text.contains("__ad") { agentLoadedIn = nil; continue }
                    throw AgentError.message("页面脚本出错：\(text.prefix(120))")
                }
                return (r["result"] as? [String: Any])?["value"]
            } catch {
                // The page navigated under us: find the new world once.
                if attempt == 0 { agentContext = nil; agentLoadedIn = nil; await refreshFrameId(); continue }
                throw error
            }
        }
        return nil
    }

    // MARK: - Real input

    func mouseClick(x: Double, y: Double) async throws {
        _ = try await cdp("Input.dispatchMouseEvent", ["type": "mouseMoved", "x": x, "y": y])
        _ = try await cdp("Input.dispatchMouseEvent", ["type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1])
        _ = try await cdp("Input.dispatchMouseEvent", ["type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1])
    }

    func insertText(_ text: String) async throws {
        _ = try await cdp("Input.insertText", ["text": text])
    }

    func key(_ k: CDPKey, modifiers: Int = 0) async throws {
        var down: [String: Any] = ["type": k.text == nil ? "rawKeyDown" : "keyDown", "key": k.key, "code": k.code,
                                   "windowsVirtualKeyCode": k.vk, "nativeVirtualKeyCode": k.vk, "modifiers": modifiers]
        if let t = k.text, modifiers & ~8 == 0 { down["text"] = t; down["unmodifiedText"] = t }
        if modifiers & 4 != 0, let cmd = k.macCommand { down["commands"] = [cmd] }
        _ = try await cdp("Input.dispatchKeyEvent", down)
        _ = try await cdp("Input.dispatchKeyEvent", ["type": "keyUp", "key": k.key, "code": k.code,
                                                    "windowsVirtualKeyCode": k.vk, "nativeVirtualKeyCode": k.vk, "modifiers": modifiers])
    }

    func goBack() async throws {
        let h = try await cdp("Page.getNavigationHistory")
        guard let i = h["currentIndex"] as? Int, let entries = h["entries"] as? [[String: Any]], i > 0,
              let id = entries[i - 1]["id"] as? Int else { throw AgentError.message("已经是第一页了，没法再返回") }
        _ = try await cdp("Page.navigateToHistoryEntry", ["entryId": id])
    }

    func screenshot() async throws -> Data {
        let r = try await cdp("Page.captureScreenshot", ["format": "jpeg", "quality": 70])
        guard let b64 = r["data"] as? String, let d = Data(base64Encoded: b64) else { throw AgentError.message("截图失败") }
        return d
    }

    /// Wait until the document is parsed (works even if its events fired before we attached).
    func waitReady(_ seconds: Double) async {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if errorSerial > 0 { return }
            let r = try? await cdp("Runtime.evaluate", ["expression": "location.href + ' ' + document.readyState", "returnByValue": true], timeout: 1)
            #if DEBUG
            NSLog("audiodive waitReady %@ %@", label, "\(((r?["result"] as? [String: Any])?["value"] as? String) ?? "nil")")
            #endif
            if let v = (r?["result"] as? [String: Any])?["value"] as? String,
               !v.hasPrefix("about:blank"), v.hasSuffix("interactive") || v.hasSuffix("complete") { return }
            try? await Task.sleep(nanoseconds: 80_000_000)
        }
    }

    func visibility() async -> String? {
        let r = try? await cdp("Runtime.evaluate", ["expression": "document.visibilityState", "returnByValue": true], timeout: 1.5)
        return (r?["result"] as? [String: Any])?["value"] as? String
    }

    // MARK: - Events (routed here by TabManager)

    func handle(_ method: String, _ p: [String: Any]) {
        switch method {
        case "Page.frameStartedLoading":
            if p["frameId"] as? String == mainFrameId || mainFrameId == nil { navSerial += 1; isLoading = true }
        case "Page.frameStoppedLoading":
            if p["frameId"] as? String == mainFrameId { finishSerial += 1; isLoading = false }
        case "Page.frameNavigated":
            guard let f = p["frame"] as? [String: Any], f["parentId"] == nil else { return }
            mainFrameId = f["id"] as? String
            if let u = f["unreachableUrl"] as? String {
                lastError = "页面打不开：\(u)"
                errorSerial += 1
            } else {
                commitSerial += 1
            }
        case "Page.domContentEventFired":
            readySerial += 1
        case "Page.loadEventFired":
            finishSerial += 1
            isLoading = false
        case "Runtime.executionContextCreated":
            guard let c = p["context"] as? [String: Any], c["name"] as? String == "audiodive",
                  let aux = c["auxData"] as? [String: Any], let fid = aux["frameId"] as? String else { return }
            if mainFrameId == nil || fid == mainFrameId {
                mainFrameId = fid
                agentContext = c["id"] as? Int
            }
        case "Runtime.executionContextDestroyed":
            if p["executionContextId"] as? Int == agentContext { agentContext = nil }
        case "Runtime.executionContextsCleared":
            agentContext = nil
            agentLoadedIn = nil
        default:
            break
        }
    }
}

/// A key the DevTools protocol understands.
struct CDPKey {
    let key: String, code: String, vk: Int
    var text: String? = nil
    var macCommand: String? = nil

    static func named(_ name: String) -> CDPKey? {
        switch name.lowercased() {
        case "enter", "return": return CDPKey(key: "Enter", code: "Enter", vk: 13, text: "\r")
        case "escape", "esc": return CDPKey(key: "Escape", code: "Escape", vk: 27)
        case "tab": return CDPKey(key: "Tab", code: "Tab", vk: 9)
        case "backspace": return CDPKey(key: "Backspace", code: "Backspace", vk: 8)
        case "delete": return CDPKey(key: "Delete", code: "Delete", vk: 46)
        case "space", " ": return CDPKey(key: " ", code: "Space", vk: 32, text: " ")
        case "arrowup", "up": return CDPKey(key: "ArrowUp", code: "ArrowUp", vk: 38)
        case "arrowdown", "down": return CDPKey(key: "ArrowDown", code: "ArrowDown", vk: 40)
        case "arrowleft", "left": return CDPKey(key: "ArrowLeft", code: "ArrowLeft", vk: 37)
        case "arrowright", "right": return CDPKey(key: "ArrowRight", code: "ArrowRight", vk: 39)
        case "pageup": return CDPKey(key: "PageUp", code: "PageUp", vk: 33)
        case "pagedown": return CDPKey(key: "PageDown", code: "PageDown", vk: 34)
        case "home": return CDPKey(key: "Home", code: "Home", vk: 36)
        case "end": return CDPKey(key: "End", code: "End", vk: 35)
        default: break
        }
        guard name.count == 1, let c = name.lowercased().first else { return nil }
        if c.isLetter, c.isASCII {
            let up = String(c).uppercased()
            let cmd: [Character: String] = ["a": "selectAll", "c": "copy", "v": "paste", "x": "cut", "z": "undo"]
            return CDPKey(key: String(c), code: "Key" + up, vk: Int(up.unicodeScalars.first!.value), text: String(c), macCommand: cmd[c])
        }
        if c.isNumber, c.isASCII {
            return CDPKey(key: String(c), code: "Digit\(c)", vk: Int(String(c).unicodeScalars.first!.value), text: String(c))
        }
        return CDPKey(key: String(c), code: "", vk: 0, text: String(c))
    }
}
