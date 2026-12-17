import AVFoundation
import Combine

/// Input/output loudness for the orb, updated 30 times a second (kept apart so
/// only the orb redraws that often).
@MainActor
final class Meter: ObservableObject {
    @Published var input: Float = 0
    @Published var output: Float = 0
}

private final class Flag: @unchecked Sendable { var value = false }

/// What the audio thread streams to: the live client once the session is ready.
final class Gate: @unchecked Sendable {
    private let lock = NSLock()
    private var client: LiveClient?
    private(set) var framesSent = 0
    var isOpen: Bool { lock.withLock { client != nil } }
    func open(_ c: LiveClient?) { lock.withLock { client = c } }
    func send(_ frame: Data) {
        guard let c = lock.withLock({ () -> LiveClient? in
            if client != nil { framesSent += 1 }
            return client
        }) else { return }
        c.sendAudio(frame)
    }
}

/// One conversation with Qwen-Audio-Live: microphone in, speech out, and the
/// model's browser actions run through BrowserTools.
@MainActor
final class VoiceSession: ObservableObject {
    enum Phase: Equatable { case off, connecting, live, error(String) }
    enum Role { case user, assistant, notice }
    struct Line: Identifiable { let id = UUID(); var role: Role; var text: String; var at = Date() }
    enum ActionState { case running, ok, failed }
    struct Action: Identifiable {
        let id: String
        var name: String
        var label: String
        var detail: String
        var state: ActionState = .running
        var ms: Int?
        var note: String?
        var byAgent = false
    }

    @Published private(set) var phase: Phase = .off
    @Published var muted = false { didSet { audio.muted = muted } }
    @Published private(set) var lines: [Line] = []
    @Published private(set) var actions: [Action] = []
    @Published private(set) var caption = ""
    @Published private(set) var delegating: String?
    @Published private(set) var usageSeconds = 0.0
    let meter = Meter()

    private let settings: AppSettings
    private let tools: BrowserTools
    private var live: LiveClient?
    private let audio = AudioIO()
    var echoCancelling: Bool { audio.echoCancelling }
    let gate = Gate()
    private(set) var eventCounts: [String: Int] = [:]
    private var seen = Set<String>()
    private var pendingOutputs: [String: String] = [:]   // event_id -> notice to send if rejected
    private var queuedTexts: [String] = []
    private var meterTimer: Timer?
    private var lastRole: Role?
    private var lastDelta = Date.distantPast
    private var seq = 0

    init(settings: AppSettings, tools: BrowserTools) {
        self.settings = settings
        self.tools = tools
        audio.onFrame = { [gate] frame in gate.send(frame) }
    }

    var isActive: Bool { phase == .connecting || phase == .live }

    func toggle() { isActive ? stop() : start() }

    func start() {
        guard !isActive else { return }
        guard settings.isConfigured else {
            phase = .error("还没有设置 API Key 和 WorkspaceId（菜单 AudioDive → 设置）")
            return
        }
        phase = .connecting
        Task { await connect() }
    }

