// Draws the AudioDive app icon into AudioDive/Assets.xcassets/AppIcon.appiconset.
//   swift scripts/make-icon.swift
import AppKit

let out = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "AudioDive/Assets.xcassets/AppIcon.appiconset")
try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)

func color(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
    CGColor(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: a)
}

func draw(_ px: Int) -> Data {
    let s = CGFloat(px)
    let cs = CGColorSpace(name: CGColorSpace.sRGB)!
    let ctx = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    // macOS icon grid: 824/1024 rounded square, centred.
    let inset = s * 100 / 1024
    let rect = CGRect(x: inset, y: inset, width: s - 2 * inset, height: s - 2 * inset)
    let shape = CGPath(roundedRect: rect, cornerWidth: rect.width * 0.225, cornerHeight: rect.width * 0.225, transform: nil)
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -s * 0.01), blur: s * 0.03, color: color(0x000000, 0.35))
    ctx.addPath(shape); ctx.setFillColor(color(0x101124)); ctx.fillPath()
    ctx.restoreGState()
    ctx.saveGState()
    ctx.addPath(shape); ctx.clip()
    let bg = CGGradient(colorsSpace: cs, colors: [color(0x1B1C40), color(0x0C0D1C), color(0x0B2A2C)] as CFArray, locations: [0, 0.55, 1])!
    ctx.drawLinearGradient(bg, start: CGPoint(x: rect.minX, y: rect.maxY), end: CGPoint(x: rect.maxX, y: rect.minY), options: [])

    let c = CGPoint(x: s / 2, y: s / 2 + s * 0.01)
    let r = rect.width * 0.27
    // glow
    let glow = CGGradient(colorsSpace: cs, colors: [color(0x7C8CFF, 0.55), color(0x7C8CFF, 0)] as CFArray, locations: [0, 1])!
    ctx.drawRadialGradient(glow, startCenter: c, startRadius: r * 0.8, endCenter: c, endRadius: r * 1.9, options: [])
    // orb
    ctx.saveGState()
    ctx.addEllipse(in: CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r)); ctx.clip()
    let orb = CGGradient(colorsSpace: cs, colors: [color(0x5EEAD4), color(0x7C8CFF), color(0xC084FC)] as CFArray, locations: [0, 0.55, 1])!
    ctx.drawLinearGradient(orb, start: CGPoint(x: c.x - r, y: c.y - r), end: CGPoint(x: c.x + r, y: c.y + r), options: [])
    let hl = CGGradient(colorsSpace: cs, colors: [color(0xFFFFFF, 0.45), color(0xFFFFFF, 0)] as CFArray, locations: [0, 1])!
    ctx.drawRadialGradient(hl, startCenter: CGPoint(x: c.x - r * 0.3, y: c.y + r * 0.4), startRadius: 0,
                           endCenter: CGPoint(x: c.x - r * 0.3, y: c.y + r * 0.4), endRadius: r * 0.8, options: [])
    ctx.restoreGState()
    // sound waves
    ctx.setStrokeColor(color(0xFFFFFF, 0.85))
    ctx.setLineCap(.round)
    for (i, k) in [1.35, 1.6].enumerated() {
        ctx.setLineWidth(rect.width * (0.028 - CGFloat(i) * 0.006))
        ctx.setStrokeColor(color(0xFFFFFF, 0.8 - CGFloat(i) * 0.3))
        for side in [-1.0, 1.0] {
            let a0 = side < 0 ? CGFloat.pi * 0.78 : -CGFloat.pi * 0.22
            ctx.addArc(center: c, radius: r * CGFloat(k), startAngle: a0, endAngle: a0 + CGFloat.pi * 0.44, clockwise: false)
            ctx.strokePath()
        }
    }
    ctx.restoreGState()
    let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
    return rep.representation(using: .png, properties: [:])!
}

var images: [[String: String]] = []
for pt in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let name = "icon_\(pt)x\(pt)\(scale == 2 ? "@2x" : "").png"
        try draw(pt * scale).write(to: out.appendingPathComponent(name))
        images.append(["idiom": "mac", "scale": "\(scale)x", "size": "\(pt)x\(pt)", "filename": name])
    }
}
let contents: [String: Any] = ["images": images, "info": ["author": "xcode", "version": 1]]
try JSONSerialization.data(withJSONObject: contents, options: [.prettyPrinted, .sortedKeys]).write(to: out.appendingPathComponent("Contents.json"))
print("wrote \(out.path)")
