import Foundation
import Combine

/// User settings. Kept in ~/Library/Application Support/AudioDive/config.json,
/// readable only by this user (the API key is in it, like the old .env.local).
@MainActor
final class AppSettings: ObservableObject {
    @Published var apiKey = ""
    @Published var workspaceId = ""
    @Published var region = "cn-beijing"
    @Published var voice = "zhixia"
    @Published var agentModel = "qwen3.8-flash"

    static let liveEntryModel = "qwen-audio-3.1-live"
    static let liveSessionModel = "qwen-audio-4.0-realtime-preview"
    static let voices: [(id: String, name: String)] = [
        ("zhixia", "知夏"), ("yunshu", "云舒"), ("xiaoman", "小满"), ("wanfeng", "晚风"), ("qingyou", "青柚"),
        ("poxiao", "破晓"), ("maiya", "麦芽"), ("wulong", "乌龙"), ("xuesong", "雪松"),
    ]

    static let directory: URL = {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("AudioDive")
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()
    private var file: URL { Self.directory.appendingPathComponent("config.json") }

    init() {
        load()
        if apiKey.isEmpty { _ = importEnvFile() }
    }

    var isConfigured: Bool { !apiKey.isEmpty && !workspaceId.isEmpty }
    var host: String { "\(workspaceId).\(region).maas.aliyuncs.com" }
    var liveURL: URL? { URL(string: "wss://\(host)/api-ws/v1/live?model=\(Self.liveEntryModel)") }
    var chatURL: URL? { URL(string: "https://\(host)/compatible-mode/v1/chat/completions") }

    func load() {
        guard let d = try? Data(contentsOf: file), let o = try? JSONSerialization.jsonObject(with: d) as? [String: String] else { return }
        apiKey = o["apiKey"] ?? ""
        workspaceId = Self.fixWorkspace(o["workspaceId"] ?? "")
        region = o["region"] ?? region
        voice = o["voice"] ?? voice
        agentModel = o["agentModel"] ?? agentModel
    }

    func save() {
        workspaceId = Self.fixWorkspace(workspaceId)
        apiKey = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        let o = ["apiKey": apiKey, "workspaceId": workspaceId, "region": region, "voice": voice, "agentModel": agentModel]
        guard let d = try? JSONSerialization.data(withJSONObject: o, options: [.prettyPrinted, .sortedKeys]) else { return }
        FileManager.default.createFile(atPath: file.path, contents: d, attributes: [.posixPermissions: 0o600])
    }

    /// Workspace ids start with a lowercase "llm-"; a capital I looks the same and breaks the handshake.
    static func fixWorkspace(_ s: String) -> String {
        var w = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if w.hasPrefix("Ilm-") || w.hasPrefix("ILM-") || w.hasPrefix("LLM-") { w = "llm-" + w.dropFirst(4) }
        return w
    }

    static let envCandidates: [URL] = {
        let home = FileManager.default.homeDirectoryForCurrentUser
        return [home.appendingPathComponent("Desktop/audiodive/.env.local"),
                home.appendingPathComponent("Desktop/audiodive/prototype/.env.local")]
    }()

    /// Take the key from the project's .env.local (DASHSCOPE_API_KEY / WORKSPACE_ID / REGION).
    @discardableResult
    func importEnvFile(_ url: URL? = nil) -> Bool {
        for u in url.map({ [$0] }) ?? Self.envCandidates {
            guard let text = try? String(contentsOf: u, encoding: .utf8) else { continue }
            var env: [String: String] = [:]
            for line in text.split(separator: "\n") {
                let l = line.trimmingCharacters(in: .whitespaces)
                guard !l.hasPrefix("#"), let eq = l.firstIndex(of: "=") else { continue }
                env[String(l[..<eq])] = String(l[l.index(after: eq)...]).trimmingCharacters(in: CharacterSet(charactersIn: "\"' "))
            }
            guard let key = env["DASHSCOPE_API_KEY"], !key.isEmpty else { continue }
            apiKey = key
            workspaceId = Self.fixWorkspace(env["WORKSPACE_ID"] ?? workspaceId)
            region = env["REGION"] ?? region
            if let v = env["VOICE"] { voice = v }
            if let m = env["AGENT_MODEL"] { agentModel = m }
            save()
            return true
        }
        return false
    }
}
