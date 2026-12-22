// opencode.jsonc 的 MCP 服务器读写（纯逻辑，不依赖 electron，可单测）
//
// 内核 v2 同时认两种形状（sdk bundle 的 normalizeMcp）：
//   legacy 扁平：mcp.<name> = { type: 'local' | 'remote', command | url, enabled }
//   native 嵌套：mcp.servers.<name> = { type, command | url, disabled }
// 写入沿用文件里已有的形状，不做迁移 —— 用户可能同时用旧版 opencode CLI 维护同一份配置。
// 只改动目标节点（jsonc-parser modify/applyEdits），用户手写注释与其余键原样保留。
// 密钥类字段（headers / environment）只在主进程内读写，不下发渲染层。

const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { parse, modify, applyEdits } = require('jsonc-parser')

// legacy 形状下 mcp 的这两个键有特殊含义（servers / timeout），不能当服务器名
const RESERVED_LEGACY_KEYS = new Set(['servers', 'timeout'])

// 命令行切分时要识别的两种引号
const QUOTES = ['"', "'"]

function opencodeConfigPath() {
  return path.join(os.homedir(), '.config', 'opencode', 'opencode.jsonc')
}

function isRecord(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

// 带 type 的值是一条服务器，即使它的名字恰好是 servers / timeout
function isDirectLegacyServer(v) {
  return isRecord(v) && (v.type === 'local' || v.type === 'remote')
}

function readText(configPath) {
  try {
    return fs.readFileSync(configPath || opencodeConfigPath(), 'utf-8')
  } catch {
    return ''
  }
}

function parseJsonc(text) {
  const errors = []
  const data = parse(text, errors, { allowTrailingComma: true })
  return { data: isRecord(data) ? data : {}, errors }
}

// 插入新节点时沿用文件既有的换行与缩进，避免写进去的片段风格突兀
function detectFormatting(text) {
  const eol = text.indexOf('\r\n') >= 0 ? '\r\n' : '\n'
  let insertSpaces = true
  let tabSize = 2
  const m = text.match(/\n([ \t]+)\S/)
  if (m) {
    if (m[1].charAt(0) === '\t') insertSpaces = false
    else tabSize = m[1].length
  }
  return { eol, insertSpaces, tabSize }
}

function isNativeShape(mcp) {
  return isRecord(mcp) && isRecord(mcp.servers) && !isDirectLegacyServer(mcp.servers)
}

function entryEnabled(entry, useDisabled) {
  if (useDisabled) return entry.disabled === undefined ? true : !entry.disabled
  return entry.enabled === undefined ? true : !!entry.enabled
}

// 只输出渲染层需要的字段；headers / environment 的值一律不下发，只给有没有的布尔位
function listServers(text) {
  const parsed = parseJsonc(text)
  const mcp = isRecord(parsed.data.mcp) ? parsed.data.mcp : null
  const out = []
  const seen = new Set()
  const push = (name, entry, useDisabled) => {
    if (seen.has(name) || !isRecord(entry)) return
    // 内核会丢弃只有 enabled、没有 type 的条目（isEnabledOnlyMcp），这里同样不展示
    if (entry.type !== 'local' && entry.type !== 'remote') return
    seen.add(name)
    out.push({
      name,
      type: entry.type,
      command: Array.isArray(entry.command) ? entry.command.map(String) : undefined,
      url: typeof entry.url === 'string' ? entry.url : undefined,
      enabled: entryEnabled(entry, useDisabled),
      hasEnvironment: isRecord(entry.environment) && Object.keys(entry.environment).length > 0,
      hasHeaders: isRecord(entry.headers) && Object.keys(entry.headers).length > 0,
    })
  }
  if (mcp) {
    if (isNativeShape(mcp)) {
      for (const [name, entry] of Object.entries(mcp.servers)) push(name, entry, true)
    }
    for (const [name, entry] of Object.entries(mcp)) {
      if (RESERVED_LEGACY_KEYS.has(name) && !isDirectLegacyServer(entry)) continue
      push(name, entry, false)
    }
  }
  return { servers: out, shape: isNativeShape(mcp) ? 'native' : 'legacy', errors: parsed.errors }
}

// 命令行按 shell 习惯切分：支持单/双引号包裹带空格的参数，反斜杠原样保留（Windows 路径）
function tokenizeCommand(input) {
  const out = []
  let cur = ''
  let quote = null
  let has = false
  for (const ch of String(input)) {
    if (quote) {
      if (ch === quote) quote = null
      else cur += ch
      continue
    }
    if (QUOTES.indexOf(ch) >= 0) {
      quote = ch
      has = true
      continue
    }
    if (/\s/.test(ch)) {
      if (cur || has) {
        out.push(cur)
        cur = ''
        has = false
      }
      continue
    }
    cur += ch
  }
  if (cur || has) out.push(cur)
  return out
}

function validateName(name, shape) {
  if (!name) return '名称不能为空'
  if (/[\r\n\t]/.test(name)) return '名称不能包含换行或制表符'
  if (shape !== 'native' && RESERVED_LEGACY_KEYS.has(name)) {
    return 'mcp 下的保留键 ' + name + ' 不能用作服务器名，请换一个'
  }
  return null
}

// 在既有条目上合并本次传入的字段；未传入的字段（headers / environment / cwd 等）原样保留
function buildEntry(existing, input, shape) {
  const base = isRecord(existing) ? existing : {}
  const inputType = input.type === 'local' || input.type === 'remote' ? input.type : undefined
  const type = inputType || base.type
  if (type !== 'local' && type !== 'remote') return { error: '类型必须是 local 或 remote' }

  const next = Object.assign({}, base, { type })
  // 只在真的换类型时清掉另一种类型的专属字段；单纯开关不能碰用户手写的密钥字段
  if (inputType !== undefined && inputType !== base.type) {
    if (type === 'local') {
      delete next.url
      delete next.headers
      delete next.oauth
    } else {
      delete next.command
      delete next.cwd
      delete next.environment
    }
  }

  if (type === 'local') {
    let cmd
    if (input.command !== undefined) cmd = tokenizeCommand(input.command)
    else if (Array.isArray(base.command)) cmd = base.command.map(String)
    if (!cmd || !cmd.length) return { error: '本地服务器需要填写命令' }
    next.command = cmd
  } else {
    let url
    if (typeof input.url === 'string' && input.url.trim()) url = input.url.trim()
    else if (typeof base.url === 'string') url = base.url
    if (!url) return { error: '远程服务器需要填写 URL' }
    next.url = url
  }

  if (typeof input.enabled === 'boolean') {
    if (shape === 'native') {
      next.disabled = !input.enabled
      delete next.enabled
    } else {
      next.enabled = input.enabled
      delete next.disabled
    }
  }
  return { entry: next }
}

// 键序无关深度判等：对象属性顺序不同但语义等价时视为未变化，避免无意义写盘或复核误报
function deepEqual(a, b) {
  if (a === b) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false
    if (!deepEqual(a[k], b[k])) return false
  }
  return true
}

