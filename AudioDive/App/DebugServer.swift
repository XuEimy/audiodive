#if DEBUG
import AppKit
import Network

/// Debug builds only: a local HTTP port (127.0.0.1:47900) to drive the app from
/// scripts — run a browser tool, take a screenshot, type or speak to the assistant.
///   POST /tool {"name","args"}   GET /shot (page JPEG)   GET /ui (window PNG)
///   POST /text {"text"}          POST /inject (raw 16 kHz PCM16)   POST /voice/start|stop   GET /state
@MainActor
final class DebugServer {
    private var listener: NWListener?

    init?(port: UInt16) {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!)
        guard let l = try? NWListener(using: params) else { return nil }
        l.newConnectionHandler = { conn in
            conn.start(queue: .main)
            Task { @MainActor in DebugServer.read(conn, Data()) }
        }
        l.start(queue: .main)
        listener = l
    }

    private static func read(_ conn: NWConnection, _ buf: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { data, _, done, err in
            Task { @MainActor in
                var b = buf
                if let data { b.append(data) }
                guard let headEnd = b.range(of: Data("\r\n\r\n".utf8)) else {
                    if done || err != nil { conn.cancel() } else { read(conn, b) }
                    return
                }
                let head = String(decoding: b[..<headEnd.lowerBound], as: UTF8.self)
                let len = head.split(separator: "\r\n").first { $0.lowercased().hasPrefix("content-length:") }
                    .flatMap { Int($0.split(separator: ":")[1].trimmingCharacters(in: .whitespaces)) } ?? 0
                let body = b[headEnd.upperBound...]
                if body.count < len, !done { read(conn, b); return }
                let first = head.split(separator: "\r\n").first?.split(separator: " ") ?? []
                let method = first.count > 0 ? String(first[0]) : "GET"
                let path = first.count > 1 ? String(first[1]) : "/"
                let (status, type, out) = await handle(method, path, Data(body))
                var resp = Data("HTTP/1.1 \(status) OK\r\nContent-Type: \(type)\r\nContent-Length: \(out.count)\r\nConnection: close\r\n\r\n".utf8)
                resp.append(out)
                conn.send(content: resp, completion: .contentProcessed { _ in conn.cancel() })
            }
        }
    }

    private static func json(_ o: Any) -> Data {
        (try? JSONSerialization.data(withJSONObject: o, options: [.prettyPrinted])) ?? Data("{}".utf8)
    }

    private static func handle(_ method: String, _ path: String, _ body: Data) async -> (Int, String, Data) {
        let model = AppModel.shared
        let args = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
        switch path {
        case "/tool":
            let r = await model.tools.run(args["name"] as? String ?? "", args["args"] as? [String: Any] ?? [:])
            var o: [String: Any] = ["ok": r.ok, "ms": r.ms]
            if r.ok { o["result"] = r.result } else { o["error"] = r.error ?? ""; o["page_now"] = r.pageNow ?? "" }
            return (200, "application/json", json(o))
        case "/shot":
            guard let t = try? await model.browser.activeTab(), let d = try? await t.screenshot() else { return (500, "text/plain", Data("no page".utf8)) }
            return (200, "image/jpeg", d)
        case "/ui":
            guard let v = NSApp.windows.first(where: { $0.title == "AudioDive" })?.contentView,
                  let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { return (500, "text/plain", Data()) }
            v.cacheDisplay(in: v.bounds, to: rep)
            return (200, "image/png", rep.representation(using: .png, properties: [:]) ?? Data())
        case "/text":
            model.voice.sendText(args["text"] as? String ?? "")
            return (200, "application/json", json(["ok": true]))
        case "/inject":
            model.voice.inject(body)
            return (200, "application/json", json(["ok": true, "seconds": Double(body.count) / 32000]))
        case "/voice/start":
            model.voice.start()
            return (200, "application/json", json(["ok": true]))
        case "/voice/stop":
            model.voice.stop()
            return (200, "application/json", json(["ok": true]))
        case "/state":
            let v = model.voice
            let phase: String = { switch v.phase { case .off: "off"; case .connecting: "connecting"; case .live: "live"; case .error(let e): "error: \(e)" } }()
            return (200, "application/json", json([
                "phase": phase,
                "framesSent": v.gate.framesSent,
                "echoCancelling": v.echoCancelling,
                "events": v.eventCounts,
                "level": [v.meter.input, v.meter.output],
                "lines": v.lines.map { ["role": "\($0.role)", "text": $0.text, "t": $0.at.timeIntervalSince1970] },
                "actions": v.actions.map { ["label": $0.label, "detail": $0.detail, "state": "\($0.state)", "ms": $0.ms ?? -1, "note": $0.note ?? ""] },
                "tabs": model.browser.tabs.map { ["tab": $0.label, "title": $0.currentTitle, "url": $0.url?.absoluteString ?? "", "current": $0.id == model.browser.currentID] },
            ]))
        default:
            return (404, "text/plain", Data("not found".utf8))
        }
    }
}
#endif
