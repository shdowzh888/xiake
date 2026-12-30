// OpenCode v2 内核宿主（主进程）
// @opencode/sdk 进程内嵌入：无端口、无子进程，事件经 IPC 桥接到渲染层。
//
// 架构要点：
// 1. SDK 是 ESM-only，主进程是 CJS —— 通过动态 import() 加载打包后的 opencode-dist/sdk.mjs
// 2. 事件泵：v2 事件 → 翻译成应用归一化词表（SSEHandlerMap 的契约）→ webContents.send
// 3. 凭据：v2 运行时从 ~/.config/opencode/opencode.jsonc 读 provider 配置
//    （实测 PUT /auth 写 auth.json 的方式在 v2 无效），因此 setAuth 走配置文件合并
// 4. 退出清理挂在 cleanupAll（停宿主 + 关 DB）
// 5. 各域 IPC handler 拆在 ./host/{sessionIpc,configIpc,extensionsIpc}.cjs，本文件专注宿主生命周期

const { ipcMain, BrowserWindow, app } = require('electron')
const fs = require('fs')
const path = require('path')
const opencodeConfig = require('./opencodeConfig.cjs')
const opencodeEvents = require('./opencodeEvents.cjs')
const { getDataDir } = require('./database.cjs')
const { registerSessionIpc } = require('./host/sessionIpc.cjs')
const { registerConfigIpc } = require('./host/configIpc.cjs')
const { registerExtensionsIpc } = require('./host/extensionsIpc.cjs')

// === 状态 ===
let host = null              // OpenCode SDK 实例
let hostStarting = null      // 防并发创建的 promise
let hostStartingGen = -1     // 当前 hostStarting 对应的代数
let hostGeneration = 0       // 宿主生命周期代数：stopHost / 重启递增，作废在途启动的旧实例
let restartQueue = Promise.resolve() // 串行化重启锁，避免并发配置保存交错停启
let restartingCount = 0      // 正在执行停启重启的排队深度（覆盖 stopHost 期间 host===null 的窗口）
let eventUnsub = null        // 事件订阅退订句柄（当前无人赋值，保留占位）
// 被主动停掉的宿主实例：事件流因此结束时**不能**自愈重建。
// 否则「重启宿主」和「退出应用」都会额外再起一个内核 —— 退出时进程退不掉，
// 内核库还会被第二个实例重复打开（2026-12-06 真机：点退出不生效，要再关一次）
const stoppedHosts = new WeakSet()
// 应用正在退出：之后不再创建新宿主（自愈与 IPC 触发的 ensureHost 一起封死）
let finalShutdown = false

function safeStringify(a) {
  if (typeof a === 'string') return a
  if (a instanceof Error) return a.stack || a.message
  try { return JSON.stringify(a) } catch { return String(a) }
}
let resolvedLogPath = null
function logPath() {
  if (resolvedLogPath) return resolvedLogPath
  // 与 main.cjs 一致：开发态写项目根目录（注意本文件位于 electron/services/，需上退两级），
  // 打包态优先 exe 目录，只读安装目录回退到 userData/logs
  const candidates = app.isPackaged
    ? [path.dirname(app.getPath('exe')), path.join(app.getPath('userData'), 'logs')]
    : [path.join(__dirname, '..', '..')]
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      const p = path.join(dir, 'xiake-debug.log')
      const fd = fs.openSync(p, 'a')
      fs.closeSync(fd)
      resolvedLogPath = p
      return p
    } catch {}
  }
  return null
}
function debugLog(...args) {
  const msg = args.map(safeStringify).join(' ')
  console.log(msg)
  const p = logPath()
  if (p) { try { fs.appendFileSync(p, `[${new Date().toISOString()}] ${msg}\n`) } catch {} }
}
function debugError(...args) {
  const msg = args.map(safeStringify).join(' ')
  console.error(msg)
  const p = logPath()
  if (p) { try { fs.appendFileSync(p, `[${new Date().toISOString()}] ERROR ${msg}\n`) } catch {} }
}

function emit(payload) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) {
      try { w.webContents.send('engine:event', payload) } catch (e) { debugError('engine:event emit:', e.message) }
    }
  }
}

