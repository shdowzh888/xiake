// opencode.jsonc 的 provider 凭据 / 模型参数同步（纯逻辑，不依赖 electron，可单测）
//
// 落点：provider.{id} = { npm, name, options: { apiKey, baseURL }, models }
// - baseURL 按内置表兜底缺失值；目录内已有定义则只合并 apiKey，不覆盖用户内容
// - 只清理本应用写入过的 provider（记账名单 appManagedProviders）：opencode.jsonc 用户可能同时拿
//   opencode CLI 手工维护，一刀切删未知 provider 的 apiKey 会毁掉用户手写凭据（历史踩过的坑）
// - 写入走 jsonc-parser（modify / applyEdits），只改发生变化的节点，用户手写注释与其余键原样保留。
//   此前是整文件 JSON.stringify 写回，一有变化就抹掉全文注释
// - 语义无变化不落盘；文件不是合法 JSONC 时放弃写入并返回错误，不猜也不覆盖

const { parse, modify, applyEdits } = require('jsonc-parser')
const mcpConfig = require('./mcpConfig.cjs')

const OPENCODE_BASE_URLS = {
  deepseek: 'https://api.deepseek.com/v1',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
}

function isRecord(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

// 解析出真实的根节点：mcpConfig.parseJsonc 会把非对象根节点收敛成 {}，这里要把那种情况认出来
function parseRoot(text) {
  const errors = []
  const data = parse(text, errors, { allowTrailingComma: true })
  return { data, errors }
}

// === 记账（settings 表）===
// 以注入形式提供，本模块不直接依赖 database.cjs；测试传内存实现

function readSetting(key, fallback, normalize) {
  try {
    const { getDb } = require('./database.cjs')
    const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key)
    return row ? normalize(JSON.parse(row.value)) : fallback
  } catch {
    return fallback
  }
}

function writeSetting(key, value) {
  try {
    const { getDb } = require('./database.cjs')
    getDb().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value))
  } catch {}
}

const dbStore = {
  getManagedProviders() {
    return readSetting('appManagedProviders', [], (list) => (Array.isArray(list) ? list : []))
  },
  setManagedProviders(list) {
    writeSetting('appManagedProviders', list)
  },
  getCustomModels() {
    return readSetting('appCustomModels', {}, (map) => (isRecord(map) ? map : {}))
  },
  markCustomModels(pid, ids) {
    const map = dbStore.getCustomModels()
    map[pid] = ids
    writeSetting('appCustomModels', map)
  },
}

function memoryStore() {
  const state = { managed: [], custom: {} }
  return {
    state,
    getManagedProviders: () => state.managed,
    setManagedProviders: (list) => {
      state.managed = list
    },
    getCustomModels: () => state.custom,
    markCustomModels: (pid, ids) => {
      state.custom[pid] = ids
    },
  }
}

// === 合并计算 ===

