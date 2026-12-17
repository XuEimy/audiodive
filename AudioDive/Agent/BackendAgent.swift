import Foundation

/// Runs a delegated multi-step browser task with a text model (OpenAI-compatible
/// endpoint on Bailian) while the voice model keeps talking to the user.
@MainActor
enum BackendAgent {
    static func run(goal: String, context: String, settings: AppSettings, tools: BrowserTools,
                    onProgress: @escaping (String) -> Void,
                    onTool: @escaping (_ id: String, _ name: String, _ args: [String: Any], _ outcome: ToolOutcome?) -> Void) async throws -> String {
        guard let url = settings.chatURL else { throw AgentError.message("没有配置 WorkspaceId") }
        var messages: [[String: Any]] = [
            ["role": "system", "content": Prompts.agent],
            ["role": "user", "content": "任务：\(goal)\n\n最近的对话：\n\(context.isEmpty ? "（无）" : context)"],
        ]
        for _ in 0..<16 {
            var req = URLRequest(url: url, timeoutInterval: 60)
            req.httpMethod = "POST"
            req.setValue("Bearer \(settings.apiKey)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: [
                "model": settings.agentModel, "messages": messages, "tools": Prompts.chatTools, "enable_thinking": false,
            ])
            let (data, resp) = try await URLSession.shared.data(for: req)
            let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
            guard (resp as? HTTPURLResponse)?.statusCode == 200,
                  let msg = ((j["choices"] as? [[String: Any]])?.first)?["message"] as? [String: Any] else {
                let e = (j["error"] as? [String: Any])?["message"] as? String
                throw AgentError.message(e ?? "后台模型请求失败")
            }
            var assistant: [String: Any] = ["role": "assistant", "content": msg["content"] as? String ?? ""]
            let calls = msg["tool_calls"] as? [[String: Any]] ?? []
            if !calls.isEmpty { assistant["tool_calls"] = calls }
            messages.append(assistant)
            if calls.isEmpty { return (msg["content"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "做完了。" }

            for call in calls {
                let callId = call["id"] as? String ?? UUID().uuidString
                let f = call["function"] as? [String: Any] ?? [:]
                let name = f["name"] as? String ?? ""
                let args = ((f["arguments"] as? String).flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) }) as? [String: Any] ?? [:]
                let id = "agent_" + callId
                onTool(id, name, args, nil)
                onProgress("\(Prompts.labels[name] ?? name)中")
                let outcome = await tools.run(name, args)
                onTool(id, name, args, outcome)
                messages.append(["role": "tool", "tool_call_id": callId, "content": outcome.json])
            }
        }
        return "步骤有点多，我先停在这里，你看看要不要继续。"
    }
}
