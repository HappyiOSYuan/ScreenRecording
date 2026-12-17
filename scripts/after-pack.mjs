// electron-builder afterPack：给 .app 签名（x64 包默认不带签名）。
// 有本机自签证书就用证书（签名跨版本稳定，录屏权限不用每次更新重新授权），否则 ad-hoc。
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { signIdentity } from './sign-identity.mjs'

export default async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return // 只有 mac 包需要签名
  const identity = signIdentity()
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  const recorder = join(app, 'Contents', 'Resources', 'bin', 'sck-recorder')
  if (existsSync(recorder)) {
    execFileSync('codesign', ['--force', '-s', identity, '--identifier', 'com.screenrecording.recorder', recorder], {
      stdio: 'inherit'
    })
  }
  execFileSync('codesign', ['--force', '--deep', '-s', identity, app], { stdio: 'inherit' })
}
