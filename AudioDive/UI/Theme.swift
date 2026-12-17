import SwiftUI

enum Theme {
    static let accent = Color(hex: 0x7C8CFF)
    static let accent2 = Color(hex: 0x5EEAD4)
    static let danger = Color(hex: 0xFF6B6B)
    static let chrome = Color(nsColor: .windowBackgroundColor)
    static let field = Color.primary.opacity(0.06)
    static let hairline = Color.primary.opacity(0.08)
}

extension Color {
    init(hex: UInt32, alpha: Double = 1) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255, opacity: alpha)
    }
}

/// Small borderless icon button used in the toolbar.
struct IconButton: View {
    let symbol: String
    var help = ""
    var active = false
    var disabled = false
    let action: () -> Void
    @State private var hover = false

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(active ? Theme.accent : Color.primary.opacity(disabled ? 0.25 : 0.75))
                .frame(width: 28, height: 26)
                .background(RoundedRectangle(cornerRadius: 6).fill(Color.primary.opacity(hover && !disabled ? 0.08 : 0)))
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .help(help)
        .onHover { hover = $0 }
    }
}
