import AppKit
import Foundation
import ScreenCaptureKit

// Usage:
//   sck-recorder list [--thumbnails <dir>]
//   sck-recorder permissions [--request screen|accessibility|microphone]
//   sck-recorder record --out <dir> (--display <id> | --window <id>) [--exclude-pid <pid>] [--fps 60]
//                       [--system-audio] [--mic] [--duration <sec>]
//   sck-recorder selftest --out <dir>
//   sck-recorder selftest-cursor          (no window, no mouse movement, no recording)
// Protocol: native/recorder/PROTOCOL.md

func arg(_ name: String, _ a: [String]) -> String? {
    guard let i = a.firstIndex(of: name), i + 1 < a.count else { return nil }
    return a[i + 1]
}

@MainActor func runRecord(_ a: [String]) async throws {
    guard let out = arg("--out", a) else { throw RecError("--out <dir> is required") }
    var o = RecorderOptions(outDir: URL(fileURLWithPath: out))
    if let d = arg("--display", a) {
        guard let id = UInt32(d) else { throw RecError("--display expects a number") }
        o.displayID = id
    }
    if let w = arg("--window", a) {
        guard let id = UInt32(w) else { throw RecError("--window expects a number") }
        if o.displayID != nil { throw RecError("--display and --window are mutually exclusive") }
        o.windowID = id
    }
    if let p = arg("--exclude-pid", a) {
        guard let pid = Int32(p) else { throw RecError("--exclude-pid expects a number") }
        o.excludePid = pid
    }
    if let f = arg("--fps", a), let n = Int(f) { o.fps = n }
    o.systemAudio = a.contains("--system-audio")
    o.mic = a.contains("--mic")
    let rec = Recorder(o)

    // Stop triggers: duration, "stop" on stdin, SIGINT/SIGTERM, stream failure.
    let (stopStream, stopCont) = AsyncStream<String>.makeStream()
    rec.onFatal = { stopCont.yield("error:\($0)") }
    rec.onWindowClosed = {
        emit(["event": "error", "message": "window closed"])
        stopCont.yield("window-closed")
    }
    if o.mic { rec.onLevel = { emit(["event": "level", "mic": $0]) } }
    try await rec.start()
    var started: [String: Any] = ["event": "started", "out": out, "fps": o.fps, "systemAudio": o.systemAudio, "mic": o.mic,
                                  "pixelWidth": rec.pixelSize.0, "pixelHeight": rec.pixelSize.1, "scale": rec.pointScale,
                                  "mode": o.windowID != nil ? "window" : "display"]
    if let w = o.windowID { started["windowID"] = w }
    emit(started)

    if let d = arg("--duration", a), let sec = Double(d) {
        Task { try? await Task.sleep(nanoseconds: UInt64(sec * 1e9)); stopCont.yield("duration") }
    }
    // "stop" line = stop; EOF (parent exited or closed the pipe) = same, so files are always finalized.
    Thread.detachNewThread {
        while let line = readLine() {
            if line.trimmingCharacters(in: .whitespaces) == "stop" { stopCont.yield("stdin"); return }
        }
        stopCont.yield("stdin-eof")
    }
    var sources: [DispatchSourceSignal] = []
    for sig in [SIGINT, SIGTERM] {
        signal(sig, SIG_IGN)
        let s = DispatchSource.makeSignalSource(signal: sig, queue: .main)
        s.setEventHandler { stopCont.yield("signal") }
        s.resume(); sources.append(s)
    }
    var reason = "?"
    for await r in stopStream { reason = r; break }
    log("stopping: \(reason)")
    let files = try await rec.stop()
    emit(["event": "stopped", "reason": reason, "files": files])
}

let args = Array(CommandLine.arguments.dropFirst())
let app = NSApplication.shared
app.setActivationPolicy(.accessory)  // needed for the event tap run loop + selftest window

Task { @MainActor in
    do {
        switch args.first {
        case "list": try await runList(args)
        case "permissions": try await runPermissions(args)
        case "record": try await runRecord(args)
        case "selftest-cursor":
            if !runCursorCheck() { exit(1) }
        case "selftest":
            guard let out = arg("--out", args) else { throw RecError("--out <dir> is required") }
            try await SelfTest(outDir: URL(fileURLWithPath: out)).run()
        default: throw RecError("usage: sck-recorder list | permissions | record --out <dir> [...] | selftest --out <dir> | selftest-cursor")
        }
        exit(0)
    } catch {
        emit(["event": "error", "message": "\(error)"])
        exit(1)
    }
}
app.run()
