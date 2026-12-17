import { describe, expect, it } from 'vitest'
import {
  anchorFromBounds,
  barSpan,
  clampRect,
  convertAnchor,
  defaultAnchor,
  edgeProximity,
  barBottomFromPointer,
  clampBarBottom,
  HUD_PAD,
  nextOrientation,
  placeHud,
  placeVertical,
  shouldSnapToDefault,
  VERTICAL_MARGIN,
  verticalWindowSize,
  VPAD,
  RECORDING_RESERVE,
  usableAnchor,
  windowSize,
  type DisplayLite
} from './hudPlacement'

const wa = { x: 0, y: 25, width: 1280, height: 688 }
const display: DisplayLite = { id: 1, workArea: wa }
const second: DisplayLite = { id: 2, workArea: { x: 1280, y: 0, width: 1920, height: 1040 } }

describe('placeHud 默认位置', () => {
  it('card：底部居中，长条底边距 workArea 底 24', () => {
    const size = windowSize(676, 52)
    const r = placeHud({ mode: 'card', anchor: null, size, mainWidth: 676, display })
    expect(r.x + r.width / 2).toBe(640)
    expect(r.y + r.height).toBe(wa.y + wa.height) // 窗口底边贴 workArea 底
    expect(r.y + r.height - HUD_PAD.bottom).toBe(wa.y + wa.height - 24)
  })
  it('error 与 card 同一规则', () => {
    const size = windowSize(560, 200)
    const r = placeHud({ mode: 'error', anchor: null, size, mainWidth: 560, display })
    expect(r.x + r.width / 2).toBe(640)
  })
})

describe('placeHud 锚点', () => {
  const size = windowSize(676, 52)
  it('card：以长条底边中点为锚', () => {
    const a = { x: 400, bottom: 300, displayId: 1 }
    const r = placeHud({ mode: 'card', anchor: a, size, mainWidth: 676, display, reserveLeft: 0 })
    expect(r.x + r.width / 2).toBe(400)
    expect(r.y + r.height - HUD_PAD.bottom).toBe(300)
  })
  it('recording：以长条右边缘和底边为锚，向左加宽时右边缘不变', () => {
    const a = { x: 900, bottom: 400, displayId: 1 }
    for (const main of [676, 764, 800]) {
      const sz = windowSize(main, 52)
      const r = placeHud({ mode: 'recording', anchor: a, size: sz, mainWidth: main, display })
      expect(r.x + r.width / 2 + main / 2).toBeCloseTo(900, 0)
      expect(r.y + r.height - HUD_PAD.bottom).toBe(400)
    }
  })
  it('夹取：超出 workArea 时整体夹回；上方空间不够时下移而不翻转', () => {
    const tall = windowSize(724, 400)
    const a = { x: 640, bottom: 100, displayId: 1 } // 上方只有 75，放不下 400+
    const r = placeHud({ mode: 'card', anchor: a, size: tall, mainWidth: 676, display })
    expect(r.y).toBe(wa.y)
    expect(r.y + r.height).toBeGreaterThan(100 + HUD_PAD.bottom) // 下移：底边在锚点之下
    const far = placeHud({ mode: 'card', anchor: { x: 5000, bottom: 5000, displayId: 1 }, size: windowSize(676, 52), mainWidth: 676, display })
    expect(far.x + far.width).toBe(wa.x + wa.width)
    expect(far.y + far.height).toBe(wa.y + wa.height)
    const left = placeHud({ mode: 'card', anchor: { x: -500, bottom: 300, displayId: 1 }, size: windowSize(676, 52), mainWidth: 676, display, reserveLeft: 0 })
    expect(left.x).toBe(wa.x)
  })
  it('可以放到另一台显示器上', () => {
    const a = { x: 2000, bottom: 900, displayId: 2 }
    const r = placeHud({ mode: 'card', anchor: a, size: windowSize(676, 52), mainWidth: 676, display: second })
    expect(r.x).toBeGreaterThanOrEqual(1280)
    expect(r.x + r.width / 2).toBe(2000)
  })
})

