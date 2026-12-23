import AppKit
import CoreGraphics
import Foundation

// `selftest-cursor`: checks the cursor style, scroll, event tap, dropped-frame-run and pending-frame logic without windows, mouse movement or recording.
// The current system cursor is only read.

@MainActor func runCursorCheck() -> Bool {
    var failures = 0
    func check(_ ok: Bool, _ name: String) {
        if !ok { failures += 1 }
        log("cursor check: \(ok ? "PASS" : "FAIL") \(name)")
    }
    var lines: [[String: Any]] = []
    var rawOK = true
    func sink(_ host: Double, _ line: (Double) -> String) {
        if let o = try? JSONSerialization.jsonObject(with: Data(line(0).utf8)) as? [String: Any] { lines.append(o) } else { rawOK = false }
    }
    var current: NSCursor?
    var shown = true
    func tracker() -> CursorShapeTracker {
        lines = []
        return CursorShapeTracker(read: { current }, visible: { shown }, sink: { sink($0, $1) })
    }
    func kindOfLastShape() -> String {
        guard let s = lines.last(where: { $0["type"] as? String == "shape" }) else { return "none" }
        if s["hidden"] as? Bool == true { return "hidden" }
        let def = lines.first { $0["type"] as? String == "cursorImage" && $0["id"] as? Int == s["id"] as? Int }
        return def?["kind"] as? String ?? "undefined"
    }

    // 0. a tap that was created but does not get enabled counts as failed (plain mach ports stand in for taps)
    func port() -> CFMachPort { CFMachPortCreate(nil, { _, _, _, _ in }, nil, nil)! }
    check(enabledTap(nil) == nil, "事件监听: 创建失败 → 失败")
    let dead = port()
    check(enabledTap(dead, enable: { _, _ in }, isEnabled: { _ in false }) == nil && !CFMachPortIsValid(dead),
          "事件监听: 创建成功但启用不了 → 失败并清理")
    let livePort = port()
    check(enabledTap(livePort, enable: { _, _ in }, isEnabled: { _ in true }) != nil && CFMachPortIsValid(livePort),
          "事件监听: 已启用 → 使用")
    CFMachPortInvalidate(livePort)

    // 1. every known system cursor, fed one by one through the same path as a recording
    let known = knownCursors()
    var wrong: [String] = []
    for k in known {
        let t = tracker()
        current = k.cursor
        t.sample(at: 1)
        let got = kindOfLastShape()
        let def = lines.first { $0["type"] as? String == "cursorImage" }
        let pngOK = (def?["png"] != nil) == (k.kind == "custom")
        log("cursor check:   \(k.name): \(got) \(Int(k.cursor.image.size.width))x\(Int(k.cursor.image.size.height))")
        if got != k.kind || !pngOK { wrong.append("\(k.name) 期望 \(k.kind) 得到 \(got)\(pngOK ? "" : " (png 不符)")") }
    }
    check(wrong.isEmpty, "\(known.count) 个系统光标的 kind \(wrong.joined(separator: "; "))")

    // 2. changes, hidden, unreadable, unchanged image
    var t = tracker()
    let arrow = classCursor("arrowCursor")!, ibeam = classCursor("IBeamCursor")!
    for (i, c) in [arrow, arrow, ibeam, ibeam, arrow, ibeam].enumerated() {
        current = c
        t.sample(at: Double(i))
    }
    check(t.shapeChanges == 4 && t.imageCount == 2, "只在变化时写 shape，图像只定义一次 (\(t.shapeChanges) 次, \(t.imageCount) 种)")
    // New objects with the same pixels, as `currentSystem` returns them.
    for i in 0..<20 { current = classCursor(i % 2 == 0 ? "arrowCursor" : "IBeamCursor"); t.sample(at: 10 + Double(i)) }
    check(t.classifications == 2, "图像没见过才做哈希 (\(t.classifications) 次)")
    shown = false; t.sample(at: 40)
    check(kindOfLastShape() == "hidden", "不可见 → hidden")
    shown = true; current = nil; t.sample(at: 41)
    check(kindOfLastShape() == "arrow", "读不到 → arrow")

    func solid(_ w: CGFloat, _ h: CGFloat, _ color: NSColor, hot: NSPoint = .zero) -> NSCursor {
        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        let ctx = CGContext(data: nil, width: Int(w), height: Int(h), bitsPerComponent: 8, bytesPerRow: 0, space: space,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.setFillColor(color.cgColor)
        ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        return NSCursor(image: NSImage(cgImage: ctx.makeImage()!, size: NSSize(width: w / 2, height: h / 2)), hotSpot: hot)
    }
    current = solid(32, 32, .clear); t.sample(at: 42)
    check(kindOfLastShape() == "hidden", "全透明图像 → hidden")

    // 3. a large custom image
    current = solid(600, 300, .red, hot: NSPoint(x: 3, y: 5)); t.sample(at: 43)
    let def = lines.last { $0["type"] as? String == "cursorImage" }
    let png = (def?["png"] as? String).flatMap { Data(base64Encoded: $0) }.flatMap { NSBitmapImageRep(data: $0) }
    check(kindOfLastShape() == "custom" && png?.pixelsWide == 256 && png?.pixelsHigh == 128 && def?["w"] as? Double == 300
          && def?["h"] as? Double == 150 && def?["hx"] as? Double == 3 && def?["hy"] as? Double == 5,
          "自定义图像: PNG 最长边 256, 宽高和热点为点 (\(png?.pixelsWide ?? 0)x\(png?.pixelsHigh ?? 0))")

    // 4. image limit, with and without an arrow among the first ones
    for withArrow in [true, false] {
        t = tracker()
        if withArrow { current = arrow; t.sample(at: 0) }
        for i in 0..<70 {
            current = solid(16, 16, NSColor(srgbRed: CGFloat(i) / 100, green: 0.5, blue: 0.5, alpha: 1))
            t.sample(at: Double(i + 1))
        }
        check(t.imageCount == CursorShapeTracker.maxImages && kindOfLastShape() == "arrow",
              "超过 64 种按 arrow (\(withArrow ? "先有箭头" : "没出现过箭头"): \(t.imageCount) 种)")
    }
    check(rawOK, "所有行都是合法 JSON")

    // 5. scroll merging
    var m = ScrollMerger()
    var rows: [ScrollMerger.Row] = []
    for (h, dx, dy) in [(0.00, 0.0, -5.0), (0.01, 1, -5), (0.02, 0, 0), (0.04, 0, -5), (0.06, 0, -5), (0.07, 0, 5), (0.08, 8, 1), (0.30, 8, 0)] {
        if let r = m.add(.init(host: h, x: 0, y: 0, dx: dx, dy: dy)) { rows.append(r) }
    }
    if let r = m.flush() { rows.append(r) }
    check(rows.map(\.host) == [0.00, 0.06, 0.07, 0.08, 0.30] && rows[0].dy == -15 && rows[0].dx == 1 && m.flush() == nil,
          "滚轮: 同方向 50ms 内合并, 换向另起一行 (\(rows.count) 行)")

    // 6. field signs, on an event that is built but never posted
    let ev = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: 30, wheel2: 12, wheel3: 0)
    let ns = ev.flatMap { NSEvent(cgEvent: $0) }
    let dy = ev?.getDoubleValueField(.scrollWheelEventPointDeltaAxis1) ?? 0, dx = ev?.getDoubleValueField(.scrollWheelEventPointDeltaAxis2) ?? 0
    check(dy > 0 && dx > 0 && ns.map { $0.scrollingDeltaY > 0 && $0.scrollingDeltaX > 0 } == true,
          "滚轮字段符号与 NSEvent.scrollingDelta 一致 (dx \(dx), dy \(dy))")

    // 7. dropped frame runs
    var d = DropRuns()
    check(d.runs.isEmpty && d.json.isEmpty && !d.truncated, "丢帧段: 没有丢帧 → 空数组")
    var logged = [(10.0, DropRuns.Reason.notReady), (10.5, .notReady), (11.4, .notReady), (12.4, .notReady)].map { d.add($0.0, $0.1) }
    check(d.runs == [.init(t: 10, end: 11.4, frames: 3, reason: .notReady), .init(t: 12.4, end: 12.4, frames: 1, reason: .notReady)]
          && logged == [true, false, false, true], "丢帧段: 间隔 < 1 秒合并, 满 1 秒另起一段")
    logged = [(12.5, DropRuns.Reason.appendFailed), (12.6, .writerStatus), (12.7, .writerStatus)].map { d.add($0.0, $0.1) }
    check(d.runs.suffix(2).map(\.reason) == [.appendFailed, .writerStatus] && d.runs.map(\.frames) == [3, 1, 1, 2]
          && logged == [true, true, false], "丢帧段: 原因不同分段")
    check(d.add(20, .notReady) && d.add(22, .notReady) && !d.add(24, .notReady) && d.runs.count == 7 && d.add(70, .notReady),
          "丢帧段: 日志每分钟最多 6 行, 段照记")
    d = DropRuns()
    for i in 0..<DropRuns.limit { _ = d.add(Double(i * 2), .notReady) }
    check(d.runs.count == 200 && !d.truncated, "丢帧段: 正好 200 段不算截断")
    let extra = d.add(398.5, .notReady), over = d.add(500, .notReady)
    check(!extra && !over && d.truncated && d.runs.count == 200 && d.runs.last?.frames == 2,
          "丢帧段: 超过 200 段不再新增, 末段仍可并入")

    // 8. the frame held while the video input is not ready
    var p = PendingFrame<Int>()
    var input = PendingFrame<Int>.Input.ready
    var appends = true
    var acceptsOne = false  // the input turns busy after taking a frame
    var written: [Int] = [], dropped: [Int] = []
    var reasons: [DropRuns.Reason] = []
    func write(_ f: Int) -> Bool {
        if acceptsOne { input = .busy }
        if appends { written.append(f) }
        return appends
    }
    func drop(_ f: Int, _ reason: DropRuns.Reason) { dropped.append(f); reasons.append(reason) }
    func add(_ f: Int) { p.add(f, input: { input }, write: write, drop: drop) }
    func flush() { p.flush(input: { input }, write: write, drop: drop) }
    func reset() {
        p = PendingFrame(); input = .ready; appends = true; acceptsOne = false
        written = []; dropped = []; reasons = []
    }
    var direct = true
    for f in 1...100 {
        add(f)
        direct = direct && written.last == f && p.frame == nil
    }
    check(direct && written == Array(1...100) && dropped.isEmpty, "待写帧: 一直就绪时逐帧直通")
    reset()
    add(1); input = .busy; add(2); flush()
    let held = p.frame == 2 && written == [1]
    input = .ready; acceptsOne = true; add(3)
    let inOrder = written == [1, 2] && p.frame == 3
    input = .ready; flush()
    check(held && inOrder && written == [1, 2, 3] && p.frame == nil && dropped.isEmpty, "待写帧: 短暂未就绪后按序补写")
    reset()
    input = .busy
    for f in 1...50 { add(f) }
    check(p.frame == 50 && written.isEmpty && dropped == Array(1...49) && reasons.allSatisfy { $0 == .notReady },
          "待写帧: 长时间未就绪只留最新帧")
    input = .ready; flush()
    check(written == [50] && dropped.count == 49 && p.frame == nil, "待写帧: 就绪后写出最新帧")
    reset()
    appends = false; add(1); input = .busy; add(2); input = .ready; flush()
    check(written.isEmpty && dropped == [1, 2] && reasons == [.appendFailed, .appendFailed] && p.frame == nil,
          "待写帧: 写入失败计入丢帧, 不重试")
    reset()
    input = .busy; add(1); input = .closed; flush(); add(2)
    check(written.isEmpty && dropped == [1, 2] && reasons == [.writerStatus, .writerStatus] && p.frame == nil,
          "待写帧: 写入器停止写入后不再保留")
    reset()
    input = .busy; add(1); flush()
    let waiting = p.frame == 1 && dropped.isEmpty
    p.discard(drop: drop); p.discard(drop: drop)
    check(waiting && written.isEmpty && dropped == [1] && reasons == [.notReady] && p.frame == nil,
          "待写帧: 停止时放弃仍待写的帧, 只计一次")

    var seed: UInt64 = 0x5EED
    func random(_ n: Int) -> Int {  // fixed-seed LCG: the same sequences on every run
        seed = seed &* 6364136223846793005 &+ 1442695040888963407
        return Int((seed >> 33) % UInt64(n))
    }
    var broken: [Int] = []
    for run in 0..<5000 {
        reset()
        var received = 0, ok = true
        for _ in 0..<(1 + random(40)) {
            input = random(2) == 0 ? .ready : .busy
            acceptsOne = random(3) == 0
            if random(3) == 0 { flush() } else { received += 1; add(received) }
            ok = ok && written.count + dropped.count + (p.frame == nil ? 0 : 1) == received
                && zip(written, written.dropFirst()).allSatisfy(<)
                && (p.frame == nil || p.frame == received)
                && (input != .ready || p.frame == nil)
        }
        input = .ready; flush()
        ok = ok && p.frame == nil && written.count + dropped.count == received
            && zip(written, written.dropFirst()).allSatisfy(<) && (received == 0 || written.last == received)
        if !ok { broken.append(run) }
    }
    check(broken.isEmpty, "待写帧: 5000 组随机序列 (写入 + 丢弃 + 待写 = 收到, 时刻递增, 就绪后末帧写入) \(broken.prefix(5))")

    // 9. the real system cursor, read off the main thread as in a recording
    var live: [[String: Any]] = []
    let began = DispatchTime.now().uptimeNanoseconds
    let real = CursorShapeTracker(sink: { _, line in
        if let o = try? JSONSerialization.jsonObject(with: Data(line(0).utf8)) as? [String: Any] { live.append(o) }
    })
    log("cursor check: 建样式表 " + String(format: "%.0fms", Double(DispatchTime.now().uptimeNanoseconds - began) / 1e6))
    let done = DispatchSemaphore(value: 0)
    var cost: [Double] = []
    DispatchQueue.global().async {
        for _ in 0..<90 {
            let a = DispatchTime.now().uptimeNanoseconds
            real.sample()
            cost.append(Double(DispatchTime.now().uptimeNanoseconds - a) / 1e6)
            Thread.sleep(forTimeInterval: 1.0 / 30)
        }
        done.signal()
    }
    done.wait()
    cost.sort()
    let kinds = live.compactMap { $0["kind"] as? String }
    log("cursor check: 系统当前光标 3 秒: kind \(kinds), shape \(real.shapeChanges) 次, 哈希 \(real.classifications) 次, "
        + String(format: "单次中位 %.2fms 最大 %.2fms", cost[cost.count / 2], cost[cost.count - 1]))
    log("cursor check: \(failures == 0 ? "全部通过" : "\(failures) 项未通过")")
    return failures == 0
}
