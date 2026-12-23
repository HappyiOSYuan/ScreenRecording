import AppKit
import CoreGraphics
import CryptoKit
import Foundation
import ImageIO
import UniformTypeIdentifiers

// Cursor style / hidden state: writes the `cursorImage` and `shape` lines of cursor.jsonl (PROTOCOL.md).
// Everything here runs on its own queue at 30 Hz: one read takes ~1 ms (occasionally >20 ms), far too slow for
// the 120 Hz position queue.

/// Cursor getters called through the runtime: several are deprecated in the SDK, and a getter that disappears
/// in a future macOS then just yields nil.
func classCursor(_ name: String) -> NSCursor? {
    let sel = NSSelectorFromString(name)
    let cls: AnyObject = NSCursor.self
    guard cls.responds(to: sel) else { return nil }
    return cls.perform(sel)?.takeUnretainedValue() as? NSCursor
}

/// `CGCursorIsVisible` (deprecated, hence dlsym). nil when the symbol no longer exists.
func systemCursorVisibility() -> (() -> Bool)? {
    typealias F = @convention(c) () -> Int32
    guard let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2 /* RTLD_DEFAULT */), "CGCursorIsVisible") else { return nil }
    let f = unsafeBitCast(sym, to: F.self)
    return { f() != 0 }
}

/// The system cursors with a known kind. Built once, on the main thread.
/// `kind` "custom" entries are not put in the lookup table; they are listed so the check can cover them.
func knownCursors() -> [(name: String, kind: String, cursor: NSCursor)] {
    var out: [(String, String, NSCursor)] = []
    func add(_ name: String, _ kind: String, _ c: NSCursor?) { if let c { out.append((name, kind, c)) } }
    let legacy: [(String, String)] = [
        ("arrowCursor", "arrow"), ("IBeamCursor", "ibeam"), ("pointingHandCursor", "pointer"), ("openHandCursor", "openHand"),
        ("closedHandCursor", "closedHand"), ("crosshairCursor", "crosshair"), ("operationNotAllowedCursor", "notAllowed"),
        ("resizeLeftRightCursor", "resizeEW"), ("resizeLeftCursor", "resizeEW"), ("resizeRightCursor", "resizeEW"),
        ("resizeUpDownCursor", "resizeNS"), ("resizeUpCursor", "resizeNS"), ("resizeDownCursor", "resizeNS"),
    ]
    for (sel, kind) in legacy { add(sel, kind, classCursor(sel)) }
    add("columnResize", "resizeEW", .columnResize)
    add("columnResize(left)", "resizeEW", .columnResize(directions: .left))
    add("columnResize(right)", "resizeEW", .columnResize(directions: .right))
    add("rowResize", "resizeNS", .rowResize)
    add("rowResize(up)", "resizeNS", .rowResize(directions: .up))
    add("rowResize(down)", "resizeNS", .rowResize(directions: .down))
    let positions: [(String, NSCursor.FrameResizePosition, String)] = [
        ("left", .left, "resizeEW"), ("right", .right, "resizeEW"), ("top", .top, "resizeNS"), ("bottom", .bottom, "resizeNS"),
        ("topLeft", .topLeft, "resizeNWSE"), ("bottomRight", .bottomRight, "resizeNWSE"),
        ("topRight", .topRight, "resizeNESW"), ("bottomLeft", .bottomLeft, "resizeNESW"),
    ]
    let directions: [(String, NSCursor.FrameResizeDirection.Set)] = [("in", .inward), ("out", .outward), ("all", .all)]
    for (pn, p, kind) in positions {
        for (dn, d) in directions { add("frameResize(\(pn),\(dn))", kind, .frameResize(position: p, directions: d)) }
    }
    for sel in ["IBeamCursorForVerticalLayout", "dragCopyCursor", "dragLinkCursor", "contextualMenuCursor",
                "disappearingItemCursor", "zoomInCursor", "zoomOutCursor"] { add(sel, "custom", classCursor(sel)) }
    return out
}

/// Cheap identity of a cursor image: size, hotspot and the raw pixel bytes of every representation.
/// Equal values mean equal pictures, so a change can't be missed; comparing costs ~0.1 ms against ~2 ms for
/// TIFF + hash. (`currentSystem` returns a new object every time, so object identity is useless.)
private struct Fingerprint: Equatable {
    var geometry: [Double]
    var pixels: [Data]

