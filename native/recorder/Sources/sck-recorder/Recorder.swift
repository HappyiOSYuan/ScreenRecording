import AVFoundation
import AppKit
import Carbon
import CoreMedia
import Foundation
import ScreenCaptureKit

// MARK: - Helpers

/// Seconds on the host-time clock (mach_absolute_time based). SCK sample PTS, NSEvent.timestamp and
/// CGEvent.timestamp / 1e9 are all expressed on this base (verified, see PROTOCOL.md).
func hostNow() -> Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds }

/// Caret rectangle filled in asynchronously by the AX queue (frame pixels, top-left origin).
final class CaretBox: @unchecked Sendable {
    var rect: CGRect?
    var source: String?  // "ax" | "marked" | "ime"
    var pid: pid_t = 0   // process the key event was delivered to (0 = unknown)
}

/// Owner pid of the top-most normal (layer 0) on-screen window: a live replacement for the cached
/// NSWorkspace.frontmostApplication, which a command-line process only refreshes through notifications.
func topWindowPid() -> pid_t? {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else { return nil }
    for w in list {
        guard let layer = w[kCGWindowLayer as String] as? Int, layer == 0,
              (w[kCGWindowAlpha as String] as? Double ?? 1) > 0.01,
              let pid = w[kCGWindowOwnerPID as String] as? Int32 else { continue }
        return pid
    }
    return nil
}

/// One JSON object per line on stdout (the protocol the Electron parent reads).
func emit(_ obj: [String: Any]) {
    guard let d = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]) else { return }
    FileHandle.standardOutput.write(d + Data("\n".utf8))
}

func log(_ s: String) { FileHandle.standardError.write(Data((s + "\n").utf8)) }

struct RecorderOptions {
    var outDir: URL
    var displayID: CGDirectDisplayID? = nil
    var windowID: CGWindowID? = nil
    var excludePid: pid_t? = nil
    var fps = 60
    var systemAudio = false
    var mic = false
    var showsCursor = false  // false in production; true only for the self-test control
}

struct RecError: Error, CustomStringConvertible {
    let description: String
    init(_ d: String) { description = d }
}

// MARK: - Recorder

/// Enables a freshly created event tap and returns it only if it really is enabled.
/// When the accessibility grant no longer matches the app (new signature), `tapCreate` of a listen-only tap still
/// succeeds, but the tap stays disabled and never delivers an event: invalidate it and report it as failed.
func enabledTap(_ tap: CFMachPort?,
                enable: (CFMachPort, Bool) -> Void = { CGEvent.tapEnable(tap: $0, enable: $1) },
                isEnabled: (CFMachPort) -> Bool = { CGEvent.tapIsEnabled(tap: $0) }) -> CFMachPort? {
    guard let tap else { return nil }
    enable(tap, true)
    if isEnabled(tap) { return tap }
    CFMachPortInvalidate(tap)
    return nil
}

