import AppKit
import CoreGraphics
import Foundation

// Self-test: white window + scripted cursor warps, flashes and sounds, then ffmpeg-based analysis.
// All times are host-clock seconds (same base as SCK PTS), see Recorder.hostNow().

let ffmpegPath = "/opt/homebrew/bin/ffmpeg"
let ffprobePath = "/opt/homebrew/bin/ffprobe"

struct ProcResult { var out: Data; var err: String; var status: Int32 }

func runProc(_ path: String, _ args: [String]) throws -> ProcResult {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: path)
    p.arguments = args
    let errURL = FileManager.default.temporaryDirectory.appendingPathComponent("sck-err-\(UUID().uuidString)")
    FileManager.default.createFile(atPath: errURL.path, contents: nil)
    let errH = try FileHandle(forWritingTo: errURL)
    let pipe = Pipe()
    p.standardOutput = pipe; p.standardError = errH
    try p.run()
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    try? errH.close()
    let err = (try? String(contentsOf: errURL, encoding: .utf8)) ?? ""
    try? FileManager.default.removeItem(at: errURL)
    return ProcResult(out: data, err: err, status: p.terminationStatus)
}

func stats(_ v: [Double]) -> (mean: Double, sd: Double) {
    guard !v.isEmpty else { return (.nan, .nan) }
    let m = v.reduce(0, +) / Double(v.count)
    let s = v.count > 1 ? (v.map { ($0 - m) * ($0 - m) }.reduce(0, +) / Double(v.count - 1)).squareRoot() : 0
    return (m, s)
}

/// What happened during one scripted recording, in host-clock seconds.
struct Scenario {
    var t0 = 0.0
    var warpPoints: [(x: Double, y: Double)] = []   // points, top-left origin
    var warpHost: [Double] = []
    var flashOn: [Double] = [], flashOff: [Double] = []
    var soundLaunch: [Double] = []
}

@MainActor
final class SelfTest {
    let out: URL
    var window: NSWindow!
    var square: NSView!
    // Flash square, in points, top-left origin.
    let sq = CGRect(x: 1080, y: 60, width: 160, height: 160)
    var report: [String: Any] = [:]
    var md: [String] = []

    init(outDir: URL) { out = outDir }

    func sleepUntil(_ h: Double) async {
        let d = h - hostNow()
        if d > 0 { try? await Task.sleep(nanoseconds: UInt64(d * 1e9)) }
    }

