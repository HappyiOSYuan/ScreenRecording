import { t } from './i18n/core'

/** 背景预设：8 个纯色 + 8 个渐变。合成器和（后续）编辑器界面共用这一份定义。 */

export interface SolidPreset {
  id: string
  name: string
  color: string
  /** 等价 CSS，界面预览用 */
  css: string
}

export interface GradientPreset {
  id: string
  name: string
  /** 渐变角度（CSS 约定：0deg 向上，90deg 向右，180deg 向下） */
  angle: number
  stops: { offset: number; color: string }[]
  css: string
}

// 名字是显示用的（工程文件只存 id）：用 getter，随当前语言变
const solid = (n: number, label: () => string, color: string): SolidPreset => ({
  id: `solid-${n}`,
  get name() {
    return label()
  },
  color,
  css: color
})

const gradient = (
  n: number,
  label: () => string,
  angle: number,
  from: string,
  to: string
): GradientPreset => ({
  id: `preset-${n}`,
  get name() {
    return label()
  },
  angle,
  stops: [
    { offset: 0, color: from },
    { offset: 1, color: to }
  ],
  css: `linear-gradient(${angle}deg, ${from} 0%, ${to} 100%)`
})

export const SOLID_PRESETS: SolidPreset[] = [
  solid(1, () => t('纯白'), '#ffffff'),
  solid(2, () => t('浅灰'), '#e5e5ea'),
  solid(3, () => t('石墨'), '#2c2c2e'),
  solid(4, () => t('纯黑'), '#0b0b0d'),
  solid(5, () => t('海蓝'), '#0a4fa8'),
  solid(6, () => t('松绿'), '#14705a'),
  solid(7, () => t('暖橙'), '#e8743b'),
  solid(8, () => t('玫红'), '#c2335f')
]

export const GRADIENT_PRESETS: GradientPreset[] = [
  gradient(1, () => t('晨雾'), 135, '#e0eafc', '#cfdef3'),
  gradient(2, () => t('蜜桃'), 135, '#ffd1b3', '#ff8fa3'),
  gradient(3, () => t('暮光'), 135, '#5b6cf0', '#b255d8'),
  gradient(4, () => t('深海'), 160, '#0f2a52', '#1d7a9c'),
  gradient(5, () => t('森林'), 150, '#134e3a', '#6aa84f'),
  gradient(6, () => t('日落'), 120, '#ff7a45', '#c2185b'),
  gradient(7, () => t('午夜'), 180, '#16161d', '#3a3a52'),
  gradient(8, () => t('薄荷'), 135, '#a8edea', '#7fc8f8')
]

export function findSolidPreset(id: string): SolidPreset | undefined {
  return SOLID_PRESETS.find((p) => p.id === id)
}

export function findGradientPreset(id: string): GradientPreset | undefined {
  return GRADIENT_PRESETS.find((p) => p.id === id)
}

/** 内置壁纸（resources/wallpapers/，由 scripts/make-wallpapers.mjs 生成）。project.json 里 background.value 存 id。 */
export interface WallpaperPreset {
  id: string
  name: string
  /** resources/wallpapers/ 下的文件名 */
  file: string
  /** 色块缩略图用的等价 CSS（与 make-wallpapers.mjs 里的渲染源一致，界面不必加载大图） */
  css: string
}

/** 壁纸通过 media://wallpapers/<文件名> 读取（主进程把它映射到 resources/wallpapers） */
export const WALLPAPER_URL_BASE = 'media://wallpapers/'

const wallpaper = (n: number, label: () => string, css: string): WallpaperPreset => ({
  id: `wallpaper-${n}`,
  get name() {
    return label()
  },
  file: `wp-${n}.png`,
  css
})

export const WALLPAPER_PRESETS: WallpaperPreset[] = [
  wallpaper(
    1,
    () => t('晨雾波纹'),
    `radial-gradient(circle at 18% 24%, rgba(255,255,255,0.85) 0%, rgba(255,255,255,0) 46%), radial-gradient(circle at 82% 78%, rgba(147,197,253,0.9) 0%, rgba(191,219,254,0) 52%), repeating-linear-gradient(125deg, rgba(59,130,246,0.08) 0 18px, transparent 18px 36px), #DBEAFE`
  ),
  wallpaper(
    2,
    () => t('靛青折影'),
    `radial-gradient(circle at 82% 20%, rgba(45,212,191,0.58) 0%, rgba(45,212,191,0) 50%), radial-gradient(circle at 16% 86%, rgba(129,140,248,0.72) 0%, rgba(99,102,241,0) 54%), linear-gradient(135deg, rgba(255,255,255,0.14) 0 28%, transparent 28% 58%, rgba(15,23,42,0.24) 58% 100%), #312E81`
  ),
  wallpaper(
    3,
    () => t('暖砂层峦'),
    `radial-gradient(ellipse at 20% 88%, rgba(251,146,60,0.45) 0%, rgba(251,146,60,0) 55%), radial-gradient(ellipse at 84% 22%, rgba(253,186,116,0.6) 0%, rgba(253,186,116,0) 52%), repeating-linear-gradient(150deg, rgba(217,119,6,0.07) 0 14px, transparent 14px 28px), #FEF3C7`
  ),
  wallpaper(
    4,
    () => t('暮紫柔光'),
    `radial-gradient(circle at 26% 30%, rgba(167,139,250,0.65) 0%, rgba(167,139,250,0) 48%), radial-gradient(circle at 76% 74%, rgba(244,114,182,0.45) 0%, rgba(244,114,182,0) 50%), #EDE9FE`
  ),
  wallpaper(
    5,
    () => t('苔绿织纹'),
    `radial-gradient(circle at 78% 24%, rgba(52,211,153,0.46) 0%, rgba(52,211,153,0) 52%), repeating-linear-gradient(45deg, rgba(16,185,129,0.1) 0 10px, transparent 10px 20px), repeating-linear-gradient(-45deg, rgba(5,150,105,0.07) 0 10px, transparent 10px 20px), #D1FAE5`
  ),
  wallpaper(
    6,
    () => t('夜幕深靛'),
    `radial-gradient(circle at 22% 24%, rgba(99,102,241,0.42) 0%, rgba(99,102,241,0) 48%), radial-gradient(circle at 80% 80%, rgba(56,189,248,0.34) 0%, rgba(56,189,248,0) 50%), linear-gradient(145deg, rgba(255,255,255,0.06) 0 36%, transparent 36% 100%), #0F172A`
  )
]

export function findWallpaperPreset(id: string): WallpaperPreset | undefined {
  return WALLPAPER_PRESETS.find((p) => p.id === id)
}
