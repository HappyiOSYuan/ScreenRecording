// 找出没翻译的中文和英文表里的错误（见 docs/I18N.md）。
//   node scripts/check-i18n.mjs
// 检查 src/ 下的 .ts / .vue / .css（不含测试、测试数据、开发测试页）。日志调用（log.info 等）里的文字不翻译。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { parse as parseSfc } from 'vue/compiler-sfc'

/** 汉字与中文全角标点 */
const CHINESE = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/
const HOLE = /\{([A-Za-z_]\w*)(?:\|[^{}|]*\|[^{}|]*)?\}/g
const holesOf = (s) => new Set([...s.matchAll(HOLE)].map((m) => m[1]))
/** 像单复数但不是 {name|one|many} */
const badPlural = (s) => s.replace(HOLE, '').match(/\{[A-Za-z_]\w*\|[^}]*\}?/)?.[0]

const TABLE_DIR = 'src/shared/i18n/en/'
const SKIP = /^src\/shared\/i18n\/en\/|^src\/renderer\/src\/dev\/|\/__fixtures__\/|\.test\.ts$|\.d\.ts$/

// ---- 忽略标记 ----

/** i18n-ignore / i18n-ignore-start / -end 覆盖的行，以及 i18n-keys 列出的键 */
function markers(text, problem) {
  const ignored = new Set()
  const keyLists = new Map()
  const lines = text.split('\n')
  let from = 0
  lines.forEach((line, i) => {
    const m = line.match(/i18n-(ignore-start|ignore-end|ignore|keys)\b(:?)(.*)$/)
    if (!m) return
    const n = i + 1
    const [, kind, colon, rest] = m
    const reason = rest.replace(/(\*\/|-->)\s*.*$/, '').trim()
    if (kind !== 'ignore-end' && (!colon || !reason)) problem(n, `i18n-${kind} needs ": ..." (a reason, or the keys)`)
    if (kind === 'ignore-start') from = n
    else if (kind === 'ignore-end') {
      for (let k = from || n; k <= n; k++) ignored.add(k)
      from = 0
    } else {
      // 单独成行的注释管它下面的第一行代码
      let target = n
      if (/^\s*(\/\/|\/\*|<!--)/.test(line)) {
        let j = i + 1
        while (j < lines.length && /^\s*($|\/\/)/.test(lines[j])) j++
        target = j + 1
      }
      if (kind === 'ignore') ignored.add(n).add(target)
      else keyLists.set(target, [...reason.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((q) => JSON.parse(`"${q[1]}"`)))
    }
  })
  if (from) problem(from, 'i18n-ignore-start without i18n-ignore-end')
  return { ignored, keyLists }
}

// ---- TypeScript ----

const isI18nModule = (spec) => /(^|\/)i18n(\/(core|index))?$/.test(spec)
const importsT = (sf) =>
  sf.statements.some(
    (s) =>
      ts.isImportDeclaration(s) &&
      isI18nModule(s.moduleSpecifier.text) &&
      s.importClause?.namedBindings &&
      ts.isNamedImports(s.importClause.namedBindings) &&
      s.importClause.namedBindings.elements.some((e) => e.name.text === 't')
  )
const literal = (n) => (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null)
/** 比模块 / 组件 setup 晚执行：在函数体里（defineStore 的 setup 只跑一次，不算） */
function insideFunction(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (!ts.isFunctionLike(n)) continue
    const once = n.parent && ts.isCallExpression(n.parent) && ts.isIdentifier(n.parent.expression) && n.parent.expression.text === 'defineStore'
    if (!once) return true
  }
  return false
}
/** log.info(...) / this.opts.log.warn(...)：日志不翻译 */
function isLogCall(node) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false
  if (!['info', 'warn', 'error', 'debug'].includes(node.expression.name.text)) return false
  const target = node.expression.expression
  return (ts.isIdentifier(target) && target.text === 'log') || (ts.isPropertyAccessExpression(target) && target.name.text === 'log')
}