// 在解析结果上套用本次同步，返回 { cfg, pendingManaged, pendingCustom }（纯计算，不直接写 store）
function planConfigInternal(data, keys, params, modelsByProvider, store, opts) {
  const cfg = structuredClone(isRecord(data) ? data : {})
  if (!isRecord(cfg.provider)) cfg.provider = {}

  const skipRemove = opts && opts.skipRemoveProviders ? new Set(opts.skipRemoveProviders) : null
  const known = new Set(Object.keys(keys || {}))
  const managed = new Set(store.getManagedProviders())
  for (const id of managed) {
    if (known.has(id)) continue
    // safeStorage 临时解密失败的 provider 绝不视为用户删除，避免误删磁盘上的有效 apiKey
    if (skipRemove && skipRemove.has(id)) continue
    const def = cfg.provider[id]
    if (!isRecord(def)) continue
    delete def.apiKey
    if (isRecord(def.options)) delete def.options.apiKey
  }
  const pendingManaged = [...new Set([...managed, ...known])]
  for (const [id, key] of Object.entries(keys || {})) {
    if (!key || !key.trim()) continue
    if (!isRecord(cfg.provider[id])) {
      cfg.provider[id] = { npm: '@ai-sdk/openai-compatible', name: id, options: {}, models: {} }
      if (OPENCODE_BASE_URLS[id]) cfg.provider[id].options.baseURL = OPENCODE_BASE_URLS[id]
    }
    if (!isRecord(cfg.provider[id].options)) cfg.provider[id].options = {}
    cfg.provider[id].options.apiKey = key
  }

  const pendingCustom = []
  // 参数面板：per-provider baseURL 覆盖 + 全部已知模型的 options/limit 默认值 + 自定义模型条目
  // （温度/最大输出/topP 为空时从配置摘除，面板是该字段的唯一写入方）
  if (params && typeof params === 'object') {
    for (const [pid, p] of Object.entries(params)) {
      if (!p || typeof p !== 'object') continue
      if (!isRecord(cfg.provider[pid])) {
        cfg.provider[pid] = { npm: '@ai-sdk/openai-compatible', name: pid, options: {}, models: {} }
      }
      const def = cfg.provider[pid]
      if (!isRecord(def.options)) def.options = {}
      if (typeof p.baseURL === 'string' && p.baseURL.trim()) def.options.baseURL = p.baseURL.trim()
      // 面板清空字段时传的是 undefined（显式置空），不能用 p.baseURL !== undefined 判断 ——
      // 那样 undefined 会被当成「没传这个字段」，旧 baseURL 永远摘不掉
      else if (Object.prototype.hasOwnProperty.call(p, 'baseURL')) delete def.options.baseURL
      if (!isRecord(def.models)) def.models = {}

      // 自定义模型条目（内核目录里没有的新模型）：写入 { name }，并摘除已删除的旧条目
      const customList = Array.isArray(p.customModels)
        ? p.customModels.filter((c) => c && typeof c.id === 'string' && c.id.trim())
        : []
      const prevCustom = store.getCustomModels()[pid] ?? []
      for (const mid of prevCustom) {
        if (customList.some((c) => c.id.trim() === mid)) continue
        if (isRecord(def.models[mid])) delete def.models[mid]
      }
      for (const cm of customList) {
        const mid = cm.id.trim()
        const entry = isRecord(def.models[mid]) ? def.models[mid] : {}
        if (cm.name && cm.name.trim() && cm.name.trim() !== mid) entry.name = cm.name.trim()
        else delete entry.name
        def.models[mid] = entry
      }
      pendingCustom.push([pid, customList.map((c) => c.id.trim())])

      const ids = Array.isArray(modelsByProvider && modelsByProvider[pid]) ? modelsByProvider[pid] : []
      for (const mid of ids) {
        if (typeof mid !== 'string' || !mid) continue
        const entry = isRecord(def.models[mid]) ? def.models[mid] : {}
        const optsObj = isRecord(entry.options) ? entry.options : {}
        if (typeof p.temperature === 'number' && Number.isFinite(p.temperature)) optsObj.temperature = p.temperature
        else delete optsObj.temperature
        if (typeof p.maxTokens === 'number' && Number.isFinite(p.maxTokens)) optsObj.maxTokens = p.maxTokens
        else delete optsObj.maxTokens
        if (typeof p.topP === 'number' && Number.isFinite(p.topP)) optsObj.topP = p.topP
        else delete optsObj.topP
        entry.options = optsObj
        // limit 模型元数据：context/output 必须成对（schema 要求），缺一不写
        const lc = Number(p.limit?.context)
        const lo = Number(p.limit?.output)
        if (Number.isFinite(lc) && Number.isFinite(lo) && lc > 0 && lo > 0) {
          entry.limit = { context: lc, output: lo }
        } else if (Object.prototype.hasOwnProperty.call(p, 'limit')) {
          // 同上：清空 limit 时面板传 { limit: undefined }，键存在就该摘除
          delete entry.limit
        }
        def.models[mid] = entry
      }
    }
  }

  return { cfg, pendingManaged, pendingCustom }
}

function commitStoreUpdates(store, pendingManaged, pendingCustom) {
  store.setManagedProviders(pendingManaged)
  for (const [pid, ids] of pendingCustom) {
    store.markCustomModels(pid, ids)
  }
}

// 在解析结果上套用本次同步，返回「期望的新配置」；入参 data 不被修改
function planConfig(data, keys, params, modelsByProvider, store, opts) {
  const res = planConfigInternal(data, keys, params, modelsByProvider, store, opts)
  commitStoreUpdates(store, res.pendingManaged, res.pendingCustom)
  return res.cfg
}

// === 最小改动写入 ===

