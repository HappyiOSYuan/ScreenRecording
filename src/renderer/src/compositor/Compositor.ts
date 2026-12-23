// 画面合成器：预览和导出共用。同一输入 → 同一帧像素，没有时间相关状态。
// 源画面类型：HTMLVideoElement / HTMLCanvasElement / ImageBitmap / VideoFrame 都直接作为
// PixiJS ImageSource 上传（VideoFrame 走 WebGL2 texImage2D，无需先转 ImageBitmap）。
import 'pixi.js/unsafe-eval' // 渲染进程 CSP 不允许 eval
import {
  Container,
  Graphics,
  ImageSource,
  Rectangle,
  Sprite,
  Texture,
  autoDetectRenderer,
  type Renderer
} from 'pixi.js'
import { cameraViewport, computeLayout, sourceToOutput, type CameraView, type Rect } from '@core/layout'
import type { CursorImage, Project } from '@core/types'
import { findGradientPreset, findSolidPreset } from '@shared/backgrounds'
import {
  CURSOR_BASE_SIZE,
  RIPPLE_COLOR,
  cursorPixelSize,
  loadCursorGraphics,
  rippleParams,
  type CursorGraphic,
  type CursorGraphics
} from './cursor'
import { buildShadow } from './shadow'

export type SourceImage = HTMLVideoElement | HTMLCanvasElement | ImageBitmap | VideoFrame

export interface CompositorStyle {
  background: Project['background']
  frame: Project['frame']
  cursor: Project['cursor']
}

export interface RenderInput {
  source: SourceImage
  camera: CameraView
  /** shape：图像 id，null / 缺省 = 箭头；alpha：不透明度，缺省 1 */
  cursor: { x: number; y: number; pressed: boolean; shape?: number | null; alpha?: number } | null
  ripples: { x: number; y: number; progress: number }[]
}

export interface Compositor {
  setStyle(style: CompositorStyle): void
  render(input: RenderInput): void
  resize(outW: number, outH: number): void
  destroy(): void
}

export interface CompositorOptions {
  canvas: HTMLCanvasElement | OffscreenCanvas
  outW: number
  outH: number
  frameW: number
  frameH: number
  /** 源屏幕缩放比（meta.scale），点 → 源像素 */
  pixelScale: number
  /** 本次录制的光标图像（telemetry.cursorImages） */
  cursorImages?: CursorImage[]
}

const DEFAULT_STYLE: CompositorStyle = {
  background: { type: 'color', value: '#000000' },
  frame: { padding: 0.08, radius: 12, shadow: 0.5 },
  cursor: { size: 1.5, smoothing: 0.5, click: 'ripple', hideWhenIdle: true }
}

function sourceSize(s: SourceImage): { w: number; h: number } {
  if (typeof HTMLVideoElement !== 'undefined' && s instanceof HTMLVideoElement) {
    return { w: s.videoWidth, h: s.videoHeight }
  }
  if (typeof VideoFrame !== 'undefined' && s instanceof VideoFrame) {
    return { w: s.displayWidth, h: s.displayHeight }
  }
  const o = s as HTMLCanvasElement | ImageBitmap
  return { w: o.width, h: o.height }
}

/** CSS 角度（0deg 向上，顺时针）→ 画布渐变的起止点，覆盖整个矩形。 */
function gradientLine(angleDeg: number, w: number, h: number) {
  const a = (angleDeg * Math.PI) / 180
  const dx = Math.sin(a)
  const dy = -Math.cos(a)
  const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2
  const cx = w / 2
  const cy = h / 2
  return { x0: cx - dx * half, y0: cy - dy * half, x1: cx + dx * half, y1: cy + dy * half }
}

class PixiCompositor implements Compositor {
  private renderer: Renderer
  private stage = new Container()
  private bgSprite = new Sprite()
  private shadowSprite = new Sprite()
  private contentLayer = new Container()
  private videoSprite = new Sprite()
  private mask = new Graphics()
  private cursorSprite = new Sprite()
  private ripplesGfx = new Graphics()
  private readonly cursorGraphics: CursorGraphics
  /** 同一种画法只建一个纹理 */
  private readonly cursorTextures = new Map<CursorGraphic, Texture>()
  private bgTexture: Texture | null = null
  private shadowTexture: Texture | null = null
  private style: CompositorStyle = DEFAULT_STYLE
  private content: Rect = { x: 0, y: 0, w: 1, h: 1 }
  private outW: number
  private outH: number
  private readonly frameW: number
  private readonly frameH: number
  private readonly pixelScale: number
  private wallpaper: HTMLImageElement | null = null
  private lastInput: RenderInput | null = null
  private destroyed = false