    func setupWindow() {
        let screen = NSScreen.screens[0]  // primary display
        window = NSWindow(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.level = NSWindow.Level(rawValue: Int(CGShieldingWindowLevel()))
        window.isOpaque = true
        window.backgroundColor = .white
        window.ignoresMouseEvents = true
        window.hasShadow = false
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let content = NSView(frame: CGRect(origin: .zero, size: screen.frame.size))
        content.wantsLayer = true
        content.layer?.backgroundColor = NSColor.white.cgColor
        window.contentView = content
        let flipY = screen.frame.height - sq.maxY  // window coords are bottom-left
        square = NSView(frame: CGRect(x: sq.minX, y: flipY, width: sq.width, height: sq.height))
        square.wantsLayer = true
        square.layer?.backgroundColor = NSColor.black.cgColor
        square.isHidden = true
        content.addSubview(square)
        window.orderFrontRegardless()
    }

    /// Show/hide the black square and return the host time right after the commit.
    func setFlash(_ on: Bool) -> Double {
        square.isHidden = !on
        window.contentView?.displayIfNeeded()
        CATransaction.flush()
        return hostNow()
    }

    /// Records one scripted scenario. Events are (offset seconds from t0, action).
    func record(dir: URL, showsCursor: Bool, audio: Bool, warps: [(Double, Double)], warpAt: [Double],
                sounds: [Double], stopAt: Double) async throws -> (Scenario, [String: Any]) {
        var opts = RecorderOptions(outDir: dir)
        opts.systemAudio = audio
        opts.showsCursor = showsCursor
        let rec = Recorder(opts)
        try await rec.start()
        var sc = Scenario()
        sc.warpPoints = warps
        sc.t0 = hostNow()
        enum Act { case warp(Int), on(Int), off(Int), sound }
        var evs: [(Double, Act)] = []
        for (i, w) in warpAt.enumerated() {
            evs.append((w, .warp(i))); evs.append((w + 0.3, .on(i))); evs.append((w + 0.7, .off(i)))
        }
        for s in sounds { evs.append((s, .sound)) }
        evs.sort { $0.0 < $1.0 }
        sc.warpHost = Array(repeating: 0, count: warps.count)
        sc.flashOn = Array(repeating: 0, count: warps.count)
        sc.flashOff = Array(repeating: 0, count: warps.count)
        for (off, act) in evs {
            await sleepUntil(sc.t0 + off)
            switch act {
            case .warp(let i):
                sc.warpHost[i] = hostNow()
                CGWarpMouseCursorPosition(CGPoint(x: warps[i].0, y: warps[i].1))
            case .on(let i): sc.flashOn[i] = setFlash(true)
            case .off(let i): sc.flashOff[i] = setFlash(false)
            case .sound:
                let p = Process()
                p.executableURL = URL(fileURLWithPath: "/usr/bin/afplay")
                p.arguments = ["/System/Library/Sounds/Glass.aiff"]
                sc.soundLaunch.append(hostNow())
                try p.run()
            }
        }
        await sleepUntil(sc.t0 + stopAt)
        let files = try await rec.stop()
        return (sc, files)
    }

    // MARK: ffmpeg analysis helpers

    func frameTimes(_ mp4: URL) throws -> [Double] {
        let r = try runProc(ffprobePath, ["-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time",
                                          "-of", "csv=p=0", mp4.path])
        return String(decoding: r.out, as: UTF8.self).split(separator: "\n")
            .compactMap { Double($0.split(separator: ",")[0]) }
    }

    /// One gray byte (mean over a small crop) per decoded frame, in decode order.
    func grayPerFrame(_ mp4: URL, cx: Int, cy: Int, size: Int = 40) throws -> [UInt8] {
        let r = try runProc(ffmpegPath, ["-v", "error", "-i", mp4.path, "-map", "0:v:0", "-vf",
            "crop=\(size):\(size):\(cx - size / 2):\(cy - size / 2),scale=1:1:flags=area,format=gray",
            "-f", "rawvideo", "-fps_mode", "passthrough", "-"])
        return [UInt8](r.out)
    }

    /// Crop 96x96 around (px,py) of frame index `idx`, save PNG, return count of non-white pixels.
    func cropNonWhite(_ mp4: URL, idx: Int, px: Double, py: Double, pw: Int, ph: Int, png: URL) throws -> Int {
        let size = 96
        let x = max(0, min(pw - size, Int(px.rounded()) - size / 2))
        let y = max(0, min(ph - size, Int(py.rounded()) - size / 2))
        let vf = "select=eq(n\\,\(idx)),crop=\(size):\(size):\(x):\(y)"
        _ = try runProc(ffmpegPath, ["-v", "error", "-y", "-i", mp4.path, "-vf", vf, "-frames:v", "1",
                                     "-fps_mode", "passthrough", png.path])
        let r = try runProc(ffmpegPath, ["-v", "error", "-i", png.path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
        let b = [UInt8](r.out)
        var n = 0
        var i = 0
        while i + 2 < b.count { if b[i] < 200 || b[i + 1] < 200 || b[i + 2] < 200 { n += 1 }; i += 3 }
        return b.isEmpty ? -1 : n
    }

    func readCursor(_ url: URL) throws -> (samples: [(t: Double, x: Double, y: Double)], clicks: Int) {
        var s: [(Double, Double, Double)] = []
        var clicks = 0
        for line in try String(contentsOf: url, encoding: .utf8).split(separator: "\n") {
            guard let o = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
            if o["type"] != nil { clicks += 1; continue }
            s.append((o["t"] as! Double, o["x"] as! Double, o["y"] as! Double))
        }
        return (s, clicks)
    }

    func meta(_ dir: URL) throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("meta.json"))) as! [String: Any]
    }

    // MARK: cursor visual check

