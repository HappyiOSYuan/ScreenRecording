// electron-builder afterPack：对 .app 做 ad-hoc 签名（x64 包默认不带签名）。
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

export default async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return // 只有 mac 包需要 ad-hoc 签名
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  execFileSync('codesign', ['--force', '--deep', '-s', '-', app], { stdio: 'inherit' })
}
