// 用假的 Electron 驱动 Windows 类的控制条逻辑（布局上报、拖动、松手）。
import { describe, expect, it, vi } from 'vitest'
import type { HudDragEnd, HudLayout, HudMode } from '@shared/ipc'
import { IPC } from '@shared/ipc'
import { forAll, type Rand } from '../core/__fixtures__/random'
import { HUD_PAD, type Rect } from './hudPlacement'
import { Windows, type WindowsOptions } from './windows'

const env = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  displays: [] as Array<{ id: number; scaleFactor: number; workArea: { x: number; y: number; width: number; height: number } }>
}))

vi.mock('electron', () => {
  class BrowserWindow {
    private b: Rect
    webContents = { send: () => undefined }
    constructor(o: Rect) {
      this.b = { x: o.x, y: o.y, width: o.width, height: o.height }
    }
    getBounds = (): Rect => ({ ...this.b })
    setBounds = (r: Rect): void => {
      this.b = { ...r }
    }
    isDestroyed = (): boolean => false
    loadFile = async (): Promise<void> => undefined
    loadURL = async (): Promise<void> => undefined
    setContentProtection(): void {}
    setAlwaysOnTop(): void {}
    setVisibleOnAllWorkspaces(): void {}
    on(): void {}
  }
  const dist = (r: Rect, p: { x: number; y: number }): number =>
    Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.width), Math.max(r.y - p.y, 0, p.y - r.y - r.height))
  const nearest = (p: { x: number; y: number }) => [...env.displays].sort((a, b) => dist(a.workArea, p) - dist(b.workArea, p))[0]
  const handle = (channel: string, fn: (...args: unknown[]) => unknown): void => void env.handlers.set(channel, fn)
  return {
    BrowserWindow,
    app: { isPackaged: false, getPath: () => '/tmp' },
    ipcMain: { handle, on: handle },
    screen: {
      getAllDisplays: () => env.displays,
      getDisplayNearestPoint: nearest,
      getDisplayMatching: (r: Rect) => nearest({ x: r.x + r.width / 2, y: r.y + r.height / 2 }),
      getCursorScreenPoint: () => ({ x: env.displays[0].workArea.x, y: env.displays[0].workArea.y })
    },
    Menu: {},
    nativeImage: {},
    nativeTheme: {},
    shell: {},
    Tray: class {}
  }
})
vi.mock('./editor/closeGuard', () => ({ EditorCloseGuard: class {} }))
vi.mock('./media/protocol', () => ({ allowMediaRoot: async () => undefined }))
vi.mock('./logger', () => ({ log: { info: () => undefined, warn: () => undefined, error: () => undefined } }))

function hud(displays: Rect[]) {
  env.handlers.clear()
  env.displays = displays.map((workArea, i) => ({ id: i + 1, scaleFactor: 1, workArea }))
  const win = new Windows({ recordingsRoot: '/tmp' } as WindowsOptions).createHud()
  const call = (channel: string, ...args: unknown[]): unknown => env.handlers.get(channel)!({}, ...args)
  return {
    bounds: (): Rect => win.getBounds(),
    layout: (mode: HudMode, main: number, over: Partial<HudLayout> = {}): void => {
      call(IPC.hudLayout, {
        mode,
        width: Math.ceil(main),
        height: 52,
        mainWidth: main,
        orientation: 'horizontal',
        barHeight: 0,
        barOffset: 0,
        ...over
      })
    },
    start: (): void => void call(IPC.hudDragStart),
    move: (dx: number, dy: number, p?: { x: number; y: number }): void => void call(IPC.hudDragMove, dx, dy, p?.x, p?.y),
    end: (): HudDragEnd => call(IPC.hudDragEnd) as HudDragEnd
  }
}

const barRight = (b: Rect, main: number): number => b.x + b.width / 2 + main / 2
const screenArea = (r: Rand, minW: number): Rect => ({
  x: r.int(-100, 100),
  y: r.int(0, 50),
  width: r.int(minW, 2560),
  height: r.int(600, 1440)
})

