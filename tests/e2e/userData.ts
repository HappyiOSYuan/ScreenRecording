import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 每次启动用独立的 userData：并行/连续启动的 Electron 实例不抢同一个 Chromium 配置目录（锁、缓存）。 */
export const isolatedUserData = (lang: 'zh' | 'en' | null = 'zh'): string[] => {
  const dir = mkdtempSync(join(tmpdir(), 'sr-ud-'))
  // 界面语言固定下来（默认中文，现有用例按中文断言；CI 的 Windows 是英文系统）。null = 不写，测首次启动
  if (lang) writeFileSync(join(dir, 'lang.json'), JSON.stringify({ language: lang }))
  return [
    `--user-data-dir=${dir}`,
    // 缓存也各用各的，并关掉着色器磁盘缓存：Windows 上多实例/连续启动时，这些文件偶发「being used by another process」导致 Electron 启动即退出
    `--disk-cache-dir=${join(dir, 'cache')}`,
    '--disable-gpu-shader-disk-cache'
  ]
}

/** 每次启动的环境变量：日志目录也指到各自的 tmp，多个实例不写同一个 main.log。 */
export const isolatedLogEnv = (): Record<string, string> => {
  const dir = mkdtempSync(join(tmpdir(), 'sr-log-'))
  // 通知只记到文件里，跑测试时不往系统通知中心弹
  return { SCREENRECORDING_LOG_DIR: dir, SCREENRECORDING_TEST_NOTIFY_LOG: join(dir, 'notify.jsonl') }
}

/**
 * CI 的 Windows runner 没有 GPU：WebGL 合成和 H.264 编码都走软件，慢一个数量级（实测连续播放约 5 fps，要求 ≥ 50）。
 * 这类依赖渲染/编码速度的用例在 SR_CI_NO_GPU=1 时跳过，真机（有显卡）上运行。不放宽阈值、不加大超时。
 */
export const NO_GPU_REASON = 'CI 的 Windows runner 没有 GPU，WebGL 与 H.264 编码都走软件、慢一个数量级；该用例依赖渲染/编码速度，只在有显卡的机器上跑'
export const noGpu = (): boolean => !!process.env['SR_CI_NO_GPU']