// 找出从 before 到 after 的最小改动集：[jsonPath, 新值 | undefined（表示删除）]
// 对象逐键递归，未变的叶子不产出改动 —— 它们的注释与排版得以原样保留
function collectChanges(jsonPath, before, after, out) {
  if (mcpConfig.deepEqual(before, after)) return
  if (isRecord(before) && isRecord(after)) {
    const has = (key) => Object.prototype.hasOwnProperty.call(before, key)
    for (const key of Object.keys(after)) {
      if (!has(key)) out.push([jsonPath.concat(key), after[key]])
      else collectChanges(jsonPath.concat(key), before[key], after[key], out)
    }
    for (const key of Object.keys(before)) {
      if (!Object.prototype.hasOwnProperty.call(after, key)) out.push([jsonPath.concat(key), undefined])
    }
    return
  }
  out.push([jsonPath, after])
}

function applyChanges(text, changes) {
  const formattingOptions = mcpConfig.detectFormatting(text)
  let next = text
  for (const [jsonPath, value] of changes) {
    const edits = modify(next, jsonPath, value, { formattingOptions })
    if (edits.length) next = applyEdits(next, edits)
  }
  if (!next.endsWith('\n')) next += formattingOptions.eol
  return next
}

// 同步入口：返回 { ok, changed, error? }
// - changed=false 且 ok=true：无需写盘（调用方据此跳过宿主重启）
// - ok=false：配置文件读不出来 / 不是合法 JSONC / 合并结果与预期不一致 —— 一律不落盘
function syncProviderConfig(keys, params, modelsByProvider, configPath, store = dbStore, opts = undefined) {
  const target = configPath || mcpConfig.opencodeConfigPath()
  // 空文件按 {} 起步（jsonc-parser 的 modify 对无根节点的文本不产出编辑）
  const raw = mcpConfig.readText(target)
  const text = raw.trim() === '' ? '{}' : raw
  const parsed = parseRoot(text)
  if (parsed.errors.length) {
    return { ok: false, changed: false, error: '配置文件不是合法 JSONC，已放弃写入以免损坏：' + target }
  }
  if (parsed.data !== undefined && !isRecord(parsed.data)) {
    return { ok: false, changed: false, error: '配置文件根节点不是 JSON 对象，已放弃写入以免损坏：' + target }
  }

  const planned = planConfigInternal(parsed.data, keys, params, modelsByProvider, store, opts)
  const after = planned.cfg
  const changes = []
  if (isRecord(parsed.data.provider)) {
    collectChanges([], parsed.data, after, changes)
  } else if (Object.keys(after.provider).length > 0) {
    // 文件里的 provider 不是对象（null / 数组 / 标量）：没法逐键合并，只能整体替换；
    // 为空则说明本次没有要写的东西，planConfig 建出的空壳不算变化
    changes.push([['provider'], after.provider])
  }
  if (changes.length === 0) {
    commitStoreUpdates(store, planned.pendingManaged, planned.pendingCustom)
    return { ok: true, changed: false }
  }

  const next = applyChanges(text, changes)
  // 落盘前复核：用键序无关的 deepEqual 校验语义一致（JSON.stringify 会因对象键序不同误拒）
  const verify = parseRoot(next)
  if (verify.errors.length || !mcpConfig.deepEqual(verify.data, after)) {
    return { ok: false, changed: false, error: '配置合并结果与预期不一致，已放弃写入：' + target }
  }
  const written = mcpConfig.atomicWrite(target, next)
  if (!written.ok) return { ok: false, changed: false, error: written.error }
  // 仅在落盘成功后提交本地记账，避免写盘失败污染 SQLite
  commitStoreUpdates(store, planned.pendingManaged, planned.pendingCustom)
  return { ok: true, changed: true }
}

// === 通用节点读写（agents / commands / 其它根键）===
// 面板要编辑的键都在 opencode.jsonc 根节点下：内核 v2 schema 认 agents / commands（复数）。
// 写入一律走 jsonc-parser 的 modify/applyEdits，只动目标节点，用户手写注释与其余键原样保留。

// 读快照：原始文本 + 解析结果一并返回（面板要显示路径、文件是否存在、解析是否出错）
function readSnapshot(configPath) {
  const target = configPath || mcpConfig.opencodeConfigPath()
  const raw = mcpConfig.readText(target)
  const parsed = parseRoot(raw.trim() === '' ? '{}' : raw)
  return {
    path: target,
    exists: raw.length > 0,
    text: raw,
    data: isRecord(parsed.data) ? parsed.data : {},
    parseErrors: parsed.errors.length,
  }
}