describe('形态切换', () => {
  it('card → recording：「停止」与「开始录制」重合（右边缘 = 原长条右边缘）', () => {
    const cardSize = windowSize(676, 52)
    const a = { x: 700, bottom: 500, displayId: 1 }
    const card = placeHud({ mode: 'card', anchor: a, size: cardSize, mainWidth: 676, display })
    const barRightBefore = card.x + card.width / 2 + 676 / 2
    const rec = convertAnchor(anchorFromBounds('card', card, 676, 1), 'card', 'recording', 676)
    const recSize = windowSize(764, 52)
    const w = placeHud({ mode: 'recording', anchor: rec, size: recSize, mainWidth: 764, display })
    expect(w.x + w.width / 2 + 764 / 2).toBeCloseTo(barRightBefore, 0)
    expect(w.y + w.height).toBe(card.y + card.height)
  })
  it('recording → error：以录制长条的中点为中心', () => {
    const a = { x: 900, bottom: 400, displayId: 1 }
    const c = convertAnchor(a, 'recording', 'error', 764)
    expect(c.x).toBe(900 - 382)
    expect(convertAnchor(a, 'recording', 'recording', 764)).toBe(a)
  })
  it('默认位置下 recording 的右边缘 = 居中长条的右边缘', () => {
    expect(defaultAnchor('recording', wa, 1, 676).x).toBe(640 + 338)
  })
})

describe('显示器丢失', () => {
  it('锚点所在显示器还在才用，否则回退默认（null）', () => {
    const a = { x: 2000, bottom: 900, displayId: 2 }
    expect(usableAnchor(a, [1, 2])).toBe(a)
    expect(usableAnchor(a, [1])).toBeNull()
    expect(usableAnchor(null, [1])).toBeNull()
  })
})

describe('靠边判断（竖排预留）', () => {
  it('靠左 / 靠右 / 不靠边，并给出距离', () => {
    expect(edgeProximity({ left: 10, right: 686 }, wa)).toEqual({ edge: 'left', distance: 10 })
    expect(edgeProximity({ left: 570, right: 1270 }, wa)).toEqual({ edge: 'right', distance: 10 })
    expect(edgeProximity({ left: 302, right: 978 }, wa)).toEqual({ edge: 'none', distance: 302 })
  })
  it('barSpan 由窗口 bounds 得出长条范围', () => {
    expect(barSpan({ x: 100, y: 0, width: 772, height: 104 }, 676)).toEqual({ left: 148, right: 824 })
  })
})

describe('clampRect', () => {
  it('比 workArea 大时缩到 workArea', () => {
    expect(clampRect({ x: -50, y: -50, width: 3000, height: 3000 }, wa)).toEqual(wa)
  })
})

describe('拖到最左边再开始录制', () => {
  it('card 左侧给录制态留空间：录制前后长条右边缘一致（不被夹取推走）', () => {
    const cardMain = 575
    const recMain = 673
    const cardSize = windowSize(cardMain, 52)
    const recSize = windowSize(recMain, 52)
    // 拖到最左：anchor 极小，被夹到 RECORDING_RESERVE
    const card = placeHud({ mode: 'card', anchor: { x: -9999, bottom: 400, displayId: 1 }, size: cardSize, mainWidth: cardMain, display })
    expect(card.x).toBe(wa.x + RECORDING_RESERVE)
    const barRightBefore = card.x + card.width / 2 + cardMain / 2
    const a = convertAnchor(anchorFromBounds('card', card, cardMain, 1), 'card', 'recording', cardMain)
    const rec = placeHud({ mode: 'recording', anchor: a, size: recSize, mainWidth: recMain, display })
    expect(rec.x).toBeGreaterThanOrEqual(wa.x)
    expect(rec.x + rec.width / 2 + recMain / 2).toBeCloseTo(barRightBefore, 0)
  })
  it('右边与底边：夹取后录制前后右边缘与底边也一致', () => {
    const cardMain = 575
    const recMain = 673
    const card = placeHud({ mode: 'card', anchor: { x: 9999, bottom: 9999, displayId: 1 }, size: windowSize(cardMain, 52), mainWidth: cardMain, display })
    const before = card.x + card.width / 2 + cardMain / 2
    const a = convertAnchor(anchorFromBounds('card', card, cardMain, 1), 'card', 'recording', cardMain)
    const rec = placeHud({ mode: 'recording', anchor: a, size: windowSize(recMain, 52), mainWidth: recMain, display })
    expect(rec.x + rec.width / 2 + recMain / 2).toBeCloseTo(before, 0)
    expect(rec.y + rec.height).toBe(card.y + card.height)
  })
})

