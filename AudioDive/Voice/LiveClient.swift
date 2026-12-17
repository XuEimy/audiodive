import Foundation

/// WebSocket to Qwen-Audio-Live. Callbacks arrive on the main queue; `send`
/// may be called from any thread (the microphone sends from the audio thread).
final class LiveClient: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
    var onOpen: (() -> Void)?
    var onMessage: (([String: Any]) -> Void)?
    var onClose: ((Int, String) -> Void)?

    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private let lock = NSLock()
    private var closed = false

    func connect(url: URL, apiKey: String) {
        var req = URLRequest(url: url)
        req.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
        req.timeoutInterval = 15
        let s = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
        let t = s.webSocketTask(with: req)
        t.maximumMessageSize = 16 * 1024 * 1024
        lock.withLock { session = s; task = t; closed = false }
        t.resume()
        receive(t)
    }

    private func receive(_ t: URLSessionWebSocketTask) {
        t.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let msg):
                var data: Data?
                switch msg {
                case .string(let s): data = Data(s.utf8)
                case .data(let d): data = d
                @unknown default: break
                }
                if let data, let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    DispatchQueue.main.async { self.onMessage?(o) }
                }
                self.receive(t)
            case .failure(let e):
                self.finish(code: (e as NSError).code, reason: e.localizedDescription)
            }
        }
    }

    func send(_ obj: [String: Any]) {
        guard let d = try? JSONSerialization.data(withJSONObject: obj) else { return }
        sendText(String(decoding: d, as: UTF8.self))
    }

    func sendText(_ s: String) {
        let t = lock.withLock { closed ? nil : task }
        t?.send(.string(s)) { _ in }
    }

    /// Audio is sent often: build the JSON by hand.
    func sendAudio(_ pcm: Data) {
        sendText("{\"type\":\"session.input_audio.append\",\"audio\":\"\(pcm.base64EncodedString())\"}")
    }

    func close() {
        let t = lock.withLock { () -> URLSessionWebSocketTask? in
            let t = task
            closed = true
            return t
        }
        t?.cancel(with: .normalClosure, reason: nil)
        session?.finishTasksAndInvalidate()
    }

    private func finish(code: Int, reason: String) {
        let first = lock.withLock { () -> Bool in
            if task == nil { return false }
            task = nil
            closed = true
            return true
        }
        if first { DispatchQueue.main.async { self.onClose?(code, reason) } }
    }

    // MARK: URLSessionWebSocketDelegate

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        DispatchQueue.main.async { self.onOpen?() }
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        finish(code: closeCode.rawValue, reason: reason.map { String(decoding: $0, as: UTF8.self) } ?? "")
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
        if let error { finish(code: status != 0 ? status : (error as NSError).code, reason: error.localizedDescription) }
    }
}
