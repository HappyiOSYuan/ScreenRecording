import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { isolatedLogEnv, isolatedUserData } from './userData'

const PAGE = join(__dirname, '../../out/renderer/index.html')
// 基准图比较阈值：同一机器上渲染应近乎一致，容许 0.2% 的像素因 GPU 抗锯齿不同
const SHOT = { maxDiffPixelRatio: 0.002, threshold: 0.1, scale: 'css' as const }

let app: ElectronApplication
let win: Page

test.beforeAll(async () => {
  app = await electron.launch({ args: [join(__dirname, '../../out/main/index.js'), ...isolatedUserData()], env: { ...(process.env as Record<string, string>), ...isolatedLogEnv() } })
  win = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1920, 1080)
  })
})

test.afterAll(async () => {
  await app?.close()
})

async function openScene(scene: string): Promise<void> {
  await win.goto(`file://${PAGE}?harness=compositor&scene=${scene}`)
  await expect(win.locator('#status')).toHaveText('ready', { timeout: 15000 })
}

for (const scene of ['1', '2', '3', '4']) {
  test(`场景 ${scene} 与基准图一致`, async () => {
    test.skip(process.platform !== 'darwin', '基准图是在 mac 上生成的（*-darwin.png），Windows 的字体与抗锯齿不同，不做像素比对')
    await openScene(scene)
    await expect(win.locator('#out')).toHaveScreenshot(`scene-${scene}.png`, SHOT)
  })
}

test('场景 3：Canvas 源与 ImageBitmap 源像素完全一致，重复渲染一致', async () => {
  await openScene('consistency')
  const result = JSON.parse((await win.locator('#result').textContent()) ?? '{}')
  expect(result).toEqual({ diffBitmap: 0, diffRepeat: 0 })
})

// 基准图由只会画箭头的 1.2 画法生成：没有样式数据、静止不隐藏、平滑为 0 时必须逐像素一致
test('旧数据只画箭头：与 1.2 逐像素一致', async () => {
  test.skip(process.platform !== 'darwin', '基准图是在 mac 上生成的')
  await openScene('legacy')
  const baselines = [1, 2, 3, 4].map(
    (i) => `data:image/png;base64,${readFileSync(join(__dirname, `../fixtures/legacy-cursor/case-${i}.png`)).toString('base64')}`
  )
  const diffs = await win.evaluate(async (expected) => {
    const pixels = async (src: string): Promise<Uint8ClampedArray> => {
      const img = new Image()
      img.src = src
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.width
      c.height = img.height
      const ctx = c.getContext('2d') as CanvasRenderingContext2D
      ctx.drawImage(img, 0, 0)
      return ctx.getImageData(0, 0, c.width, c.height).data
    }
    const actual = (window as unknown as { __legacyShots: string[] }).__legacyShots
    return Promise.all(
      expected.map(async (e, i) => {
        const [a, b] = await Promise.all([pixels(actual[i]), pixels(e)])
        let n = a.length === b.length ? 0 : -1
        for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) n++
        return n
      })
    )
  }, baselines)
  expect(diffs).toEqual([0, 0, 0, 0])
})