    /// Returns per-warp results. `frameT` = host times of frames.
    /// The crop is centred on the cursor position from telemetry at the chosen frame's time (not on the warp
    /// target), so a human nudging the mouse during the test cannot make the check pass trivially.
    func cursorCheck(label: String, dir: URL, sc: Scenario, firstPTS: Double, scale: Double,
                     pw: Int, ph: Int) throws -> [[String: Any]] {
        let (cur, _) = try readCursor(dir.appendingPathComponent("cursor.jsonl"))
        let mp4 = dir.appendingPathComponent("screen.mp4")
        let ft = try frameTimes(mp4).map { $0 + firstPTS }
        let cropDir = out.appendingPathComponent("crops")
        try FileManager.default.createDirectory(at: cropDir, withIntermediateDirectories: true)
        var res: [[String: Any]] = []
        for (i, w) in sc.warpPoints.enumerated() {
            let target = sc.warpHost[i] + 0.65  // inside the pause, while the flash is on
            guard let idx = ft.lastIndex(where: { $0 <= target }) else { continue }
            let png = cropDir.appendingPathComponent("\(label)_\(i).png")
            let ct = ft[idx] - firstPTS
            let near = cur.min { abs($0.t - ct) < abs($1.t - ct) }
            let px = near?.x ?? w.x * scale, py = near?.y ?? w.y * scale
            let n = try cropNonWhite(mp4, idx: idx, px: px, py: py, pw: pw, ph: ph, png: png)
            let delta = ft[idx] - sc.warpHost[i]
            res.append(["warp": i, "cropCenterPxX": px, "cropCenterPxY": py, "cursorDistFromWarpPx": hypot(px - w.x * scale, py - w.y * scale), "frameIndex": idx,
                        "frameTimeAfterWarpSec": delta, "nonWhitePixels": n, "crop": png.path,
                        "frameIsAfterWarp": delta > 0.2])
        }
        return res
    }

    // MARK: main

