import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { isolatedLogEnv, isolatedUserData } from './userData'
import { APP_NAME } from '../../src/shared/app'

const { version } = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')) as { version: string }

test('app launches with title and version', async () => {
  const app = await electron.launch({ args: [join(__dirname, '../..'), ...isolatedUserData()], env: { ...(process.env as Record<string, string>), ...isolatedLogEnv() } })
  await app.firstWindow()
  // 同时还有控制条窗口：取主页面（URL 不带 view 参数）
  const win = app.windows().find((p) => !p.url().includes('view=')) ?? (await app.waitForEvent('window', { predicate: (p) => !p.url().includes('view=') }))
  await expect(win).toHaveTitle(APP_NAME)
  await expect(win.locator('#info')).toContainText(`版本 ${version}`)
  await app.close()
})