// 原子写：使用进程 + 随机后缀临时文件再改名，避免多实例并发写同一 .tmp 互相踩踏
function atomicWrite(target, text) {
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(tmp, text, 'utf-8')
    fs.renameSync(tmp, target)
    return { ok: true }
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch {}
    return { ok: false, error: '写入配置失败：' + e.message }
  }
}

function writeNode(text, jsonPath, value, configPath) {
  const formattingOptions = detectFormatting(text)
  const edits = modify(text, jsonPath, value, { formattingOptions })
  if (!edits.length) return { ok: true, changed: false }
  let next = applyEdits(text, edits)
  if (next === text) return { ok: true, changed: false }
  // 语义无变化就不落盘：modify 可能把紧凑写法重排成多行，别为这种噪音写盘 + 重启宿主
  if (deepEqual(parseJsonc(text).data, parseJsonc(next).data)) {
    return { ok: true, changed: false }
  }
  if (!next.endsWith('\n')) next += formattingOptions.eol

  const written = atomicWrite(configPath || opencodeConfigPath(), next)
  if (!written.ok) return written
  return { ok: true, changed: true }
}

function saveServer(input, configPath) {
  const target = configPath || opencodeConfigPath()
  // 首次启动文件不存在或为空时按 '{}' 起步（jsonc-parser 对空串报 ValueExpected 且 modify 不产出编辑）
  const raw = readText(target)
  const text = raw.trim() === '' ? '{}' : raw
  const parsed = parseJsonc(text)
  if (parsed.errors.length) {
    return { ok: false, error: '配置文件不是合法 JSONC，已放弃写入以免损坏：' + target }
  }
  const mcp = isRecord(parsed.data.mcp) ? parsed.data.mcp : null
  const shape = isNativeShape(mcp) ? 'native' : 'legacy'
  const name = input && typeof input.name === 'string' ? input.name.trim() : ''
  const nameError = validateName(name, shape)
  if (nameError) return { ok: false, error: nameError }

  // 混合形态（native 的 mcp.servers 与 legacy 扁平 mcp.<name> 并存）：
  // 若 native 容器里没有该项但扁平层有，就地按 legacy 形态更新，避免开关报错或产生双份幽灵项
  const hasNative = shape === 'native' && mcp && isRecord(mcp.servers) && isRecord(mcp.servers[name])
  const hasLegacyFlat =
    shape === 'native' &&
    !hasNative &&
    mcp &&
    isRecord(mcp[name]) &&
    (!RESERVED_LEGACY_KEYS.has(name) || isDirectLegacyServer(mcp[name]))

  const effectiveShape = hasLegacyFlat ? 'legacy' : shape
  const container = effectiveShape === 'native' ? ['mcp', 'servers'] : ['mcp']
  const existing = hasLegacyFlat
    ? mcp[name]
    : shape === 'native'
      ? (mcp && isRecord(mcp.servers) ? mcp.servers[name] : undefined)
      : (mcp ? mcp[name] : undefined)
  const built = buildEntry(existing, input || {}, effectiveShape)
  if (built.error) return { ok: false, error: built.error }
  return writeNode(text, container.concat(name), built.entry, target)
}

