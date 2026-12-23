import Foundation

/// Merges dropped video frames into `dropRuns` entries of meta.json: a drop with the same reason less than 1 s
/// after the previous one extends that run. Times are seconds relative to the first frame.
struct DropRuns {
    enum Reason: String { case notReady, appendFailed, writerStatus }
    struct Run: Equatable {
        var t, end: Double
        var frames: Int
        var reason: Reason
    }
    static let gap = 1.0
    static let limit = 200
    static let logsPerMinute = 6

    private(set) var runs: [Run] = []
    private(set) var truncated = false  // a run was left out because `limit` was reached
    private var logTimes: [Double] = []

    /// Returns true when this drop started a new run that should be logged (at most 6 in any 60 s).
    mutating func add(_ t: Double, _ reason: Reason) -> Bool {
        if let last = runs.last, last.reason == reason, t - last.end < Self.gap {
            runs[runs.count - 1].end = t
            runs[runs.count - 1].frames += 1
            return false
        }
        guard runs.count < Self.limit else { truncated = true; return false }
        runs.append(Run(t: t, end: t, frames: 1, reason: reason))
        logTimes.removeAll { t - $0 >= 60 }
        guard logTimes.count < Self.logsPerMinute else { return false }
        logTimes.append(t)
        return true
    }

    var json: [[String: Any]] {
        runs.map { ["t": $0.t, "end": $0.end, "frames": $0.frames, "reason": $0.reason.rawValue] }
    }
}
