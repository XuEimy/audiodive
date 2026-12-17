import SwiftUI

struct SettingsView: View {
    @ObservedObject var settings: AppSettings
    @State private var saved = false
    @State private var message = ""

    var body: some View {
        Form {
            Section("阿里云百炼 · 千问 Live") {
                SecureField("API Key", text: $settings.apiKey)
                TextField("WorkspaceId（llm- 开头）", text: $settings.workspaceId)
                Picker("地域", selection: $settings.region) {
                    Text("华北2（北京）cn-beijing").tag("cn-beijing")
                    Text("新加坡 ap-southeast-1").tag("ap-southeast-1")
                }
            }
            Section("声音与后台模型") {
                Picker("音色", selection: $settings.voice) {
                    ForEach(AppSettings.voices, id: \.id) { Text("\($0.name)  \($0.id)").tag($0.id) }
                }
                TextField("后台多步任务模型", text: $settings.agentModel)
            }
            Section {
                HStack {
                    Button("从项目的 .env.local 导入") {
                        message = settings.importEnvFile() ? "已导入" : "没找到 ~/Desktop/audiodive/.env.local"
                    }
                    Spacer()
                    if !message.isEmpty { Text(message).foregroundStyle(.secondary).font(.system(size: 12)) }
                    Button("保存") {
                        settings.save()
                        message = "已保存，下次开始说话时生效"
                    }
                    .keyboardShortcut(.defaultAction)
                }
                Text("设置保存在 ~/Library/Application Support/AudioDive/config.json，只有你的账户能读。")
                    .font(.system(size: 11)).foregroundStyle(.secondary)
                Text("浏览器：Google Chrome \(Chrome.version)（AudioDive 专用配置，和你平时的 Chrome 分开）")
                    .font(.system(size: 11)).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .frame(width: 480, height: 470)
    }
}