// 整文件写回：只接受合法 JSONC 且根节点是对象；语义无变化不落盘（别为格式化噪音写盘 + 重启宿主）
function writeText(nextText, configPath) {
  const target = configPath || mcpConfig.opencodeConfigPath()
  if (typeof nextText !== 'string' || nextText.trim() === '') {
    return { ok: false, changed: false, error: '内容为空，未写入：' + target }
  }
  const parsed = parseRoot(nextText)
  if (parsed.errors.length) {
    return { ok: false, changed: false, error: '内容不是合法 JSONC，未写入：' + target }
  }
  if (!isRecord(parsed.data)) {
    return { ok: false, changed: false, error: '配置根节点必须是 JSON 对象，未写入：' + target }
  }
  const current = mcpConfig.readText(target)
  if (current.trim() !== '') {
    const before = parseRoot(current)
    // 语义无变化不写盘（用键序无关 deepEqual，避免只调换对象键序或改缩进就覆写磁盘并重启宿主）
    if (!before.errors.length && mcpConfig.deepEqual(before.data, parsed.data)) {
      return { ok: true, changed: false }
    }
  }
  let out = nextText
  if (!out.endsWith('\n')) out += mcpConfig.detectFormatting(current || nextText).eol
  const written = mcpConfig.atomicWrite(target, out)
  if (!written.ok) return { ok: false, changed: false, error: written.error }
  return { ok: true, changed: true }
}

// 单节点写 / 删：jsonPath 是字符串数组，value === undefined 表示删除该节点
function setNode(jsonPath, value, configPath) {
  const target = configPath || mcpConfig.opencodeConfigPath()
  if (!Array.isArray(jsonPath) || jsonPath.length === 0 || jsonPath.some((k) => typeof k !== 'string' || !k)) {
    return { ok: false, changed: false, error: '配置路径非法' }
  }
  const raw = mcpConfig.readText(target)
  const text = raw.trim() === '' ? '{}' : raw
  const parsed = parseRoot(text)
  if (parsed.errors.length) {
    return { ok: false, changed: false, error: '配置文件不是合法 JSONC，已放弃写入以免损坏：' + target }
  }
  if (parsed.data !== undefined && !isRecord(parsed.data)) {
    return { ok: false, changed: false, error: '配置文件根节点不是 JSON 对象，已放弃写入以免损坏：' + target }
  }
  const next = applyChanges(text, [[jsonPath, value]])
  const verify = parseRoot(next)
  if (verify.errors.length) {
    return { ok: false, changed: false, error: '写入结果不是合法 JSONC，已放弃写入：' + target }
  }
  // 语义无变化不落盘：modify 可能把紧凑写法重排成多行，别为这种噪音写盘 + 重启宿主
  if (mcpConfig.deepEqual(parsed.data, verify.data)) return { ok: true, changed: false }
  const written = mcpConfig.atomicWrite(target, next)
  if (!written.ok) return { ok: false, changed: false, error: written.error }
  return { ok: true, changed: true }
}

// 显式删除某个 provider 的凭据（顶层 apiKey 与 options.apiKey 两种写法都摘）。
// 与 planConfig 的记账清理不同：这里不看 appManagedProviders —— 用户手写进 opencode.jsonc、
// 或应用没记过账的 provider 也能删掉，否则「删除凭据」对它们永远无效。
function removeProviderCredential(providerID, configPath) {
  const target = configPath || mcpConfig.opencodeConfigPath()
  const id = typeof providerID === 'string' ? providerID.trim() : ''
  if (!id) return { ok: false, changed: false, error: 'provider 名称不能为空' }
  const raw = mcpConfig.readText(target)
  const text = raw.trim() === '' ? '{}' : raw
  const parsed = parseRoot(text)
  if (parsed.errors.length) {
    return { ok: false, changed: false, error: '配置文件不是合法 JSONC，已放弃写入以免损坏：' + target }
  }
  const root = isRecord(parsed.data) ? parsed.data : {}
  const def = isRecord(root.provider) ? root.provider[id] : undefined
  if (!isRecord(def)) return { ok: true, changed: false }
  const changes = []
  if (Object.prototype.hasOwnProperty.call(def, 'apiKey')) changes.push([['provider', id, 'apiKey'], undefined])
  if (isRecord(def.options) && Object.prototype.hasOwnProperty.call(def.options, 'apiKey')) {
    changes.push([['provider', id, 'options', 'apiKey'], undefined])
  }
  if (changes.length === 0) return { ok: true, changed: false }

  const next = applyChanges(text, changes)
  const verify = parseRoot(next)
  const afterDef = verify.errors.length ? null : (isRecord(verify.data) && isRecord(verify.data.provider) ? verify.data.provider[id] : undefined)
  if (verify.errors.length || !isRecord(afterDef) || 'apiKey' in afterDef || (isRecord(afterDef.options) && 'apiKey' in afterDef.options)) {
    return { ok: false, changed: false, error: '凭据删除结果与预期不一致，已放弃写入：' + target }
  }
  const written = mcpConfig.atomicWrite(target, next)
  if (!written.ok) return { ok: false, changed: false, error: written.error }
  return { ok: true, changed: true }
}

