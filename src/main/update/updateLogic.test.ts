import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEFAULT_UPDATE_PREFS } from '../../shared/update'
import {
  appBundleFromExe,
  assertAllowed,
  buildInstallScript,
  checkReplaceLocation,
  classifyWinError,
  compareSemver,
  installAtQuit,
  isNewer,
  mergeUpdatePrefs,
  parseSignature,
  plistString,
  requiredRequirement,
  sha512File,
  shQuote,
  trashName
} from './updateLogic'
import { feedUrl } from './Updater'
import { parseUpdateYml, pickMacZip } from './yml'

const YML = `version: 1.2.0
files:
  - url: ScreenRecording-1.2.0-x64.zip
    sha512: CCCC==
    size: 101
    blockMapSize: 9
  - url: ScreenRecording-1.2.0-arm64.zip
    sha512: AAAA==
    size: 100
  - url: ScreenRecording-1.2.0-arm64.dmg
    sha512: BBBB==
    size: 120
path: ScreenRecording-1.2.0-x64.zip
sha512: CCCC==
releaseDate: '2026-12-22T09:00:00.000Z'
`

it('版本比较', () => {
  expect(compareSemver('1.2.0', '1.2.0')).toBe(0)
  expect(compareSemver('v1.2.10', '1.2.9')).toBe(1)
  expect(compareSemver('1.2.0-beta.2', '1.2.0-beta.10')).toBe(-1)
  expect(compareSemver('1.2.0-beta.1', '1.2.0')).toBe(-1)
  expect(compareSemver('win-beta-2', '1.2.0')).toBeNull()
  expect(isNewer('1.1.3', '1.1.3')).toBe(false)
  expect(isNewer('garbage', '1.0.0')).toBe(false)
})

describe('更新信息文件', () => {
  it('解析并按架构选 zip', () => {
    const y = parseUpdateYml(YML)
    expect(y.version).toBe('1.2.0')
    expect(y.releaseDate).toBe('2026-12-22T09:00:00.000Z')
    expect(y.files).toHaveLength(3)
    expect(pickMacZip(y, 'arm64')).toEqual({ url: 'ScreenRecording-1.2.0-arm64.zip', sha512: 'AAAA==', size: 100 })
    expect(pickMacZip(y, 'x64')?.sha512).toBe('CCCC==')
    expect(pickMacZip(y, 'ia32')).toBeNull()
  })
  it('只有 path/sha512 时也能用；没有版本号报错', () => {
    expect(parseUpdateYml('version: 1.2.0\npath: a.exe\nsha512: Z==\n').files).toEqual([{ url: 'a.exe', sha512: 'Z==', size: 0 }])
    expect(() => parseUpdateYml('files:\n')).toThrow()
  })
})

it('设置合并：类型不对、多余的项忽略', () => {
  expect(mergeUpdatePrefs(DEFAULT_UPDATE_PREFS, { autoCheck: false, autoDownload: 'no', other: 1 })).toEqual({
    ...DEFAULT_UPDATE_PREFS,
    autoCheck: false
  })
  expect(mergeUpdatePrefs(DEFAULT_UPDATE_PREFS, null)).toEqual(DEFAULT_UPDATE_PREFS)
})

it('只访问 GitHub；测试更新源只能访问它之下的地址', () => {
  for (const url of ['https://api.github.com/x', 'https://github.com/x', 'https://release-assets.githubusercontent.com/x']) {
    expect(() => assertAllowed(url, null)).not.toThrow()
  }
  for (const url of ['http://github.com/x', 'https://github.com.evil.test/x', 'file:///etc/passwd', 'http://127.0.0.1/x', 'nonsense']) {
    expect(() => assertAllowed(url, null)).toThrow()
  }
  const feed = feedUrl('http://127.0.0.1:1/feed') as string
  expect(feed).toBe('http://127.0.0.1:1/feed/')
  expect(() => assertAllowed(`${feed}latest-mac.yml`, feed)).not.toThrow()
  expect(() => assertAllowed('http://127.0.0.1:1/other', feed)).toThrow()
  expect(feedUrl('/tmp/a b')).toBe(`${pathToFileURL('/tmp/a b').href}/`)
  expect(feedUrl('  ')).toBeNull()
})

it('Windows 错误归类', () => {
  expect(classifyWinError('EPERM: operation not permitted')).toBe('location')
  expect(classifyWinError('sha512 checksum mismatch')).toBe('verify')
  expect(classifyWinError('net::ERR_CONNECTION_RESET')).toBe('network')
  expect(classifyWinError('boom')).toBe('other')
})

