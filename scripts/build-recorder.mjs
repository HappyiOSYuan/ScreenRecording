// 构建 sck-recorder 并放到 resources/bin/，再做 ad-hoc 签名。
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = join(root, 'native', 'recorder')
const dest = join(root, 'resources', 'bin', 'sck-recorder')

execFileSync('swift', ['build', '-c', 'release'], { cwd: pkg, stdio: 'inherit' })
mkdirSync(dirname(dest), { recursive: true })
copyFileSync(join(pkg, '.build', 'release', 'sck-recorder'), dest)
execFileSync('codesign', ['--force', '-s', '-', '--identifier', 'com.screenrecording.recorder', dest], {
  stdio: 'inherit'
})
process.stdout.write(`sck-recorder -> ${dest}\n`)