describe('朝向判定（64 进入 / 120 退出，迟滞）', () => {
  it('横排：指针离左 / 右边 ≤ 64 进入竖排，> 64 不进入', () => {
    expect(nextOrientation('horizontal', wa.x + 64, wa)).toBe('vertical-left')
    expect(nextOrientation('horizontal', wa.x + 65, wa)).toBe('horizontal')
    expect(nextOrientation('horizontal', wa.x + wa.width - 64, wa)).toBe('vertical-right')
    expect(nextOrientation('horizontal', wa.x + wa.width - 65, wa)).toBe('horizontal')
    expect(nextOrientation('horizontal', 0, wa)).toBe('vertical-left')
  })
  it('竖排：离贴靠边 ≤ 120 保持，> 120 切回横排；中间 56px 是迟滞带', () => {
    expect(nextOrientation('vertical-left', wa.x + 100, wa)).toBe('vertical-left')
    expect(nextOrientation('vertical-left', wa.x + 120, wa)).toBe('vertical-left')
    expect(nextOrientation('vertical-left', wa.x + 121, wa)).toBe('horizontal')
    expect(nextOrientation('vertical-right', wa.x + wa.width - 120, wa)).toBe('vertical-right')
    expect(nextOrientation('vertical-right', wa.x + wa.width - 121, wa)).toBe('horizontal')
  })
  it('迟滞带内来回移动不抖动', () => {
    let o = nextOrientation('horizontal', wa.x + 30, wa)
    const seen: string[] = []
    for (const x of [30, 70, 90, 110, 90, 70, 100, 119]) {
      o = nextOrientation(o, wa.x + x, wa)
      seen.push(o)
    }
    expect(new Set(seen)).toEqual(new Set(['vertical-left']))
    o = nextOrientation(o, wa.x + 130, wa)
    expect(o).toBe('horizontal')
    for (const x of [100, 80, 66]) o = nextOrientation(o, wa.x + x, wa) // 横排：要 ≤ 64 才重新进入
    expect(o).toBe('horizontal')
    expect(nextOrientation(o, wa.x + 64, wa)).toBe('vertical-left')
  })
  it('按指针所在显示器的 workArea 判定（第二台显示器）', () => {
    expect(nextOrientation('horizontal', 1280 + 30, second.workArea)).toBe('vertical-left')
    expect(nextOrientation('horizontal', 1280 + 1920 - 10, second.workArea)).toBe('vertical-right')
    expect(nextOrientation('horizontal', 1280 + 960, second.workArea)).toBe('horizontal')
  })
  it('两条边都在 64 内（极窄屏）时取更近的一侧', () => {
    const narrow = { x: 0, y: 0, width: 100, height: 400 }
    expect(nextOrientation('horizontal', 30, narrow)).toBe('vertical-left')
    expect(nextOrientation('horizontal', 70, narrow)).toBe('vertical-right')
  })
})

