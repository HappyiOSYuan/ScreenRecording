// 更新测试用的假应用和本地更新源（只在 mac 上用；只写调用方给的临时目录）。
// 假应用是一个几行 C 编出来的小程序：被打开时把自己的版本号写进 --marker <文件>，用来确认「重开」开的是哪一版。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })

/**
 * 在 dir 里生成 <name>.app 并签名。identity '-' = ad-hoc；requirement 可指定写进签名的 designated requirement。
 */
export function makeFakeApp(dir, { version, bundleId, name = 'ScreenRecording', identity = '-', requirement }) {
  const app = join(dir, `${name}.app`)
  const macos = join(app, 'Contents', 'MacOS')
  mkdirSync(macos, { recursive: true })
  const source = join(dir, `${name}.c`)
  writeFileSync(
    source,
    `#include <stdio.h>
#include <string.h>
int main(int argc, char **argv) {
  for (int i = 1; i + 1 < argc; i++) if (!strcmp(argv[i], "--marker")) {
    FILE *f = fopen(argv[i + 1], "a");
    if (f) { fputs("${version}\\n", f); fclose(f); }
  }
  return 0;
}
`
  )
  run('cc', ['-O1', '-o', join(macos, name), source])
  writeFileSync(
    join(app, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>${name}</string>
  <key>CFBundleIdentifier</key><string>${bundleId}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSUIElement</key><true/>
</dict></plist>
`
  )
  const extra = requirement ? [`-r=designated => ${requirement}`] : []
  run('codesign', ['--force', '-s', identity, ...extra, app])
  return app
}

/** 把 app 打成 zip，在 feedDir 里写 latest-mac.yml。badSha：yml 里的 sha512 故意写错。 */
export function makeFeed(feedDir, app, { version, arch, badSha = false }) {
  mkdirSync(feedDir, { recursive: true })
  const zip = `ScreenRecording-${version}-${arch}.zip`
  run('ditto', ['-c', '-k', '--keepParent', app, join(feedDir, zip)])
  const data = readFileSync(join(feedDir, zip))
  const sha512 = createHash('sha512')
    .update(badSha ? Buffer.from('something else') : data)
    .digest('base64')
  writeFileSync(
    join(feedDir, 'latest-mac.yml'),
    `version: ${version}
files:
  - url: ${zip}
    sha512: ${sha512}
    size: ${statSync(join(feedDir, zip)).size}
path: ${zip}
sha512: ${sha512}
releaseDate: '2026-12-22T00:00:00.000Z'
`
  )
  writeFileSync(join(feedDir, 'release.json'), JSON.stringify({ notes: `notes of ${version}`, date: '2026-12-22T00:00:00.000Z' }))
}
