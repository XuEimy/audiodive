import AppKit
import SwiftUI

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private var panel: NSWindow!
    private var settingsWindow: NSWindow?
    private var hotKey: HotKey?
    private var lastEsc = Date.distantPast
    private var keyMonitor: Any?
    private var dockTimer: Timer?
    private var lastChromeFrame: CGRect = .zero
    #if DEBUG
    private var debugServer: DebugServer?
    #endif
    private var model: AppModel { AppModel.shared }
    static let panelWidth: CGFloat = 380

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        buildMenu()
        model.onOpenSettings = { [weak self] in self?.showSettings(nil) }
        model.onOpenChrome = { [weak self] in self?.openChrome() }

        let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        panel = NSWindow(contentRect: NSRect(x: screen.maxX - Self.panelWidth, y: screen.minY, width: Self.panelWidth, height: screen.height),
                         styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                         backing: .buffered, defer: false)
        panel.titlebarAppearsTransparent = true
        panel.titleVisibility = .hidden
        panel.title = "AudioDive"
        panel.minSize = NSSize(width: 320, height: 480)
        panel.isMovableByWindowBackground = true
        panel.contentView = NSHostingView(rootView: MainView(browser: model.browser, voice: model.voice).environmentObject(model))
        panel.delegate = self
        panel.isReleasedWhenClosed = false
        panel.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        openChrome()

        hotKey = HotKey.optionSpace { [weak self] in
            guard let self else { return }
            if !self.panel.isVisible { self.panel.orderFront(nil) }
            self.model.voice.toggle()
        }
        // Esc twice (while AudioDive is in front) ends the voice session.
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in
            guard let self, e.keyCode == 53 else { return e }
            let now = Date()
            if now.timeIntervalSince(self.lastEsc) < 0.5, self.model.voice.isActive { self.model.voice.stop() }
            self.lastEsc = now
            return e
        }
        dockTimer = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.followChrome() }
        }
        #if DEBUG
        debugServer = DebugServer(port: 47900)
        #endif
        if !model.settings.isConfigured { showSettings(nil) }
    }

    /// Start our Chrome to the left of the panel, filling the rest of the screen.
    func openChrome() {
        let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let fullHeight = NSScreen.screens.first?.frame.height ?? screen.maxY
        let chrome = CGRect(x: screen.minX, y: fullHeight - screen.maxY, width: screen.width - Self.panelWidth, height: screen.height)
        Task {
            try? await model.browser.connect(frame: chrome, startURL: "https://www.google.com")
            lastChromeFrame = .zero
            followChrome()
        }
    }

    /// Keep the panel docked on the right edge of the Chrome window.
    private func followChrome() {
        guard model.browser.isConnected, panel.isVisible, !panel.inLiveResize else { return }
        Task {
            guard let w = await model.browser.windowBounds(), w.state == "normal", w.frame != lastChromeFrame else { return }
            lastChromeFrame = w.frame
            let fullHeight = NSScreen.screens.first?.frame.height ?? 900
            let screen = NSScreen.screens.first { $0.frame.contains(CGPoint(x: w.frame.midX, y: fullHeight - w.frame.midY)) } ?? NSScreen.main
            let vf = screen?.visibleFrame ?? .zero
            var x = w.frame.maxX
            if x + Self.panelWidth > vf.maxX { x = vf.maxX - Self.panelWidth }
            let f = NSRect(x: x, y: fullHeight - w.frame.maxY, width: Self.panelWidth, height: w.frame.height)
            if panel.frame != f { panel.setFrame(f, display: true, animate: false) }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        panel.makeKeyAndOrderFront(nil)
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        model.voice.stop()
        // Close our Chrome with us: it is part of AudioDive, not the user's own browser.
        if let c = model.browser.connection {
            Task { _ = try? await c.send("Browser.close", timeout: 1) }
            RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if sender === panel { NSApp.terminate(nil); return false }
        return true
    }

    // MARK: - Menu

    private func buildMenu() {
        let main = NSMenu()
        func menu(_ title: String, _ items: [NSMenuItem]) {
            let item = NSMenuItem()
            let m = NSMenu(title: title)
            items.forEach { m.addItem($0) }
            item.submenu = m
            main.addItem(item)
        }
        func item(_ title: String, _ action: Selector?, _ key: String, _ mods: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            i.target = target
            return i
        }
        menu("AudioDive", [
            item("关于 AudioDive", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
            .separator(),
            item("设置…", #selector(showSettings(_:)), ",", target: self),
            .separator(),
            item("隐藏 AudioDive", #selector(NSApplication.hide(_:)), "h"),
            item("隐藏其他", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            .separator(),
            item("退出 AudioDive", #selector(NSApplication.terminate(_:)), "q"),
        ])
        menu("编辑", [
            item("撤销", Selector(("undo:")), "z"),
            item("重做", Selector(("redo:")), "z", [.command, .shift]),
            .separator(),
            item("剪切", #selector(NSText.cut(_:)), "x"),
            item("拷贝", #selector(NSText.copy(_:)), "c"),
            item("粘贴", #selector(NSText.paste(_:)), "v"),
            item("全选", #selector(NSText.selectAll(_:)), "a"),
        ])
        menu("语音", [
            item("开始/结束说话（⌥空格）", #selector(toggleVoice(_:)), "", target: self),
            item("静音麦克风", #selector(toggleMute(_:)), "m", [.command, .shift], target: self),
            .separator(),
            item("打开 Chrome", #selector(openChromeMenu(_:)), "o", [.command, .shift], target: self),
        ])
        menu("窗口", [
            item("最小化", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("关闭", #selector(NSWindow.performClose(_:)), "w"),
        ])
        NSApp.mainMenu = main
    }

    @objc func showSettings(_ sender: Any?) {
        if settingsWindow == nil {
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 470), styleMask: [.titled, .closable],
                             backing: .buffered, defer: false)
            w.title = "AudioDive 设置"
            w.contentView = NSHostingView(rootView: SettingsView(settings: model.settings))
            w.isReleasedWhenClosed = false
            w.center()
            settingsWindow = w
        }
        settingsWindow?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    @objc func toggleVoice(_ sender: Any?) { model.voice.toggle() }
    @objc func toggleMute(_ sender: Any?) { model.voice.muted.toggle() }
    @objc func openChromeMenu(_ sender: Any?) {
        if model.browser.isConnected { Chrome.activate() } else { openChrome() }
    }
}
