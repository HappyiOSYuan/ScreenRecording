// 预览播放：<video> 负责取帧和时钟，requestAnimationFrame 每个显示帧按 video.currentTime 合成一次。
// 不用 requestVideoFrameCallback：它只在「有新视频帧」时触发，而录屏画面静止时光标/镜头仍在动，
// 光标和镜头是时间的纯函数，必须每个显示帧都重新合成。
// 播放范围限制在 [trim.start, trim.end]；暂停或跳转（seeked）时合成一帧。

export interface PlaybackDeps {
  video: HTMLVideoElement
  getTrim(): { start: number; end: number }
  /** 在时刻 t 合成并绘制一帧（调用方保证 video 已有帧可用） */
  render(t: number): void
  onTime(t: number): void
  onPlaying(playing: boolean): void
}

export interface PlaybackStats {
  /** 播放期间合成的帧数 */
  frames: number
  /** 播放累计毫秒（只算处于播放中的时间） */
  playingMs: number
  /** 平均合成帧率 */
  fps: number
}

export interface Playback {
  play(): Promise<void>
  pause(): void
  toggle(): Promise<void>
  /** 跳到源时间 t（可以在裁剪范围外），完成后合成一帧 */
  seek(t: number): Promise<void>
  /** 以当前时间重新合成一帧（样式或时间线变化后用） */
  refresh(): void
  stats(): PlaybackStats
  resetStats(): void
  dispose(): void
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

/** 时间显示：65.43 -> "01:05.4"（分:秒.十分位）；负数、NaN 按 0。 */
export function formatClock(seconds: number): string {
  const s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
  const tenths = Math.floor(s * 10 + 1e-6)
  const m = Math.floor(tenths / 600)
  const sec = Math.floor((tenths % 600) / 10)
  return `${pad(m)}:${pad(sec)}.${tenths % 10}`
}

export function createPlayback(deps: PlaybackDeps): Playback {
  const { video } = deps
  let playing = false
  let raf = 0
  let frames = 0
  let playingMs = 0
  let lastTick = 0
  let disposed = false

  const hasFrame = (): boolean => video.readyState >= 2

  const setPlaying = (p: boolean): void => {
    if (playing === p) return
    playing = p
    deps.onPlaying(p)
  }

  const drawNow = (): void => {
    if (!hasFrame()) return
    deps.render(video.currentTime)
  }

  const tick = (now: number): void => {
    raf = 0
    if (!playing || disposed) return
    playingMs += now - lastTick
    lastTick = now
    const { end } = deps.getTrim()
    const t = video.currentTime
    if (video.ended || t >= end - 1e-3) {
      // 到头：停在裁剪结尾，画出最后一帧
      video.pause()
      setPlaying(false)
      const tEnd = Math.min(Math.max(t, 0), end)
      deps.onTime(tEnd)
      if (hasFrame()) deps.render(tEnd)
      return
    }
    deps.onTime(t)
    if (hasFrame()) {
      deps.render(t)
      frames++
    }
    raf = requestAnimationFrame(tick)
  }

  const waitSeeked = (): Promise<void> =>
    new Promise((resolve) => {
      const done = (): void => {
        video.removeEventListener('seeked', done)
        resolve()
      }
      video.addEventListener('seeked', done)
    })

  const seek = async (t: number): Promise<void> => {
    const dur = Number.isFinite(video.duration) ? video.duration : Infinity
    const target = Math.min(Math.max(t, 0), dur)
    deps.onTime(target)
    if (Math.abs(video.currentTime - target) < 1e-4 && hasFrame() && !video.seeking) {
      drawNow()
      return
    }
    const seeked = waitSeeked()
    video.currentTime = target
    await seeked
    deps.onTime(video.currentTime)
    drawNow()
  }

  const play = async (): Promise<void> => {
    if (playing || disposed) return
    const { start, end } = deps.getTrim()
    const t = video.currentTime
    if (t >= end - 0.02 || t < start) await seek(start)
    try {
      await video.play()
    } catch {
      return
    }
    setPlaying(true)
    frames = 0
    playingMs = 0
    lastTick = performance.now()
    raf = requestAnimationFrame(tick)
  }

  const pause = (): void => {
    if (!playing) return
    video.pause()
    setPlaying(false)
    cancelAnimationFrame(raf)
    raf = 0
    deps.onTime(video.currentTime)
    drawNow()
  }

  return {
    play,
    pause,
    toggle: () => (playing ? (pause(), Promise.resolve()) : play()),
    seek,
    refresh: () => {
      if (!playing) drawNow()
    },
    stats: () => ({ frames, playingMs, fps: playingMs > 0 ? (frames * 1000) / playingMs : 0 }),
    resetStats: () => {
      frames = 0
      playingMs = 0
    },
    dispose: () => {
      disposed = true
      cancelAnimationFrame(raf)
      video.pause()
    }
  }
}
