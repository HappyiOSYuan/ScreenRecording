// 构建 sck-recorder 并放到 resources/bin/，再签名（有本机证书用证书，否则 ad-hoc）。
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { signIdentity } from './sign-identity.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = join(root, 'native', 'recorder')
const dest = join(root, 'resources', 'bin', 'sck-recorder')

execFileSync('swift', ['build', '-c', 'release', '--arch', 'arm64', '--arch', 'x86_64'], { cwd: pkg, stdio: 'inherit' })
mkdirSync(dirname(dest), { recursive: true })
copyFileSync(join(pkg, '.build', 'out', 'Products', 'Release', 'sck-recorder'), dest)
execFileSync('codesign', ['--force', '-s', signIdentity(), '--identifier', 'com.screenrecording.recorder', dest], {
  stdio: 'inherit'
})
const archs = execFileSync('lipo', ['-archs', dest]).toString()
if (!archs.includes('arm64') || !archs.includes('x86_64')) throw new Error(`sck-recorder 架构不全：${archs}`)
process.stdout.write(`sck-recorder -> ${dest}\n`)