it('sha512 是 base64', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sr-sha-'))
  try {
    writeFileSync(join(dir, 'f'), 'hello 你好')
    expect(await sha512File(join(dir, 'f'))).toBe(createHash('sha512').update('hello 你好').digest('base64'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('签名', () => {
  const adhoc = 'Signature=adhoc\n# designated => cdhash H"ab"\n'
  const signed = 'Authority=X\ndesignated => identifier "a.b" and certificate leaf = H"cd"\n'
  it('ad-hoc 不要求；证书签名要求一致；读不出按失败', () => {
    expect(requiredRequirement(parseSignature(adhoc))).toBeNull()
    expect(requiredRequirement(parseSignature(signed))).toBe('identifier "a.b" and certificate leaf = H"cd"')
    expect(() => requiredRequirement(parseSignature('Authority=X\n'))).toThrow()
  })
})

it('安装位置', () => {
  const yes = (): boolean => true
  expect(appBundleFromExe('/Applications/A.app/Contents/MacOS/A')).toBe('/Applications/A.app')
  expect(appBundleFromExe('/usr/bin/node')).toBeNull()
  expect(checkReplaceLocation('/Applications/A.app', yes).ok).toBe(true)
  expect(checkReplaceLocation('/Volumes/A 1.0/A.app', yes)).toMatchObject({ ok: false, code: 'dmg' })
  expect(checkReplaceLocation('/private/var/x/AppTranslocation/1/d/A.app', yes)).toMatchObject({ ok: false, code: 'dmg' })
  expect(checkReplaceLocation('/Applications/A.app', () => false)).toMatchObject({ ok: false, code: 'dir' })
  expect(checkReplaceLocation(null, yes).ok).toBe(false)
  expect(plistString('<key>K</key>\n  <string>v</string>', 'K')).toBe('v')
})

it('退出时是否安装', () => {
  const base = { requested: false, started: false, ready: true, onQuit: true, busy: false }
  expect(installAtQuit(base)).toBe('quiet')
  expect(installAtQuit({ ...base, requested: true, onQuit: false })).toBe('relaunch')
  expect(installAtQuit({ ...base, onQuit: false })).toBeNull()
  expect(installAtQuit({ ...base, busy: true })).toBeNull()
  expect(installAtQuit({ ...base, ready: false, requested: true })).toBeNull()
  expect(installAtQuit({ ...base, started: true })).toBeNull()
})

describe('替换脚本', () => {
  const input = {
    pid: 1,
    oldApp: "/x/it's/A.app",
    newApp: '/y/A.app',
    trashApp: '/t/A 1.app',
    relaunch: true,
    openArgs: ['--user-data-dir=/u d'],
    logFile: '/y/log',
    requirement: 'identifier "a" and certificate leaf = H"cd"'
  }
  it('引号转义、语法正确、带签名要求', () => {
    const script = buildInstallScript(input)
    expect(script).toContain(`OLD=${shQuote(input.oldApp)}`)
    expect(script).toContain(`'-R=identifier "a" and certificate leaf = H"cd"'`)
    expect(script).toContain(`--args '--user-data-dir=/u d'`)
    if (process.platform !== 'win32') execFileSync('/bin/sh', ['-n'], { input: script })
    expect(buildInstallScript({ ...input, relaunch: false, requirement: null })).not.toContain('open -n')
  })
  it.runIf(process.platform === 'darwin')('复制新版失败：旧版留在原处', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sr-script-'))
    try {
      mkdirSync(join(dir, 'A.app'))
      const script = buildInstallScript({
        ...input,
        pid: 2 ** 22,
        oldApp: join(dir, 'A.app'),
        newApp: join(dir, 'missing.app'),
        trashApp: join(dir, 'trash', 'A.app'),
        relaunch: false,
        logFile: join(dir, 'log'),
        requirement: null
      })
      expect(() => execFileSync('/bin/sh', [], { input: script, stdio: ['pipe', 'ignore', 'ignore'] })).toThrow()
      expect(existsSync(join(dir, 'A.app'))).toBe(true)
      expect(existsSync(join(dir, 'trash'))).toBe(false)
      expect(readFileSync(join(dir, 'log'), 'utf8')).toContain('copying the new app failed')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('废纸篓里的名字带时间戳', () => {
    expect(trashName('A', '1.0.0', new Date(2026, 11, 22, 9, 8, 7))).toBe('A 1.0.0 20261222-090807.app')
  })
})
