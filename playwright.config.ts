import { defineConfig } from '@playwright/test'

// 键盘焦点和鼠标全系统只有一份：依赖它们（或真实录屏）的用例打 @focus 标签，
// 等其余用例并行跑完后，用 1 个 worker 逐条跑。只跑某个文件时可加 --no-deps 跳过前一组。
const FOCUS = /@focus/

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30000,
  reporter: 'list',
  // 默认会把 project 名写进基准图文件名：保持原来的名字
  snapshotPathTemplate: '{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}-{platform}{ext}',
  projects: [
    { name: 'parallel', grepInvert: FOCUS },
    { name: 'focus', grep: FOCUS, dependencies: ['parallel'], workers: 1 }
  ]
})
