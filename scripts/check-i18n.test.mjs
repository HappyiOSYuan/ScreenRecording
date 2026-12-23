// check-i18n.mjs 的正反样例
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { check, projectInput } from './check-i18n.mjs'

const table = (pairs) => [{ path: 'src/shared/i18n/en/a.ts', text: `const table = { ${pairs} }\nexport default table\n` }]
const run = (file, text, pairs = '') => check({ files: [{ path: file, text }], tables: pairs ? table(pairs) : [] })
const has = (errors, part) => expect(errors.join('\n')).toContain(part)
const IMPORT = "import { t } from '../i18n'\n"

describe('check-i18n', () => {
  it('包好且有英文的通过', () => {
    const code = `${IMPORT}export const f = (n) => t('{n} 个文件', { n }) + t('关', { ctx: 'switch' })`
    expect(run('src/a.ts', code, "'{n} 个文件': '{n} {n|file|files}', '关##switch': 'Off'")).toEqual([])
  })
  it('脚本、模板、属性、样式里漏包的中文都报', () => {
    has(run('src/a.ts', "export const a = '中文'"), 'Chinese text outside')
    has(run('src/a.ts', 'export const a = (n) => `第 ${n} 个`'), 'Chinese text outside')
    has(run('src/A.vue', '<template><p>中文</p></template>'), 'Chinese text outside')
    has(run('src/A.vue', '<template><p title="中文" /></template>'), 'Chinese text outside')
    has(run('src/A.vue', '<template><p :title="x ? \'中文\' : \'\'" /></template>'), 'Chinese text outside')
    has(run('src/A.vue', '<template><p /></template><style>a::after { content: "中" }</style>'), 'Chinese text outside')
  })
  it('注释、日志、带原因的忽略不报；忽略不写原因要报', () => {
    expect(run('src/a.ts', "// 注释\nexport const a = 1 /* 注释 */\n// i18n-ignore: 设备名\nexport const b = '中文'\nlog.warn(`失败 ${b}`)\nthis.opts.log.info('中文')")).toEqual([])
    expect(run('src/A.vue', '<template><!-- 注释 --><p /></template>')).toEqual([])
    has(run('src/a.ts', "export const b = '中文' // i18n-ignore"), 'needs')
  })
  it('缺英文、多余的英文、占位符不一致、英文里有中文、单复数写错', () => {
    const use = `${IMPORT}export const f = (n) => t('{n} 个', { n })`
    has(run('src/a.ts', use), 'no English')
    has(run('src/a.ts', use, "'{n} 个': '{count}'"), 'placeholders')
    has(run('src/a.ts', use, "'{n} 个': '{n} 个'"), 'contains Chinese')
    has(run('src/a.ts', use, "'{n} 个': '{n} {n|file}'"), 'plural')
    has(run('src/a.ts', 'export const a = 1', "'多余': 'Extra'"), 'not used')
    has(run('src/a.ts', `${IMPORT}export const f = () => t('{n} 个', {})`, "'{n} 个': '{n}'"), 'is not given')
  })
  it('模块顶层的 t() 和变量键', () => {
    has(run('src/a.ts', `${IMPORT}export const A = t('好')`, "'好': 'Good'"), 'top level')
    has(run('src/A.vue', `<script setup lang="ts">\n${IMPORT}const a = t('好')\n</script>`, "'好': 'Good'"), 'top level')
    has(run('src/a.ts', `${IMPORT}export const f = (k) => t(k)`), 'string literal')
    expect(run('src/a.ts', `${IMPORT}// i18n-keys: "好"\nexport const f = (k) => t(k)`, "'好': 'Good'")).toEqual([])
  })
  it('整个项目的读取：CRLF 检出、跳过测试和开发页', () => {
    const base = mkdtempSync(path.join(tmpdir(), 'i18n-crlf-'))
    try {
      const put = (p, text) => {
        mkdirSync(path.dirname(path.join(base, p)), { recursive: true })
        writeFileSync(path.join(base, p), text.replace(/\n/g, '\r\n'))
      }
      put('src/shared/i18n/en/a.ts', 'const table = {}\nexport default table\n')
      put('src/a.ts', "// i18n-ignore: 设备名\nexport const b = '中文'\n")
      put('src/a.test.ts', "export const b = '中文'\n")
      put('src/renderer/src/dev/H.vue', '<template>中文</template>\n')
      expect(check(projectInput(base))).toEqual([])
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
  it('本仓库通过检查', () => {
    expect(check(projectInput(path.resolve(import.meta.dirname, '..')))).toEqual([])
  })
})