// === 内核独立库 ===
// 内核默认把库放在 ~/.local/share/opencode/opencode.db（与官方桌面端 / CLI 共用），
// 嵌入 SDK 不传参时更是走内存库（会话与凭据都不落盘，重启即丢）。
// 这里固定用应用自己的库：与桌面端互不干扰，账号登录与凭据只属于本应用。
function kernelDbPath() {
  const dir = path.join(getDataDir(), 'opencode')
  try { fs.mkdirSync(dir, { recursive: true }) } catch (e) { debugError('[engine] 创建内核数据目录失败:', e.message) }
  return path.join(dir, 'opencode.db')
}

// 内核的 integration / provider / model 目录是异步就绪的（实测创建后 2–20s 才填充）。
// 账号相关操作必须等目录到位，否则 oauth.connect 会报 Integration not found / 500。
async function waitForKernelReady(oc, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (finalShutdown || stoppedHosts.has(oc)) return false
    try {
      const r = await oc.integration.list()
      const list = r?.data ?? r ?? []
      if (Array.isArray(list) && list.length > 0) return true
    } catch {}
    if (finalShutdown || stoppedHosts.has(oc)) return false
    await new Promise((res) => setTimeout(res, 500))
  }
  return false
}

// 账号 / 计划类凭据走应用内登录（engine:account:*）：auth.json 里的 opencode key 会让免费模型
// 报「API key 已过期」并遮蔽账号连接；opencode-go 的计划 key 同样已过期，留着只会让 Go 模型 401。
const LEGACY_ACCOUNT_INTEGRATIONS = ['opencode', 'opencode-go']
const LEGACY_IMPORT_SKIP = new Set(LEGACY_ACCOUNT_INTEGRATIONS)

// 内核首次建库时会自己把 auth.json 迁进凭据库（拦不住），其中过期的账号 / 计划 key 会
// 遮蔽账号连接、让免费模型报「API key 已过期」、让 Go 模型 401。这里只删这两类 integration
// 的 key 型凭据，应用内登录得到的 oauth 凭据保留；日志只出现 credential id，不出现密钥值。
async function pruneLegacyAccountKeys(oc) {
  let list = []
  for (let i = 0; i < 6; i++) {
    if (finalShutdown || stoppedHosts.has(oc)) return 0
    try {
      const r = await oc.credential.list()
      const arr = r?.data ?? r ?? []
      if (Array.isArray(arr) && arr.length) { list = arr; break }
    } catch (e) {
      debugError('[engine] credential.list 失败:', e.message)
    }
    if (finalShutdown || stoppedHosts.has(oc)) return 0
    await new Promise((res) => setTimeout(res, 500))
  }
  if (finalShutdown || stoppedHosts.has(oc)) return 0
  const stale = list.filter((c) => LEGACY_ACCOUNT_INTEGRATIONS.includes(c?.integrationID) && c?.value?.type === 'key')
  for (const c of stale) {
    if (finalShutdown || stoppedHosts.has(oc)) break
    try {
      await oc.credential.remove({ credentialID: c.id })
      debugLog(`[engine] 已移除过期的 ${c.integrationID} key 凭据: ${c.id}`)
    } catch (e) {
      debugError(`[engine] 移除 opencode key 凭据 ${c.id} 失败:`, e.message)
    }
  }
  return stale.length
}

// 幂等：宿主启动后台跑一次，账号 IPC 再 await 同一个 promise（避免启动被目录就绪卡住）
let prunePromise = null
function ensureLegacyAccountKeysPruned(oc) {
  if (!prunePromise) {
    prunePromise = (async () => {
      const ready = await waitForKernelReady(oc)
      if (!ready) {
        debugLog('[engine] 内核目录未在超时内就绪，跳过过期账号 key 清理')
        return 0
      }
      return pruneLegacyAccountKeys(oc)
    })().catch((e) => {
      debugError('[engine] 清理过期账号 key 凭据失败:', e.message)
      return 0
    })
  }
  return prunePromise
}

