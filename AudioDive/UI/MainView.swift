import SwiftUI

/// The AudioDive sidebar that sits on the right of its Chrome window.
struct MainView: View {
    @EnvironmentObject var model: AppModel
    @ObservedObject var browser: TabManager
    @ObservedObject var voice: VoiceSession

    var body: some View {
        VStack(spacing: 0) {
            Header(browser: browser, voice: voice)
            PageCard(browser: browser)
                .padding(.horizontal, 12)
                .padding(.bottom, 8)
            Rectangle().fill(Theme.hairline).frame(height: 1)
            AssistantPanel(voice: voice)
        }
        .background(.regularMaterial)
        .ignoresSafeArea()
    }
}

// MARK: - Header: orb, status, controls

private struct Header: View {
    @EnvironmentObject var model: AppModel
    @ObservedObject var browser: TabManager
    @ObservedObject var voice: VoiceSession

    var body: some View {
        VStack(spacing: 10) {
            HStack {
                Spacer()
                IconButton(symbol: "gearshape", help: "设置 ⌘,") { model.openSettings() }
            }
            .frame(height: 28)
            .padding(.top, 4)

            Button { voice.toggle() } label: {
                Orb(meter: voice.meter, active: voice.phase == .live, connecting: voice.phase == .connecting, size: 92)
            }
            .buttonStyle(.plain)
            .help("开始/结束语音 ⌥空格")

            VStack(spacing: 4) {
                Text(title).font(.system(size: 15, weight: .semibold))
                Group {
                    if case .error(let msg) = voice.phase {
                        Text(msg).foregroundStyle(Theme.danger)
                    } else if let running = voice.actions.last(where: { $0.state == .running }) {
                        Text("\(running.label) \(running.detail)").foregroundStyle(Theme.accent)
                    } else if let goal = voice.delegating {
                        Text("后台在做：\(goal)").foregroundStyle(Theme.accent)
                    } else {
                        Text(voice.caption.isEmpty ? subtitle : voice.caption).foregroundStyle(.secondary)
                    }
                }
                .font(.system(size: 12))
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .truncationMode(.head)
                .frame(maxWidth: .infinity)
            }
            .padding(.horizontal, 16)

            HStack(spacing: 8) {
                if voice.isActive {
                    Button { voice.muted.toggle() } label: {
                        Label(voice.muted ? "取消静音" : "静音", systemImage: voice.muted ? "mic.slash.fill" : "mic.fill")
                    }
                    Button(role: .destructive) { voice.stop() } label: { Label("结束", systemImage: "stop.fill") }
                } else {
                    Button { voice.start() } label: { Label("开始说话", systemImage: "waveform") }
                        .keyboardShortcut(.defaultAction)
                }
            }
            .controlSize(.regular)
            .padding(.bottom, 12)
        }
    }

    private var title: String {
        switch voice.phase {
        case .off: return "AudioDive"
        case .connecting: return "正在连接…"
        case .live: return voice.muted ? "已静音" : "我在听"
        case .error: return "出了点问题"
        }
    }
    private var subtitle: String {
        voice.isActive ? "直接说，比如“在 B 站搜一下猫咪视频”" : "按 ⌥ 空格 或点上面的球开始说话"
    }
}

// MARK: - The Chrome tab being worked on

private struct PageCard: View {
    @EnvironmentObject var model: AppModel
    @ObservedObject var browser: TabManager

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "globe")
                .font(.system(size: 14))
                .foregroundStyle(Theme.accent)
                .frame(width: 28, height: 28)
                .background(RoundedRectangle(cornerRadius: 7).fill(Theme.accent.opacity(0.12)))
            VStack(alignment: .leading, spacing: 2) {
                switch browser.status {
                case .connected:
                    let t = browser.current
                    Text(t?.currentTitle ?? "新标签页").font(.system(size: 12, weight: .medium)).lineLimit(1)
                    Text(t?.url?.host ?? "Chrome · \(browser.tabs.count) 个标签页").font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
                case .connecting:
                    Text("正在打开 Chrome…").font(.system(size: 12, weight: .medium))
                case .failed(let msg):
                    Text("Chrome 没连上").font(.system(size: 12, weight: .medium))
                    Text(msg).font(.system(size: 11)).foregroundStyle(Theme.danger).lineLimit(2)
                case .idle:
                    Text("Chrome 没有打开").font(.system(size: 12, weight: .medium))
                    Text("开始说话时会自动打开").font(.system(size: 11)).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
            if browser.status != .connected {
                Button("打开") { model.openChrome() }.controlSize(.small)
            } else {
                IconButton(symbol: "arrow.up.forward.app", help: "切到 Chrome") { Chrome.activate() }
            }
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 10).fill(Theme.field))
        .id(browser.revision)
    }
}
