// 另一个进程：每 40ms 读一次光标是否可见、图像是否全透明，只在变化时输出。
import AppKit
setvbuf(stdout, nil, _IOLBF, 0)
_ = NSApplication.shared
typealias F = @convention(c) () -> UInt32
let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGCursorIsVisible")
let visible = sym.map { unsafeBitCast($0, to: F.self) }
func opaque(_ i: NSImage) -> Bool {
    guard let d = i.tiffRepresentation, let r = NSBitmapImageRep(data: d) else { return false }
    for y in 0..<r.pixelsHigh { for x in 0..<r.pixelsWide where (r.colorAt(x: x, y: y)?.alphaComponent ?? 0) > 0.02 { return true } }
    return false
}
var last = ""
let end = Date().addingTimeInterval(Double(CommandLine.arguments[1])!)
while Date() < end {
    autoreleasepool {
        let c = NSCursor.currentSystem
        let s = "visible=\(visible.map { String($0()) } ?? "无此函数") cursor=\(c == nil ? "nil" : "\(Int(c!.image.size.width))x\(Int(c!.image.size.height))") 有可见像素=\(c.map { opaque($0.image) ? 1 : 0 } ?? 0)"
        if s != last { last = s; print(String(format: "%.3f READ  ", Date().timeIntervalSince1970) + s) }
        RunLoop.current.run(until: Date().addingTimeInterval(0.04))
    }
}
