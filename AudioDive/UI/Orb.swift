import SwiftUI

/// The voice orb: breathes when idle, swells with your voice (teal) and with
/// the assistant's voice (violet).
struct Orb: View {
    @ObservedObject var meter: Meter
    var active: Bool
    var connecting: Bool
    var size: CGFloat = 28

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !active && !connecting)) { ctx in
            let t = ctx.date.timeIntervalSinceReferenceDate
            Canvas { g, s in
                let c = CGPoint(x: s.width / 2, y: s.height / 2)
                let base = min(s.width, s.height) / 2
                let inL = CGFloat(meter.input), outL = CGFloat(meter.output)
                let breathe = 0.04 * sin(t * 2.2)
                let pulse = connecting ? 0.08 * sin(t * 6) : 0
                let r = base * (0.62 + (active ? breathe : 0) + pulse + 0.30 * max(inL, outL))
                // glow
                let glow = Path(ellipseIn: CGRect(x: c.x - r * 1.35, y: c.y - r * 1.35, width: r * 2.7, height: r * 2.7))
                let glowColor = outL > inL ? Theme.accent : Theme.accent2
                g.fill(glow, with: .radialGradient(Gradient(colors: [glowColor.opacity(active ? 0.35 : 0.0), .clear]),
                                                   center: c, startRadius: r * 0.6, endRadius: r * 1.35))
                // body
                let body = Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2))
                let a = Angle(radians: t * 0.9)
                let colors: [Color] = active
                    ? [Theme.accent, Theme.accent2, Color(hex: 0xC084FC), Theme.accent]
                    : [Color.gray.opacity(0.55), Color.gray.opacity(0.35), Color.gray.opacity(0.55)]
                g.fill(body, with: .conicGradient(Gradient(colors: colors), center: c, angle: a))
                // highlight
                let hl = Path(ellipseIn: CGRect(x: c.x - r * 0.55, y: c.y - r * 0.75, width: r * 0.9, height: r * 0.6))
                g.fill(hl, with: .color(.white.opacity(0.28)))
            }
        }
        .frame(width: size, height: size)
    }
}
