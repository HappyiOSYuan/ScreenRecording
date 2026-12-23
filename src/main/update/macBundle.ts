// mac：读应用包的签名、校验解压出来的新版。只调用系统自带的 ditto / plutil / codesign。不依赖 electron。
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { t } from '../../shared/i18n/core'
import { parseSignature, plistString, requiredRequirement, UpdateError } from './updateLogic'

const run = promisify(execFile)

export async function unzip(zip: string, into: string): Promise<void> {
  await run('ditto', ['-x', '-k', zip, into])
}

/** 当前应用要求新版满足的 designated requirement；ad-hoc 或没有签名时返回 null。 */
export async function currentRequirement(bundle: string): Promise<string | null> {
  let output: string
  try {
    const r = await run('codesign', ['-d', '--verbose=2', '-r-', bundle])
    output = `${r.stdout}\n${r.stderr}`
  } catch (e) {
    if (/not signed at all/.test(String((e as { stderr?: string }).stderr))) return null
    throw new UpdateError('verify', () => t('校验失败：无法读取当前应用的签名'))
  }
  return requiredRequirement(parseSignature(output))
}

/** 解压出来的必须是本应用（bundle id）、目标版本、签名完整；requirement 非空时签名者必须与当前一致。 */
export async function verifyBundle(app: string, expect: { bundleId: string; version: string; requirement: string | null }): Promise<void> {
  let xml: string
  try {
    xml = (await run('plutil', ['-convert', 'xml1', '-o', '-', join(app, 'Contents', 'Info.plist')])).stdout
  } catch {
    throw new UpdateError('verify', () => t('校验失败：更新包里没有应用'))
  }
  if (plistString(xml, 'CFBundleIdentifier') !== expect.bundleId) throw new UpdateError('verify', () => t('校验失败：更新包不是本应用'))
  if (plistString(xml, 'CFBundleShortVersionString') !== expect.version) throw new UpdateError('verify', () => t('校验失败：更新包的版本不对'))
  try {
    await run('codesign', ['--verify', '--deep', '--strict', app])
  } catch {
    throw new UpdateError('verify', () => t('校验失败：更新包的签名不完整'))
  }
  if (expect.requirement === null) return
  const mismatch = (): UpdateError => new UpdateError('verify', () => t('校验失败：更新包的签名者与当前应用不一致'))
  // 两条都要满足：requirement 文字一致，并且新包的实际签名真的满足它（requirement 文字本身可以被签名者随意写）
  if ((await currentRequirement(app)) !== expect.requirement) throw mismatch()
  try {
    await run('codesign', ['--verify', '--deep', '--strict', `-R=${expect.requirement}`, app])
  } catch {
    throw mismatch()
  }
}