    private func connect() async {
        let mic = AVCaptureDevice.authorizationStatus(for: .audio)
        if mic == .notDetermined { _ = await AVCaptureDevice.requestAccess(for: .audio) }
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
            phase = .error("没有麦克风权限：系统设置 → 隐私与安全性 → 麦克风 里打开 AudioDive")
            return
        }
        guard phase == .connecting, let url = settings.liveURL else { return }
        do { try audio.start() } catch {
            phase = .error("麦克风启动失败：\(error.localizedDescription)")
            return
        }
        let c = LiveClient()
        live = c
        c.onOpen = { [weak self] in self?.configure() }
        // Ignore a stopped session's late replies (its "session.closed" would
        // otherwise read as a failure, or end a session started right after).
        c.onMessage = { [weak self, weak c] m in
            guard let self, self.live === c else { return }
            self.onLive(m)
        }
        c.onClose = { [weak self, weak c] code, reason in
            guard let self, self.live === c else { return }
            self.closed(code: code, reason: reason)
        }
        c.connect(url: url, apiKey: settings.apiKey)
        meterTimer?.invalidate()
        meterTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.meter.input = self.muted ? 0 : self.audio.inputLevel
                self.meter.output = self.audio.outputLevel
            }
        }
    }

    func stop() {
        gate.open(nil)
        if let c = live {
            c.send(["type": "session.close", "event_id": eid("close")])
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { c.close() }
        }
        live = nil
        audio.stop()
        meterTimer?.invalidate()
        meterTimer = nil
        meter.input = 0
        meter.output = 0
        if case .error = phase {} else { phase = .off }
        delegating = nil
    }

    /// Typed input goes into the same conversation.
    func sendText(_ text: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        append(.user, t, fresh: true)
        if phase == .live { sendUserText(t) } else { queuedTexts.append(t); start() }
    }

    /// Speak test audio (16 kHz PCM16 mono) into the session instead of the microphone.
    func inject(_ pcm: Data) { audio.inject(pcm) }

    func clearHistory() {
        lines.removeAll()
        actions.removeAll()
        caption = ""
    }

    // MARK: - Live protocol

    private func eid(_ p: String) -> String {
        seq += 1
        return "\(p)_\(Int(Date().timeIntervalSince1970 * 1000))_\(seq)"
    }

    private func configure() {
        live?.send([
            "type": "session.update", "event_id": eid("update"),
            "session": [
                "model": AppSettings.liveSessionModel,
                "modalities": ["text", "audio"],
                "turn_detection": ["type": "duplex"],
                "delegation": ["type": "client"],
                "voice": settings.voice,
                "instructions": Prompts.live,
                "tools": Prompts.tools,
            ] as [String: Any],
        ])
    }

    private func sendUserText(_ t: String) {
        live?.send(["type": "session.item.create", "event_id": eid("text"),
                    "item": ["type": "message", "role": "user", "content": [["type": "input_text", "text": t]]] as [String: Any]])
    }

    private func onLive(_ m: [String: Any]) {
        eventCounts[m["type"] as? String ?? "?", default: 0] += 1
        switch m["type"] as? String ?? "" {
        case "session.output_audio.delta":
            if let s = m["delta"] as? String, let d = Data(base64Encoded: s) { audio.play(d) }
        case "session.output_transcript.delta":
            if let d = m["delta"] as? String { append(.assistant, d) }
        case "session.input_transcript.delta":
            if let d = m["delta"] as? String { append(.user, d) }
        case "session.updated":
            if phase != .live {
                phase = .live
                gate.open(live)
                let q = queuedTexts
                queuedTexts.removeAll()
                // Text is only taken while audio flows: give it a moment.
                if !q.isEmpty {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in q.forEach { self?.sendUserText($0) } }
                }
            }
        case "session.event":
            if let item = (m["event"] as? [String: Any])?["item"] as? [String: Any],
               item["type"] as? String == "function_call", item["call_id"] != nil {
                onFunctionCall(item)
            }
        case "session.delegation.created":
            onDelegation(m)
        case "session.usage.updated":
            if let u = m["usage"] as? [String: Any], let s = u["seconds"] as? Double { usageSeconds = s }
        case "session.closed":
            closed(code: 1000, reason: m["reason"] as? String ?? "")
        case "error":
            let err = m["error"] as? [String: Any] ?? [:]
            if (err["details"] as? [String: Any])?["code"] as? String == "CALL_ENDED" { return }
            // Live sometimes refuses a function result; tell the model the outcome as a notice instead.
            if let id = err["event_id"] as? String, let notice = pendingOutputs.removeValue(forKey: id) {
                sendUserText(notice)
                return
            }
            let msg = err["message"] as? String ?? "千问 Live 报错"
            NSLog("audiodive live error: %@", "\(err)")
            if phase == .connecting { phase = .error("会话配置失败：\(msg)"); stop() }
            else { append(.notice, "Live：\(msg)", fresh: true) }
        default:
            break
        }
    }

    private func closed(code: Int, reason: String) {
        let wasLive = phase == .live
        live = nil
        gate.open(nil)
        if phase == .connecting || !wasLive {
            switch code {
            case 401, 403: phase = .error("API Key 不对或没有权限")
            case 400, 404: phase = .error("连接被拒绝：WorkspaceId 要以小写 llm- 开头，地域要对")
            default: phase = .error("连不上千问 Live（\(reason.isEmpty ? "错误 \(code)" : reason)）")
            }
        } else {
            phase = .off
            append(.notice, "语音会话已结束", fresh: true)
        }
        stop()
    }

    private func append(_ role: Role, _ delta: String, fresh: Bool = false) {
        let now = Date()
        if !fresh, let last = lines.indices.last, lines[last].role == role, lastRole == role, now.timeIntervalSince(lastDelta) < 3 {
            lines[last].text += delta
        } else {
            lines.append(Line(role: role, text: delta))
            if lines.count > 200 { lines.removeFirst(lines.count - 200) }
        }
        lastRole = role
        lastDelta = now
        if role == .assistant, let l = lines.last { caption = l.text }
        if role == .user { caption = "" }
    }

    // MARK: - Tools

    private func detail(_ name: String, _ a: [String: Any]) -> String {
        let s = (a["query"] ?? a["url"] ?? a["label"] ?? a["text"] ?? a["target"] ?? a["key"] ?? a["direction"] ?? a["action"]).map { "\($0)" } ?? ""
        if name == "site_search", let site = a["site"] as? String { return "\(site)：\(s)" }
        return s
    }

    private func submitOutput(callId: String, output: String, notice: String?) {
        let id = eid("fc")
        if let notice { pendingOutputs[id] = notice }
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in self?.pendingOutputs.removeValue(forKey: id) }
        live?.send(["type": "session.item.create", "event_id": id,
                    "item": ["type": "function_call_output", "call_id": callId, "output": output]])
    }

    private func onFunctionCall(_ item: [String: Any]) {
        guard let callId = item["call_id"] as? String, !seen.contains(callId) else { return }  // arrives as .added and .done
        seen.insert(callId)
        let name = item["name"] as? String ?? ""
        let args = ((item["arguments"] as? String).flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) }) as? [String: Any] ?? [:]
        let label = Prompts.labels[name] ?? name
        actions.append(Action(id: callId, name: name, label: label, detail: detail(name, args)))
        lastRole = nil

        Task {
            // Live only takes a result within ~10 s of the call: if the page is slow,
            // say "still working" now and report the outcome when it lands.
            let late = Flag()
            let lateTask = Task {
                try await Task.sleep(nanoseconds: 7_500_000_000)
                late.value = true
                let o = ["status": "still_working", "note": "\(label)还在进行（网页加载慢），完成后会告诉你；可以先跟用户说一声稍等"]
                submitOutput(callId: callId, output: String(decoding: try JSONSerialization.data(withJSONObject: o), as: UTF8.self), notice: nil)
            }
            let r = await tools.run(name, args)
            lateTask.cancel()
            NSLog("audiodive tool %@ %@ -> %@ %dms%@", name, "\(args)".prefix(120).description, r.ok ? "ok" : (r.error ?? ""), r.ms, late.value ? " (late)" : "")
            finishAction(callId, r)
            let brief = r.ok ? "已完成，当前页面《\(r.result["title"] as? String ?? "")》" : "没有成功：\(r.error ?? "")"
            let page = (r.ok ? r.result["page"] as? String : r.pageNow) ?? ""
            let notice = "（系统通知，不是用户说的话）刚才的「\(label)」\(brief)。" + (page.isEmpty ? "" : "页面内容：\n" + String(page.prefix(1500)))
            if late.value { sendUserText(notice) } else { submitOutput(callId: callId, output: r.json, notice: notice) }
        }
    }

    private func finishAction(_ id: String, _ r: ToolOutcome) {
        guard let i = actions.firstIndex(where: { $0.id == id }) else { return }
        actions[i].state = r.ok ? .ok : .failed
        actions[i].ms = r.ms
        actions[i].note = r.ok ? (r.result["title"] as? String) : r.error
    }

    private func onDelegation(_ m: [String: Any]) {
        let key = (m["event_id"] as? String) ?? (m["delegation_id"] as? String) ?? UUID().uuidString
        guard !seen.contains(key) else { return }
        seen.insert(key)
        let did = m["delegation_id"] as? String ?? ""
        let ctx = m["context"] as? [String: Any]
        let goal = (m["summary"] as? String) ?? (ctx?["summary"] as? String) ?? ""
        let context = ((ctx?["messages"] as? [[String: Any]]) ?? []).suffix(12).map { x -> String in
            let c = x["content"]
            return "\(x["role"] ?? ""): \(c as? String ?? (c.map { "\($0)" } ?? ""))"
        }.joined(separator: "\n")
        delegating = goal
        Task {
            var answer: String
            do {
                answer = try await BackendAgent.run(goal: goal, context: context, settings: settings, tools: tools,
                    onProgress: { [weak self] p in
                        guard let self else { return }
                        self.live?.send(["type": "session.thinking.append", "event_id": self.eid("think"), "delegation_id": did, "content": p])
                    },
                    onTool: { [weak self] id, name, args, outcome in
                        guard let self else { return }
                        if let outcome { self.finishAction(id, outcome) }
                        else {
                            var a = Action(id: id, name: name, label: Prompts.labels[name] ?? name, detail: self.detail(name, args))
                            a.byAgent = true
                            self.actions.append(a)
                        }
                    })
            } catch {
                answer = "这个任务没做成：\(BrowserTools.friendly(error))"
            }
            delegating = nil
            live?.send(["type": "session.commentary.append", "event_id": eid("done"), "delegation_id": did, "content": answer])
        }
    }
}
