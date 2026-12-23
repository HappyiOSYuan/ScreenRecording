import Foundation

/// Merges wheel events into `scroll` lines: events in the same direction within 50 ms of the first one become
/// one row (time and position of the first, summed deltas). Direction = dominant axis and its sign, so the
/// small cross-axis jitter of a trackpad doesn't split rows.
struct ScrollMerger {
    struct Row: Equatable { var host, x, y, dx, dy: Double }
    static let window = 0.05

    private var pending: Row?

    private static func direction(_ dx: Double, _ dy: Double) -> Int {
        abs(dy) >= abs(dx) ? (dy > 0 ? 1 : 2) : (dx > 0 ? 3 : 4)
    }

    /// Returns the previous row once it is complete.
    mutating func add(_ e: Row) -> Row? {
        if e.dx == 0 && e.dy == 0 { return nil }  // gesture phase begin / end
        if var p = pending, e.host - p.host < Self.window, Self.direction(p.dx, p.dy) == Self.direction(e.dx, e.dy) {
            p.dx += e.dx; p.dy += e.dy
            pending = p
            return nil
        }
        let done = pending
        pending = e
        return done
    }

    mutating func flush() -> Row? {
        defer { pending = nil }
        return pending
    }
}
