// 应用更新全流程测试（mac）：本地更新源 → 发现 → 下载 → 校验 → 替换 → 重开，以及各种失败。
//   node scripts/test-updater.mjs
// 跑的是真正的 Updater、替换脚本和系统的 ditto / codesign / open；应用是临时目录里的假应用，
// 废纸篓、下载目录、设置文件也都在这个临时目录里。不碰 /Applications、真实废纸篓和 userData，不改钥匙串。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runnerImport } from 'vite'
import { makeFakeApp, makeFeed } from '../tests/fixtures/fakeApp.mjs'
import { LOCAL_IDENTITY, signIdentity } from './sign-identity.mjs'

if (process.platform !== 'darwin') {
  console.log('test-updater: 只在 mac 上运行，跳过')
  process.exit(0)
}

const root = fileURLToPath(new URL('..', import.meta.url))
const { module } = await runnerImport(join(root, 'src/main/update/Updater.ts'), {
  root,
  configFile: false,
  logLevel: 'error',
  resolve: { alias: { '@shared': join(root, 'src/shared') } }
})
const { Updater, feedUrl } = module

const tmp = mkdtempSync(join(tmpdir(), 'sr-updater-'))
// 单独的 bundle id：打开假应用时不和真应用混在一起
const BUNDLE_ID = 'dev.local.screenrecording.updatertest'
const OLD = '1.0.0'
const NEW = '9.9.9'
const ARCH = process.arch === 'arm64' ? 'arm64' : 'x64'

