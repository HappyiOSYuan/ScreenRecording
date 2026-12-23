import { describe, expect, it } from 'vitest'
import { forAll, type Rand } from '../core/__fixtures__/random'
import {
  anchorFromBounds,
  convertAnchor,
  nextOrientation,
  placeHud,
  placeVertical,
  verticalWindowSize,
  VERTICAL_ENTER,
  VERTICAL_EXIT,
  windowSize,
  type Rect
} from './hudPlacement'
import type { HudMode, HudOrientation } from '@shared/ipc'

const area = (r: Rand): Rect => ({ x: r.int(-2000, 2000), y: r.int(-200, 200), width: r.int(640, 3840), height: r.int(480, 2160) })

function inside(b: Rect, wa: Rect): void {
  expect(b.x).toBeGreaterThanOrEqual(wa.x)
  expect(b.y).toBeGreaterThanOrEqual(wa.y)
  expect(b.x + b.width).toBeLessThanOrEqual(wa.x + wa.width)
  expect(b.y + b.height).toBeLessThanOrEqual(wa.y + wa.height)
}

describe('属性：控制条摆放（纯函数）', () => {
  it('[出界] 任意工作区、锚点、内容尺寸，横排和竖排窗口都不出工作区', () => {
    forAll(
      500,
      (r) => ({
        wa: area(r),
        mode: r.pick(['card', 'recording', 'error'] as HudMode[]),
        anchor: r.bool(0.2) ? null : { x: r.real(-5000, 8000), bottom: r.real(-3000, 5000), displayId: 1 },
        width: r.real(40, 4000),
        height: r.real(20, 2400),
        main: r.real(40, 900),
        side: r.pick(['left', 'right'] as const)
      }),
      ({ wa, mode, anchor, width, height, main, side }) => {
        const display = { id: 1, workArea: wa }
        inside(placeHud({ mode, anchor, size: windowSize(width, height), mainWidth: main, display }), wa)
        const bottom = anchor?.bottom ?? wa.y
        inside(placeVertical({ side, bottom, barHeight: 323, barOffset: 0, size: verticalWindowSize(width, height), wa }).rect, wa)
      }
    )
  })

  // 渲染进程上报带小数的长条宽度；HudView 里取整那处修复不在本测试覆盖范围
  it('[「停止」偏离「开始录制」] 宽度带小数时，切到录制态长条右边缘偏差不超过 1px、底边不变', () => {
    forAll(
      500,
      (r) => {
        const wa = { ...area(r), width: r.int(1024, 3840) }
        const card = r.real(400, 700)
        return { wa, card, rec: card + r.real(0, 112), x: r.real(-3000, 6000), bottom: r.real(wa.y, wa.y + wa.height) }
      },
      ({ wa, card, rec, x, bottom }) => {
        const display = { id: 1, workArea: wa }
        const a = placeHud({ mode: 'card', anchor: { x, bottom, displayId: 1 }, size: windowSize(card, 52), mainWidth: card, display })
        const anchor = convertAnchor(anchorFromBounds('card', a, card, 1), 'card', 'recording', card)
        const b = placeHud({ mode: 'recording', anchor, size: windowSize(rec, 52), mainWidth: rec, display })
        const right = (w: Rect, main: number): number => w.x + w.width / 2 + main / 2
        expect(Math.abs(right(b, rec) - right(a, card))).toBeLessThanOrEqual(1)
        expect(b.y + b.height).toBe(a.y + a.height)
      }
    )
  })

  it('[横竖排滞回] 任意指针路径：离边 ≤64 必为竖排；竖排只在离贴靠边 >120 时退出', () => {
    forAll(
      300,
      (r) => {
        const wa = area(r)
        const path = Array.from({ length: 40 }, () => {
          const d = r.pick([r.int(0, 64), r.int(65, 120), r.int(121, 400)])
          return r.bool() ? wa.x + d : wa.x + wa.width - d
        })
        return { wa, path }
      },
      ({ wa, path }) => {
        let prev: HudOrientation = 'horizontal'
        for (const px of path) {
          const left = px - wa.x
          const right = wa.x + wa.width - px
          const next = nextOrientation(prev, px, wa)
          const near = Math.min(left, right) <= VERTICAL_ENTER
          const held = (prev === 'vertical-left' && left <= VERTICAL_EXIT) || (prev === 'vertical-right' && right <= VERTICAL_EXIT)
          const expected: HudOrientation = held ? prev : near ? (left <= right ? 'vertical-left' : 'vertical-right') : 'horizontal'
          expect(next).toBe(expected)
          prev = next
        }
      }
    )
  })
})
