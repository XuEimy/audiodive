import AppKit
import Combine

@MainActor
final class AppModel: ObservableObject {
    static let shared = AppModel()

    let settings: AppSettings
    let browser: TabManager
    let tools: BrowserTools
    let voice: VoiceSession

    var onOpenSettings: (() -> Void)?
    var onOpenChrome: (() -> Void)?

    private init() {
        settings = AppSettings()
        browser = TabManager()
        tools = BrowserTools(browser: browser)
        voice = VoiceSession(settings: settings, tools: tools)
    }

    func openSettings() { onOpenSettings?() }
    func openChrome() { onOpenChrome?() }
}