// === 凭据 / 模型参数 → opencode v2 配置文件 ===
// 合并与写盘逻辑在 opencodeConfig.cjs（纯逻辑、可单测）：jsonc-parser 只改变化的节点，用户手写注释原样保留；
// 无实际变化不写盘。返回 { ok, changed, error } —— changed=false 同时意味着「不用重启宿主」
function syncOpenCodeConfig(keys, params, modelsByProvider, opts) {
  const r = opencodeConfig.syncProviderConfig(keys, params, modelsByProvider, undefined, undefined, opts)
  if (!r.ok) debugError('[engine] opencode config sync failed:', r.error)
  else if (r.changed) debugLog(`[engine] opencode config synced (${Object.keys(keys || {}).length} provider key(s))`)
  else debugLog('[engine] opencode config 无变化，跳过写盘（保留用户注释）')
  return r
}

// 串行化重启宿主：覆盖 host 已就绪、hostStarting 在途、以及上一次重启中三种窗口，避免配置变更静默落空或交错重建
function restartHostSerialized() {
  restartingCount++
  const job = restartQueue
    .then(async () => {
      if (finalShutdown) return false
      await stopHost()
      if (finalShutdown) return false
      const res = await ensureHost()
      return !!(res && res.ok)
    })
    .finally(() => {
      restartingCount = Math.max(0, restartingCount - 1)
    })
  restartQueue = job.catch(() => {})
  return job
}

function hasActiveOrPendingHost() {
  return !!(host || hostStarting || restartingCount > 0)
}

// 配置真变了才重启宿主：内核只在启动时读 opencode.jsonc，agents / commands / 其它配置项都要重载才生效
async function restartHostIfChanged(changed) {
  if (!changed || !hasActiveOrPendingHost()) return false
  return restartHostSerialized()
}

// === 把 opencode CLI 的登录凭据（auth.json）补进 v2 凭据库 ===
async function importLegacyCredentials(oc) {
  const home = (() => { try { return app.getPath('home') } catch { return process.env.USERPROFILE || process.env.HOME || '' } })()
  const candidates = [
    process.env.XDG_DATA_HOME ? path.join(process.env.XDG_DATA_HOME, 'opencode', 'auth.json') : null,
    home ? path.join(home, '.local', 'share', 'opencode', 'auth.json') : null,
    home ? path.join(home, '.opencode', 'auth.json') : null,
  ].filter(Boolean)

  const file = candidates.find((p) => { try { return fs.existsSync(p) } catch { return false } })
  if (!file) return

  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    debugError('[engine] legacy auth.json 解析失败，跳过导入:', e.message)
    return
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return

  const existing = new Set()
  try {
    const r = await oc.credential.list()
    const list = r?.data ?? r ?? []
    for (const c of Array.isArray(list) ? list : []) existing.add(c?.integrationID)
  } catch (e) {
    debugError('[engine] credential.list 失败，跳过导入:', e.message)
    return
  }

  for (const [id, entry] of Object.entries(parsed)) {
    if (LEGACY_IMPORT_SKIP.has(id)) {
      debugLog(`[engine] legacy credential ${id} 走应用内登录，跳过补导`)
      continue
    }
    if (existing.has(id)) continue
    if (!entry || entry.type !== 'api' || typeof entry.key !== 'string' || !entry.key) {
      debugLog(`[engine] legacy credential ${id} 不是 api key 条目，跳过`)
      continue
    }
    try {
      const created = await oc.credential.create({
        integrationID: id,
        label: id,
        value: { type: 'key', key: entry.key },
      })
      const cred = created?.data ?? created
      if (cred?.id && cred.active !== true) {
        await oc.credential.activate({ credentialID: cred.id })
      }
      debugLog(`[engine] 已从 auth.json 补导凭据: ${id}`)
    } catch (e) {
      debugError(`[engine] 补导凭据 ${id} 失败:`, e.message)
    }
  }
}

