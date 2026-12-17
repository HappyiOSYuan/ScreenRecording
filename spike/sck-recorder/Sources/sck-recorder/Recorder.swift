import AVFoundation
import AppKit
import CoreMedia
import Foundation
import ScreenCaptureKit

// MARK: - Helpers

/// Seconds on the host-time clock (mach_absolute_time based). SCK sample PTS and
/// NSEvent.timestamp are both expressed on this base (verified at runtime, see meta.json
/// `clockOffsetHostMinusUptime`).
func hostNow() -> Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds }

/// One JSON object per line on stdout (the protocol the Electron parent reads).
func emit(_ obj: [String: Any]) {
    guard let d = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]) else { return }
    FileHandle.standardOutput.write(d + Data("\n".utf8))
}

func log(_ s: String) { FileHandle.standardError.write(Data((s + "\n").utf8)) }

struct RecorderOptions {
    var outDir: URL
    var displayID: CGDirectDisplayID? = nil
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

final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let opts: RecorderOptions
    /// Called (on an arbitrary queue) if the stream dies on its own.
    var onFatal: ((String) -> Void)?

    // Everything below `q` is touched only on this serial queue.
    private let q = DispatchQueue(label: "sck.samples")
    private var stream: SCStream?
    private var writer: AVAssetWriter!
    private var vIn: AVAssetWriterInput!
    private var sysIn: AVAssetWriterInput?
    private var micIn: AVAssetWriterInput?
    private var firstPTS: CMTime?
    private var frames = 0, droppedBackpressure = 0, notReady = 0
    private var statusCounts: [Int: Int] = [:]
    private var sysSamples = 0, micSamples = 0, audioDroppedEarly = 0
    private var firstAudioPTS: [String: Double] = [:]

    // Cursor telemetry
    private let lock = NSLock()
    private var cursorLines: [(host: Double, line: (Double) -> String)] = []
    private var timer: DispatchSourceTimer?
    private var monitor: Any?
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
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let wanted = opts.displayID ?? CGMainDisplayID()
        guard let display = content.displays.first(where: { $0.displayID == wanted }) else {
            throw RecError("display \(wanted) not found")
        }
        displayID = display.displayID
        let filter = SCContentFilter(display: display, excludingWindows: [])
        // pointPixelScale / contentRect: SCContentFilter, macOS 14+ (confirmed in SCStream.h).
        scale = Double(filter.pointPixelScale)
        ptW = Double(filter.contentRect.width); ptH = Double(filter.contentRect.height)
        pxW = Int((ptW * scale).rounded()); pxH = Int((ptH * scale).rounded())
        displayBounds = CGDisplayBounds(displayID)
        primaryHeight = Double(NSScreen.screens.first?.frame.height ?? CGFloat(ptH))

