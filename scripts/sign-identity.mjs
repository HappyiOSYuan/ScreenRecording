// mac 签名身份：钥匙串里有本机自签证书就用它，签名跨版本不变，系统权限（录屏等）不会每次更新都重新询问；
// 没有（CI、别的机器）就退回 ad-hoc。可用环境变量 SR_SIGN_IDENTITY 覆盖，设为 "-" 强制 ad-hoc。
import { execFileSync } from 'node:child_process'

export const LOCAL_IDENTITY = 'ScreenRecording Local Signing'

export function signIdentity() {
  if (process.env.SR_SIGN_IDENTITY) return process.env.SR_SIGN_IDENTITY
  try {
    const out = execFileSync('security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' })
    if (out.includes(`"${LOCAL_IDENTITY}"`)) return LOCAL_IDENTITY
  } catch {
    // 没有 security 命令或钥匙串不可用：退回 ad-hoc
  }
  return '-'
}
