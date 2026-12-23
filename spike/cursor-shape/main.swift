// 验证：命令行进程能否读到系统当前光标（其他应用设置的）的样式、热点和是否隐藏。
// 用法：cursor-shape <秒数>。只读光标，不截屏、不移动鼠标、不记录位置。
import AppKit
import CryptoKit

let seconds = CommandLine.arguments.count > 1 ? Double(CommandLine.arguments[1]) ?? 3 : 3
_ = NSApplication.shared

func hash(_ c: NSCursor) -> String {
    guard let d = c.image.tiffRepresentation else { return "no-image" }
    return SHA256.hash(data: d).prefix(4).map { String(format: "%02x", $0) }.joined()
}
let known: [(String, NSCursor)] = [
    ("箭头", .arrow), ("竖线", .iBeam), ("小手", .pointingHand), ("抓手张开", .openHand), ("抓手握紧", .closedHand),
    ("十字", .crosshair), ("左右调整", .resizeLeftRight), ("上下调整", .resizeUpDown), ("禁止", .operationNotAllowed),
    ("复制", .dragCopy), ("链接", .dragLink), ("右键菜单", .contextualMenu), ("竖排竖线", .iBeamCursorForVerticalLayout)
]
var names: [String: String] = [:]
for (n, c) in known { names[hash(c)] = names[hash(c)] ?? n }
print("已知样式 \(known.count) 种，图像互不相同的 \(names.count) 种")

struct Seen { var name: String; var size: NSSize; var hot: NSPoint; var count = 0; var apps = Set<String>() }
var seen: [String: Seen] = [:], order: [String] = []
var nilCount = 0, total = 0, changes = 0, last = "", cost: [Double] = []
let end = Date().addingTimeInterval(seconds)
while Date() < end {
    autoreleasepool {
        let t0 = DispatchTime.now().uptimeNanoseconds
        let cur = NSCursor.currentSystem
        total += 1
        if let c = cur {
            let h = hash(c)
            cost.append(Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6)
            if h != last { changes += 1; last = h }
            if seen[h] == nil { seen[h] = Seen(name: names[h] ?? "未知", size: c.image.size, hot: c.hotSpot); order.append(h) }
            seen[h]!.count += 1
        } else { nilCount += 1 }
        RunLoop.current.run(until: Date().addingTimeInterval(1.0 / 60))
    }
}
cost.sort()
print("采样 \(total) 次，读不到 \(nilCount) 次，样式切换 \(changes) 次")
if !cost.isEmpty { print(String(format: "单次耗时 中位 %.2fms，99%% %.2fms，最大 %.2fms", cost[cost.count / 2], cost[Int(Double(cost.count - 1) * 0.99)], cost.last!)) }
for h in order { let s = seen[h]!; print("\(h)  \(s.name)  \(Int(s.size.width))×\(Int(s.size.height))  热点(\(Int(s.hot.x)),\(Int(s.hot.y)))  \(s.count) 次") }