    func run() async throws {
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        setupWindow()
        try? await Task.sleep(nanoseconds: 500_000_000)

        let pts: [(Double, Double)] = [(200, 150), (640, 400), (300, 650), (900, 500)]
        let mainDir = out.appendingPathComponent("main")
        log("selftest: recording main scenario (cursor hidden, system audio)")
        let (sc, _) = try await record(dir: mainDir, showsCursor: false, audio: true, warps: pts,
                                       warpAt: [1.0, 2.3, 3.6, 4.9], sounds: [0.9, 3.6, 6.2], stopAt: 8.3)
        let m = try meta(mainDir)
        let firstPTS = m["firstFramePTS"] as! Double
        let scale = m["scale"] as! Double
        let px = (m["sizePixels"] as! [String: Double])
        let pw = Int(px["w"]!), ph = Int(px["h"]!)

        // Control: cursor drawn by SCK -> the check must find it.
        let ctlDir = out.appendingPathComponent("control")
        log("selftest: recording control (showsCursor = true)")
        let (cs, _) = try await record(dir: ctlDir, showsCursor: true, audio: false, warps: Array(pts.prefix(2)),
                                       warpAt: [0.8, 2.0], sounds: [], stopAt: 3.3)
        let cm = try meta(ctlDir)
        window.orderOut(nil)

        // 1. cursor visual
        let hidden = try cursorCheck(label: "cursor_off", dir: mainDir, sc: sc, firstPTS: firstPTS, scale: scale, pw: pw, ph: ph)
        let control = try cursorCheck(label: "cursor_on_control", dir: ctlDir, sc: cs,
                                      firstPTS: cm["firstFramePTS"] as! Double, scale: scale, pw: pw, ph: ph)
        let maxHidden = hidden.map { $0["nonWhitePixels"] as! Int }.max() ?? -1
        let minControl = control.map { $0["nonWhitePixels"] as! Int }.min() ?? -1
        let allAfter = hidden.allSatisfy { $0["frameIsAfterWarp"] as! Bool }
        let cursorAbsent = maxHidden >= 0 && maxHidden <= 5 && minControl >= 50 && allAfter
        report["cursorVisual"] = ["verdictCursorAbsent": cursorAbsent, "maxNonWhiteHidden": maxHidden,
                                  "minNonWhiteControl": minControl, "framesAllAfterWarp": allAfter,
                                  "hidden": hidden, "control": control]

        // 2. telemetry alignment
        let (samples, clicks) = try readCursor(mainDir.appendingPathComponent("cursor.jsonl"))
        var tel: [[String: Any]] = []
        var maxErr = 0.0
        for (i, w) in pts.enumerated() {
            let tx = w.0 * scale, ty = w.1 * scale
            let tw = sc.warpHost[i] - firstPTS
            // Error is measured right after the warp (0.02..0.2 s); the rest of the pause is reported
            // separately because a human nudging the mouse shows up there.
            let early = samples.filter { $0.t >= tw + 0.02 && $0.t <= tw + 0.2 }
            let inPause = samples.filter { $0.t >= tw + 0.2 && $0.t <= tw + 1.0 }
            let err = early.map { hypot($0.x - tx, $0.y - ty) }.max() ?? .nan
            let errPause = inPause.map { hypot($0.x - tx, $0.y - ty) }.max() ?? .nan
            maxErr = max(maxErr, err)
            let reach = samples.first { $0.t >= tw - 0.05 && hypot($0.x - tx, $0.y - ty) < 1.5 }
            tel.append(["warp": i, "targetPx": [tx, ty], "samplesInPause": inPause.count, "maxErrorPx": err, "maxDriftLaterInPausePx": errPause,
                        "reachDelayMs": reach.map { ($0.t - tw) * 1000 } ?? Double.nan])
        }
        let spanT = (samples.last?.t ?? 0) - (samples.first?.t ?? 0)
        let rate = spanT > 0 ? Double(samples.count) / spanT : 0
        let reachMs = tel.compactMap { $0["reachDelayMs"] as? Double }.filter { !$0.isNaN }
        report["telemetry"] = ["maxErrorPx": maxErr, "sampleRateHz": rate, "sampleCount": samples.count,
                               "clickEvents": clicks, "perWarp": tel,
                               "reachDelayMsMean": stats(reachMs).mean,
                               "clockOffsetHostMinusUptimeSec": m["clockOffsetHostMinusUptime"] as Any]

        // 3. flash latency
        let mp4 = mainDir.appendingPathComponent("screen.mp4")
        let ft = try frameTimes(mp4).map { $0 + firstPTS }
        let cx = Int((sq.midX * scale).rounded()), cy = Int((sq.midY * scale).rounded())
        let gray = try grayPerFrame(mp4, cx: cx, cy: cy)
        var onLat: [Double] = [], offLat: [Double] = []
        if gray.count == ft.count {
            for k in 0..<sc.flashOn.count {
                if let i = (0..<ft.count).first(where: { ft[$0] >= sc.flashOn[k] - 0.03 && gray[$0] < 64 }) {
                    onLat.append((ft[i] - sc.flashOn[k]) * 1000)
                }
                if let i = (0..<ft.count).first(where: { ft[$0] >= sc.flashOff[k] - 0.03 && gray[$0] > 192 }) {
                    offLat.append((ft[i] - sc.flashOff[k]) * 1000)
                }
            }
        }
        let allLat = onLat + offLat
        let so = stats(onLat), sf = stats(offLat), sa = stats(allLat)
        report["flashLatency"] = ["frameCountMatchesGray": gray.count == ft.count, "onMs": onLat, "offMs": offLat,
                                  "meanMs": sa.mean, "stdevMs": sa.sd, "onMeanMs": so.mean, "offMeanMs": sf.mean]

        // 4. audio
        report["audio"] = try audioCheck(mainDir: mainDir, sc: sc, firstPTS: firstPTS, meta: m)

        report["meta"] = m
        report["controlMeta"] = cm
        try writeReports(hidden: hidden, control: control, tel: tel, maxErr: maxErr, rate: rate, clicks: clicks,
                         onLat: onLat, offLat: offLat, so: so, sf: sf, sa: sa, cursorAbsent: cursorAbsent,
                         maxHidden: maxHidden, minControl: minControl, allAfter: allAfter, reachMs: reachMs, m: m)
        log("selftest done: \(out.path)/report.md")
        emit(["event": "selftest", "report": out.appendingPathComponent("report.md").path])
    }