function walkTs(sf, { out, lineAt, hasT, topLevel, keyLists }) {
  const line = (n) => lineAt(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1)
  const chinese = (n, text) => {
    if (CHINESE.test(text)) out.chinese(line(n))
  }
  const visit = (node) => {
    if (isLogCall(node)) return
    if (hasT && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't') {
      const [first, second, ...more] = node.arguments
      const at = line(node)
      if (topLevel && !insideFunction(node)) out.problem(at, 't() at the top level is fixed at import time; make it a function, getter or computed')
      let params = null
      let ctx
      if (second && ts.isObjectLiteralExpression(second) && second.properties.every((p) => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)))) {
        params = second.properties.map((p) => p.name.text)
        const c = second.properties.find((p) => p.name.text === 'ctx')
        if (c) {
          ctx = literal(c.initializer)
          if (ctx === null || ctx === undefined) out.problem(at, 'ctx must be a string literal')
        }
      }
      const key = literal(first)
      if (key !== null) out.use({ key, ctx, line: at, params: second ? params : [] })
      else {
        const listed = keyLists.get(at)
        if (listed?.length) for (const k of listed) out.use({ key: k, ctx, line: at, params: null })
        else out.problem(at, 't() needs a string literal; if the key is a variable, list the values: // i18n-keys: "甲", "乙"')
        if (first) visit(first)
      }
      // 填进去的值照常检查；ctx 名不是文字
      if (second && ts.isObjectLiteralExpression(second)) {
        for (const p of second.properties) if (p.name?.text !== 'ctx') visit(p)
      } else if (second) visit(second)
      more.forEach(visit)
      return
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isRegularExpressionLiteral(node) || ts.isJsxText(node)) chinese(node, node.text)
    else if (node.kind === ts.SyntaxKind.TemplateHead || node.kind === ts.SyntaxKind.TemplateMiddle || node.kind === ts.SyntaxKind.TemplateTail) chinese(node, node.text)
    else if (ts.isIdentifier(node)) chinese(node, node.text)
    ts.forEachChild(node, visit)
  }
  visit(sf)
}

const source = (text) => ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)

function checkTs(text, out, m) {
  const sf = source(text)
  walkTs(sf, { out, lineAt: (l) => l, hasT: importsT(sf), topLevel: true, keyLists: m.keyLists })
}

function checkCss(text, firstLine, out) {
  text
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .split('\n')
    .forEach((l, i) => CHINESE.test(l) && out.chinese(firstLine + i))
}

// ---- Vue ----

const NODE = { ELEMENT: 1, TEXT: 2, COMMENT: 3, INTERPOLATION: 5, ATTRIBUTE: 6 }

function checkVue(text, out, m) {
  const { descriptor, errors } = parseSfc(text)
  if (errors.length) out.problem(1, `cannot parse: ${errors[0].message}`)
  let hasT = false
  for (const block of [descriptor.script, descriptor.scriptSetup]) {
    if (!block) continue
    const sf = source(block.content)
    const has = importsT(sf)
    hasT ||= has
    const offset = block.loc.start.line - 1
    // 忽略标记和键清单按整个文件的行号
    walkTs(sf, { out, lineAt: (l) => l + offset, hasT: has, topLevel: true, keyLists: m.keyLists })
  }

  const expr = (code, line) => {
    let sf = source(`(${code}\n)`)
    if (sf.parseDiagnostics?.length) sf = source(code)
    walkTs(sf, { out, lineAt: (l) => l + line - 1, hasT, topLevel: false, keyLists: m.keyLists })
  }

  const element = (el) => {
    for (const p of el.props) {
      const line = p.loc.start.line
      if (p.type === NODE.ATTRIBUTE) {
        if (CHINESE.test(p.value?.content ?? '')) out.chinese(line)
        continue
      }
      const code = p.exp?.loc.source
      if (!code) continue
      if (p.name === 'for') expr(code.replace(/^[\s\S]*?\s(in|of)\s/, ''), line)
      else if (p.name !== 'slot') expr(code, line)
    }
  }

  const walk = (node) => {
    if (node.type === NODE.TEXT) {
      // 取第一个中文字所在的行（文本节点可能从上一行的换行开始）
      if (CHINESE.test(node.content)) out.chinese(node.loc.start.line + node.loc.source.slice(0, node.loc.source.search(CHINESE)).split('\n').length - 1)
    } else if (node.type === NODE.INTERPOLATION) expr(node.content.loc.source, node.content.loc.start.line)
    else if (node.type === NODE.ELEMENT) element(node)
    let skip = false
    for (const child of node.children ?? []) {
      if (child.type === NODE.COMMENT) {
        if (/i18n-ignore:/.test(child.content)) skip = true
        continue
      }
      if (child.type === NODE.TEXT && !child.content.trim()) continue
      if (!skip) walk(child)
      skip = false
    }
  }
  if (descriptor.template?.ast) walk(descriptor.template.ast)
  for (const style of descriptor.styles) checkCss(style.content, style.loc.start.line, out)
}