function removeServer(name, configPath) {
  const target = configPath || opencodeConfigPath()
  const raw = readText(target)
  const text = raw.trim() === '' ? '{}' : raw
  const parsed = parseJsonc(text)
  if (parsed.errors.length) {
    return { ok: false, error: '配置文件不是合法 JSONC，已放弃写入以免损坏：' + target }
  }
  const mcp = isRecord(parsed.data.mcp) ? parsed.data.mcp : null
  const shape = isNativeShape(mcp) ? 'native' : 'legacy'
  const key = typeof name === 'string' ? name.trim() : ''
  if (shape === 'native') {
    const inNative = !!(mcp && isRecord(mcp.servers) && isRecord(mcp.servers[key]))
    const inFlat = !!(mcp && isRecord(mcp[key]) && (!RESERVED_LEGACY_KEYS.has(key) || isDirectLegacyServer(mcp[key])))
    if (!inNative && !inFlat) return { ok: false, error: '未找到服务器 ' + key }
    // 两处同名并存时一次性一并清理，防止删完 native 后扁平旧项立刻复活
    let next = text
    const formattingOptions = detectFormatting(text)
    if (inNative) {
      const edits = modify(next, ['mcp', 'servers', key], undefined, { formattingOptions })
      if (edits.length) next = applyEdits(next, edits)
    }
    if (inFlat) {
      const edits = modify(next, ['mcp', key], undefined, { formattingOptions })
      if (edits.length) next = applyEdits(next, edits)
    }
    if (deepEqual(parseJsonc(text).data, parseJsonc(next).data)) return { ok: true, changed: false }
    if (!next.endsWith('\n')) next += formattingOptions.eol
    const written = atomicWrite(target, next)
    if (!written.ok) return written
    return { ok: true, changed: true }
  }
  const existing = mcp ? mcp[key] : undefined
  if (!isRecord(existing)) return { ok: false, error: '未找到服务器 ' + key }
  return writeNode(text, ['mcp', key], undefined, target)
}

function readSnapshot(configPath) {
  const target = configPath || opencodeConfigPath()
  const raw = readText(target)
  const listed = listServers(raw.trim() === '' ? '{}' : raw)
  return {
    path: target,
    exists: raw.length > 0,
    shape: listed.shape,
    servers: listed.servers,
    parseErrors: listed.errors.length,
  }
}

module.exports = {
  opencodeConfigPath,
  readText,
  parseJsonc,
  detectFormatting,
  deepEqual,
  atomicWrite,
  isNativeShape,
  listServers,
  tokenizeCommand,
  validateName,
  buildEntry,
  saveServer,
  removeServer,
  readSnapshot,
}