// === agents / commands 条目（内核 v2 schema：agents.<name> / commands.<name>）===

const AGENT_MODES = ['subagent', 'primary', 'all']

function validEntityName(name) {
  if (typeof name !== 'string' || !name.trim()) return '名称不能为空'
  if (/[\s/\\]/.test(name.trim())) return '名称不能包含空格、斜杠或反斜杠'
  if (/[\u0000-\u001f]/.test(name.trim())) return '名称不能包含控制字符'
  return null
}

function trimmedOrUndefined(v) {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

// 在既有条目上合并本次传入的字段；表单没暴露的字段（permissions / color / request 等）原样保留
function buildAgentEntry(existing, input) {
  const src = isRecord(input) ? input : {}
  const name = typeof src.name === 'string' ? src.name.trim() : ''
  const nameError = validEntityName(name)
  if (nameError) return { error: nameError }
  const next = Object.assign({}, isRecord(existing) ? existing : {})
  const setOrDelete = (key, value) => {
    if (value === undefined) delete next[key]
    else next[key] = value
  }

  if (src.description !== undefined) setOrDelete('description', trimmedOrUndefined(src.description))
  if (src.system !== undefined) setOrDelete('system', typeof src.system === 'string' && src.system.trim() ? src.system : undefined)
  if (src.mode !== undefined) {
    const mode = trimmedOrUndefined(src.mode)
    if (mode !== undefined && !AGENT_MODES.includes(mode)) return { error: 'mode 只能是 subagent / primary / all' }
    setOrDelete('mode', mode)
  }
  if (src.model !== undefined) setOrDelete('model', trimmedOrUndefined(src.model))
  for (const flag of ['hidden', 'disabled']) {
    if (src[flag] === undefined) continue
    if (typeof src[flag] !== 'boolean') return { error: flag + ' 必须是布尔值' }
    setOrDelete(flag, src[flag])
  }
  if (src.steps !== undefined) {
    if (src.steps === null || src.steps === '') {
      delete next.steps
    } else {
      const steps = Number(src.steps)
      if (!Number.isInteger(steps) || steps <= 0) return { error: 'steps 必须是正整数' }
      next.steps = steps
    }
  }
  return { name, entry: next }
}

function buildCommandEntry(existing, input) {
  const src = isRecord(input) ? input : {}
  const name = typeof src.name === 'string' ? src.name.trim() : ''
  const nameError = validEntityName(name)
  if (nameError) return { error: nameError }
  const next = Object.assign({}, isRecord(existing) ? existing : {})
  const setOrDelete = (key, value) => {
    if (value === undefined) delete next[key]
    else next[key] = value
  }

  // template 是 schema 里唯一必填字段：表单没传就沿用既有值，都没有才报错
  const template = typeof src.template === 'string' ? src.template : typeof next.template === 'string' ? next.template : ''
  if (!template.trim()) return { error: 'template 不能为空' }
  next.template = template

  if (src.description !== undefined) setOrDelete('description', trimmedOrUndefined(src.description))
  if (src.agent !== undefined) setOrDelete('agent', trimmedOrUndefined(src.agent))
  if (src.model !== undefined) setOrDelete('model', trimmedOrUndefined(src.model))
  for (const flag of ['subagent', 'subtask']) {
    if (src[flag] === undefined) continue
    if (typeof src[flag] !== 'boolean') return { error: flag + ' 必须是布尔值' }
    setOrDelete(flag, src[flag])
  }
  return { name, entry: next }
}

// === plugins 数组（opencode.jsonc 的 plugins 根键）===
// 条目形态：字符串（npm 名 / name@version / git 规格 / 本地目录）或 { package, options }
// 禁用：条目加 '-' 前缀 —— 上游约定是「条目按顺序处理，-id 禁用，后面的同 id 可再启用」。
// 这一段是纯逻辑（不碰文件），改动必须带单测。

// 归一化插件标识：去掉 git: 前缀、版本后缀、scope 的 @，再转小写
function normalizePluginTarget(text) {
  let s = String(text ?? '').trim()
  if (!s) return ''
  s = s.replace(/^github:/, '').replace(/^git\+/, '')
  s = s.replace(/@[^/@]+$/, '')
  s = s.replace(/^@([^/]+)\//, '$1/')
  return s.toLowerCase()
}

// 数组内容是否相同：长度相同但内容变了也算「变了」
// （踩过的坑：用长度比较时，禁用→启用是 ['-id'] → [id]，长度一样被误判成「无变化」）
function samePlugins(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

// 取条目代表的插件标识
function pluginEntryTarget(entry) {
  if (typeof entry === 'string') return entry
  if (entry && typeof entry === 'object' && typeof entry.package === 'string') return entry.package
  return ''
}

// 安装：同标识已存在就不重复加
function buildPluginsInstall(entries, entry) {
  const list = Array.isArray(entries) ? entries.slice() : []
  const text = pluginEntryTarget(entry).trim()
  if (!text) return { entries: list, changed: false, error: '插件标识不能为空' }
  const wanted = normalizePluginTarget(text)
  const exists = list.some((it) => {
    if (typeof it === 'string' && it.startsWith('-')) return false
    return normalizePluginTarget(pluginEntryTarget(it)) === wanted
  })
  if (exists) return { entries: list, changed: false }
  const next =
    entry && typeof entry === 'object'
      ? [...list, { package: text, ...(entry.options ? { options: entry.options } : {}) }]
      : [...list, text]
  return { entries: next, changed: !samePlugins(list, next) }
}

// 移除：按归一化标识删；顺带清掉对应的 '-id' 禁用条目
//
// target 是包的完整标识（如 @openviking/opencode-plugin），id 是内核给的插件 id（如 openviking）。
// v1 配置的 plugin 数组里登记的是包名，只按 id 匹配会漏掉 —— 两个都要认。
function buildPluginsRemove(entries, id, target) {
  const list = Array.isArray(entries) ? entries.slice() : []
  const key = String(id ?? '').trim()
  if (!key) return { entries: list, changed: false, error: '缺少插件 ID' }
  const wanted = [normalizePluginTarget(key)]
  const pkg = String(target ?? '').trim()
  if (pkg) wanted.push(normalizePluginTarget(pkg))
  const hit = (text) => {
    const norm = normalizePluginTarget(text)
    return wanted.some((w) => norm === w || norm.endsWith('/' + w))
  }
  const next = list.filter((it) => {
    const text = pluginEntryTarget(it)
    if (!text) return true
    if (text.startsWith('-')) return !hit(text.slice(1))
    return !hit(text)
  })
  return { entries: next, changed: !samePlugins(list, next) }
}

// 启用 / 禁用：禁用加 '-id'；启用只去掉 '-id' 标记
//
// 启用时**不补正向条目**：插件可能来自 .opencode/plugins/ 目录自动发现（本来就不在数组里），
// 补一条正向条目会让内核去装一个同名 npm 包。数组里本来就有正向条目的，原样保留。
function buildPluginsEnabled(entries, id, enabled) {
  const list = Array.isArray(entries) ? entries.slice() : []
  const key = String(id ?? '').trim()
  if (!key) return { entries: list, changed: false, error: '缺少插件 ID' }
  const disabledKey = '-' + key
  const hasDisable = list.some((it) => typeof it === 'string' && it === disabledKey)
  if (enabled === false) {
    if (hasDisable) return { entries: list, changed: false }
    const next = [...list, disabledKey]
    return { entries: next, changed: !samePlugins(list, next) }
  }
  const next = list.filter((it) => !(typeof it === 'string' && it === disabledKey))
  return { entries: next, changed: !samePlugins(list, next) }
}

module.exports = {
  OPENCODE_BASE_URLS,
  normalizePluginTarget,
  pluginEntryTarget,
  buildPluginsInstall,
  buildPluginsRemove,
  buildPluginsEnabled,
  memoryStore,
  planConfig,
  collectChanges,
  applyChanges,
  syncProviderConfig,
  readSnapshot,
  writeText,
  setNode,
  removeProviderCredential,
  validEntityName,
  buildAgentEntry,
  buildCommandEntry,
}