async function createHost() {
  debugLog('[engine] creating OpenCode SDK host...')
  const t0 = Date.now()
  // 加载 esbuild 打包产物（opencode-dist 已 asarUnpack，从真实文件系统加载）。
  const { pathToFileURL } = require('url')
  let bundlePath = path.join(__dirname, '..', '..', 'opencode-dist', 'sdk.mjs')
  if (bundlePath.includes('app.asar') && !bundlePath.includes('app.asar.unpacked')) {
    bundlePath = bundlePath.replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked')
  }
  // photon wasm 资产走环境变量（加载器 env 优先，绕开打包后的相对解析）
  process.env.OPENCODE_PHOTON_WASM_PATH = path.join(path.dirname(bundlePath), 'photon_rs_bg.wasm')
  const mod = await import(pathToFileURL(bundlePath).href)
  const dbPath = kernelDbPath()
  const oc = await mod.OpenCode.create({ database: { path: dbPath } })
  debugLog(`[engine] OpenCode host created in ${Date.now() - t0}ms (db: ${dbPath})`)
  await importLegacyCredentials(oc)
  return oc
}

// 事件泵：必须在 ensureHost 将 host = h 赋值后启动，否则首次 subscribe 抛错时 host 仍为 null 会漏掉自愈
function startEventPump(oc) {
  ;(async () => {
    try {
      for await (const ev of oc.events.subscribe()) {
        // 单条事件翻译出错不能拖垮事件泵（否则整个宿主会被自愈逻辑重建）
        let payloads = []
        try {
          payloads = opencodeEvents.translateEvent(ev)
        } catch (e) {
          debugError('[engine] event translate error:', e.message)
        }
        for (const payload of payloads) emit(payload)
      }
      debugLog('[engine] event stream ended')
    } catch (e) {
      debugError('[engine] event stream error:', e.message)
    }
    // 只有当前活跃宿主意外断流才自愈重建，绝不误杀已切换的新宿主；走统一串行化队列避免与配置重启交错
    if (stoppedHosts.has(oc)) {
      debugLog('[engine] 事件流因主动停止而结束，不重建宿主')
      return
    }
    if (host === oc && !finalShutdown) {
      restartHostSerialized().catch((e) => debugError('[engine] 自愈重建失败:', e.message))
    }
  })()
}

async function ensureHost() {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (finalShutdown) return { ok: false, error: 'host is shutting down' }
    if (host) return { ok: true, reused: true }
    // 若当前 hostStarting 已被 stopHost() 作废（代数落后），先等它收尾再起新一轮，绝不把 superseded 当失败返给业务层
    if (hostStarting && hostStartingGen !== hostGeneration) {
      const stale = hostStarting
      try { await stale } catch {}
      continue
    }
    if (!hostStarting) {
      const gen = hostGeneration
      hostStartingGen = gen
      const starting = createHost()
        .then(async (h) => {
          if (finalShutdown || gen !== hostGeneration) {
            // 退出或创建期间被 stopHost / 重启作废：直接收掉，绝不挂载过时实例
            stoppedHosts.add(h)
            await disposeHost(h, finalShutdown ? HOST_DISPOSE_TIMEOUT_ON_QUIT_MS : HOST_DISPOSE_TIMEOUT_MS)
            return { ok: false, superseded: !finalShutdown, error: finalShutdown ? 'host is shutting down' : 'host start superseded' }
          }
          host = h
          // 确认挂载后再重置并启动后台过期 key 清理与事件泵
          prunePromise = null
          ensureLegacyAccountKeysPruned(h)
          startEventPump(h)
          return { ok: true, reused: false }
        })
        .catch((e) => { debugError('[engine] host create failed:', e.message, '\n', e.stack); throw e })
        // 置空放在最后且仅清理自己的 promise，避免清掉新一轮 ensureHost
        .finally(() => {
          if (hostStarting === starting) {
            hostStarting = null
            hostStartingGen = -1
          }
        })
      hostStarting = starting
    }
    const res = await hostStarting
    if (res?.superseded && !finalShutdown) continue
    return res
  }
  return { ok: false, error: 'host start superseded' }
}

