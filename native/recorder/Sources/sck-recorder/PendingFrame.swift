/// Keeps the newest video frame while the writer input is not ready, so that the last change on screen is written
/// late (with its own time) instead of being lost. At most one frame is held: the SCK buffer pool is small.
/// Readiness and writing come in as closures, so this runs without AVFoundation.
struct PendingFrame<Frame> {
    enum Input { case ready, busy, closed }  // closed: the writer is no longer writing

    private(set) var frame: Frame?

    /// Writes the held frame if the input takes it now.
    mutating func flush(input: () -> Input, write: (Frame) -> Bool, drop: (Frame, DropRuns.Reason) -> Void) {
        guard let held = frame else { return }
        switch input() {
        case .busy: return
        case .ready:
            frame = nil
            if !write(held) { drop(held, .appendFailed) }
        case .closed:
            frame = nil
            drop(held, .writerStatus)
        }
    }

    /// Takes a new frame: the held one goes first; if it still cannot, the new frame replaces it.
    mutating func add(_ new: Frame, input: () -> Input, write: (Frame) -> Bool, drop: (Frame, DropRuns.Reason) -> Void) {
        flush(input: input, write: write, drop: drop)
        if let held = frame {
            drop(held, .notReady)
            frame = new
        } else {
            frame = new
            flush(input: input, write: write, drop: drop)
        }
    }

    /// Gives up on the held frame.
    mutating func discard(drop: (Frame, DropRuns.Reason) -> Void) {
        guard let held = frame else { return }
        frame = nil
        drop(held, .notReady)
    }
}
