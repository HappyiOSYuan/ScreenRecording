// 发布前核对要上传的文件（mac 上运行）。
//   node scripts/check-release.mjs [目录，默认 dist]
// latest-mac.yml 含两个架构的 zip；yml 里每个文件都在、大小和 sha512 正确、版本等于 package.json；
// mac zip 里的应用签名完整、版本正确，且是证书签名（ad-hoc 会让用户更新后重新授权录屏，报错）。
// 目录里有 latest.yml（Windows，从 CI 下载后放进来）时一并核对。
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runnerImport } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const {
  module: { parseUpdateYml, pickMacZip }
} = await runnerImport(join(root, 'src/main/update/yml.ts'), { root, configFile: false, logLevel: 'error' })
const dist = resolve(process.argv[2] ?? join(root, 'dist'))
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const problems = []
const problem = (text) => problems.push(text)

function checkYml(name) {
  const yml = parseUpdateYml(readFileSync(join(dist, name), 'utf8'))
  if (yml.version !== version) problem(`${name}: 版本是 ${yml.version}，package.json 是 ${version}`)
  if (yml.files.length === 0) problem(`${name}: 没有文件`)
  for (const f of yml.files) {
    const file = join(dist, f.url)
    if (!existsSync(file)) {
      problem(`${name}: 缺少文件 ${f.url}`)
      continue
    }
    const size = statSync(file).size
    // dmg 在部分版本的 electron-builder 里不写 size
    if (f.size && f.size !== size) problem(`${name}: ${f.url} 大小 ${size}，yml 里是 ${f.size}`)
    if (createHash('sha512').update(readFileSync(file)).digest('base64') !== f.sha512) problem(`${name}: ${f.url} 的 sha512 不符`)
  }
  return yml
}

function checkMacZip(file) {
  const dir = mkdtempSync(join(tmpdir(), 'sr-release-'))
  try {
    execFileSync('ditto', ['-x', '-k', join(dist, file), dir])
    const app = join(dir, 'ScreenRecording.app')
    if (!existsSync(app)) return problem(`${file}: 里面没有 ScreenRecording.app`)
    const inside = execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', join(app, 'Contents', 'Info.plist')], {
      encoding: 'utf8'
    }).trim()
    if (inside !== version) problem(`${file}: 应用版本是 ${inside}`)
    if (spawnSync('codesign', ['--verify', '--deep', '--strict', app]).status !== 0) problem(`${file}: 签名校验不通过`)
    const info = spawnSync('codesign', ['-d', '--verbose=2', app], { encoding: 'utf8' }).stderr
    if (/^Signature=adhoc$/m.test(info) || !/^Authority=/m.test(info)) problem(`${file}: 应用是 ad-hoc 签名，需要用本机的签名证书打包`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (!existsSync(join(dist, 'latest-mac.yml'))) problem(`${dist} 里没有 latest-mac.yml`)
else {
  const yml = checkYml('latest-mac.yml')
  for (const arch of ['arm64', 'x64']) {
    const zip = pickMacZip(yml, arch)
    if (!zip) problem(`latest-mac.yml: 缺少 ${arch} 的 zip（两个架构要在同一次打包里生成）`)
    else if (existsSync(join(dist, zip.url))) checkMacZip(zip.url)
  }
}
if (existsSync(join(dist, 'latest.yml'))) checkYml('latest.yml')
else console.log('提示：没有 latest.yml（Windows），这次只核对了 mac')

if (problems.length) {
  for (const p of problems) console.error(p)
  process.exit(1)
}
console.log(`check-release: ${version} 通过（${dist}）`)