describe('属性：控制条窗口逻辑', () => {
  it('[窄屏拖到最左被吸回中间] 松手后：指针请求的位置在默认附近才吸附，否则窗口原地不动', () => {
    forAll(
      500,
      (r) => {
        const wa = screenArea(r, 920)
        const main = r.real(500, 700)
        const dx = r.pick([r.int(-4000, 4000), r.int(-200, 200), -4000])
        const dy = r.pick([0, r.int(-600, 0), r.int(-60, 0)])
        return { wa, main, dx, dy }
      },
      ({ wa, main, dx, dy }) => {
        // 窗口取整会让默认中心差半个像素，吸附阈值正好 ±80 不判
        if (Math.abs(Math.abs(dx) - 80) <= 1) return
        const h = hud([wa])
        h.layout('card', main)
        const home = h.bounds()
        h.start()
        h.move(dx, dy)
        const dragged = h.bounds()
        h.end()
        // 请求位置 = 默认位置 + 位移（夹取之前）；默认底边离工作区底 24
        const snap = Math.abs(dx) <= 80 && HUD_PAD.bottom - dy <= 48
        expect(h.bounds()).toEqual(snap ? home : dragged)
      }
    )
  })

  it('[布局还没上报就拖动，贴边判定全错] 与先上报过布局的结果一致', () => {
    forAll(
      200,
      (r) => ({ wa: screenArea(r, 1024), dx: r.pick([-4000, 4000, r.int(-900, 900)]), dy: r.int(-500, 0) }),
      ({ wa, dx, dy }) => {
        const run = (report: boolean): { end: HudDragEnd; bounds: Rect } => {
          const h = hud([wa])
          if (report) h.layout('card', 676)
          h.start()
          h.move(dx, dy)
          return { end: h.end(), bounds: h.bounds() }
        }
        expect(run(false)).toEqual(run(true))
      }
    )
  })

  it('[拖到靠边后开始录制，「停止」被推离「开始录制」] 任意拖动位置、连录两次都重合', () => {
    forAll(
      300,
      (r) => {
        const wa = screenArea(r, 1280)
        const card = r.real(500, 700)
        // 第二段超过默认预留 120 的情况，靠第一次录制实测的加宽量
        const extra = r.pick([r.real(60, 112), r.real(125, 220)])
        const drag = (): { dx: number; dy: number } => ({ dx: r.pick([-4000, 4000, r.int(-900, 900)]), dy: r.int(-600, 0) })
        return { wa, card, extra, drags: [drag(), drag()] }
      },
      ({ wa, card, extra, drags }) => {
        const h = hud([wa])
        h.layout('card', card)
        drags.forEach(({ dx, dy }, round) => {
          h.start()
          h.move(dx, dy)
          h.end()
          const before = h.bounds()
          h.layout('recording', card + extra)
          const after = h.bounds()
          // 第一次录制时还没量过加宽量，超过默认预留的那种只从第二次起保证
          if (round > 0 || extra <= 112) {
            expect(Math.abs(barRight(after, card + extra) - barRight(before, card))).toBeLessThanOrEqual(1)
            expect(after.y + after.height).toBe(before.y + before.height)
          }
          h.layout('card', card)
        })
      }
    )
  })

  it('[出界] 任意的拖动与形态切换序列（双显示器）之后，窗口都在某个工作区内', () => {
    forAll(
      200,
      (r) => {
        const a = screenArea(r, 1024)
        const b = { ...screenArea(r, 1024), x: a.x + a.width }
        const ops = Array.from({ length: 12 }, () => ({
          kind: r.pick(['layout', 'drag', 'drag'] as const),
          mode: r.pick(['card', 'recording', 'error'] as HudMode[]),
          main: r.real(80, 800),
          height: r.int(52, 440),
          dx: r.int(-3000, 3000),
          dy: r.int(-2000, 500),
          px: r.pick([a.x + r.int(0, 60), b.x + b.width - r.int(0, 60), r.int(a.x, b.x + b.width)]),
          py: r.int(a.y - 100, a.y + a.height + 100)
        }))
        return { displays: [a, b], ops }
      },
      ({ displays, ops }) => {
        const h = hud(displays)
        let orientation: HudLayout['orientation'] = 'horizontal'
        for (const op of ops) {
          if (op.kind === 'layout') {
            const vertical = orientation !== 'horizontal'
            h.layout(op.mode, op.main, {
              orientation,
              height: op.height,
              barHeight: vertical && op.mode !== 'error' ? Math.min(op.height, 367) : 0
            })
          } else {
            h.start()
            h.move(op.dx, op.dy, { x: op.px, y: op.py })
            orientation = h.end().orientation ?? orientation
          }
          const w = h.bounds()
          const ok = displays.some(
            (d) => w.x >= d.x && w.y >= d.y && w.x + w.width <= d.x + d.width && w.y + w.height <= d.y + d.height
          )
          expect(ok, `${JSON.stringify(op)} → ${JSON.stringify(w)}`).toBe(true)
        }
      }
    )
  })
})
