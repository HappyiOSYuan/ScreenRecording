import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 每次启动用独立的 userData：并行/连续启动的 Electron 实例不抢同一个 Chromium 配置目录（锁、缓存）。 */
export const isolatedUserData = (): string[] => {
  const dir = mkdtempSync(join(tmpdir(), 'sr-ud-'))
  return [
    `--user-data-dir=${dir}`,
    // 缓存也各用各的，并关掉着色器磁盘缓存：Windows 上多实例/连续启动时，这些文件偶发「being used by another process」导致 Electron 启动即退出
    `--disk-cache-dir=${join(dir, 'cache')}`,
    '--disable-gpu-shader-disk-cache'
  ]
}

/** 每次启动的环境变量：日志目录也指到各自的 tmp，多个实例不写同一个 main.log。 */
export const isolatedLogEnv = (): Record<string, string> => ({
  SCREENRECORDING_LOG_DIR: mkdtempSync(join(tmpdir(), 'sr-log-'))
})

/**
 * CI 的 Windows runner 没有 GPU：WebGL 合成和 H.264 编码都走软件，慢一个数量级（实测连续播放约 5 fps，要求 ≥ 50）。
 * 这类依赖渲染/编码速度的用例在 SR_CI_NO_GPU=1 时跳过，真机（有显卡）上运行。不放宽阈值、不加大超时。
 */
export const NO_GPU_REASON = 'CI 的 Windows runner 没有 GPU，WebGL 与 H.264 编码都走软件、慢一个数量级；该用例依赖渲染/编码速度，只在有显卡的机器上跑'
export const noGpu = (): boolean => !!process.env['SR_CI_NO_GPU']
