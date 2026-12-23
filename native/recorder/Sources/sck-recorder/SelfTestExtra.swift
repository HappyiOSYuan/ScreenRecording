import AppKit
import CoreGraphics
import Foundation

// Self-test phases added on top of the spike checks: window recording, clicks, self-exclusion,
// window closed, stdin EOF / stop / duration, microphone.

private func postScroll() {
    for _ in 0..<3 {
        CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: -20, wheel2: 0, wheel3: 0)?.post(tap: .cghidEventTap)
    }
}

@MainActor
extension SelfTest {
    func pass(_ name: String, _ ok: Bool, _ detail: String) {
        summary.append((name, ok, detail))
        log("selftest: \(ok ? "PASS" : "FAIL") \(name) - \(detail)")
    }

    func f2(_ d: Double) -> String { d.isNaN ? "n/a" : String(format: "%.2f", d) }

    func runExtra() async throws {
        try await windowPhase()
        try await excludePhase()
        try await windowClosedPhase()
        try await micPhase()
    }

    func probeDuration(_ url: URL) throws -> Double {
        let dur = try runProc(ffprobePath, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", url.path])
        return Double(String(decoding: dur.out, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
    }

    // MARK: window recording + clicks

    func windowPhase() async throws {
        let A = CGPoint(x: 300, y: 200), B = CGPoint(x: 420, y: 260)
        let size = CGSize(width: 800, height: 600)
        makeWindow(frameTL: CGRect(origin: A, size: size), shield: false, square: CGRect(x: 560, y: 40, width: 160, height: 160))
        try? await Task.sleep(nanoseconds: 600_000_000)
        let wid = CGWindowID(window.windowNumber)
        let rels: [(Double, Double)] = [(150, 120), (500, 300), (300, 450)]
        let origins = [A, A, B]
        let warps = zip(rels, origins).map { ($1.x + $0.0, $1.y + $0.1) }
        let clickRels: [(Double, Double)] = [(100, 500), (400, 540), (300, 350)]
        let clicks = zip([5.4, 5.9, 6.4], clickRels).map { ($0, CGPoint(x: B.x + $1.0, y: B.y + $1.1)) }
        let dir = out.appendingPathComponent("window")
        log("selftest: recording window \(wid) (cursor hidden, window move, 3 clicks)")
        var (sc, _) = try await record(dir: dir, showsCursor: false, audio: false, warps: warps, warpAt: [1.0, 2.3, 4.2],
                                       sounds: [], stopAt: 7.6, windowID: wid, moves: [(3.3, B)], clicks: clicks,
                                       extra: [(7.0, { postScroll() })])
        window.orderOut(nil)
        let m = try meta(dir)
        let scale = m["scale"] as! Double
        let firstPTS = m["firstFramePTS"] as! Double
        let px = m["sizePixels"] as! [String: Double]
        let pw = Int(px["w"]!), ph = Int(px["h"]!)
        sc.expectPx = rels.map { ($0.0 * scale, $0.1 * scale) }
        let n0 = summary.count

        let sizeOK = Double(pw) == size.width * scale && Double(ph) == size.height * scale
        pass("窗口录制: 画面尺寸 = 窗口像素", sizeOK, "\(pw)x\(ph) px (期望 \(Int(size.width * scale))x\(Int(size.height * scale)))")

        let hidden = try cursorCheck(label: "window_cursor_off", dir: dir, sc: sc, firstPTS: firstPTS, scale: scale, pw: pw, ph: ph)
        let maxHidden = hidden.map { $0["nonWhitePixels"] as! Int }.max() ?? -1
        let mp4 = dir.appendingPathComponent("screen.mp4")
        let gray = try grayPerFrame(mp4, cx: Int((sq.midX * scale).rounded()), cy: Int((sq.midY * scale).rounded()))
        let flashSeen = (gray.min() ?? 255) < 64 && (gray.max() ?? 0) > 192
        pass("窗口录制: 画面里无光标", maxHidden >= 0 && maxHidden <= 5 && flashSeen,
             "光标处非白像素最大 \(maxHidden); 窗口内黑块闪烁可见 \(flashSeen) (帧 \(gray.count))")

        let full = try readCursorFull(dir.appendingPathComponent("cursor.jsonl"))
        var errs: [Double] = []
        for (i, e) in sc.expectPx.enumerated() {
            let tw = sc.warpHost[i] - firstPTS
            let early = full.samples.filter { $0.t >= tw + 0.02 && $0.t <= tw + 0.2 }
            errs.append(early.map { hypot($0.x - e.x, $0.y - e.y) }.max() ?? .nan)
        }
        let maxErr = errs.filter { !$0.isNaN }.max() ?? .nan
        pass("窗口录制: 轨迹坐标 (窗口像素) 误差 ≤ 1px, 含窗口移动后", errs.count == 3 && !errs.contains { $0.isNaN } && maxErr <= 1.0,
             "每个 warp 最大误差 \(errs.map { f2($0) }.joined(separator: ", ")) px")

        let xs = Set(full.windows.map { Int($0.x.rounded()) })
        let span = (full.windows.last?.t ?? 0) - (full.windows.first?.t ?? 0)
        let rate = span > 0 ? Double(full.windows.count) / span : 0
        pass("窗口录制: window 行每 100ms 一条且记录到移动", rate >= 8 && rate <= 11 && xs.contains(300) && xs.contains(420),
             "\(full.windows.count) 行, \(f2(rate)) Hz, 出现过的 x: \(xs.sorted())")

        // Match each sent click to the nearest tap row of the same type (a real user click elsewhere is reported, not fatal).
        let downs = full.clicks.filter { $0.type == "down" }, ups = full.clicks.filter { $0.type == "up" }
        var cErr = 0.0, tErr = 0.0, matched = 0, detail: [String] = []
        for i in 0..<3 {
            let ex = clickRels[i].0 * scale, ey = clickRels[i].1 * scale
            for (rows, sent, ty) in [(downs, sc.clickDown[i], "down"), (ups, sc.clickUp[i], "up")] {
                guard let row = rows.min(by: { abs($0.t + firstPTS - sent) < abs($1.t + firstPTS - sent) }) else { continue }
                let te = (row.t + firstPTS - sent) * 1000
                if abs(te) > 200 { continue }
                matched += 1
                let ce = hypot(row.x - ex, row.y - ey)
                cErr = max(cErr, ce); tErr = max(tErr, abs(te))
                detail.append("\(ty)\(i): \(f2(ce))px \(f2(te))ms")
            }
        }
        pass("点击: 3 对 down/up, 坐标 ≤ 1px, 时间 ≤ 20ms", matched == 6 && cErr <= 1.0 && tErr <= 20,
             "tap 行 down \(downs.count) / up \(ups.count), 匹配 \(matched)/6; 最大坐标误差 \(f2(cErr)) px, 最大时间差 \(f2(tErr)) ms (\(detail.joined(separator: "; ")))")
        let vd = try probeDuration(mp4)
        let ds = m["durationSec"] as? Double ?? -1
        pass("meta.durationSec 与视频时长一致 (±0.1s)", ds > 0 && abs(ds - vd) <= 0.1, "durationSec \(f2(ds)) s, ffprobe \(f2(vd)) s")
        try scrollCheck(dir: dir, meta: m)
        report["window"] = ["meta": m, "telemetryErrPx": errs, "windowRows": full.windows.count, "clickRows": full.clicks.count]
        extraMD += ["## 5. 窗口录制 / 点击 (窗口 800x600 pt, 录制中移动一次)",
                    "- " + summary[n0...].map { "\($0.pass ? "PASS" : "FAIL") \($0.name): \($0.detail)" }.joined(separator: "\n- "), ""]
    }

    // MARK: cursor shape + scroll lines

    func typedLines(_ dir: URL) throws -> [[String: Any]] {
        try String(contentsOf: dir.appendingPathComponent("cursor.jsonl"), encoding: .utf8).split(separator: "\n")
            .compactMap { try JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
    }

    func shapeLinesCheck(dir: URL, meta m: [String: Any]) throws {
        let rows = try typedLines(dir)
        var defined = Set<Int>(), images = 0, shapes = 0, ordered = true, prev = -Double.infinity
        for o in rows {
            let t = o["t"] as! Double
            if t < prev { ordered = false }
            prev = t
            if o["type"] as? String == "cursorImage" { images += 1; defined.insert(o["id"] as! Int) }
            if o["type"] as? String == "shape" {
                shapes += 1
                if let id = o["id"] as? Int, !defined.contains(id) { ordered = false }
            }
        }
        let ok = shapes >= 1 && ordered && images == m["cursorShapes"] as? Int && shapes == m["shapeChanges"] as? Int
        pass("光标样式行: 按时间排序, 图像先定义后使用, 与 meta 计数一致", ok, "cursorImage \(images), shape \(shapes)")
    }

    func scrollCheck(dir: URL, meta m: [String: Any]) throws {
        let rows = try typedLines(dir).filter { $0["type"] as? String == "scroll" }
        let dy = rows.reduce(0.0) { $0 + ($1["dy"] as! Double) }, dx = rows.reduce(0.0) { $0 + ($1["dx"] as! Double) }
        // 3 events of -20 px (scroll down: content moves up) posted back to back.
        let ok = !rows.isEmpty && rows.count < 3 && dy < 0 && abs(dx) < 1 && rows.count == m["scrollEvents"] as? Int
        pass("滚轮: 合并成行, 向下滚 dy < 0", ok, "\(rows.count) 行, dx 合计 \(f2(dx)), dy 合计 \(f2(dy))")
    }

    // MARK: exclude self

    func excludePhase() async throws {
        setupWindow()
        try? await Task.sleep(nanoseconds: 500_000_000)
        let dir = out.appendingPathComponent("exclude")
        log("selftest: recording display with --exclude-pid (own window flashes black)")
        let pts: [(Double, Double)] = [(200, 150), (640, 400), (300, 650)]
        let (sc, _) = try await record(dir: dir, showsCursor: false, audio: false, warps: pts, warpAt: [0.8, 2.0, 3.2],
                                       sounds: [], stopAt: 4.6, excludePid: getpid())
        window.orderOut(nil)
        let m = try meta(dir)
        let scale = m["scale"] as! Double
        let mp4 = dir.appendingPathComponent("screen.mp4")
        let gray = try grayPerFrame(mp4, cx: Int((sq.midX * scale).rounded()), cy: Int((sq.midY * scale).rounded()))
        let first = m["firstFramePTS"] as! Double
        let ft = try frameTimes(mp4).map { $0 + first }
        // Compare the region while our window shows the black square vs just before it appears. If our window leaked
        // into the capture, the difference would be ~255.
        // Value at time t = last frame with timestamp <= t (a static screen produces no new frames).
        func at(_ t: Double) -> Double? {
            guard let i = ft.lastIndex(where: { $0 <= t }), i < gray.count else { return nil }
            return Double(gray[i])
        }
        var diffs: [Double] = []
        for k in 0..<sc.flashOn.count {
            if let on = at(sc.flashOn[k] + 0.2), let off = at(sc.flashOn[k] - 0.05) { diffs.append(abs(on - off)) }
        }
        let maxDiff = diffs.max() ?? .nan
        let ok = diffs.count == sc.flashOn.count && maxDiff <= 40 && (m["excludedApp"] as? Bool) == true
        pass("排除自身: 自己窗口闪黑块时录到的区域不变", ok,
             "闪黑期间 vs 闪黑前 区域平均灰度差 \(diffs.map { f2($0) }.joined(separator: ", ")) (泄漏时 ≈ 255; 共 \(gray.count) 帧); 闪黑 \(sc.flashOn.count) 次")
        extraMD += ["## 6. 排除自身窗口", "- \(summary.last!.pass ? "PASS" : "FAIL"): \(summary.last!.detail)", ""]
    }

    // MARK: window closed

    func windowClosedPhase() async throws {
        let A = CGPoint(x: 300, y: 200)
        makeWindow(frameTL: CGRect(origin: A, size: CGSize(width: 400, height: 300)), shield: false,
                   square: CGRect(x: 100, y: 60, width: 120, height: 120))
        try? await Task.sleep(nanoseconds: 500_000_000)
        let wid = CGWindowID(window.windowNumber)
        let dir = out.appendingPathComponent("windowclosed")
        var closedAt = 0.0, closedSeen = 0.0
        let w = window!
        log("selftest: recording window, closing it mid-recording")
        _ = try await record(dir: dir, showsCursor: false, audio: false, warps: [(A.x + 50, A.y + 50)], warpAt: [0.5],
                             sounds: [], stopAt: 4.0, windowID: wid,
                             onWindowClosed: { closedSeen = hostNow() },
                             extra: [(1.8, { closedAt = hostNow(); w.close() })])
        let m = try meta(dir)
        let d = try probeDuration(dir.appendingPathComponent("screen.mp4"))
        let lag = (closedSeen - closedAt) * 1000
        pass("窗口关闭: 触发 window closed 并正常收尾", closedSeen > 0 && (m["windowClosed"] as? Bool) == true && d > 0.5,
             "关闭后 \(f2(lag)) ms 检测到; screen.mp4 时长 \(f2(d)) s, ffprobe 可读")
        extraMD += ["## 7. 窗口被关闭", "- \(summary.last!.pass ? "PASS" : "FAIL"): \(summary.last!.detail)", ""]
    }

    // MARK: child-process tests: stdin EOF / stop / duration

    func processPhase() async throws {
        window?.orderOut(nil)
        guard let exe = Bundle.main.executableURL else { return }
        let n0 = summary.count
        for mode in ["eof", "stop", "duration"] {
            let dir = out.appendingPathComponent("proc-\(mode)")
            let p = Process()
            p.executableURL = exe
            p.arguments = ["record", "--out", dir.path] + (mode == "duration" ? ["--duration", "2"] : [])
            let inp = Pipe(), outp = Pipe()
            p.standardInput = inp; p.standardOutput = outp
            try p.run()
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            if mode == "eof" { try? inp.fileHandleForWriting.close() }
            if mode == "stop" { inp.fileHandleForWriting.write(Data("stop\n".utf8)) }
            var waited = 0.0
            while p.isRunning && waited < 15 { try? await Task.sleep(nanoseconds: 100_000_000); waited += 0.1 }
            if p.isRunning { p.terminate() }
            let text = String(decoding: outp.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            let d = try probeDuration(dir.appendingPathComponent("screen.mp4"))
            let reason = ["eof": "stdin-eof", "stop": "stdin", "duration": "duration"][mode]!
            let has = text.contains("\"reason\":\"\(reason)\"")
            let name = ["eof": "stdin EOF 等同 stop, 文件正常收尾", "stop": "stdin stop 正常收尾", "duration": "--duration 正常收尾"][mode]!
            pass(name, p.terminationStatus == 0 && has && d > 0.5, "退出码 \(p.terminationStatus), stopped.reason=\(reason) \(has), screen.mp4 时长 \(f2(d)) s; stdout: \(text.prefix(160))")
        }
        extraMD += ["## 8. 子进程收尾", "- " + summary[n0...].map { "\($0.pass ? "PASS" : "FAIL") \($0.name): \($0.detail)" }.joined(separator: "\n- "), ""]
    }

    // MARK: microphone

    func micPhase() async throws {
        let st = micStatusName()
        if st != "granted" {
            pass("麦克风 (--mic 第二条音轨 + level 事件)", true, "跳过：未授权 (permissions: microphone=\(st)); 自测不触发授权弹窗")
        } else {
            let dir = out.appendingPathComponent("mic")
            var levels: [Double] = []
            _ = try await record(dir: dir, showsCursor: false, audio: true, warps: [], warpAt: [], sounds: [], stopAt: 3.5,
                                 mic: true, onLevel: { levels.append($0) })
            let r = try runProc(ffprobePath, ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index",
                                              "-of", "csv=p=0", dir.appendingPathComponent("screen.mp4").path])
            let n = String(decoding: r.out, as: UTF8.self).split(separator: "\n").count
            pass("麦克风 (--mic 第二条音轨 + level 事件)", n == 2 && levels.count >= 20,
                 "音轨数 \(n); level 事件 \(levels.count) 条 (约每 100ms), 范围 \(f2(levels.min() ?? .nan))...\(f2(levels.max() ?? .nan)) dBFS")
        }
        extraMD += ["## 9. 麦克风", "- \(summary.last!.pass ? "PASS" : "FAIL"): \(summary.last!.detail)", ""]
    }
}
