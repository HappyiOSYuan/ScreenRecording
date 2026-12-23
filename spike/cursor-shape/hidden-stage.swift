// 弹出小窗口，用几种方式隐藏光标再恢复；约 5 秒后自动退出（进程退出时系统也会恢复光标）。
import AppKit
setvbuf(stdout, nil, _IOLBF, 0)
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let previous = NSWorkspace.shared.frontmostApplication
let clear = NSCursor(image: NSImage(size: NSSize(width: 16, height: 16), flipped: false) { _ in true }, hotSpot: .zero)
var wanted = NSCursor.arrow
final class V: NSView { override func resetCursorRects() { addCursorRect(bounds, cursor: wanted) } }
let m = NSEvent.mouseLocation
let win = NSWindow(contentRect: NSRect(x: m.x - 180, y: m.y - 100, width: 360, height: 200), styleMask: [.titled], backing: .buffered, defer: false)
win.title = "光标隐藏测试（5 秒后自动关闭）"
win.level = .floating
let view = V(); win.contentView = view
win.makeKeyAndOrderFront(nil); app.activate(ignoringOtherApps: true)
func use(_ c: NSCursor) { wanted = c; win.invalidateCursorRects(for: view); c.set() }
let steps: [(Double, String, () -> Void)] = [
    (0.8, "正常", { use(.arrow) }), (1.6, "hide", { NSCursor.hide() }), (2.4, "正常", { NSCursor.unhide() }),
    (3.0, "透明图像", { use(clear) }), (3.8, "正常", { use(.arrow) }),
    (4.4, "打字时隐藏", { NSCursor.setHiddenUntilMouseMoves(true) }), (5.2, "结束", { NSCursor.setHiddenUntilMouseMoves(false) })
]
for (t, name, f) in steps {
    DispatchQueue.main.asyncAfter(deadline: .now() + t) {
        f(); print(String(format: "%.3f STAGE %@ active=%d inWindow=%d", Date().timeIntervalSince1970, name, app.isActive ? 1 : 0, win.frame.contains(NSEvent.mouseLocation) ? 1 : 0))
        if name == "结束" { win.orderOut(nil); previous?.activate(); exit(0) }
    }
}
app.run()
