import SwiftUI

/// Right-hand panel: the conversation, what the assistant did, and a text box.
struct AssistantPanel: View {
    @ObservedObject var voice: VoiceSession
    @State private var text = ""
    @State private var tab = 0

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Picker("", selection: $tab) {
                    Text("对话").tag(0)
                    Text("操作 \(voice.actions.count)").tag(1)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .frame(width: 170)
                Spacer()
                IconButton(symbol: "trash", help: "清空记录") { voice.clearHistory() }
            }
            .padding(10)

            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 10) {
                        if tab == 0 {
                            if voice.lines.isEmpty { EmptyHint() }
                            ForEach(voice.lines) { LineBubble(line: $0).id($0.id) }
                        } else {
                            if voice.actions.isEmpty { Text("还没有操作").foregroundStyle(.secondary).font(.system(size: 12)).padding() }
                            ForEach(voice.actions) { ActionRow(action: $0).id($0.id) }
                        }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .padding(.horizontal, 12)
                    .padding(.bottom, 8)
                }
                .onChange(of: voice.lines.last?.text) { _, _ in withAnimation { proxy.scrollTo("end") } }
                .onChange(of: voice.actions.count) { _, _ in withAnimation { proxy.scrollTo("end") } }
            }

            HStack(spacing: 8) {
                TextField("也可以打字告诉我…", text: $text, axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13))
                    .lineLimit(1...4)
                    .onSubmit(send)
                Button(action: send) {
                    Image(systemName: "arrow.up.circle.fill").font(.system(size: 20))
                        .foregroundStyle(text.isEmpty ? Color.secondary : Theme.accent)
                }
                .buttonStyle(.plain)
                .disabled(text.isEmpty)
            }
            .padding(10)
            .background(RoundedRectangle(cornerRadius: 10).fill(Theme.field))
            .padding(10)
        }
    }

    private func send() {
        voice.sendText(text)
        text = ""
    }
}

private struct EmptyHint: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("说话就能操作浏览器").font(.system(size: 14, weight: .semibold))
            Text("按 ⌥ 空格 开始，连按两下 Esc 结束。\n它会边听边做：打开网站、搜索、点开结果、读页面给你听。发消息、下单这类操作会先问你。")
                .font(.system(size: 12)).foregroundStyle(.secondary)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10).fill(Theme.field))
        .padding(.top, 4)
    }
}

private struct LineBubble: View {
    let line: VoiceSession.Line
    var body: some View {
        switch line.role {
        case .user:
            HStack {
                Spacer(minLength: 40)
                Text(line.text).font(.system(size: 13)).textSelection(.enabled)
                    .padding(.horizontal, 10).padding(.vertical, 7)
                    .background(RoundedRectangle(cornerRadius: 12).fill(Theme.accent.opacity(0.18)))
            }
        case .assistant:
            HStack(alignment: .top, spacing: 8) {
                Circle().fill(LinearGradient(colors: [Theme.accent, Theme.accent2], startPoint: .top, endPoint: .bottom))
                    .frame(width: 8, height: 8).padding(.top, 6)
                Text(line.text).font(.system(size: 13)).textSelection(.enabled)
                Spacer(minLength: 20)
            }
        case .notice:
            Text(line.text).font(.system(size: 11)).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .center)
        }
    }
}

private struct ActionRow: View {
    let action: VoiceSession.Action
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Group {
                switch action.state {
                case .running: ProgressView().controlSize(.mini)
                case .ok: Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.accent2)
                case .failed: Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.danger)
                }
            }
            .frame(width: 14, height: 14)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(action.label).font(.system(size: 12, weight: .semibold))
                    if action.byAgent { Text("后台").font(.system(size: 9)).padding(.horizontal, 4).background(Capsule().fill(Theme.field)) }
                    Spacer()
                    if let ms = action.ms { Text("\(ms) ms").font(.system(size: 10, design: .monospaced)).foregroundStyle(.secondary) }
                }
                if !action.detail.isEmpty { Text(action.detail).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(2) }
                if let note = action.note, !note.isEmpty {
                    Text(note).font(.system(size: 11)).foregroundStyle(action.state == .failed ? Theme.danger : .secondary).lineLimit(2)
                }
            }
        }
        .padding(8)
        .background(RoundedRectangle(cornerRadius: 8).fill(Theme.field))
    }
}