    func audioCheck(mainDir: URL, sc: Scenario, firstPTS: Double, meta m: [String: Any]) throws -> [String: Any] {
        let mp4 = mainDir.appendingPathComponent("screen.mp4")
        let vd = try runProc(ffmpegPath, ["-hide_banner", "-nostats", "-i", mp4.path, "-map", "0:a:0",
                                          "-af", "volumedetect", "-f", "null", "-"])
        func grab(_ key: String) -> Double? {
            guard let r = vd.err.range(of: key + ": ") else { return nil }
            return Double(vd.err[r.upperBound...].prefix { $0 != " " && $0 != "\n" })
        }
        let meanVol = grab("mean_volume"), maxVol = grab("max_volume")
        let st = try runProc(ffprobePath, ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=start_time",
                                           "-of", "csv=p=0", mp4.path])
        let aStart = Double(String(decoding: st.out, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
        let raw = try runProc(ffmpegPath, ["-v", "error", "-i", mp4.path, "-map", "0:a:0", "-f", "f32le",
                                           "-ac", "1", "-ar", "48000", "-"]).out
        let n = raw.count / 4
        let samples: [Float] = raw.withUnsafeBytes { Array($0.bindMemory(to: Float.self).prefix(n)) }
        func rmsDb(hostFrom a: Double, hostTo b: Double) -> Double {
            let i0 = max(0, Int((a - firstPTS - aStart) * 48000)), i1 = min(n, Int((b - firstPTS - aStart) * 48000))
            guard i1 > i0 else { return .nan }
            var acc = 0.0
            for i in i0..<i1 { acc += Double(samples[i]) * Double(samples[i]) }
            return 20 * log10(max((acc / Double(i1 - i0)).squareRoot(), 1e-6))
        }
        // Glass.aiff is 1.65 s. Sound window: 0.25..1.25 s after launch. Silence: before the first
        // launch and after each sound has ended (launch + 1.95 s) until the next launch - 0.1 s.
        let dur = 1.65
        var soundDb: [Double] = [], silenceDb: [Double] = []
        for l in sc.soundLaunch { soundDb.append(rmsDb(hostFrom: l + 0.25, hostTo: l + 1.25)) }
        silenceDb.append(rmsDb(hostFrom: sc.t0 + 0.3, hostTo: sc.soundLaunch[0] - 0.1))
        for (i, l) in sc.soundLaunch.enumerated() {
            let end = i + 1 < sc.soundLaunch.count ? sc.soundLaunch[i + 1] - 0.1 : l + dur + 0.3 + 0.5
            let start = l + dur + 0.3
            if end - start > 0.3 { silenceDb.append(rmsDb(hostFrom: start, hostTo: end)) }
        }
        let soundMean = stats(soundDb.filter { !$0.isNaN }).mean
        let silenceMax = silenceDb.filter { !$0.isNaN }.max() ?? .nan
        let captured = !soundMean.isNaN && soundMean > -60 && (soundMean - silenceMax) > 20
        return ["verdictCaptured": captured, "meanVolumeDb": meanVol as Any, "maxVolumeDb": maxVol as Any,
                "soundWindowRmsDb": soundDb, "silenceWindowRmsDb": silenceDb, "audioStartTime": aStart,
                "systemAudioSamples": m["systemAudioSamples"] as Any]
    }

    func writeReports(hidden: [[String: Any]], control: [[String: Any]], tel: [[String: Any]], maxErr: Double,
                      rate: Double, clicks: Int, onLat: [Double], offLat: [Double],
                      so: (mean: Double, sd: Double), sf: (mean: Double, sd: Double), sa: (mean: Double, sd: Double),
                      cursorAbsent: Bool, maxHidden: Int, minControl: Int, allAfter: Bool, reachMs: [Double],
                      m: [String: Any]) throws {
        func f(_ d: Double, _ p: Int = 1) -> String { d.isNaN ? "n/a" : String(format: "%.\(p)f", d) }
        let a = report["audio"] as! [String: Any]
        let audioOK = a["verdictCaptured"] as! Bool
        let px = m["sizePixels"] as! [String: Any], pt = m["sizePoints"] as! [String: Any]
        md = ["# sck-recorder 自测报告", "",
              "显示器: \(pt["w"]!)x\(pt["h"]!) pt, \(px["w"]!)x\(px["h"]!) px, scale \(m["scale"]!); 视频编码 H.264; fps \(m["fps"]!)",
              "帧: 写入 \(m["frames"]!), 背压丢弃 \(m["droppedBackpressure"]!), 状态计数(0 complete,1 idle,4 started) \((m["frameStatusCounts"] as! [String: Int]).sorted { $0.key < $1.key }.map { "\($0.key):\($0.value)" }.joined(separator: " "))", "",
              "## 1. 光标是否被录入 (showsCursor = false)",
              "结论: **\(cursorAbsent ? "光标不在画面中 (absent)" : "未通过, 见数字")**",
              "- 4 个 warp 点, 以遥测中该帧时刻的光标位置为中心的 96x96 裁剪区内非白像素数(任一通道<200): \(hidden.map { String($0["nonWhitePixels"] as! Int) }.joined(separator: ", ")) (最大 \(maxHidden))",
              "- 对照组 (showsCursor = true) 同方法非白像素数: \(control.map { String($0["nonWhitePixels"] as! Int) }.joined(separator: ", ")) (最小 \(minControl)), 说明检测方法有效",
              "- 所取帧均在 warp 之后 >0.2s: \(allAfter)",
              "- 证据: \(out.path)/crops/cursor_off_*.png 与 cursor_on_control_*.png", "",
              "## 2. 鼠标遥测对齐",
              "- warp 后 0.02-0.2s 内与 warp 坐标(帧像素)最大误差: \(f(maxErr, 2)) px; 采样率 \(f(rate, 1)) Hz (\(m["cursorSamples"]!) 条); 停顿后段漂移(人手碰鼠标会体现在这里) \(tel.map { f($0["maxDriftLaterInPausePx"] as! Double, 1) }.joined(separator: ", ")) px",
              "- 遥测首次到达新点相对 warp 调用的延迟 (ms): \(reachMs.map { f($0) }.joined(separator: ", ")), 平均 \(f(stats(reachMs).mean))",
              "- 时钟: host clock 与 systemUptime 的差 \(m["clockOffsetHostMinusUptime"]!) s (同一时基); 点击事件数 \(clicks) (自测不发点击, 期望 0)",
              "- 证据: \(out.path)/main/cursor.jsonl", "",
              "## 3. 系统声音",
              "结论: **\(audioOK ? "系统声音已录入 (captured)" : "未确认录到系统声音")**",
              "- 整轨 volumedetect: mean \(a["meanVolumeDb"] as? Double ?? .nan) dB, max \(a["maxVolumeDb"] as? Double ?? .nan) dB; 音频样本数 \(m["systemAudioSamples"]!)",
              "- 出声窗口 RMS (dBFS): \((a["soundWindowRmsDb"] as! [Double]).map { f($0) }.joined(separator: ", "))",
              "- 静音窗口 RMS (dBFS): \((a["silenceWindowRmsDb"] as! [Double]).map { f($0) }.joined(separator: ", "))",
              "- 证据: \(out.path)/main/screen.mp4 (音轨 0)", "",
              "## 4. 采集延迟 (黑方块提交 -> 首个变黑/变白帧 PTS)",
              "- 变黑 (ms): \(onLat.map { f($0) }.joined(separator: ", ")), 平均 \(f(so.mean))",
              "- 变白 (ms): \(offLat.map { f($0) }.joined(separator: ", ")), 平均 \(f(sf.mean))",
              "- 全部: 平均 \(f(sa.mean)) ms, 标准差 \(f(sa.sd)) ms (样本 \(onLat.count + offLat.count))", ""]
        try md.joined(separator: "\n").write(to: out.appendingPathComponent("report.md"), atomically: true, encoding: .utf8)
        let jd = try JSONSerialization.data(withJSONObject: sanitize(report), options: [.prettyPrinted, .sortedKeys])
        try jd.write(to: out.appendingPathComponent("report.json"))
    }

    /// JSONSerialization rejects NaN/inf: replace with null.
    func sanitize(_ v: Any) -> Any {
        if let d = v as? Double { return d.isFinite ? d : NSNull() }
        if let a = v as? [Any] { return a.map(sanitize) }
        if let d = v as? [String: Any] { return d.mapValues(sanitize) }
        return v
    }
}