    init(_ c: NSCursor) {
        let size = c.image.size, hot = c.hotSpot
        geometry = [size.width, size.height, hot.x, hot.y]
        pixels = []
        for rep in c.image.representations {
            guard let cg = cgImage(rep), let data = cg.dataProvider?.data else {
                // Not a readable bitmap: compare the (slower) TIFF encoding of the whole image instead.
                pixels = [c.image.tiffRepresentation ?? Data()]
                return
            }
            geometry += [Double(cg.width), Double(cg.height), Double(cg.bytesPerRow), Double(cg.bitmapInfo.rawValue)]
            pixels.append(data as Data)
        }
    }
}

private func cgImage(_ rep: NSImageRep) -> CGImage? {
    if let b = rep as? NSBitmapImageRep { return b.cgImage }
    var r = NSRect(x: 0, y: 0, width: rep.pixelsWide, height: rep.pixelsHigh)
    return rep.cgImage(forProposedRect: &r, context: nil, hints: nil)
}

private func largestImage(_ image: NSImage) -> CGImage? {
    let best = image.representations.max { $0.pixelsWide * $0.pixelsHigh < $1.pixelsWide * $1.pixelsHigh }
    if let best, best.pixelsWide > 0, best.pixelsHigh > 0 { return cgImage(best) }
    return image.cgImage(forProposedRect: nil, context: nil, hints: nil)  // vector-only image
}

private func rgba(_ cg: CGImage, width: Int, height: Int) -> CGContext? {
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                              space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    ctx.interpolationQuality = .high
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: width, height: height))
    return ctx
}

/// No pixel with alpha above ~2%: apps hide the cursor this way. false when the image can't be read.
private func isTransparent(_ cg: CGImage) -> Bool {
    guard let ctx = rgba(cg, width: cg.width, height: cg.height), let data = ctx.data else { return false }
    let p = data.bindMemory(to: UInt8.self, capacity: cg.width * cg.height * 4)
    for i in 0..<(cg.width * cg.height) where p[i * 4 + 3] > 5 { return false }
    return true
}

private func pngData(_ cg: CGImage, maxSide: Int) -> Data? {
    let k = min(1.0, Double(maxSide) / Double(max(cg.width, cg.height)))
    let w = max(1, Int((Double(cg.width) * k).rounded())), h = max(1, Int((Double(cg.height) * k).rounded()))
    guard let out = rgba(cg, width: w, height: h)?.makeImage() else { return nil }
    let data = NSMutableData()
    guard let dst = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(dst, out, nil)
    return CGImageDestinationFinalize(dst) ? data as Data : nil
}

private func contentHash(_ c: NSCursor) -> String? {
    guard let d = c.image.tiffRepresentation else { return nil }
    return SHA256.hash(data: d).map { String(format: "%02x", $0) }.joined()
}

final class CursorShapeTracker: @unchecked Sendable {
    /// Appends one line: `host` for sorting, `line(t0)` renders it.
    typealias Sink = (_ host: Double, _ line: @escaping (Double) -> String) -> Void

    static let maxImages = 64
    static let maxPngSide = 256
    private static let cacheSize = 16

    private enum State: Equatable { case hidden, image(Int) }

    private struct ArrowInfo { var key: String; var size: NSSize; var hot: NSPoint }

    private let queue = DispatchQueue(label: "sck.shape", qos: .utility)
    private let read: () -> NSCursor?
    private let visible: (() -> Bool)?
    private let sink: Sink
    private var timer: DispatchSourceTimer?

    // Touched only on `queue` after start() (the check calls sample() directly and never starts the timer).
    private let kinds: [String: String]            // TIFF hash -> kind
    private let arrow: ArrowInfo
    private var ids: [String: Int] = [:]           // hash + size + hotspot -> image id
    private var cache: [(print: Fingerprint, state: State)] = []  // most recent first
    private var last: State?
    private var logged = Set<String>()
    private(set) var imageCount = 0
    private(set) var shapeChanges = 0
    /// How often an image had to be classified (hash and, if unknown, scan / PNG). For the check.
    private(set) var classifications = 0

    @MainActor init(read: @escaping () -> NSCursor? = { classCursor("currentSystemCursor") },
                    visible: (() -> Bool)? = systemCursorVisibility(), sink: @escaping Sink) {
        self.read = read
        self.visible = visible
        self.sink = sink
        var table: [String: String] = [:]
        var arrowInfo = ArrowInfo(key: "arrow-fallback", size: NSSize(width: 17, height: 23), hot: NSPoint(x: 4, y: 4))
        for k in knownCursors() where k.kind != "custom" {
            autoreleasepool {
                guard let h = contentHash(k.cursor) else { return }
                if table[h] == nil { table[h] = k.kind }
                if k.name == "arrowCursor" { arrowInfo = ArrowInfo(key: h, size: k.cursor.image.size, hot: k.cursor.hotSpot) }
            }
        }
        kinds = table
        arrow = arrowInfo
    }

