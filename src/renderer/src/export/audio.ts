// 导出音频：取 [trim.start, trim.end] 内的音轨，1 或 2 条混成一条 48kHz 立体声（f32），时间从 0 起。
import { AudioSample, AudioSampleSink, type InputAudioTrack } from 'mediabunny'
import { AUDIO_SAMPLE_RATE } from './presets'

/** 每块 1 秒 */
const BLOCK_FRAMES = AUDIO_SAMPLE_RATE
/** 块前后多取的源音频（秒），给线性重采样留边 */
const PAD = 0.05
/** 多轨相加后的软限幅：超过该电平后用 tanh 压缩，不超过 1 */
const KNEE = 0.9

/** 读一块：返回 [L, R]，各 nFrames 个 48kHz 采样，从 t0（源时间，秒）开始；缺失处为静音。 */
async function readBlock(
  sink: AudioSampleSink,
  track: InputAudioTrack,
  t0: number,
  nFrames: number
): Promise<[Float32Array, Float32Array]> {
  const rate = track.sampleRate
  const spanSec = nFrames / AUDIO_SAMPLE_RATE
  const origin = t0 - PAD
  const srcLen = Math.ceil((spanSec + PAD * 2) * rate) + 2
  const l = new Float32Array(srcLen)
  const r = new Float32Array(srcLen)
  for await (const s of sink.samples(origin, t0 + spanSec + PAD)) {
    try {
      const at = Math.round((s.timestamp - origin) * rate)
      const from = Math.max(0, -at)
      const count = Math.min(s.numberOfFrames - from, srcLen - (at + from))
      if (count <= 0) continue
      const dst = at + from
      const chans = s.numberOfChannels
      const tmp = new Float32Array(s.numberOfFrames)
      s.copyTo(tmp, { planeIndex: 0, format: 'f32-planar' })
      l.set(tmp.subarray(from, from + count), dst)
      if (chans > 1) {
        s.copyTo(tmp, { planeIndex: 1, format: 'f32-planar' })
      }
      r.set(tmp.subarray(from, from + count), dst)
    } finally {
      s.close()
    }
  }
  // 线性重采样到 48kHz
  const outL = new Float32Array(nFrames)
  const outR = new Float32Array(nFrames)
  const step = rate / AUDIO_SAMPLE_RATE
  const base = PAD * rate
  for (let k = 0; k < nFrames; k++) {
    const pos = base + k * step
    const i = Math.floor(pos)
    const u = pos - i
    const j = Math.min(i + 1, srcLen - 1)
    outL[k] = l[i] + (l[j] - l[i]) * u
    outR[k] = r[i] + (r[j] - r[i]) * u
  }
  return [outL, outR]
}

function softLimit(v: number): number {
  const a = Math.abs(v)
  if (a <= KNEE) return v
  const room = 1 - KNEE
  return Math.sign(v) * (KNEE + room * Math.tanh((a - KNEE) / room))
}

/**
 * 逐块产出混好的音频样本（时间戳从 0 开始）。多条音轨相加并软限幅防削波；单音轨原样输出。
 * 每个 AudioSample 由调用方负责 close。
 */
export async function* mixAudio(
  tracks: InputAudioTrack[],
  trim: { start: number; end: number },
  signal?: AbortSignal
): AsyncGenerator<AudioSample> {
  const sinks = tracks.map((t) => new AudioSampleSink(t))
  const total = Math.round((trim.end - trim.start) * AUDIO_SAMPLE_RATE)
  for (let f0 = 0; f0 < total; f0 += BLOCK_FRAMES) {
    signal?.throwIfAborted()
    const n = Math.min(BLOCK_FRAMES, total - f0)
    const t0 = trim.start + f0 / AUDIO_SAMPLE_RATE
    let mixL: Float32Array | null = null
    let mixR: Float32Array | null = null
    for (let i = 0; i < sinks.length; i++) {
      const [l, r] = await readBlock(sinks[i], tracks[i], t0, n)
      if (!mixL || !mixR) {
        mixL = l
        mixR = r
      } else {
        for (let k = 0; k < n; k++) {
          mixL[k] += l[k]
          mixR[k] += r[k]
        }
      }
    }
    if (!mixL || !mixR) return
    const data = new Float32Array(n * 2)
    const multi = sinks.length > 1
    for (let k = 0; k < n; k++) {
      data[k] = multi ? softLimit(mixL[k]) : mixL[k]
      data[n + k] = multi ? softLimit(mixR[k]) : mixR[k]
    }
    yield new AudioSample({
      data,
      format: 'f32-planar',
      numberOfChannels: 2,
      sampleRate: AUDIO_SAMPLE_RATE,
      timestamp: f0 / AUDIO_SAMPLE_RATE
    })
  }
}
