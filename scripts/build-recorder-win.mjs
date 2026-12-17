// 构建 Windows 录制程序 wgc-recorder（C# / .NET 8）并放到 resources/bin/win32-x64/。
// dotnet 优先用 PATH 里的，其次 ~/.dotnet/dotnet。
import { spawnSync, execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const proj = join(root, 'native', 'recorder-win')
const publishDir = join(proj, 'out')
const dest = join(root, 'resources', 'bin', 'win32-x64', 'wgc-recorder.exe')

function findDotnet() {
  const probe = spawnSync('dotnet', ['--version'], { stdio: 'ignore' })
  if (probe.status === 0) return 'dotnet'
  const home = join(homedir(), '.dotnet', process.platform === 'win32' ? 'dotnet.exe' : 'dotnet')
  if (existsSync(home)) return home
  throw new Error('找不到 dotnet：请安装 .NET 8 SDK，或放在 ~/.dotnet/dotnet')
}

const dotnet = findDotnet()
execFileSync(
  dotnet,
  ['publish', '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true', '-p:PublishSingleFile=true', '-o', publishDir],
  { cwd: proj, stdio: 'inherit' }
)
const exe = join(publishDir, 'wgc-recorder.exe')
if (!existsSync(exe)) throw new Error(`没有生成 ${exe}`)
mkdirSync(dirname(dest), { recursive: true })
copyFileSync(exe, dest)
process.stdout.write(`wgc-recorder -> ${dest} (${Math.round(statSync(dest).size / 1024 / 1024)} MB)\n`)