/** 更新源用本机 http 服务；slow 时一点一点发，用来测取消和进度 */
let slow = false
const server = createServer((req, res) => {
  const file = join(tmp, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (!existsSync(file)) return void res.writeHead(404).end()
  res.writeHead(200, { 'content-length': statSync(file).size })
  if (slow && file.endsWith('.zip')) {
    const data = readFileSync(file)
    let at = 0
    const timer = setInterval(() => {
      res.write(data.subarray(at, (at += 512)))
      if (at >= data.length) res.end()
    }, 50)
    res.on('close', () => clearInterval(timer))
  } else createReadStream(file).pipe(res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`

async function until(what, fn, ms = 15000) {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}
const versionOf = (app) => /CFBundleShortVersionString<\/key><string>([^<]*)</.exec(readFileSync(join(app, 'Contents', 'Info.plist'), 'utf8'))[1]
const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [])

/** 一套独立的环境：已安装的旧应用、更新源、废纸篓、下载目录、一个代表「正在运行的应用」的进程 */
function setup(name, { currentIdentity = '-', newIdentity = '-', newRequirement, badSha = false, newBundleId = BUNDLE_ID } = {}) {
  const dir = join(tmp, name)
  const installed = join(dir, 'Applications')
  mkdirSync(installed, { recursive: true })
  mkdirSync(join(dir, 'build'), { recursive: true })
  const bundle = makeFakeApp(installed, { version: OLD, bundleId: BUNDLE_ID, identity: currentIdentity })
  const fresh = makeFakeApp(join(dir, 'build'), { version: NEW, bundleId: newBundleId, identity: newIdentity, requirement: newRequirement })
  makeFeed(join(dir, 'feed'), fresh, { version: NEW, arch: ARCH, badSha })
  const env = {
    bundle,
    trash: join(dir, 'Trash'),
    downloads: join(dir, 'downloads'),
    marker: join(dir, 'launched.txt'),
    log: join(dir, 'downloads', NEW, 'install.log'),
    states: [],
    announced: [],
    busy: null,
    quits: 0,
    app: spawn('/bin/sleep', ['60'], { stdio: 'ignore' })
  }
  env.host = {
    feed: feedUrl(`${base}/${name}/feed`),
    fetch,
    platform: 'darwin',
    arch: ARCH,
    version: OLD,
    appName: 'ScreenRecording',
    bundleId: BUNDLE_ID,
    enabled: true,
    bundlePath: bundle,
    installDir: installed,
    downloadDir: env.downloads,
    trashDir: env.trash,
    prefsFile: join(dir, 'update-prefs.json'),
    stateFile: join(dir, 'update-state.json'),
    pid: env.app.pid,
    relaunchArgs: ['--marker', env.marker],
    busy: () => env.busy,
    quit: () => env.quits++,
    openExternal: () => undefined,
    push: (s) => env.states.push(s.state),
    announce: (version, stage) => env.announced.push(`${version} ${stage}`),
    warn: () => undefined
  }
  env.updater = new Updater(env.host)
  return env
}

async function downloadReady(env, auto = false) {
  await env.updater.check(auto)
  await until('download ends', () => ['ready', 'error'].includes(env.updater.snapshot().state.kind))
  return env.updater.snapshot().state
}

/** 模拟应用真正退出：will-quit → 结束进程 */
function quit(env) {
  const install = env.updater.willQuit()
  install()
  env.app.kill()
}

const untouched = (env) => {
  assert.equal(versionOf(env.bundle), OLD)
  assert.ok(!existsSync(env.trash) || readdirSync(env.trash).length === 0)
}

const cases = {
  async 'check, download, verify, replace, reopen'() {
    const env = setup('full')
    const state = await downloadReady(env, true)
    assert.equal(state.kind, 'ready', state.message)
    assert.deepEqual(env.announced, [`${NEW} ready`])
    assert.ok(env.states.some((s) => s.kind === 'downloading'))
    assert.equal(env.updater.snapshot().release.notes, `notes of ${NEW}`)
    env.busy = 'recording'
    assert.equal(env.updater.install().busy, true)
    env.busy = 'exporting'
    assert.equal(env.updater.install().busy, true)
    env.busy = null
    assert.deepEqual(env.updater.install(), { ok: true })
    assert.equal(env.quits, 1)
    untouched(env)
    quit(env)
    await until('relaunch', () => lines(env.marker).length > 0)
    assert.deepEqual(lines(env.marker), [NEW])
    assert.equal(versionOf(env.bundle), NEW)
    const trashed = readdirSync(env.trash)
    assert.equal(trashed.length, 1)
    assert.equal(versionOf(join(env.trash, trashed[0])), OLD)
    assert.ok(!existsSync(`${env.bundle}.update-new`))
  },

  async 'install cancelled by the user: the later quit installs quietly without reopening'() {
    const env = setup('quiet')
    await downloadReady(env)
    env.updater.install()
    env.updater.cancelInstall()
    quit(env)
    await until('installed', () => readFileSync(env.log, { encoding: 'utf8', flag: 'a+' }).includes('updated'))
    assert.equal(versionOf(env.bundle), NEW)
    await new Promise((r) => setTimeout(r, 500))
    assert.deepEqual(lines(env.marker), [])
  },

  async 'no install on quit when switched off, skipped, or recording'() {
    for (const [name, arrange] of [
      ['off', (env) => env.updater.setPrefs({ installOnQuit: false })],
      ['skipped', (env) => env.updater.skip(NEW)],
      ['recording', (env) => (env.busy = 'recording')]
    ]) {
      const env = setup(`noinstall-${name}`)
      await downloadReady(env)
      arrange(env)
      quit(env)
      await new Promise((r) => setTimeout(r, 1500))
      untouched(env)
      assert.ok(!existsSync(env.log), name)
    }
  },

  async 'wrong sha512'() {
    const env = setup('sha', { badSha: true })
    const state = await downloadReady(env, true)
    assert.equal(state.kind, 'error')
    assert.equal(state.errorKind, 'verify')
    assert.deepEqual(env.announced, [`${NEW} available`])
    assert.ok(!existsSync(join(env.downloads, NEW)))
    assert.equal(env.updater.install().ok, false)
    quit(env)
    untouched(env)
  },

  async 'another app in the package'() {
    const env = setup('bundleid', { newBundleId: 'com.example.other' })
    const state = await downloadReady(env)
    assert.equal(state.errorKind, 'verify')
    env.app.kill()
  },

  async 'cancel'() {
    const env = setup('cancel')
    slow = true
    try {
      await env.updater.check(false)
      await until('progress', () => (env.updater.snapshot().state.bytes ?? 0) > 0)
      env.updater.cancel()
      await until('cancelled', () => env.updater.snapshot().state.kind === 'available')
    } finally {
      slow = false
    }
    assert.ok(!existsSync(join(env.downloads, NEW)))
    // 取消之后还能重新下载
    await env.updater.download()
    assert.equal(env.updater.snapshot().state.kind, 'ready')
    env.app.kill()
  },

  async 'replacement fails: old app restored and reopened'() {
    const env = setup('restore')
    await downloadReady(env)
    // 让「把新版挪到位」这一步失败：PATH 里放一个假的 mv
    const bin = join(tmp, 'restore', 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'mv'), '#!/bin/sh\ncase "$1" in *.update-new) exit 1;; esac\nexec /bin/mv "$@"\n')
    chmodSync(join(bin, 'mv'), 0o755)
    const path = process.env.PATH
    env.updater.install()
    process.env.PATH = `${bin}:${path}`
    try {
      quit(env)
    } finally {
      process.env.PATH = path
    }
    await until('old app reopened', () => lines(env.marker).length > 0)
    assert.deepEqual(lines(env.marker), [OLD])
    assert.match(readFileSync(env.log, 'utf8'), /restoring[\s\S]*old app restored/)
    untouched(env)
    assert.ok(!existsSync(`${env.bundle}.update-new`))
  },

  async 'package changed after verification: not installed'() {
    const env = setup('tamper')
    await downloadReady(env)
    writeFileSync(join(env.downloads, NEW, 'unpacked', 'ScreenRecording.app', 'Contents', 'Info.plist'), 'tampered', { flag: 'a' })
    env.updater.install()
    quit(env)
    await until('old app reopened', () => lines(env.marker).length > 0)
    assert.deepEqual(lines(env.marker), [OLD])
    untouched(env)
  }
}

// 证书签名的两条：需要本机已有的自签证书（没有就跳过；不创建、不修改钥匙串）
if (signIdentity() === LOCAL_IDENTITY) {
  cases['certificate-signed app accepts a package from the same signer'] = async () => {
    const env = setup('cert-ok', { currentIdentity: LOCAL_IDENTITY, newIdentity: LOCAL_IDENTITY })
    const state = await downloadReady(env)
    assert.equal(state.kind, 'ready', state.message)
    env.updater.install()
    quit(env)
    await until('relaunch', () => lines(env.marker).length > 0)
    assert.deepEqual(lines(env.marker), [NEW])
  }
  cases['certificate-signed app rejects an ad-hoc package, even with a copied requirement'] = async () => {
    const probe = setup('cert-probe', { currentIdentity: LOCAL_IDENTITY })
    const { execFileSync } = await import('node:child_process')
    const requirement = /designated => (.+)/.exec(execFileSync('codesign', ['-d', '-r-', probe.bundle], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))[1]
    probe.app.kill()
    for (const [name, newRequirement] of [['cert-adhoc', undefined], ['cert-forged', requirement]]) {
      const env = setup(name, { currentIdentity: LOCAL_IDENTITY, newRequirement })
      const state = await downloadReady(env)
      assert.equal(state.kind, 'error', name)
      assert.equal(state.errorKind, 'verify', name)
      assert.match(state.message, /签名者/, name)
      quit(env)
      untouched(env)
    }
  }
} else console.log(`skip: 钥匙串里没有「${LOCAL_IDENTITY}」，证书签名的两条没测`)

let failed = 0
try {
  for (const [name, fn] of Object.entries(cases)) {
    const t0 = Date.now()
    try {
      await fn()
      console.log(`ok    ${name} (${Date.now() - t0} ms)`)
    } catch (e) {
      failed++
      console.log(`FAIL  ${name}\n${e.stack ?? e}`)
    }
  }
} finally {
  server.close()
  server.closeAllConnections()
  rmSync(tmp, { recursive: true, force: true })
}
console.log(failed ? `${failed} failed` : `all ${Object.keys(cases).length} passed`)
process.exit(failed ? 1 : 0)