// 用户动作类 IPC 用它取宿主：等宿主就绪（上限 30s），轮询类不许阻塞在这里
const REQUIRE_HOST_TIMEOUT_MS = 30000
async function requireHost() {
  if (host) return host
  let timer = null
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('内核宿主启动超时，请稍后再试')), REQUIRE_HOST_TIMEOUT_MS)
  })
  try {
    const r = await Promise.race([ensureHost().catch((e) => ({ ok: false, error: e.message })), guard])
    if (!r.ok) throw new Error(r.error || '内核宿主未就绪')
    if (!host) throw new Error('内核宿主启动失败')
    return host
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// 列表刷新类 IPC 用它取宿主：不主动启动宿主，正在启动/重启时最多等 5s，否则立刻抛错
const REQUIRE_HOST_LIST_TIMEOUT_MS = 5000
async function requireHostForList() {
  if (host) return host
  const deadline = Date.now() + REQUIRE_HOST_LIST_TIMEOUT_MS
  while (!host) {
    if (finalShutdown) throw new Error('内核宿主正在关闭')
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('内核宿主未就绪')
    const pending = hostStarting ? hostStarting : (restartingCount > 0 ? restartQueue : null)
    if (!pending) throw new Error('内核宿主未就绪')
    let timer = null
    const guard = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('内核宿主未就绪')), remaining)
    })
    try {
      const r = await Promise.race([
        pending.catch((e) => ({ ok: false, error: e?.message || String(e) })),
        guard,
      ])
      if (host) return host
      if (r && r.superseded) continue
      if (hostStarting || restartingCount > 0) continue
      throw new Error((r && r.error) || '内核宿主未就绪')
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  return host
}

// 内核 dispose 实测稳定不返回（卡在释放 fiber / 插件 / MCP 连接），必须带超时上限
const HOST_DISPOSE_TIMEOUT_MS = 2000
const HOST_DISPOSE_TIMEOUT_ON_QUIT_MS = 200

async function disposeHost(h, timeoutMs = HOST_DISPOSE_TIMEOUT_MS) {
  const fn = typeof h[Symbol.asyncDispose] === 'function'
    ? h[Symbol.asyncDispose]
    : (typeof h.dispose === 'function' ? h.dispose : null)
  if (!fn) return
  const started = Date.now()
  let timer = null
  try {
    const timedOut = await Promise.race([
      Promise.resolve().then(() => fn.call(h)).then(() => false, (e) => {
        debugError('[engine] 宿主 dispose 出错:', e?.message || e)
        return false
      }),
      new Promise((resolve) => { timer = setTimeout(() => resolve(true), timeoutMs) }),
    ])
    if (timedOut) {
      debugError(`[engine] 宿主 dispose 未在 ${timeoutMs}ms 内返回（内核释放 fiber / 插件 / MCP 连接时卡住），继续`)
    } else {
      debugLog(`[engine] OpenCode host stopped in ${Date.now() - started}ms`)
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function stopHost(opts) {
  hostGeneration++
  eventUnsub?.()
  eventUnsub = null
  const h = host
  host = null
  if (h) {
    stoppedHosts.add(h)
    await disposeHost(h, opts?.timeoutMs)
  }
  if (hostStarting) {
    const inflight = hostStarting
    try { await inflight } catch {}
  }
}

// 应用退出专用：停宿主 + 封死后续重建
async function shutdown() {
  finalShutdown = true
  await stopHost({ timeoutMs: HOST_DISPOSE_TIMEOUT_ON_QUIT_MS })
  if (hostStarting) {
    try { await hostStarting } catch {}
  }
}

// === IPC 注册 ===

function register() {
  ipcMain.handle('engine:ensureHost', async () => {
    try {
      const r = await ensureHost()
      return { ...r, running: !!host }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:stopHost', async () => { await stopHost(); return { ok: true } })

  const ctx = {
    ipcMain,
    getHost: () => host,
    requireHost,
    requireHostForList,
    ensureHost,
    stopHost,
    hasActiveOrPendingHost,
    restartHostSerialized,
    restartHostIfChanged,
    waitForKernelReady,
    ensureLegacyAccountKeysPruned,
    syncOpenCodeConfig,
    debugLog,
    debugError,
  }

  registerSessionIpc(ctx)
  registerConfigIpc(ctx)
  registerExtensionsIpc(ctx)
}

module.exports = { register, ensureHost, stopHost, shutdown, syncOpenCodeConfig }