  constructor(renderer: Renderer, opts: CompositorOptions, cursorGraphics: CursorGraphics) {
    this.renderer = renderer
    this.outW = opts.outW
    this.outH = opts.outH
    this.frameW = opts.frameW
    this.frameH = opts.frameH
    this.pixelScale = opts.pixelScale
    this.cursorGraphics = cursorGraphics
    for (const g of [cursorGraphics.arrow, ...cursorGraphics.byId.values()]) {
      if (!this.cursorTextures.has(g)) this.cursorTextures.set(g, Texture.from(g.canvas))
    }
    this.cursorSprite.visible = false
    this.contentLayer.addChild(this.videoSprite, this.ripplesGfx, this.cursorSprite)
    this.contentLayer.mask = this.mask
    this.stage.addChild(this.bgSprite, this.shadowSprite, this.contentLayer, this.mask)
    this.rebuildStatic()
  }

  setStyle(style: CompositorStyle): void {
    this.style = style
    this.rebuildStatic()
    this.rerender()
  }

  resize(outW: number, outH: number): void {
    this.outW = outW
    this.outH = outH
    this.renderer.resize(outW, outH)
    this.rebuildStatic()
    this.rerender()
  }

  render(input: RenderInput): void {
    if (this.destroyed) return
    this.lastInput = input
    const { content } = this
    const { cursor } = this.style
    const { camera } = input

    // 源画面：按镜头视口裁剪，放大铺满内容区
    const size = sourceSize(input.source)
    const src = new ImageSource({ resource: input.source, width: size.w, height: size.h, autoGarbageCollect: false })
    const vp = cameraViewport(camera, this.frameW, this.frameH)
    const k = size.w / this.frameW // 源实际像素 / 逻辑源像素
    const tex = new Texture({
      source: src,
      frame: new Rectangle(vp.x * k, vp.y * k, vp.w * k, vp.h * k)
    })
    const oldTex = this.videoSprite.texture
    this.videoSprite.texture = tex
    this.videoSprite.position.set(content.x, content.y)
    this.videoSprite.width = content.w
    this.videoSprite.height = content.h

    // 光标
    const cur = input.cursor
    const alpha = cur ? Math.min(1, Math.max(0, cur.alpha ?? 1)) : 0
    if (cur && alpha > 0) {
      const g = (cur.shape != null ? this.cursorGraphics.byId.get(cur.shape) : undefined) ?? this.cursorGraphics.arrow
      const p = sourceToOutput(cur, vp, content)
      const px = cursorPixelSize(cursor.size, content.w, this.frameW, camera.scale, this.pixelScale) * (cur.pressed ? 0.9 : 1)
      // px 对应 24 点；按下缩小以热点（锚点）为中心
      const unit = px / CURSOR_BASE_SIZE
      this.cursorSprite.visible = true
      this.cursorSprite.alpha = alpha
      this.cursorSprite.texture = this.cursorTextures.get(g)!
      this.cursorSprite.anchor.set(g.anchorX, g.anchorY)
      this.cursorSprite.position.set(p.x, p.y)
      this.cursorSprite.width = g.w * unit
      this.cursorSprite.height = g.h * unit
    } else {
      this.cursorSprite.visible = false
    }

    // 涟漪
    const g = this.ripplesGfx
    g.clear()
    if (cursor.click === 'ripple') {
      for (const r of input.ripples) {
        const p = sourceToOutput(r, vp, content)
        const rp = rippleParams(r.progress, content.w, this.frameW, camera.scale, this.pixelScale, cursor.size)
        if (rp.radius <= 0 || rp.alpha <= 0) continue
        g.circle(p.x, p.y, rp.radius).stroke({ width: rp.width, color: RIPPLE_COLOR, alpha: rp.alpha })
      }
    }

    this.renderer.render({ container: this.stage })

    if (oldTex && oldTex !== Texture.EMPTY) oldTex.destroy(true)
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.bgTexture?.destroy(true)
    this.shadowTexture?.destroy(true)
    for (const tex of this.cursorTextures.values()) tex.destroy(true)
    this.cursorTextures.clear()
    if (this.videoSprite.texture !== Texture.EMPTY) this.videoSprite.texture.destroy(true)
    this.stage.destroy({ children: true })
    this.renderer.destroy()
  }

