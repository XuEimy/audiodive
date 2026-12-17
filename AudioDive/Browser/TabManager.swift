import AppKit
import Combine

/// The tabs of AudioDive's Chrome, followed live over DevTools.
@MainActor
final class TabManager: ObservableObject {
    enum Status: Equatable { case idle, connecting, connected, failed(String) }

    @Published private(set) var tabs: [BrowserTab] = []
    @Published private(set) var currentID: String?
    @Published private(set) var status: Status = .idle
    /// Bumped when a tab's title/address changes, for the UI.
    @Published private(set) var revision = 0

    private(set) var connection: CDPConnection?
    private var connecting: Task<Void, Error>?
    private var attaching = Set<String>()
    private var counter = 0

    var current: BrowserTab? { tabs.first { $0.id == currentID } ?? tabs.last }
    var isConnected: Bool { connection?.isOpen == true }

    // MARK: - Connection

    /// Start (or find) our Chrome and follow its tabs. `frame` is where the
    /// Chrome window should go, in screen coordinates with the origin at top-left.
    func connect(frame: CGRect? = nil, startURL: String? = nil) async throws {
        if isConnected { return }
        if let connecting { return try await connecting.value }
        let task = Task { @MainActor in
            status = .connecting
            do {
                let url = try await Chrome.endpoint(startURL: startURL, frame: frame)
                let c = CDPConnection()
                c.onEvent = { [weak self] m, p, s in self?.event(m, p, s) }
                c.onClose = { [weak self, weak c] in
                    guard let self, self.connection === c else { return }
                    self.connection = nil
                    self.tabs.removeAll()
                    self.attaching.removeAll()
                    self.status = .idle
                }
                try await c.connect(url)
                connection = c
                _ = try await c.send("Target.setDiscoverTargets", ["discover": true])
                // Existing tabs arrive as targetCreated events; give them a moment.
                for _ in 0..<40 where tabs.isEmpty {
                    try await Task.sleep(nanoseconds: 50_000_000)
                }
                status = .connected
            } catch {
                status = .failed((error as? AgentError)?.localizedDescription ?? error.localizedDescription)
                throw error
            }
        }
        connecting = task
        defer { connecting = nil }
        try await task.value
    }

    func disconnect() {
        connection?.close()
    }

    private func event(_ method: String, _ p: [String: Any], _ sessionId: String?) {
        if let sid = sessionId {
            tabs.first { $0.sessionId == sid }?.handle(method, p)
            return
        }
        switch method {
        case "Target.targetCreated":
            if let info = p["targetInfo"] as? [String: Any] { Task { await attach(info) } }
        case "Target.targetInfoChanged":
            guard let info = p["targetInfo"] as? [String: Any], let id = info["targetId"] as? String,
                  let t = tabs.first(where: { $0.id == id }) else { return }
            t.title = info["title"] as? String ?? t.title
            if let u = info["url"] as? String { t.url = URL(string: u) }
            revision += 1
        case "Target.targetDestroyed":
            if let id = p["targetId"] as? String { removeTab(id) }
        case "Target.detachedFromTarget":
            if let sid = p["sessionId"] as? String, let t = tabs.first(where: { $0.sessionId == sid }) { removeTab(t.id) }
        default:
            break
        }
    }

    private func attach(_ info: [String: Any]) async {
        guard info["type"] as? String == "page", let id = info["targetId"] as? String,
              !(info["url"] as? String ?? "").hasPrefix("devtools://"),
              !attaching.contains(id), !tabs.contains(where: { $0.id == id }), let c = connection else { return }
        attaching.insert(id)
        defer { attaching.remove(id) }
        guard let r = try? await c.send("Target.attachToTarget", ["targetId": id, "flatten": true]),
              let sid = r["sessionId"] as? String else { return }
        counter += 1
        let t = BrowserTab(id: id, label: "p\(counter)", sessionId: sid, openerId: info["openerId"] as? String, manager: self)
        t.title = info["title"] as? String ?? ""
        if let u = info["url"] as? String { t.url = URL(string: u) }
        tabs.append(t)
        if currentID == nil || t.openerId != nil { currentID = t.id }
        revision += 1
        await t.setup()
    }

    private func removeTab(_ id: String) {
        tabs.removeAll { $0.id == id }
        if currentID == id { currentID = tabs.last?.id }
        revision += 1
    }

    // MARK: - Tabs

    /// The tab the user is looking at (the visible one), connecting first if needed.
    func activeTab() async throws -> BrowserTab {
        try await connect()
        if tabs.count > 1 {
            await withTaskGroup(of: (String, String?).self) { g in
                for t in tabs { g.addTask { @MainActor in (t.id, await t.visibility()) } }
                for await (id, v) in g where v == "visible" { currentID = id }
            }
        }
        if let t = current { return t }
        return try await newTab(url: nil)
    }

    @discardableResult
    func newTab(url: URL?) async throws -> BrowserTab {
        try await connect()
        guard let c = connection else { throw AgentError.message("没有连上 Chrome") }
        let r = try await c.send("Target.createTarget", ["url": url?.absoluteString ?? "about:blank"])
        guard let id = r["targetId"] as? String else { throw AgentError.message("新标签页没开成") }
        for _ in 0..<60 {
            if let t = tabs.first(where: { $0.id == id }) { currentID = id; return t }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        throw AgentError.message("新标签页没开成")
    }

    func select(_ tab: BrowserTab) async {
        currentID = tab.id
        _ = try? await connection?.send("Target.activateTarget", ["targetId": tab.id])
        revision += 1
    }

    func close(_ tab: BrowserTab) async {
        _ = try? await connection?.send("Target.closeTarget", ["targetId": tab.id])
    }

    func tab(label: String) -> BrowserTab? {
        let l = label.lowercased().trimmingCharacters(in: .whitespaces)
        return tabs.first { $0.label == l || $0.label == "p" + l }
    }

    // MARK: - Window

    /// Chrome's window frame (top-left origin), for docking the AudioDive panel.
    func windowBounds() async -> (id: Int, frame: CGRect, state: String)? {
        guard let c = connection, let t = current ?? tabs.first,
              let r = try? await c.send("Browser.getWindowForTarget", ["targetId": t.id], timeout: 2),
              let id = r["windowId"] as? Int, let b = r["bounds"] as? [String: Any] else { return nil }
        let f = CGRect(x: b["left"] as? Double ?? 0, y: b["top"] as? Double ?? 0,
                       width: b["width"] as? Double ?? 0, height: b["height"] as? Double ?? 0)
        return (id, f, b["windowState"] as? String ?? "normal")
    }

    func setWindow(_ id: Int, frame: CGRect) async {
        _ = try? await connection?.send("Browser.setWindowBounds", ["windowId": id, "bounds": [
            "left": Int(frame.minX), "top": Int(frame.minY), "width": Int(frame.width), "height": Int(frame.height), "windowState": "normal",
        ]])
    }
}