final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let opts: RecorderOptions
    /// Called (on an arbitrary queue) if the stream dies on its own.
    var onFatal: ((String) -> Void)?
    /// Called once (arbitrary queue) when the recorded window disappears.
    var onWindowClosed: (() -> Void)?
    /// Microphone level in dBFS, roughly every 100 ms (arbitrary queue).
    var onLevel: ((Double) -> Void)?

    // Everything below `q` is touched only on this serial queue.
    private let q = DispatchQueue(label: "sck.samples")
    private var stream: SCStream?
    private var writer: AVAssetWriter!
    private var vIn: AVAssetWriterInput!
    private var sysIn: AVAssetWriterInput?
    private var micIn: AVAssetWriterInput?
    private var firstPTS: CMTime?
    private var frames = 0, droppedBackpressure = 0, notReady = 0
    private var dropRuns = DropRuns()
    private var pending = PendingFrame<CMSampleBuffer>()
    private var statusCounts: [Int: Int] = [:]
    private var sysSamples = 0, micSamples = 0, audioDroppedEarly = 0
    private var sysDropped = 0, micDropped = 0      // samples lost after the first frame
    private var firstAudioPTS: [String: Double] = [:]

    // Cursor telemetry
    private let lock = NSLock()
    private var cursorLines: [(host: Double, line: (Double) -> String)] = []
    private var timer: DispatchSourceTimer?
    private var windowTimer: DispatchSourceTimer?
    private var tap: CFMachPort?
    private var tapSource: CFRunLoopSource?
    private var clickCount = 0
    private var shapes: CursorShapeTracker?
    private var scroll = ScrollMerger()             // guarded by `lock`
    private var scrollCount = 0                     // rows written (guarded by `lock`)
    private var mouseTapEvents = 0
    private var keyBoxes: [CaretBox] = []          // one per key event (boxes may be shared inside a 50ms window)
    private var pendingCaretBoxes: [CaretBox] = []   // keys waiting for the next AX query (guarded by `lock`)
    private var caretDrainScheduled = false
    private var lastCaretHeight: CGFloat?                   // touched only on axQueue
    private var imeBundleID: String?                         // guarded by `lock`
    private var cachedFocus: (pid: pid_t, el: AXUIElement)?  // touched only on axQueue
    private var inputSourceObserver: NSObjectProtocol?
    private let axQueue = DispatchQueue(label: "sck.caret", qos: .userInitiated)
    private var lastVideoPTS = 0.0
    private var lastVideoSample: CMSampleBuffer?  // newest frame received; while one is pending it is this one
    private static let stopWait = 2.0             // seconds stop() waits for the video input, well under the parent's stop timeout
    private var clickTapActive = false
    private var excludedApp = false
    private var windowFrame = CGRect.zero   // points, global, top-left origin (guarded by `lock`)
    private var windowClosed = false
    private var micSumSq = 0.0, micCount = 0, lastLevelPTS = -1.0
    private var pxW = 0, pxH = 0, ptW = 0.0, ptH = 0.0, scale = 1.0
    private var displayBounds = CGRect.zero
    private var primaryHeight = 0.0
    private var displayID: CGDirectDisplayID = 0
    private var wallStart = Date()
    private var clockOffset = 0.0

    init(_ opts: RecorderOptions) { self.opts = opts }

    var firstFramePTSSeconds: Double? { q.sync { firstPTS?.seconds } }
    var pixelSize: (Int, Int) { (pxW, pxH) }
    var pointScale: Double { scale }

    // MARK: start

    @MainActor func start() async throws {
        try FileManager.default.createDirectory(at: opts.outDir, withIntermediateDirectories: true)
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: opts.windowID == nil)
        let filter: SCContentFilter
        if let wid = opts.windowID {
            guard let win = content.windows.first(where: { $0.windowID == wid }) else {
                throw RecError("window \(wid) not found")
            }
            filter = SCContentFilter(desktopIndependentWindow: win)
            guard let f = Self.windowFrameNow(wid) else { throw RecError("window \(wid) not found") }
            windowFrame = f
            // The display the window mostly lives on decides the point->pixel scale.
            displayID = CGMainDisplayID()
        } else {
            let wanted = opts.displayID ?? CGMainDisplayID()
            guard let display = content.displays.first(where: { $0.displayID == wanted }) else {
                throw RecError("display \(wanted) not found")
            }
            displayID = display.displayID
            var excluded: [SCRunningApplication] = []
            if let pid = opts.excludePid {
                if let app = content.applications.first(where: { $0.processID == pid }) {
                    excluded = [app]; excludedApp = true
                } else {
                    log("warning: --exclude-pid \(pid): no such running application, recording without exclusion")
                }
            }
            filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
        }
        // pointPixelScale / contentRect: SCContentFilter, macOS 14+ (confirmed in SCStream.h).
        scale = Double(filter.pointPixelScale)
        ptW = Double(filter.contentRect.width); ptH = Double(filter.contentRect.height)
        // H.264 wants even dimensions (window sizes can be odd).
        pxW = Int((ptW * scale).rounded()) / 2 * 2; pxH = Int((ptH * scale).rounded()) / 2 * 2
        displayBounds = CGDisplayBounds(displayID)
        primaryHeight = Double(NSScreen.screens.first?.frame.height ?? CGFloat(ptH))

        let cfg = SCStreamConfiguration()
        cfg.width = pxW; cfg.height = pxH
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(opts.fps))
        cfg.showsCursor = opts.showsCursor
        if opts.windowID != nil { cfg.ignoreShadowsSingleWindow = true }  // frame == window bounds
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.queueDepth = 6
        cfg.capturesAudio = opts.systemAudio
        cfg.sampleRate = 48000
        cfg.channelCount = 2
        cfg.captureMicrophone = opts.mic
        cfg.excludesCurrentProcessAudio = false

        try setupWriter()

        let s = SCStream(filter: filter, configuration: cfg, delegate: self)
        try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: q)
        if opts.systemAudio { try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: q) }
        if opts.mic { try s.addStreamOutput(self, type: .microphone, sampleHandlerQueue: q) }
        stream = s

        startCursorTelemetry()
        wallStart = Date()
        try await s.startCapture()
    }

    private func setupWriter() throws {
        let url = opts.outDir.appendingPathComponent("screen.mp4")
        try? FileManager.default.removeItem(at: url)
        writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        // H.264 High profile, no B-frames (simple PTS ordering for the analysis tools).
        let v: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: pxW, AVVideoHeightKey: pxH,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: pxW * pxH * 4,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                AVVideoAllowFrameReorderingKey: false,
                AVVideoExpectedSourceFrameRateKey: opts.fps,
                AVVideoMaxKeyFrameIntervalKey: opts.fps * 2,
            ] as [String: Any],
        ]
        vIn = AVAssetWriterInput(mediaType: .video, outputSettings: v)
        vIn.expectsMediaDataInRealTime = true
        writer.add(vIn)
        func aac(_ ch: Int) -> AVAssetWriterInput {
            let i = AVAssetWriterInput(mediaType: .audio, outputSettings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000,
                AVNumberOfChannelsKey: ch, AVEncoderBitRateKey: 128_000 * ch / 2 + (ch == 1 ? 64_000 : 0),
            ])
            i.expectsMediaDataInRealTime = true
            writer.add(i)
            return i
        }
        if opts.systemAudio { sysIn = aac(2) }
        if opts.mic { micIn = aac(1) }
        guard writer.startWriting() else { throw RecError("writer.startWriting: \(String(describing: writer.error))") }
    }

    // MARK: sample callbacks (serial queue q)

    func stream(_ s: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        flushPending()  // any callback is a chance to write a frame the input refused earlier
        guard sb.isValid else { return }
        switch type {
        case .screen: handleVideo(sb)
        case .audio: handleAudio(sb, input: sysIn, isSystem: true)
        case .microphone: handleAudio(sb, input: micIn, isSystem: false)
        @unknown default: break
        }
    }

    private func handleVideo(_ sb: CMSampleBuffer) {
        // Status is in the sample-attachments dictionary under SCStreamFrameInfo.status.
        let atts = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]]
        let raw = atts?.first?[.status] as? Int ?? -1
        statusCounts[raw, default: 0] += 1
        // Complete = new content. Started = first frame after start (also carries pixels).
        // Idle/Blank/Suspended carry no new image: skip.
        guard let st = SCFrameStatus(rawValue: raw), st == .complete || st == .started,
              CMSampleBufferGetImageBuffer(sb) != nil else { return }
        if firstPTS == nil {
            firstPTS = sb.presentationTimeStamp
            writer.startSession(atSourceTime: sb.presentationTimeStamp)
        }
        lastVideoSample = sb
        pending.add(sb, input: videoInput, write: appendVideo, drop: dropFrame)
    }

    private func flushPending() {
        pending.flush(input: videoInput, write: appendVideo, drop: dropFrame)
    }

    private func videoInput() -> PendingFrame<CMSampleBuffer>.Input {
        guard writer.status == .writing else { return .closed }
        return vIn.isReadyForMoreMediaData ? .ready : .busy
    }

    private func appendVideo(_ sb: CMSampleBuffer) -> Bool {
        guard vIn.append(sb) else { return false }
        frames += 1
        lastVideoPTS = sb.presentationTimeStamp.seconds
        return true
    }

    private func dropFrame(_ sb: CMSampleBuffer, _ reason: DropRuns.Reason) {
        droppedBackpressure += 1
        guard let first = firstPTS else { return }
        let t = sb.presentationTimeStamp.seconds - first.seconds
        if dropRuns.add(t, reason) { log(String(format: "warning: dropping video frames at t=%.2fs (%@)", t, reason.rawValue)) }
    }

    private func handleAudio(_ sb: CMSampleBuffer, input: AVAssetWriterInput?, isSystem: Bool) {
        if !isSystem { accumulateMicLevel(sb) }
        guard let input, let first = firstPTS else { audioDroppedEarly += 1; return }
        // Session starts at the first video frame; anything earlier is dropped.
        guard sb.presentationTimeStamp >= first else { audioDroppedEarly += 1; return }
        let key = isSystem ? "system" : "mic"
        if firstAudioPTS[key] == nil { firstAudioPTS[key] = sb.presentationTimeStamp.seconds }
        if input.isReadyForMoreMediaData, writer.status == .writing, input.append(sb) {
            if isSystem { sysSamples += sb.numSamples } else { micSamples += sb.numSamples }
        } else {
            if isSystem { sysDropped += sb.numSamples } else { micDropped += sb.numSamples }
        }
    }

    /// RMS over ~100 ms of microphone samples -> dBFS (floor -120).
    private func accumulateMicLevel(_ sb: CMSampleBuffer) {
        guard let cb = onLevel else { return }
        guard let fd = CMSampleBufferGetFormatDescription(sb),
              let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(fd)?.pointee else { return }
        let isFloat = asbd.mFormatFlags & kAudioFormatFlagIsFloat != 0
        try? sb.withAudioBufferList { abl, _ in
            for b in abl {
                guard let p = b.mData else { continue }
                if isFloat {
                    let n = Int(b.mDataByteSize) / 4
                    let f = p.bindMemory(to: Float.self, capacity: n)
                    for i in 0..<n { micSumSq += Double(f[i]) * Double(f[i]) }
                    micCount += n
                } else {
                    let n = Int(b.mDataByteSize) / 2
                    let f = p.bindMemory(to: Int16.self, capacity: n)
                    for i in 0..<n { let v = Double(f[i]) / 32768; micSumSq += v * v }
                    micCount += n
                }
            }
        }
        let pts = sb.presentationTimeStamp.seconds
        if lastLevelPTS < 0 { lastLevelPTS = pts }
        if pts - lastLevelPTS >= 0.1, micCount > 0 {
            let rms = (micSumSq / Double(micCount)).squareRoot()
            cb(max(-120, 20 * log10(max(rms, 1e-9))))
            micSumSq = 0; micCount = 0; lastLevelPTS = pts
        }
    }

    func stream(_ s: SCStream, didStopWithError error: Error) {
        log("stream stopped with error: \(error)")
        if opts.windowID != nil, Self.windowFrameNow(opts.windowID!) == nil { windowGone(); return }
        onFatal?("\(error)")
    }

    private func windowGone() {
        let first = lock.withLock { () -> Bool in let f = !windowClosed; windowClosed = true; return f }
        if first { onWindowClosed?() }
    }

    // MARK: cursor telemetry

    /// Window frame (points, global, top-left origin) from the window server; nil if the window no longer exists.
    static func windowFrameNow(_ id: CGWindowID) -> CGRect? {
        guard let arr = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]],
              let info = arr.first(where: { ($0[kCGWindowNumber as String] as? Int) == Int(id) }),
              let b = info[kCGWindowBounds as String] as? NSDictionary,
              let r = CGRect(dictionaryRepresentation: b) else { return nil }
        return r
    }

    /// Global point (top-left origin, points) -> pixels of the recorded frame (display or window).
    private func toFramePx(global g: CGPoint) -> (Double, Double) {
        let o: CGPoint = opts.windowID != nil ? lock.withLock { windowFrame.origin } : displayBounds.origin
        return ((Double(g.x) - Double(o.x)) * scale, (Double(g.y) - Double(o.y)) * scale)
    }

    /// NSEvent.mouseLocation: global, bottom-left origin, points -> global top-left origin.
    private func topLeft(_ p: NSPoint) -> CGPoint { CGPoint(x: p.x, y: primaryHeight - Double(p.y)) }

    @MainActor private func startCursorTelemetry() {
        // Clock check: host clock vs NSEvent's uptime base.
        clockOffset = hostNow() - ProcessInfo.processInfo.systemUptime

        let t = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "sck.cursor", qos: .userInteractive))
        t.schedule(deadline: .now(), repeating: .nanoseconds(1_000_000_000 / 120), leeway: .microseconds(100))
        t.setEventHandler { [weak self] in
            guard let self else { return }
            let h = hostNow()
            let (x, y) = self.toFramePx(global: self.topLeft(NSEvent.mouseLocation))
            let b = Int(NSEvent.pressedMouseButtons)
            self.lock.lock()
            self.cursorLines.append((h, { t0 in
                String(format: "{\"t\":%.4f,\"x\":%.2f,\"y\":%.2f,\"buttons\":%d}", h - t0, x, y, b)
            }))
            self.lock.unlock()
        }
        t.resume()
        timer = t

        let tracker = CursorShapeTracker { [weak self] host, line in
            guard let self else { return }
            self.lock.withLock { self.cursorLines.append((host, line)) }
        }
        tracker.start()
        shapes = tracker

        if let wid = opts.windowID {
            let wt = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "sck.window", qos: .userInteractive))
            wt.schedule(deadline: .now(), repeating: .milliseconds(100), leeway: .milliseconds(2))
            wt.setEventHandler { [weak self] in
                guard let self else { return }
                let h = hostNow()
                guard let f = Self.windowFrameNow(wid) else { self.windowGone(); return }
                self.lock.lock()
                self.windowFrame = f
                if !self.windowClosed {
                    self.cursorLines.append((h, { t0 in
                        String(format: "{\"t\":%.4f,\"type\":\"window\",\"x\":%.2f,\"y\":%.2f,\"w\":%.2f,\"h\":%.2f}",
                               h - t0, f.minX, f.minY, f.width, f.height)
                    }))
                }
                self.lock.unlock()
            }
            wt.resume()
            windowTimer = wt
        }

        DispatchQueue.main.async { [weak self] in
            self?.refreshInputSource()
            self?.inputSourceObserver = DistributedNotificationCenter.default().addObserver(
                forName: NSNotification.Name(kTISNotifySelectedKeyboardInputSourceChanged as String), object: nil, queue: .main
            ) { [weak self] _ in self?.refreshInputSource() }
        }

        // Clicks: listen-only CGEventTap. CGEvent.timestamp is nanoseconds on the host clock (PROTOCOL.md).
        let types: [CGEventType] = [.leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .keyDown, .scrollWheel]
        let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
        let cb: CGEventTapCallBack = { _, type, ev, info in
            guard let info else { return Unmanaged.passUnretained(ev) }
            let me = Unmanaged<Recorder>.fromOpaque(info).takeUnretainedValue()
            me.handleTap(type, ev)
            return Unmanaged.passUnretained(ev)
        }
        let created = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
                                        eventsOfInterest: mask, callback: cb,
                                        userInfo: Unmanaged.passUnretained(self).toOpaque())
        if let tp = enabledTap(created) {
            let src = CFMachPortCreateRunLoopSource(nil, tp, 0)
            CFRunLoopAddSource(CFRunLoopGetMain(), src, .commonModes)
            tap = tp; tapSource = src; clickTapActive = true
        } else {
            emit(["event": "warning", "message": "no accessibility permission: clicks not recorded"])
        }
    }

    fileprivate func handleTap(_ type: CGEventType, _ ev: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tp = tap { CGEvent.tapEnable(tap: tp, enable: true) }
            return
        }
        let ts = ev.timestamp
        let h = ts > 0 ? Double(ts) / 1e9 : hostNow()
        if type == .keyDown { handleKey(h, ev); return }
        if type == .scrollWheel { handleScroll(h, ev); return }
        lock.lock(); mouseTapEvents += 1; lock.unlock()
        let (x, y) = toFramePx(global: ev.location)
        let isDown = type == .leftMouseDown || type == .rightMouseDown
        let isLeft = type == .leftMouseDown || type == .leftMouseUp
        let b = Int(NSEvent.pressedMouseButtons)
        lock.lock()
        clickCount += 1
        cursorLines.append((h, { t0 in
            String(format: "{\"t\":%.4f,\"type\":\"%@\",\"button\":\"%@\",\"x\":%.2f,\"y\":%.2f,\"buttons\":%d}",
                   h - t0, isDown ? "down" : "up", isLeft ? "left" : "right", x, y, b)
        }))
        lock.unlock()
    }

    /// Deltas in frame pixels like x / y (system pixel deltas x scale, natural scrolling already applied):
    /// dy > 0 = content moves down, dx > 0 = content moves right.
    private func handleScroll(_ h: Double, _ ev: CGEvent) {
        let (x, y) = toFramePx(global: ev.location)
        let dx = ev.getDoubleValueField(.scrollWheelEventPointDeltaAxis2) * scale
        let dy = ev.getDoubleValueField(.scrollWheelEventPointDeltaAxis1) * scale
        lock.withLock {
            if let done = scroll.add(.init(host: h, x: x, y: y, dx: dx, dy: dy)) { appendScroll(done) }
        }
    }

    /// Caller holds `lock`.
    private func appendScroll(_ r: ScrollMerger.Row) {
        scrollCount += 1
        cursorLines.append((r.host, { t0 in
            String(format: "{\"t\":%.4f,\"type\":\"scroll\",\"x\":%.2f,\"y\":%.2f,\"dx\":%.2f,\"dy\":%.2f}",
                   r.host - t0, r.x, r.y, r.dx, r.dy)
        }))
    }

    /// Typing activity. Never records which key: only "a key was pressed" plus the caret position.
    private func handleKey(_ h: Double, _ ev: CGEvent) {
        // Shortcuts with Command are not typing.
        if ev.flags.contains(.maskCommand) { return }
        let box = CaretBox()
        // The target process comes from the event itself; no AX call here (this runs in the tap callback).
        let evPid = pid_t(truncatingIfNeeded: ev.getIntegerValueField(.eventTargetUnixProcessID))
        box.pid = evPid > 0 ? evPid : (topWindowPid() ?? 0)
        lock.lock()
        pendingCaretBoxes.append(box)
        if !caretDrainScheduled {
            caretDrainScheduled = true
            // Wait ~30ms so the target app has laid the text out; keys arriving meanwhile share one query.
            axQueue.asyncAfter(deadline: .now() + 0.03) { [weak self] in self?.drainCaretQueue() }
        }
        keyBoxes.append(box)
        cursorLines.append((h, { t0 in
            if let r = box.rect {
                return String(format: "{\"t\":%.4f,\"type\":\"key\",\"caret\":{\"x\":%.2f,\"y\":%.2f,\"w\":%.2f,\"h\":%.2f}}",
                              h - t0, r.minX, r.minY, r.width, r.height)
            }
            return String(format: "{\"t\":%.4f,\"type\":\"key\"}", h - t0)
        }))
        lock.unlock()
    }

    /// Runs on axQueue: one AX query serves every key that arrived since the last one, so the queue never backs up.
    private func drainCaretQueue() {
        lock.lock()
        let boxes = pendingCaretBoxes
        pendingCaretBoxes = []
        caretDrainScheduled = false
        lock.unlock()
        if boxes.isEmpty { return }
        let target = boxes.last?.pid ?? 0
        var g = queryCaret(target)
        if g == nil {
            Thread.sleep(forTimeInterval: 0.04)  // the app may be busy laying out text: one retry
            g = queryCaret(target)
        }
        guard let g else { return }
        lastCaretHeight = g.rect.height
        let sc = scale
        let o: CGPoint = opts.windowID != nil ? lock.withLock { windowFrame.origin } : displayBounds.origin
        let rect = CGRect(x: (g.rect.minX - o.x) * sc, y: (g.rect.minY - o.y) * sc, width: g.rect.width * sc, height: g.rect.height * sc)
        for b in boxes { b.rect = rect; b.source = g.source }
    }

    private static let axTimeout: Float = 0.2
    private static let debugCaret = ProcessInfo.processInfo.environment["SCK_DEBUG_CARET"] == "1"
    /// Diagnostics only: `SCK_DEBUG_CARET_SKIP=ax,marked` disables those sources so the fallbacks can be exercised.
    private static let skipSources: Set<String> = Set(
        (ProcessInfo.processInfo.environment["SCK_DEBUG_CARET_SKIP"] ?? "").split(separator: ",").map(String.init))

    private static func dbg(_ s: String) {
        if debugCaret { FileHandle.standardError.write(Data(("caret: " + s + "\n").utf8)) }
    }

    /// Caret rect in global points (top-left origin) plus where it came from: "ax" (selection), "marked"
    /// (input-method composition range) or "ime" (candidate window position). nil when nothing works.
    private func queryCaret(_ targetPid: pid_t) -> (rect: CGRect, source: String)? {
        let started = DispatchTime.now().uptimeNanoseconds
        func ms() -> String { String(format: "%.1fms", Double(DispatchTime.now().uptimeNanoseconds - started) / 1e6) }
        let sys = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(sys, Self.axTimeout)
        var fRef: CFTypeRef?
        var err = AXUIElementCopyAttributeValue(sys, kAXFocusedUIElementAttribute as CFString, &fRef)
        let front: pid_t? = targetPid > 0 ? targetPid : topWindowPid()
        if Self.debugCaret {
            let a = front.flatMap { NSRunningApplication(processIdentifier: $0) }
            let cached = NSWorkspace.shared.frontmostApplication
            Self.dbg("target pid=\(front ?? -1) bundle=\(a?.bundleIdentifier ?? "?") (event pid=\(targetPid)); cached frontmost pid=\(cached?.processIdentifier ?? -1) bundle=\(cached?.bundleIdentifier ?? "?")")
        }
        if err != .success, let front {
            Self.dbg("step=systemFocus err=\(err.rawValue) at \(ms())")
            // The system-wide element sometimes fails; ask the target app directly.
            let appEl = AXUIElementCreateApplication(front)
            AXUIElementSetMessagingTimeout(appEl, Self.axTimeout)
            fRef = nil
            err = AXUIElementCopyAttributeValue(appEl, kAXFocusedUIElementAttribute as CFString, &fRef)
            if err != .success { Self.dbg("step=appFocus err=\(err.rawValue) pid=\(front) at \(ms())") }
        }
        var focus: AXUIElement?
        if let fRef, CFGetTypeID(fRef) == AXUIElementGetTypeID() {
            focus = (fRef as! AXUIElement)
            if let front, let f = focus { cachedFocus = (front, f) }
        } else if let c = cachedFocus, c.pid == front {
            // Focus lookup failed but the same app is still in front: reuse the last known focused element.
            Self.dbg("step=focus using cached element at \(ms())")
            focus = c.el
        } else {
            Self.dbg("step=focus failed at \(ms())")
        }
        if let el = focus, let r = axCaret(el, ms) { return r }
        if !Self.skipSources.contains("ime"), let r = imeCaret(focus, front) {
            Self.dbg("ok step=ime at \(ms())")
            return (r, "ime")
        }
        Self.dbg("fail all sources at \(ms())")
        return nil
    }

    private func cfRange(_ el: AXUIElement, _ attr: String) -> (range: CFRange, err: AXError)? {
        var ref: CFTypeRef?
        let e = AXUIElementCopyAttributeValue(el, attr as CFString, &ref)
        guard e == .success, let ref, CFGetTypeID(ref) == AXValueGetTypeID() else { return nil }
        var r = CFRange()
        guard AXValueGetValue(ref as! AXValue, .cfRange, &r), r.location >= 0 else { return nil }
        return (r, e)
    }

    private func axCaret(_ el: AXUIElement, _ ms: () -> String) -> (rect: CGRect, source: String)? {
        AXUIElementSetMessagingTimeout(el, Self.axTimeout)
        var lastErr = AXError.success
        func bounds(_ loc: Int, _ len: Int) -> CGRect? {
            var r = CFRange(location: loc, length: len)
            guard let rv = AXValueCreate(.cfRange, &r) else { return nil }
            var bRef: CFTypeRef?
            lastErr = AXUIElementCopyParameterizedAttributeValue(el, kAXBoundsForRangeParameterizedAttribute as CFString, rv, &bRef)
            guard lastErr == .success,
                  let bRef, CFGetTypeID(bRef) == AXValueGetTypeID() else { return nil }
            var rect = CGRect.zero
            guard AXValueGetValue(bRef as! AXValue, .cgRect, &rect), rect.height > 0 else { lastErr = .noValue; return nil }
            return rect
        }
        // a. the selection (the caret); while composing, the caret sits at the end of the marked text.
        let sel = cfRange(el, kAXSelectedTextRangeAttribute)
        if sel == nil { Self.dbg("step=range failed at \(ms())"); cachedFocus = nil }
        if !Self.skipSources.contains("ax"), let sel {
            let end = sel.range.location + sel.range.length
            // Caret = right edge of the character before the insertion point (zero-length ranges often return nothing).
            if end > 0, let r = bounds(end - 1, 1) { Self.dbg("ok step=ax prevChar at \(ms())"); return (CGRect(x: r.maxX, y: r.minY, width: 0, height: r.height), "ax") }
            if let r = bounds(end, 1) { Self.dbg("ok step=ax nextChar at \(ms())"); return (CGRect(x: r.minX, y: r.minY, width: 0, height: r.height), "ax") }
            if let r = bounds(end, 0) { Self.dbg("ok step=ax zeroLen at \(ms())"); return (CGRect(x: r.minX, y: r.minY, width: 0, height: r.height), "ax") }
            Self.dbg("step=ax bounds err=\(lastErr.rawValue) end=\(end) at \(ms())")
        }
        // b. the composition (marked text) range: some fields only answer for it, or only report the selection oddly.
        if !Self.skipSources.contains("marked"), let m = cfRange(el, "AXTextInputMarkedRange"), m.range.length > 0 {
            let mEnd = m.range.location + m.range.length
            if let r = bounds(mEnd - 1, 1) { Self.dbg("ok step=marked lastChar at \(ms())"); return (CGRect(x: r.maxX, y: r.minY, width: 0, height: r.height), "marked") }
            if let r = bounds(m.range.location, m.range.length) { Self.dbg("ok step=marked whole at \(ms())"); return (CGRect(x: r.maxX, y: r.minY, width: 0, height: r.height), "marked") }
            if let r = bounds(m.range.location, 0) { Self.dbg("ok step=marked start at \(ms())"); return (CGRect(x: r.minX, y: r.minY, width: 0, height: r.height), "marked") }
            Self.dbg("step=marked bounds err=\(lastErr.rawValue) at \(ms())")
        }
        return nil
    }

    /// Candidate-window fallback: the input method's candidate bar sits right under the insertion point.
    /// Only windows of the input-method process (or the frontmost app, which hosts inline candidates), above the
    /// normal window layer, small, and touching the focused field are considered. Returns an approximate caret.
    private func imeCaret(_ focus: AXUIElement?, _ front: pid_t?) -> CGRect? {
        guard let front else { return nil }
        var pids: Set<pid_t> = [front]
        let bundle = lock.withLock { imeBundleID }
        if let bundle, !bundle.isEmpty {
            for a in NSWorkspace.shared.runningApplications {
                if let b = a.bundleIdentifier, b == bundle || b.hasPrefix(bundle + ".") { pids.insert(a.processIdentifier) }
            }
        }
        var field: CGRect?
        if let focus {
            var pRef: CFTypeRef?
            var sRef: CFTypeRef?
            var pt = CGPoint.zero
            var sz = CGSize.zero
            if AXUIElementCopyAttributeValue(focus, kAXPositionAttribute as CFString, &pRef) == .success, let pRef,
               AXValueGetValue(pRef as! AXValue, .cgPoint, &pt),
               AXUIElementCopyAttributeValue(focus, kAXSizeAttribute as CFString, &sRef) == .success, let sRef,
               AXValueGetValue(sRef as! AXValue, .cgSize, &sz) { field = CGRect(origin: pt, size: sz) }
        }
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else { return nil }
        for w in list {  // front to back
            guard let pid = w[kCGWindowOwnerPID as String] as? Int32, pids.contains(pid),
                  let layer = w[kCGWindowLayer as String] as? Int, layer > 0,
                  (w[kCGWindowAlpha as String] as? Double ?? 1) > 0.01,
                  let bd = w[kCGWindowBounds as String] as? NSDictionary,
                  let b = CGRect(dictionaryRepresentation: bd as CFDictionary),
                  b.height >= 10, b.height <= 160, b.width >= 20, b.width <= 900 else { continue }
            // Must sit just below (or over) the focused field when we know it; otherwise inside the recorded area.
            if let field {
                if !field.insetBy(dx: -40, dy: -40).intersects(b) { continue }
            } else if !displayBounds.intersects(b) { continue }
            Self.dbg("candidate window pid=\(pid) layer=\(layer) frame=\(b)")
            let h = lastCaretHeight ?? 16
            // The bar starts ~16pt left of the composition's first character (measured with the system Pinyin IME).
            return CGRect(x: b.minX + 16, y: b.minY - 4 - h, width: 0, height: h)
        }
        return nil
    }

    /// Called on the main thread: remembers the current input method's bundle id (TIS must not be used off-main).
    fileprivate func refreshInputSource() {
        let src = TISCopyCurrentKeyboardInputSource().takeRetainedValue()
        var id: String?
        if let p = TISGetInputSourceProperty(src, kTISPropertyBundleID) { id = Unmanaged<CFString>.fromOpaque(p).takeUnretainedValue() as String }
        lock.withLock { imeBundleID = id }
    }

    // MARK: stop

    /// One attempt (on `q`) at writing what the video track still lacks: the pending frame, then a repeat of the newest
    /// picture at the stop time (static screens produce no frames; cursor.jsonl runs to the same moment).
    /// `end` is where the track ends (durationSec = end - first frame PTS). `done` is false when the input was not ready.
    private func finishVideo(_ stopHost: Double) -> (end: Double, done: Bool) {
        flushPending()
        let end = max(stopHost, lastVideoPTS)
        if pending.frame != nil { return (end, false) }
        // Repeat the last frame just before the end so the track really reaches the stop time.
        let frameDur = 1.0 / Double(opts.fps)
        guard let last = lastVideoSample, end - lastVideoPTS > 2 * frameDur, writer.status == .writing else { return (end, true) }
        guard vIn.isReadyForMoreMediaData else { return (end, false) }
        var timing = CMSampleTimingInfo(duration: CMTime(seconds: frameDur, preferredTimescale: 600_000),
                                        presentationTimeStamp: CMTime(seconds: end - frameDur, preferredTimescale: 600_000),
                                        decodeTimeStamp: .invalid)
        var copy: CMSampleBuffer?
        if CMSampleBufferCreateCopyWithNewTiming(allocator: nil, sampleBuffer: last, sampleTimingEntryCount: 1,
                                                 sampleTimingArray: &timing, sampleBufferOut: &copy) == noErr, let copy {
            _ = vIn.append(copy)
        }
        return (end, true)
    }

    /// Stops capture, finalizes files, returns the `files` dictionary + meta.
    func stop() async throws -> [String: Any] {
        let stopHost = hostNow()
        timer?.cancel(); timer = nil
        windowTimer?.cancel(); windowTimer = nil
        shapes?.stop()
        if let tp = tap {
            CGEvent.tapEnable(tap: tp, enable: false)
            if let src = tapSource { CFRunLoopRemoveSource(CFRunLoopGetMain(), src, .commonModes) }
            CFMachPortInvalidate(tp)
            tap = nil; tapSource = nil
        }
        lock.withLock { if let done = scroll.flush() { appendScroll(done) } }  // the tap is off: nothing follows
        axQueue.sync {}  // drain pending caret queries
        if let o = inputSourceObserver { DistributedNotificationCenter.default().removeObserver(o); inputSourceObserver = nil }
        if let s = stream { try? await s.stopCapture() }
        stream = nil
        q.sync {}  // drain pending sample callbacks

        let first: CMTime? = q.sync { firstPTS }
        guard let first else {
            writer.cancelWriting()
            throw RecError("no video frame was received (permission denied or display asleep?)")
        }
        // The newest frame may still be waiting for the video input, and the track has to reach the stop time.
        // Wait outside `q`, and only while the input is not ready.
        let deadline = hostNow() + Self.stopWait
        var (endPTS, done) = q.sync { finishVideo(stopHost) }
        while !done, hostNow() < deadline {
            try? await Task.sleep(nanoseconds: 20_000_000)
            (endPTS, done) = q.sync { finishVideo(stopHost) }
        }
        q.sync {
            if !done {
                log("warning: video input still not ready \(Int(Self.stopWait))s after stop, the end of the recording was not written")
                pending.discard(drop: dropFrame)
            }
            lastVideoSample = nil
            vIn.markAsFinished(); sysIn?.markAsFinished(); micIn?.markAsFinished()
        }
        writer.endSession(atSourceTime: CMTime(seconds: endPTS, preferredTimescale: 600_000))
        await writer.finishWriting()
        if writer.status != .completed { throw RecError("finishWriting failed: \(String(describing: writer.error))") }

        // cursor.jsonl
        let t0 = first.seconds
        let lines = lock.withLock { cursorLines.sorted { $0.host < $1.host } }
        let body = lines.map { $0.line(t0) }.joined(separator: "\n") + "\n"
        let cursorURL = opts.outDir.appendingPathComponent("cursor.jsonl")
        try body.write(to: cursorURL, atomically: true, encoding: .utf8)

        // meta.json
        let iso = ISO8601DateFormatter()
        let snap: [String: Any] = q.sync {
            var s: [String: Any] = [
                "frames": frames, "droppedBackpressure": droppedBackpressure,
                "dropRuns": dropRuns.json,
                "systemAudioDropped": sysDropped, "micAudioDropped": micDropped,
                // raw SCFrameStatus values: 0 complete, 1 idle, 2 blank, 3 suspended, 4 started, 5 stopped
                "frameStatusCounts": Dictionary(uniqueKeysWithValues: statusCounts.map { (String($0.key), $0.value) }),
                "systemAudioSamples": sysSamples, "micAudioSamples": micSamples,
                "audioDroppedBeforeFirstFrame": audioDroppedEarly,
                "firstAudioPTS": firstAudioPTS,
            ]
            if dropRuns.truncated { s["dropRunsTruncated"] = true }
            return s
        }
        var meta: [String: Any] = [
            "displayID": displayID,
            "sizePoints": ["w": ptW, "h": ptH], "sizePixels": ["w": pxW, "h": pxH], "scale": scale,
            "fps": opts.fps, "showsCursor": opts.showsCursor, "codec": "h264",
            "firstFramePTS": t0, "durationSec": max(0, endPTS - t0), "clockOffsetHostMinusUptime": clockOffset,
            "wallClockStart": iso.string(from: wallStart), "wallClockStop": iso.string(from: Date()),
            "cursorSamples": lines.count, "clickEvents": clickCount,
            "mode": opts.windowID != nil ? "window" : "display", "clickTap": clickTapActive,
            "excludedApp": excludedApp,
            "windowClosed": lock.withLock { windowClosed },
        ]
        let (keyN, caretN, mouseN) = lock.withLock { (keyBoxes.count, keyBoxes.filter { $0.rect != nil }.count, mouseTapEvents) }
        meta["keyEvents"] = keyN
        meta["caretSamples"] = caretN
        var sources: [String: Int] = ["ax": 0, "marked": 0, "ime": 0]
        lock.withLock { for b in keyBoxes { if b.rect != nil, let k = b.source { sources[k, default: 0] += 1 } } }
        meta["caretSources"] = sources
        meta["cursorShapes"] = shapes?.imageCount ?? 0
        meta["shapeChanges"] = shapes?.shapeChanges ?? 0
        meta["scrollEvents"] = lock.withLock { scrollCount }
        if keyN == 0 && mouseN > 0 { log("note: no key events received (Input Monitoring permission missing, or nothing typed)") }
        if let wid = opts.windowID { meta["windowID"] = wid }
        if let pid = opts.excludePid { meta["excludePid"] = Int(pid) }
        meta.merge(snap) { a, _ in a }
        let md = try JSONSerialization.data(withJSONObject: meta, options: [.prettyPrinted, .sortedKeys])
        try md.write(to: opts.outDir.appendingPathComponent("meta.json"))

        return [
            "screen": opts.outDir.appendingPathComponent("screen.mp4").path,
            "cursor": cursorURL.path,
            "meta": opts.outDir.appendingPathComponent("meta.json").path,
        ]
    }
}