    func start() {
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now(), repeating: .nanoseconds(1_000_000_000 / 30), leeway: .milliseconds(2))
        t.setEventHandler { [weak self] in self?.sample() }
        t.resume()
        timer = t
    }

    /// No line is appended after this returns.
    func stop() {
        timer?.cancel(); timer = nil
        queue.sync {}
    }

    /// One tick: read the current state, append lines only if it changed.
    func sample(at host: Double? = nil) {
        autoreleasepool {
            let state = currentState(host)
            if state == last { return }
            last = state
            shapeChanges += 1
            let h = host ?? hostNow()
            switch state {
            case .hidden:
                sink(h) { String(format: "{\"t\":%.4f,\"type\":\"shape\",\"hidden\":true}", h - $0) }
            case .image(let id):
                sink(h) { String(format: "{\"t\":%.4f,\"type\":\"shape\",\"id\":%d}", h - $0, id) }
            }
        }
    }

    private func once(_ message: String) {
        if logged.insert(message).inserted { log("cursor shape: \(message)") }
    }

    private func currentState(_ host: Double?) -> State {
        if let visible {
            if !visible() { return .hidden }
        } else {
            once("CGCursorIsVisible not found, assuming the cursor is visible")
        }
        guard let c = read() else {
            once("current system cursor unavailable, using the arrow")
            return arrowState(host)
        }
        let print = Fingerprint(c)
        if let i = cache.firstIndex(where: { $0.print == print }) {
            let hit = cache.remove(at: i)
            cache.insert(hit, at: 0)
            return hit.state
        }
        let state = classify(c, host)
        cache.insert((print, state), at: 0)
        if cache.count > Self.cacheSize { cache.removeLast() }
        return state
    }

    private func classify(_ c: NSCursor, _ host: Double?) -> State {
        classifications += 1
        let size = c.image.size, hot = c.hotSpot
        guard size.width > 0, size.height > 0, let hash = contentHash(c) else {
            once("cursor image is empty, using the arrow")
            return arrowState(host)
        }
        let kind = kinds[hash] ?? "custom"
        var full: CGImage?
        if kind == "custom" {
            guard let cg = largestImage(c.image) else {
                once("cursor image unreadable, using the arrow")
                return arrowState(host)
            }
            if isTransparent(cg) { return .hidden }
            full = cg
        }
        let key = Self.key(hash, size, hot)
        if let id = ids[key] { return .image(id) }
        // One of the slots stays reserved for the arrow until it is defined: it stands in for the overflow.
        let limit = Self.maxImages - (kind == "arrow" || ids[arrowKey] != nil ? 0 : 1)
        if imageCount >= limit {
            once("more than \(Self.maxImages) cursor images, further ones are recorded as the arrow")
            return arrowState(host)
        }
        var png: String?
        if let full {
            guard let d = pngData(full, maxSide: Self.maxPngSide) else {
                once("PNG encoding failed, using the arrow")
                return arrowState(host)
            }
            png = d.base64EncodedString()
        }
        return .image(define(key, kind, size, hot, png, host))
    }

    private static func key(_ hash: String, _ size: NSSize, _ hot: NSPoint) -> String {
        "\(hash) \(size.width) \(size.height) \(hot.x) \(hot.y)"
    }

    private var arrowKey: String { Self.key(arrow.key, arrow.size, arrow.hot) }

    private func arrowState(_ host: Double?) -> State {
        if let id = ids[arrowKey] { return .image(id) }
        return .image(define(arrowKey, "arrow", arrow.size, arrow.hot, nil, host))
    }

    private func define(_ key: String, _ kind: String, _ size: NSSize, _ hot: NSPoint, _ png: String?, _ host: Double?) -> Int {
        let id = imageCount
        imageCount += 1
        ids[key] = id
        // One ulp before the shape line that follows, so sorting by time keeps the definition first.
        let h = (host ?? hostNow()).nextDown
        sink(h) { t0 in
            let head = String(format: "{\"t\":%.4f,\"type\":\"cursorImage\",\"id\":%d,\"kind\":\"%@\",\"w\":%.2f,\"h\":%.2f,\"hx\":%.2f,\"hy\":%.2f",
                              h - t0, id, kind, size.width, size.height, hot.x, hot.y)
            return head + (png.map { ",\"png\":\"\($0)\"}" } ?? "}")
        }
        return id
    }
}
