import AVFoundation
import AppKit
import ApplicationServices
import Foundation
import ScreenCaptureKit

// MARK: - list

@MainActor func runList(_ a: [String]) async throws {
    let thumbDir = arg("--thumbnails", a).map { URL(fileURLWithPath: $0) }
    if let d = thumbDir { try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true) }
    let c = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    let displays: [[String: Any]] = c.displays.map { d in
        let mode = CGDisplayCopyDisplayMode(d.displayID)
        let pw = mode?.pixelWidth ?? d.width, ph = mode?.pixelHeight ?? d.height
        return ["id": d.displayID, "main": d.displayID == CGMainDisplayID(),
                "width": d.width, "height": d.height, "pixelWidth": pw, "pixelHeight": ph,
                "scale": Double(pw) / Double(max(d.width, 1))]
    }
    let me = getpid()
    var windows: [[String: Any]] = []
    for w in c.windows {
        guard w.isOnScreen, w.windowLayer == 0, w.frame.width >= 100, w.frame.height >= 100,
              w.owningApplication?.processID != me else { continue }
        var item: [String: Any] = [
            "id": w.windowID,
            "pid": Int(w.owningApplication?.processID ?? 0),
            "bundleId": w.owningApplication?.bundleIdentifier ?? "",
            "appName": w.owningApplication?.applicationName ?? "",
            "title": w.title ?? "",
            "frame": ["x": w.frame.minX, "y": w.frame.minY, "w": w.frame.width, "h": w.frame.height],
            "onScreen": w.isOnScreen,
        ]
        if let dir = thumbDir {
            let url = dir.appendingPathComponent("\(w.windowID).png")
            if await saveThumbnail(w, to: url) { item["thumbnail"] = url.path }
        }
        windows.append(item)
    }
    emit(["event": "list", "displays": displays, "windows": windows])
}

/// PNG, longest edge 320 px.
func saveThumbnail(_ w: SCWindow, to url: URL) async -> Bool {
    let filter = SCContentFilter(desktopIndependentWindow: w)
    let cfg = SCStreamConfiguration()
    let k = 320.0 / max(w.frame.width, w.frame.height)
    cfg.width = max(1, Int((w.frame.width * k).rounded()))
    cfg.height = max(1, Int((w.frame.height * k).rounded()))
    cfg.showsCursor = false
    cfg.ignoreShadowsSingleWindow = true
    do {
        let img = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
        let rep = NSBitmapImageRep(cgImage: img)
        guard let png = rep.representation(using: .png, properties: [:]) else { return false }
        try png.write(to: url)
        return true
    } catch {
        log("warning: thumbnail for window \(w.windowID) failed: \(error)")
        return false
    }
}

// MARK: - permissions

func micStatusName() -> String {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: return "granted"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "notDetermined"
    }
}

func permissionsEvent() -> [String: Any] {
    var e: [String: Any] = ["event": "permissions", "screen": CGPreflightScreenCaptureAccess(),
                            "accessibility": AXIsProcessTrusted(), "microphone": micStatusName()]
    if let name = AVCaptureDevice.default(for: .audio)?.localizedName, !name.isEmpty { e["micName"] = name }
    return e
}

@MainActor func runPermissions(_ a: [String]) async throws {
    if let what = arg("--request", a) {
        switch what {
        case "screen": _ = CGRequestScreenCaptureAccess()
        case "accessibility":
            // kAXTrustedCheckOptionPrompt is a mutable global (not Sendable); use its documented string value.
            _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
        case "microphone": _ = await AVCaptureDevice.requestAccess(for: .audio)
        default: throw RecError("--request expects screen|accessibility|microphone")
        }
    }
    emit(permissionsEvent())
}