describe('竖排 bounds', () => {
  const bar = 323
  const size = verticalWindowSize(350, bar) // 内容 350 × 323
  it('窗口尺寸 = 内容 + 留白', () => {
    expect(size).toEqual({ width: 350 + VPAD.outer + VPAD.inner, height: bar + VPAD.top + VPAD.bottom })
  })
  it('贴右：窗口紧贴 workArea 右边（外侧留白 = 长条离屏幕边 16），长条纵向中心跟随指针', () => {
    const py = 400
    const r = placeVertical({ side: 'right', bottom: barBottomFromPointer(py, bar), barHeight: bar, barOffset: 0, size, wa })
    expect(r.rect.x + r.rect.width).toBe(wa.x + wa.width)
    expect(VPAD.outer).toBe(VERTICAL_MARGIN)
    const barTop = r.rect.y + VPAD.top
    expect(Math.abs(barTop + bar / 2 - py)).toBeLessThanOrEqual(1)
    expect(r.barShift).toBe(0)
  })
  it('贴左：窗口紧贴 workArea 左边', () => {
    const r = placeVertical({ side: 'left', bottom: 600, barHeight: bar, barOffset: 0, size, wa })
    expect(r.rect.x).toBe(wa.x)
  })
  it('第二台显示器：按它的 workArea 摆', () => {
    const r = placeVertical({ side: 'right', bottom: 700, barHeight: bar, barOffset: 0, size, wa: second.workArea })
    expect(r.rect.x + r.rect.width).toBe(second.workArea.x + second.workArea.width)
  })
  it('Y 夹取：长条上下离 workArea ≥ 16', () => {
    const top = placeVertical({ side: 'right', bottom: -500, barHeight: bar, barOffset: 0, size, wa })
    expect(top.bottom - bar).toBe(wa.y + VERTICAL_MARGIN)
    expect(top.rect.y + VPAD.top).toBe(wa.y + VERTICAL_MARGIN)
    const bottom = placeVertical({ side: 'right', bottom: 9999, barHeight: bar, barOffset: 0, size, wa })
    expect(bottom.bottom).toBe(wa.y + wa.height - VERTICAL_MARGIN)
    expect(bottom.rect.y + VPAD.top + bar).toBe(wa.y + wa.height - VERTICAL_MARGIN)
    expect(clampBarBottom(300, bar, wa)).toBe(wa.y + VERTICAL_MARGIN + bar) // 300 < 25+16+323
  })
  it('录制态：底边固定，向上加高（44）', () => {
    const rec = 367
    const recSize = verticalWindowSize(350, rec)
    const before = placeVertical({ side: 'right', bottom: 500, barHeight: bar, barOffset: 0, size, wa })
    const after = placeVertical({ side: 'right', bottom: 500, barHeight: rec, barOffset: 0, size: recSize, wa })
    expect(after.rect.y + after.rect.height).toBe(before.rect.y + before.rect.height)
    expect(after.rect.y).toBe(before.rect.y - 44)
    expect(after.rect.x).toBe(before.rect.x)
  })
  it('顶部极限保护：向上放不下时被钳在 workArea 上方 16px 内，改为向下补足', () => {
    const rec = 367
    const bottomY = wa.y + VERTICAL_MARGIN + bar + 10 // 录制前长条顶边离 workArea 顶 26
    const r = placeVertical({ side: 'right', bottom: bottomY, barHeight: rec, barOffset: 0, size: verticalWindowSize(350, rec), wa })
    expect(r.bottom - rec).toBe(wa.y + VERTICAL_MARGIN)
    expect(r.bottom).toBeGreaterThan(bottomY)
    expect(r.rect.y + VPAD.top).toBe(wa.y + VERTICAL_MARGIN)
  })
  it('抽屉比长条高时窗口被夹进工作区：补偿位移让长条留在原屏幕位置', () => {
    const drawerH = 442
    const content = drawerH
    const offset = (content - bar) / 2
    const win = verticalWindowSize(458, content)
    // 长条靠上：理想窗口顶 < workArea 顶 - 8
    const bottom = wa.y + VERTICAL_MARGIN + bar
    const r = placeVertical({ side: 'right', bottom, barHeight: bar, barOffset: offset, size: win, wa })
    const barScreenTop = r.rect.y + VPAD.top + offset + r.barShift
    expect(Math.abs(barScreenTop - (bottom - bar))).toBeLessThanOrEqual(1)
    expect(r.rect.y).toBeGreaterThanOrEqual(wa.y)
    // 居中位置不需要补偿
    const mid = placeVertical({ side: 'right', bottom: 520, barHeight: bar, barOffset: offset, size: win, wa })
    expect(mid.barShift).toBe(0)
  })
  it('出错卡：以长条中心为中心，同样夹取', () => {
    const cardH = 145
    const r = placeVertical({ side: 'left', bottom: 9999 + cardH, barHeight: cardH, barOffset: 0, size: verticalWindowSize(440, cardH), wa })
    expect(r.rect.y + VPAD.top + cardH).toBe(wa.y + wa.height - VERTICAL_MARGIN)
  })
})

describe('吸附回默认位置', () => {
  const main = 676
  it('水平离中心 ≤ 80 且底边离 workArea 底 ≤ 48 → 吸附', () => {
    const base = defaultAnchor('card', wa, 1, main)
    expect(shouldSnapToDefault({ ...base, x: base.x + 80, bottom: wa.y + wa.height - 48 }, 'card', wa, main)).toBe(true)
    expect(shouldSnapToDefault({ ...base, x: base.x - 80 }, 'card', wa, main)).toBe(true)
    expect(shouldSnapToDefault({ ...base, x: base.x + 81 }, 'card', wa, main)).toBe(false)
    expect(shouldSnapToDefault({ ...base, bottom: wa.y + wa.height - 49 }, 'card', wa, main)).toBe(false)
    expect(shouldSnapToDefault({ ...base, bottom: 300 }, 'card', wa, main)).toBe(false)
  })
  it('录制态按长条右边缘比较', () => {
    const base = defaultAnchor('recording', wa, 1, main)
    expect(shouldSnapToDefault({ ...base, x: base.x + 60 }, 'recording', wa, main)).toBe(true)
    expect(shouldSnapToDefault({ ...base, x: base.x - 200 }, 'recording', wa, main)).toBe(false)
  })
})

