import AppKit

/// Starts AudioDive's own Google Chrome (separate profile, never the user's
/// everyday one) with DevTools enabled, and connects to it.
@MainActor
enum Chrome {
    static let candidates = [
        "/Applications/Google Chrome.app",
        NSHomeDirectory() + "/Applications/Google Chrome.app",
        "/Applications/Google Chrome Beta.app",
        "/Applications/Chromium.app",
    ]
    static var appURL: URL? {
        if let u = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.google.Chrome") { return u }
        return candidates.map { URL(fileURLWithPath: $0) }.first { FileManager.default.fileExists(atPath: $0.path) }
    }
    static var version: String {
        guard let u = appURL, let b = Bundle(url: u) else { return "未安装" }
        return b.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
    }

    static let profile: URL = AppSettings.directory.appendingPathComponent("Chrome")
    private static var portFile: URL { profile.appendingPathComponent("DevToolsActivePort") }

    /// ws:// address of our Chrome, starting it if needed.
    static func endpoint(startURL: String?, frame: CGRect?) async throws -> URL {
        if let u = await liveEndpoint() { return u }
        guard let app = appURL else { throw AgentError.message("没找到 Google Chrome，请先安装 Chrome") }
        let bin = app.appendingPathComponent("Contents/MacOS").appendingPathComponent(
            (Bundle(url: app)?.object(forInfoDictionaryKey: "CFBundleExecutable") as? String) ?? "Google Chrome")
        try? FileManager.default.createDirectory(at: profile, withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: portFile)

        var args = [
            "--user-data-dir=\(profile.path)",
            "--remote-debugging-port=0",
            "--remote-allow-origins=http://127.0.0.1",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-features=ChromeWhatsNewUI",
            "--lang=zh-CN",
        ]
        if let f = frame {
            args.append("--window-position=\(Int(f.minX)),\(Int(f.minY))")
            args.append("--window-size=\(Int(f.width)),\(Int(f.height))")
        }
        if let startURL { args.append(startURL) }
        let p = Process()
        p.executableURL = bin
        p.arguments = args
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try p.run()

        for _ in 0..<100 {
            try await Task.sleep(nanoseconds: 100_000_000)
            if let u = await liveEndpoint() { return u }
        }
        throw AgentError.message("Chrome 启动超时")
    }

    /// Our Chrome writes its DevTools port and path to DevToolsActivePort.
    private static func liveEndpoint() async -> URL? {
        guard let s = try? String(contentsOf: portFile, encoding: .utf8) else { return nil }
        let lines = s.split(separator: "\n").map(String.init)
        guard lines.count >= 2, let port = Int(lines[0]) else { return nil }
        // Make sure it is still alive (the file survives a crash).
        var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/json/version")!)
        req.timeoutInterval = 1
        guard let (_, resp) = try? await URLSession.shared.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return URL(string: "ws://127.0.0.1:\(port)\(lines[1])")
    }

    /// Bring our Chrome to the front.
    static func activate() {
        let apps = NSWorkspace.shared.runningApplications.filter { $0.bundleIdentifier == "com.google.Chrome" }
        // Several Chromes may run; ours is the one started with our profile, so match by launch order as a fallback.
        for a in apps where a.processIdentifier == ourPid ?? -1 { a.activate(); return }
        apps.last?.activate()
    }

    static var ourPid: pid_t? {
        // Chrome holds a lock file "SingletonLock" -> "<host>-<pid>" in its profile.
        guard let target = try? FileManager.default.destinationOfSymbolicLink(atPath: profile.appendingPathComponent("SingletonLock").path),
              let pidStr = target.split(separator: "-").last, let pid = pid_t(pidStr) else { return nil }
        return pid
    }
}
