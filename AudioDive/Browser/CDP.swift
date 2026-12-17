import Foundation

enum AgentError: LocalizedError {
    case message(String)
    var errorDescription: String? { if case .message(let s) = self { return s }; return nil }
}

/// One WebSocket to Chrome's browser-level DevTools endpoint. Tabs are reached
/// through flattened target sessions (each command carries a sessionId).
@MainActor
final class CDPConnection: NSObject, URLSessionWebSocketDelegate {
    var onEvent: ((_ method: String, _ params: [String: Any], _ sessionId: String?) -> Void)?
    var onClose: (() -> Void)?
    private(set) var isOpen = false

    private var session: URLSession!
    private var task: URLSessionWebSocketTask?
    private var nextId = 1
    private var pending: [Int: CheckedContinuation<[String: Any], Error>] = [:]

    func connect(_ url: URL) async throws {
        session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)
        let t = session.webSocketTask(with: url)
        t.maximumMessageSize = 64 * 1024 * 1024
        task = t
        t.resume()
        isOpen = true
        receive(t)
        _ = try await send("Browser.getVersion", timeout: 5)
    }

    private func receive(_ t: URLSessionWebSocketTask) {
        t.receive { [weak self] result in
            MainActor.assumeIsolated {
                guard let self, self.task === t else { return }
                switch result {
                case .success(let msg):
                    var data: Data?
                    switch msg {
                    case .string(let s): data = Data(s.utf8)
                    case .data(let d): data = d
                    @unknown default: break
                    }
                    if let data, let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] { self.dispatch(o) }
                    self.receive(t)
                case .failure:
                    self.closed()
                }
            }
        }
    }

    private func dispatch(_ o: [String: Any]) {
        if let id = o["id"] as? Int {
            guard let c = pending.removeValue(forKey: id) else { return }
            if let err = o["error"] as? [String: Any] {
                c.resume(throwing: AgentError.message("页面没有响应（\(err["message"] as? String ?? "错误")）"))
            } else {
                c.resume(returning: o["result"] as? [String: Any] ?? [:])
            }
        } else if let method = o["method"] as? String {
            onEvent?(method, o["params"] as? [String: Any] ?? [:], o["sessionId"] as? String)
        }
    }

    func send(_ method: String, _ params: [String: Any] = [:], session sid: String? = nil, timeout: Double = 8) async throws -> [String: Any] {
        guard isOpen, let task else { throw AgentError.message("没有连上 Chrome") }
        let id = nextId
        nextId += 1
        var msg: [String: Any] = ["id": id, "method": method, "params": params]
        if let sid { msg["sessionId"] = sid }
        let text = String(decoding: try JSONSerialization.data(withJSONObject: msg), as: UTF8.self)
        return try await withCheckedThrowingContinuation { cont in
            pending[id] = cont
            task.send(.string(text)) { [weak self] err in
                guard let err else { return }
                MainActor.assumeIsolated { self?.pending.removeValue(forKey: id)?.resume(throwing: err) }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in
                self?.pending.removeValue(forKey: id)?.resume(throwing: AgentError.message("页面没有响应，可能卡住了"))
            }
        }
    }

    func close() {
        task?.cancel(with: .normalClosure, reason: nil)
        closed()
    }

    private func closed() {
        guard isOpen else { return }
        isOpen = false
        task = nil
        let p = pending
        pending.removeAll()
        p.values.forEach { $0.resume(throwing: AgentError.message("和 Chrome 的连接断开了")) }
        onClose?()
    }

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                                didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        MainActor.assumeIsolated { self.closed() }
    }
}