// Windows：任务栏在左 / 上 / 右时 workArea 的 x、y 不为 0（已扣除任务栏），所有判定都按 workArea 算
describe('workArea.x ≠ 0（任务栏在左，宽 48）', () => {
  const taskbarLeft = { x: 48, y: 0, width: 1872, height: 1080 }
  const d: DisplayLite = { id: 1, workArea: taskbarLeft }
  it('默认位置：水平居中于 workArea，不压任务栏', () => {
    const size = windowSize(676, 52)
    const r = placeHud({ mode: 'card', anchor: null, size, mainWidth: 676, display: d })
    expect(r.x + r.width / 2).toBe(taskbarLeft.x + taskbarLeft.width / 2)
    expect(r.x).toBeGreaterThanOrEqual(taskbarLeft.x)
    expect(r.y + r.height).toBe(taskbarLeft.y + taskbarLeft.height)
  })
  it('贴左：离边距离从 workArea.x 起算', () => {
    expect(edgeProximity({ left: 48 + 10, right: 700 }, taskbarLeft)).toEqual({ edge: 'left', distance: 10 })
    expect(edgeProximity({ left: 10, right: 700 }, taskbarLeft).distance).toBe(0)
  })
  it('朝向：指针离 workArea 左边（不是屏幕 0）≤ 64 才竖排', () => {
    expect(nextOrientation('horizontal', 48 + 60, taskbarLeft)).toBe('vertical-left')
    expect(nextOrientation('horizontal', 48 + 100, taskbarLeft)).toBe('horizontal')
    expect(nextOrientation('horizontal', 20, taskbarLeft)).toBe('vertical-left')
  })
  it('竖排：贴左窗口左边 = workArea.x；贴右窗口右边 = workArea 右边', () => {
    const size = verticalWindowSize(350, 323)
    const l = placeVertical({ side: 'left', bottom: 600, barHeight: 323, barOffset: 0, size, wa: taskbarLeft })
    expect(l.rect.x).toBe(48)
    expect(VPAD.outer).toBe(VERTICAL_MARGIN)
    const r = placeVertical({ side: 'right', bottom: 600, barHeight: 323, barOffset: 0, size, wa: taskbarLeft })
    expect(r.rect.x + r.rect.width).toBe(48 + 1872)
  })
  it('任务栏在上（workArea.y = 48）：竖排长条上下不越过 workArea', () => {
    const topBar = { x: 0, y: 48, width: 1920, height: 1032 }
    const size = verticalWindowSize(350, 323)
    const r = placeVertical({ side: 'left', bottom: 10, barHeight: 323, barOffset: 0, size, wa: topBar })
    expect(r.rect.y).toBeGreaterThanOrEqual(48)
    expect(r.bottom - 323).toBeGreaterThanOrEqual(48 + VERTICAL_MARGIN)
  })
  it('吸附回默认位置按 workArea 的底边与中心算', () => {
    const a = defaultAnchor('card', taskbarLeft, 1, 676)
    expect(shouldSnapToDefault({ ...a, x: a.x + 40, bottom: a.bottom - 10 }, 'card', taskbarLeft, 676)).toBe(true)
    expect(shouldSnapToDefault({ ...a, x: a.x + 200 }, 'card', taskbarLeft, 676)).toBe(false)
  })
})

describe('吸附按「请求的锚点」判断（窄屏 1024 宽）', () => {
  const narrow = { x: 0, y: 0, width: 1024, height: 720 }
  const def = defaultAnchor('card', narrow, 1, 676)
  it('拖到最左：请求锚点远离默认 → 不吸附；即使夹取后的窗口离中心 ≤ 80', () => {
    const size = windowSize(676, 52)
    const clamped = placeHud({ mode: 'card', anchor: { x: -5000, bottom: def.bottom, displayId: 1 }, size, mainWidth: 676, display: { id: 1, workArea: narrow } })
    const fromClamped = anchorFromBounds('card', clamped, 676, 1)
    expect(shouldSnapToDefault(fromClamped, 'card', narrow, 676)).toBe(true) // 夹取后的位置会误判
    expect(shouldSnapToDefault({ ...def, x: -5000 }, 'card', narrow, 676)).toBe(false) // 请求锚点不会
  })
  it('松手在默认附近 → 吸附', () => {
    expect(shouldSnapToDefault({ ...def, x: def.x - 60, bottom: def.bottom - 10 }, 'card', narrow, 676)).toBe(true)
  })
})