  private rerender(): void {
    if (this.lastInput) this.render(this.lastInput)
  }

  /** 背景 / 阴影 / 圆角遮罩：只在样式或尺寸变化时重建。 */
  private rebuildStatic(): void {
    const { background, frame } = this.style
    this.content = computeLayout({
      outW: this.outW,
      outH: this.outH,
      frameW: this.frameW,
      frameH: this.frameH,
      padding: frame.padding
    }).content
    const radius = Math.max(0, frame.radius * (this.outH / 1080))

    // 背景：统一用 Canvas2D 画成与输出同尺寸的画布
    const bg = document.createElement('canvas')
    bg.width = this.outW
    bg.height = this.outH
    const ctx = bg.getContext('2d')!
    this.paintBackground(ctx, background, this.outW, this.outH)
    this.bgTexture?.destroy(true)
    this.bgTexture = Texture.from(bg)
    this.bgSprite.texture = this.bgTexture

    // 阴影
    this.shadowTexture?.destroy(true)
    this.shadowTexture = null
    const sh = buildShadow(this.content, radius, frame.shadow, this.outH)
    if (sh) {
      this.shadowTexture = Texture.from(sh.canvas)
      this.shadowSprite.texture = this.shadowTexture
      this.shadowSprite.position.set(sh.x, sh.y)
      this.shadowSprite.visible = true
    } else {
      this.shadowSprite.visible = false
    }

    // 圆角遮罩
    this.mask.clear()
    this.mask.roundRect(this.content.x, this.content.y, this.content.w, this.content.h, radius).fill(0xffffff)
  }

  private paintBackground(
    ctx: CanvasRenderingContext2D,
    bg: CompositorStyle['background'],
    w: number,
    h: number
  ): void {
    if (bg.type === 'gradient') {
      const preset = findGradientPreset(bg.value)
      if (preset) {
        const l = gradientLine(preset.angle, w, h)
        const grad = ctx.createLinearGradient(l.x0, l.y0, l.x1, l.y1)
        for (const s of preset.stops) grad.addColorStop(s.offset, s.color)
        ctx.fillStyle = grad
        ctx.fillRect(0, 0, w, h)
        return
      }
    } else if (bg.type === 'wallpaper') {
      if (this.wallpaper && this.wallpaper.src === bg.value && this.wallpaper.complete) {
        const img = this.wallpaper
        const k = Math.max(w / img.naturalWidth, h / img.naturalHeight) // cover
        const dw = img.naturalWidth * k
        const dh = img.naturalHeight * k
        ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh)
        return
      }
      if (!this.wallpaper || this.wallpaper.src !== bg.value) {
        const img = new Image()
        img.onload = () => {
          if (this.destroyed || this.wallpaper !== img) return
          this.rebuildStatic()
          this.rerender()
        }
        this.wallpaper = img
        img.src = bg.value
      }
    } else {
      const solid = findSolidPreset(bg.value)
      ctx.fillStyle = solid ? solid.color : bg.value
      ctx.fillRect(0, 0, w, h)
      return
    }
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, w, h)
  }
}

export async function createCompositor(opts: CompositorOptions): Promise<Compositor> {
  const renderer = await autoDetectRenderer({
    canvas: opts.canvas as HTMLCanvasElement,
    width: opts.outW,
    height: opts.outH,
    resolution: 1,
    antialias: true,
    preference: 'webgl',
    preserveDrawingBuffer: true,
    backgroundAlpha: 1,
    backgroundColor: 0x000000
  })
  const cursorGraphics = await loadCursorGraphics(opts.cursorImages ?? [])
  if (cursorGraphics.failed.length > 0) window.api.log.badCursorImages(cursorGraphics.failed)
  return new PixiCompositor(renderer, opts, cursorGraphics)
}