        let cfg = SCStreamConfiguration()
        cfg.width = pxW; cfg.height = pxH
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(opts.fps))
        cfg.showsCursor = opts.showsCursor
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
        if vIn.isReadyForMoreMediaData, writer.status == .writing {
            if vIn.append(sb) { frames += 1 } else { droppedBackpressure += 1 }
        } else {
            droppedBackpressure += 1
        }
    }

    private func handleAudio(_ sb: CMSampleBuffer, input: AVAssetWriterInput?, isSystem: Bool) {
        guard let input, let first = firstPTS else { audioDroppedEarly += 1; return }
        // Session starts at the first video frame; anything earlier is dropped.
        guard sb.presentationTimeStamp >= first else { audioDroppedEarly += 1; return }
        let key = isSystem ? "system" : "mic"
        if firstAudioPTS[key] == nil { firstAudioPTS[key] = sb.presentationTimeStamp.seconds }
        guard input.isReadyForMoreMediaData, writer.status == .writing else { return }
        if input.append(sb) {
            if isSystem { sysSamples += sb.numSamples } else { micSamples += sb.numSamples }
        }
    }

    func stream(_ s: SCStream, didStopWithError error: Error) {
        log("stream stopped with error: \(error)")
        onFatal?("\(error)")
    }

    // MARK: cursor telemetry

    /// NSEvent.mouseLocation: global, bottom-left origin, points. Convert to the captured
    /// display's frame pixels, top-left origin.
    private func toFramePx(_ p: NSPoint) -> (Double, Double) {
        let gx = Double(p.x), gy = primaryHeight - Double(p.y)  // flip against the primary screen height
        return ((gx - displayBounds.minX) * scale, (gy - displayBounds.minY) * scale)
    }

    @MainActor private func startCursorTelemetry() {
        // Clock check: host clock vs NSEvent's uptime base.
        clockOffset = hostNow() - ProcessInfo.processInfo.systemUptime

        let t = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "sck.cursor", qos: .userInteractive))
        t.schedule(deadline: .now(), repeating: .nanoseconds(1_000_000_000 / 120), leeway: .microseconds(100))
        t.setEventHandler { [weak self] in
            guard let self else { return }
            let h = hostNow()
            let (x, y) = self.toFramePx(NSEvent.mouseLocation)
            let b = Int(NSEvent.pressedMouseButtons)
            self.lock.lock()
            self.cursorLines.append((h, { t0 in
                String(format: "{\"t\":%.4f,\"x\":%.2f,\"y\":%.2f,\"buttons\":%d}", h - t0, x, y, b)
            }))
            self.lock.unlock()
        }
        t.resume()
        timer = t

        let mask: NSEvent.EventTypeMask = [.leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp]
        monitor = NSEvent.addGlobalMonitorForEvents(matching: mask) { [weak self] e in
            guard let self else { return }
            let h = e.timestamp  // same base as host clock
            // For global monitors locationInWindow is already screen coordinates.
            let (x, y) = self.toFramePx(e.locationInWindow)
            let isDown = e.type == .leftMouseDown || e.type == .rightMouseDown
            let isLeft = e.type == .leftMouseDown || e.type == .leftMouseUp
            let b = Int(NSEvent.pressedMouseButtons)
            self.lock.lock()
            self.cursorLines.append((h, { t0 in
                String(format: "{\"t\":%.4f,\"type\":\"%@\",\"button\":\"%@\",\"x\":%.2f,\"y\":%.2f,\"buttons\":%d}",
                       h - t0, isDown ? "down" : "up", isLeft ? "left" : "right", x, y, b)
            }))
            self.lock.unlock()
        }
        if monitor == nil { log("warning: global mouse monitor unavailable (Accessibility?)") }
    }

    // MARK: stop

    /// Stops capture, finalizes files, returns the `files` dictionary + meta.
    func stop() async throws -> [String: Any] {
        timer?.cancel(); timer = nil
        if let m = monitor { NSEvent.removeMonitor(m); monitor = nil }
        if let s = stream { try? await s.stopCapture() }
        stream = nil
        q.sync {}  // drain pending sample callbacks

        let first: CMTime? = q.sync { firstPTS }
        guard let first else {
            writer.cancelWriting()
            throw RecError("no video frame was received (permission denied or display asleep?)")
        }
        q.sync {
            vIn.markAsFinished(); sysIn?.markAsFinished(); micIn?.markAsFinished()
        }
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
            [
                "frames": frames, "droppedBackpressure": droppedBackpressure,
                // raw SCFrameStatus values: 0 complete, 1 idle, 2 blank, 3 suspended, 4 started, 5 stopped
                "frameStatusCounts": Dictionary(uniqueKeysWithValues: statusCounts.map { (String($0.key), $0.value) }),
                "systemAudioSamples": sysSamples, "micAudioSamples": micSamples,
                "audioDroppedBeforeFirstFrame": audioDroppedEarly,
                "firstAudioPTS": firstAudioPTS,
            ]
        }
        var meta: [String: Any] = [
            "displayID": displayID,
            "sizePoints": ["w": ptW, "h": ptH], "sizePixels": ["w": pxW, "h": pxH], "scale": scale,
            "fps": opts.fps, "showsCursor": opts.showsCursor, "codec": "h264",
            "firstFramePTS": t0, "clockOffsetHostMinusUptime": clockOffset,
            "wallClockStart": iso.string(from: wallStart), "wallClockStop": iso.string(from: Date()),
            "cursorSamples": lines.count,
        ]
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
