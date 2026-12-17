import AppKit
import Foundation
import ScreenCaptureKit

// Usage:
//   sck-recorder list
//   sck-recorder record --out <dir> [--display <id>] [--fps 60] [--system-audio] [--mic] [--duration <sec>]
//   sck-recorder selftest --out <dir>

func arg(_ name: String, _ a: [String]) -> String? {
    guard let i = a.firstIndex(of: name), i + 1 < a.count else { return nil }
    return a[i + 1]
}

@MainActor func runList() async throws {
    let c = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    let items: [[String: Any]] = c.displays.map { d in
        let mode = CGDisplayCopyDisplayMode(d.displayID)
        let pw = mode?.pixelWidth ?? d.width, ph = mode?.pixelHeight ?? d.height
        return ["id": d.displayID, "main": d.displayID == CGMainDisplayID(),
                "width": d.width, "height": d.height, "pixelWidth": pw, "pixelHeight": ph,
                "scale": Double(pw) / Double(max(d.width, 1))]
    }
    emit(["event": "displays", "displays": items])
}

@MainActor func runRecord(_ a: [String]) async throws {
    guard let out = arg("--out", a) else { throw RecError("--out <dir> is required") }
    var o = RecorderOptions(outDir: URL(fileURLWithPath: out))
    if let d = arg("--display", a), let id = UInt32(d) { o.displayID = id }
    if let f = arg("--fps", a), let n = Int(f) { o.fps = n }
    o.systemAudio = a.contains("--system-audio")
    o.mic = a.contains("--mic")
    let rec = Recorder(o)

    // Stop triggers: duration, "stop" on stdin, SIGINT/SIGTERM, stream failure.
    let (stopStream, stopCont) = AsyncStream<String>.makeStream()
    rec.onFatal = { stopCont.yield("error:\($0)") }
    try await rec.start()
    emit(["event": "started", "out": out, "fps": o.fps, "systemAudio": o.systemAudio, "mic": o.mic,
          "pixelWidth": rec.pixelSize.0, "pixelHeight": rec.pixelSize.1, "scale": rec.pointScale])

    if let d = arg("--duration", a), let sec = Double(d) {
        Task { try? await Task.sleep(nanoseconds: UInt64(sec * 1e9)); stopCont.yield("duration") }
    }
    Thread.detachNewThread {
        while let line = readLine() {
            if line.trimmingCharacters(in: .whitespaces) == "stop" { stopCont.yield("stdin"); break }
        }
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
app.setActivationPolicy(.accessory)  // needed for the global NSEvent monitor + selftest window

Task { @MainActor in
    do {
        switch args.first {
        case "list": try await runList()
        case "record": try await runRecord(args)
        case "selftest":
            guard let out = arg("--out", args) else { throw RecError("--out <dir> is required") }
            try await SelfTest(outDir: URL(fileURLWithPath: out)).run()
        default: throw RecError("usage: sck-recorder list | record --out <dir> [...] | selftest --out <dir>")
        }
        exit(0)
    } catch {
        emit(["event": "error", "message": "\(error)"])
        exit(1)
    }
}
app.run()