// ---- 英文表 ----

export function readTable(text) {
  const pairs = []
  const sf = source(text)
  const visit = (n) => {
    if (ts.isPropertyAssignment(n)) {
      const key = ts.isStringLiteral(n.name) || ts.isIdentifier(n.name) ? n.name.text : null
      const value = literal(n.initializer)
      if (key !== null && value !== null) pairs.push({ key, value, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 })
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return pairs
}

// ---- 整体 ----

/** files / tables: [{ path, text }]。返回错误列表。 */
export function check({ files, tables }) {
  const errors = []
  const table = new Map()
  for (const f of tables) {
    for (const p of readTable(f.text)) {
      const at = `${f.path}:${p.line}`
      const old = table.get(p.key)
      if (old && old.value !== p.value) errors.push(`${at}: "${p.key}" has another translation at ${old.at}`)
      table.set(p.key, { value: p.value, at })
      if (CHINESE.test(p.value)) errors.push(`${at}: the English of "${p.key}" contains Chinese`)
      const zh = p.key.replace(/##.*$/s, '')
      const [a, b] = [holesOf(zh), holesOf(p.value)]
      if (a.size !== b.size || [...a].some((n) => !b.has(n))) errors.push(`${at}: the placeholders of "${p.key}" and "${p.value}" differ`)
      if (badPlural(p.value) || badPlural(zh) || (zh.match(HOLE) ?? []).some((h) => h.includes('|')))
        errors.push(`${at}: plural written wrong in "${p.key}" (English only, {name|one|many})`)
    }
  }

  const used = new Set()
  for (const f of files) {
    const lines = new Set()
    const problem = (line, text) => errors.push(`${f.path}:${line}: ${text}`)
    const m = markers(f.text, problem)
    const out = {
      problem,
      chinese: (line) => m.ignored.has(line) || lines.add(line),
      use: ({ key, ctx, line, params }) => {
        const full = ctx ? `${key}##${ctx}` : key
        used.add(full)
        if (!table.has(full)) problem(line, `no English for "${full}"`)
        if (params) {
          const missing = [...holesOf(key)].filter((n) => !params.includes(n))
          if (missing.length) problem(line, `"${key}" is not given {${missing.join('}, {')}}`)
        }
      }
    }
    if (f.path.endsWith('.vue')) checkVue(f.text, out, m)
    else if (f.path.endsWith('.css')) checkCss(f.text, 1, out)
    else checkTs(f.text, out, m)
    for (const line of [...lines].sort((a, b) => a - b)) problem(line, 'Chinese text outside t()')
  }

  for (const [key, { at }] of table) if (!used.has(key)) errors.push(`${at}: "${key}" is not used anywhere`)
  return errors
}

function walkDir(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkDir(p, out)
    else out.push(p)
  }
  return out
}

export function projectInput(base) {
  // Windows 检出是 CRLF
  const all = walkDir(path.join(base, 'src')).map((p) => ({
    path: path.relative(base, p).split(path.sep).join('/'),
    text: readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
  }))
  return {
    files: all.filter((f) => /\.(ts|vue|css)$/.test(f.path) && !SKIP.test(f.path)),
    tables: all.filter((f) => f.path.startsWith(TABLE_DIR) && !f.path.endsWith('/index.ts'))
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = check(projectInput(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')))
  if (errors.length) {
    process.stderr.write(`${errors.join('\n')}\ncheck-i18n: ${errors.length} problem(s)\n`)
    // 不用 process.exit：管道里的长列表会被截断
    process.exitCode = 1
  } else process.stdout.write('check-i18n: ok\n')
}
