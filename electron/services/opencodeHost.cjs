// OpenCode v2 内核宿主（主进程）
// @opencode/sdk 进程内嵌入：无端口、无子进程，事件经 IPC 桥接到渲染层。
//
// 架构要点：
// 1. SDK 是 ESM-only，主进程是 CJS —— 通过动态 import() 加载
// 2. 事件泵：v2 事件 → 翻译成应用归一化词表（SSEHandlerMap 的契约）→ webContents.send
// 3. 凭据：v2 运行时从 ~/.config/opencode/opencode.jsonc 读 provider 配置
//    （实测 PUT /auth 写 auth.json 的方式在 v2 无效），因此 setAuth 走配置文件合并
// 4. 退出清理挂在 cleanupAll（停宿主 + 关 DB）

const { ipcMain, BrowserWindow, app } = require('electron')
const fs = require('fs')
const path = require('path')
const mcpConfig = require('./mcpConfig.cjs')
const opencodeConfig = require('./opencodeConfig.cjs')
const opencodeEvents = require('./opencodeEvents.cjs')
const { getDataDir } = require('./database.cjs')

// === 状态 ===
let host = null              // OpenCode SDK 实例
let hostStarting = null      // 防并发创建的 promise
let hostStartingGen = -1     // 当前 hostStarting 对应的代数
let hostGeneration = 0       // 宿主生命周期代数：stopHost / 重启递增，作废在途启动的旧实例
let restartQueue = Promise.resolve() // 串行化重启锁，避免并发配置保存交错停启
let restartingCount = 0      // 正在执行停启重启的排队深度（覆盖 stopHost 期间 host===null 的窗口）
let eventUnsub = null      // 事件订阅退订句柄（当前无人赋值，保留占位）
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
function isRecord(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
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

// === v2 事件 → 应用归一化词表 ===
// 翻译逻辑在 opencodeEvents.cjs（纯逻辑、可单测）：只转发信号类事件（收尾 / 失败 / 权限 / 重命名 / 删除），
// 消息内容由渲染层轮询 message.list 取得 —— 两条路不走同一种内容，避免重复出文出卡

// === 宿主生命周期 ===

// === 把 opencode CLI 的登录凭据（auth.json）补进 v2 凭据库 ===
// v2 只在数据库迁移时导入一次 auth.json；用户之后才 `opencode auth login` 的 Key 永远进不来，
// 于是宿主拿不到账号凭据：Go 计划这类 Provider 整个不出现，免费模型也只能用匿名 public key
// （额度极小，直连上游会 429 FreeUsageLimitError）。这里在宿主创建后做一次幂等补导：
// 已在凭据库里的 integration 不动，只补缺失的；只处理 type=api 的条目；日志里只出现 id，不出现密钥值。
// 账号 / 计划类凭据走应用内登录（engine:account:*）：auth.json 里的 opencode key 会让免费模型
// 报「API key 已过期」并遮蔽账号连接；opencode-go 的计划 key 同样已过期（账号也没有 Go 订阅），
// 留着只会让 Go 模型 401 —— 两者一律不补导。
const LEGACY_ACCOUNT_INTEGRATIONS = ['opencode', 'opencode-go']
const LEGACY_IMPORT_SKIP = new Set(LEGACY_ACCOUNT_INTEGRATIONS)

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

  let existing = new Set()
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
  // 不直接动态 import('@opencode/sdk')：asar 内 ESM 动态加载有已知缺陷 + 新 V8 语法
  // 兼容问题，esbuild 打包（语法降级 + 单文件）一次性绕开两者。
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
    // 流结束有两种：主动停止（重启宿主 / 退出应用）与崩溃。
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

// 用户动作类 IPC 用它取宿主。
//
// 宿主是**异步**启动的：应用一启动界面就能点，而 ensureHost 还在跑 —— 这时直接用
// host 会抛 'host not running'，新建对话 / 读项目会静默失败
// （2026-12-11 真机：新建的对话列表里不出现，紧接着发的消息被送进上一条对话）。
// 这里等宿主起来；起不来就抛错，让渲染层拿到真实原因而不是静默失败。
//
// 只给「用户动作」用（新建 / 读列表）；轮询类 handler 不许阻塞在宿主启动上。
const REQUIRE_HOST_TIMEOUT_MS = 30000
async function requireHost() {
  if (host) return host
  let timer = null
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('内核宿主启动超时，请稍后再试')), REQUIRE_HOST_TIMEOUT_MS)
  })
  try {
    // ensureHost 的失败也要接住：race 被超时抢先后，它再失败就是无人接手的 rejection
    const r = await Promise.race([ensureHost().catch((e) => ({ ok: false, error: e.message })), guard])
    if (!r.ok) throw new Error(r.error || '内核宿主未就绪')
    if (!host) throw new Error('内核宿主启动失败')
    return host
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// 列表刷新类 IPC 用它取宿主 —— 与 requireHost 的区别是**不主动启动宿主**。
//
// 界面可以先用旧数据，刷新失败不该把界面卡住。改动前 session:list / project:list
// 都是「host 不在就立刻抛」，被 ffb226d 换成 requireHost 后最多要等 30 秒 ——
// 一次刷新失败就把界面钉住半分钟，而它拿到的数据本来只是「刷新一下」。
//
// 三种情况：
//   宿主已在              → 直接查
//   宿主正在启动 / 自愈重建 → 等它，但上限 5 秒（覆盖启动窗口与自愈窗口）
//   都没有                → 立刻抛错：渲染层保留上一次的列表 / 降级到本地清单
//
// 启动路径不靠这里：渲染层 connect() → engine:ensureHost → ensureHost()，
// 列表 handler 不负责把宿主拉起来。
const REQUIRE_HOST_LIST_TIMEOUT_MS = 5000
async function requireHostForList() {
  if (host) return host
  const deadline = Date.now() + REQUIRE_HOST_LIST_TIMEOUT_MS
  while (!host) {
    if (finalShutdown) throw new Error('内核宿主正在关闭')
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('内核宿主未就绪')
    // 同步取引用：同时覆盖「正在启动（hostStarting）」与「正在停启重启（restartingCount > 0，含 stopHost 2s 窗口）」
    // 既无启动也无重启时立刻抛错，绝不主动启动宿主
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
      // 若本次等待的是被 stopHost() 作废的旧启动（superseded）或一轮排队重启，且仍有后续启动/重启在途，继续等剩余时间
      if (r && r.superseded) continue
      if (hostStarting || restartingCount > 0) continue
      throw new Error((r && r.error) || '内核宿主未就绪')
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  return host
}

// 内核 dispose（= host.close）要释放 router / Location / fiber / 插件 / MCP 连接，
// 真机 2026-12-06 复现：dispose **偶发不返回**（事件流已结束、宿主仍占着库）。
// 不设上限的话：退出被 cleanupAll 拖住（靠外层 3 秒兜底才退），
// 重启宿主（MCP 保存 / 插件启用 / 模型切换）更是让 IPC 永久挂住。
const HOST_DISPOSE_TIMEOUT_MS = 2000
// 退出路径专用上限：dispose 实测稳定不返回，退出时只给很短的宽限，超时就硬退（主进程收尾后 app.exit）。
// 重启宿主（stopHost）仍用 2 秒，避免自愈 / 重启时新旧宿主互相踩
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
      // 无论超时与否都要挂上 rejection 处理，否则超时后 dispose 的报错会变成 unhandledRejection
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
  // 递增代数：即使 host 尚未落地（正在 hostStarting 中），落地后也会立刻被作废并 dispose
  hostGeneration++
  eventUnsub?.()
  eventUnsub = null
  const h = host
  host = null
  if (h) {
    // 先登记再 dispose：dispose 会让事件流结束，事件泵据此判断「这是主动停止」
    stoppedHosts.add(h)
    await disposeHost(h, opts?.timeoutMs)
  }
  if (hostStarting) {
    const inflight = hostStarting
    try { await inflight } catch {}
  }
}

// 应用退出专用：停宿主 + 封死后续重建。
// 退出流程里再起一个内核只会让进程退不掉（cleanupAll 之后的 app.quit 会被拖住）
async function shutdown() {
  finalShutdown = true
  // 退出只给 200ms 宽限：dispose 稳定不返回，等满 2 秒就是用户感知的「退出卡一会」
  await stopHost({ timeoutMs: HOST_DISPOSE_TIMEOUT_ON_QUIT_MS })
  // 创建中的实例：等它落地（落地后由 ensureHost 的 finalShutdown 分支直接收掉）
  if (hostStarting) {
    try { await hostStarting } catch {}
  }
}

// 表单报错的分类（渲染层据此决定「收起卡片并轻提示」还是「保留卡片标红」）：
// 内核的 TaggedError 带 _tag（Form.AlreadySettledError 等），IPC 序列化会丢 name，所以在这里先归类
function classifyFormError(e) {
  const tag = String(e?._tag || e?.name || (e && e.constructor && e.constructor.name) || '')
  const msg = String(e?.message || e || '')
  if (/AlreadySettled/i.test(tag)) return 'already_settled'
  if (/NotFound/i.test(tag)) return 'not_found'
  if (/InvalidAnswer/i.test(tag)) return 'invalid_answer'
  if (/already settled/i.test(msg)) return 'already_settled'
  if (/^Form not found/i.test(msg)) return 'not_found'
  if (/form field|Missing required form|Invalid option|Expected /i.test(msg)) return 'invalid_answer'
  return 'error'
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

  ipcMain.handle('engine:session:list', async (_e, opts) => {
    // 宿主没起来 / 查询出错都必须**抛错**，不能返回空数组：
    // 渲染层把 [] 当成「真的没有会话」，会把侧栏清成「暂无对话」（2026-12-06 回归）
    // 列表刷新类：不主动启动宿主（启动由 engine:ensureHost 负责），
    // 宿主正在启动就短等它（≤5s），没有就立刻抛错 —— 渲染层保留上一次的列表
    const oc = await requireHostForList()
    // archived 过滤交给内核；parentID: 'null' 只要根会话（子代理会话不进主列表）。
    // 内核默认只返回最新 50 条，必须按 cursor 翻页，否则项目计数会随新会话漂移。
    // 游标自带上一页的过滤条件，但**不带 limit** —— 每页都要显式传，否则第 2 页起退回 50 条
    try {
      const first = await oc.session.list({ ...(opts || {}), parentID: 'null', limit: 200 })
      const all = [...(first.data ?? first ?? [])]
      let cursor = first.cursor?.next
      let guard = 0
      while (cursor && guard < 50) {
        const page = await oc.session.list({ ...(opts || {}), parentID: 'null', limit: 200, cursor })
        const items = page.data ?? page ?? []
        if (!items.length) break
        all.push(...items)
        cursor = page.cursor?.next
        guard++
      }
      // 翻页边界理论上不重复，防一手
      const seen = new Set()
      return all.filter((s) => {
        if (!s?.id || seen.has(s.id)) return false
        seen.add(s.id)
        return true
      })
    } catch (e) {
      debugError('[engine] session.list failed:', e.message)
      throw e
    }
  })

  // 会话改动（session.diff）：返回 [{ file, patch, additions, deletions, status, more? }]
  ipcMain.handle('engine:session:diff', async (_e, args) => {
    if (!host) return []
    const { sessionID, from, to, context } = args ?? {}
    if (!sessionID) return []
    try {
      const r = await host.session.diff({ sessionID, from, to, context })
      return r?.data ?? r ?? []
    } catch (e) {
      debugError('[engine] session.diff failed:', e.message)
      return []
    }
  })

  // 「始终允许」落地的已保存授权（permission.saved.*）
  ipcMain.handle('engine:permission:saved:list', async () => {
    if (!host) return { ok: false, error: 'host not running' }
    try {
      const r = await host.permission.saved.list()
      return { ok: true, data: r?.data ?? r ?? [] }
    } catch (e) {
      debugError('[engine] permission.saved.list failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:permission:saved:remove', async (_e, id) => {
    if (!host) return { ok: false, error: 'host not running' }
    if (!id) return { ok: false, error: 'missing id' }
    try {
      await host.permission.saved.remove({ id })
      return { ok: true }
    } catch (e) {
      debugError('[engine] permission.saved.remove failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:session:create', async (_e, opts) => {
    // 宿主是异步启动的：界面能比内核先点到这里，等它起来再建会话，
    // 否则新建会静默失败（列表里不出现新会话，紧接着的消息被送进上一条对话）
    const oc = await requireHost()
    // location.directory：项目 = 工作目录。带上它，会话从出生就绑在项目目录上（cwd 决定工具作用域）
    const input = { title: opts?.title, parentID: opts?.parentID }
    if (opts?.directory) input.location = { directory: opts.directory }
    const r = await oc.session.create(input)
    const s = r.data ?? r
    return s
  })

  // 把已有会话挪到另一个项目目录：内核记录 location-switched，后续工具调用用新 cwd
  ipcMain.handle('engine:session:move', async (_e, args) => {
    if (!host) return { ok: false, error: 'host not running' }
    const { sessionID, directory } = args ?? {}
    if (!sessionID || !directory) return { ok: false, error: 'missing sessionID or directory' }
    try {
      await host.session.move({ sessionID, directory })
      return { ok: true }
    } catch (e) {
      debugError('[engine] session.move failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // 内核项目目录（真实工作区，来源是内核 project 表，不是渲染层自己记的名单）
  ipcMain.handle('engine:project:list', async () => {
    // 宿主没起来就在这里抛错，**不**吞成 { ok:false, data:[] }：
    // 渲染层拿到空数组会当成「真的没有项目」，把侧栏的项目清掉。
    // 列表刷新类：不主动启动宿主，宿主没在启动就立刻抛错（渲染层降级到本地清单）
    const oc = await requireHostForList()
    try {
      const r = await oc.project.list({})
      return { ok: true, data: r?.data ?? r ?? [] }
    } catch (e) {
      debugError('[engine] project.list failed:', e.message)
      return { ok: false, data: [], error: e.message }
    }
  })

  ipcMain.handle('engine:project:update', async (_e, args) => {
    if (!host) return { ok: false, error: 'host not running' }
    const { projectID, name } = args ?? {}
    if (!projectID) return { ok: false, error: 'missing projectID' }
    try {
      const payload = { projectID }
      if (name !== undefined) payload.name = name
      const r = await host.project.update(payload)
      return { ok: true, data: r?.data ?? r ?? null }
    } catch (e) {
      debugError('[engine] project.update failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:session:get', async (_e, sessionID) => {
    if (!host) throw new Error('host not running')
    const r = await host.session.get({ sessionID })
    return r.data ?? r
  })

  ipcMain.handle('engine:session:update', async (_e, sessionID, data) => {
    const oc = host
    if (!oc) throw new Error('host not running')
    // v2 的 session.update 没有返回值（契约是 void）：对 undefined 取 .data 会让重命名必报 TypeError
    // （历史缺陷），所以写完回读一次，把最新信息交给渲染层
    await oc.session.update({ sessionID, ...data })
    const r = await oc.session.get({ sessionID })
    return r.data ?? r
  })

  ipcMain.handle('engine:session:delete', async (_e, sessionID) => {
    if (!host) throw new Error('host not running')
    await host.session.remove({ sessionID })
    return { ok: true }
  })

  ipcMain.handle('engine:session:prompt', async (_e, args) => {
    const oc = host
    if (!oc) throw new Error('host not running')
    const { sessionID, text, files, model, skills, delivery } = args ?? {}
    // v2 的模型选择在会话上（prompt 不带 model 参数）——模型变化时先 switchModel。
    // switchModel 的 model 形状 = { providerID, id }（实测探针确认，modelID 键名会报 Missing key）
    if (model?.providerID && model?.modelID) {
      try {
        await oc.session.switchModel({ sessionID, model: { providerID: model.providerID, id: model.modelID } })
      } catch (e) {
        debugLog(`[engine] switchModel fallback (${e.message})`)
      }
    }
    // files 直传 SDK（PromptInput.files：{ uri, name? }，uri 支持 file: / data: URL，单个上限 20MB）
    // skills 是输入框 @ 提及的技能（PromptInput.skills：{ id, mention? }）
    const payload = { sessionID, text }
    if (files?.length) payload.files = files
    if (skills?.length) payload.skills = skills
    // 消息排队：'queue' 表示当前这一轮跑完再发；非法值不透传，避免把脏参数交给内核
    if (delivery === 'queue' || delivery === 'steer') payload.delivery = delivery
    const r = await oc.session.prompt(payload)
    return r.data ?? r
  })

  ipcMain.handle('engine:session:abort', async (_e, sessionID) => {
    if (!host) throw new Error('host not running')
    await host.session.interrupt({ sessionID })
    return { ok: true }
  })

  // 消息队列（排队中的消息）：列表刷新类 —— 不主动启动宿主，宿主没就绪就抛，渲染层保留上一次结果
  ipcMain.handle('engine:session:inbox:list', async (_e, sessionID) => {
    const oc = await requireHostForList()
    const items = await oc.session.inbox.list({ sessionID })
    // 与 engine:session:list 同口径：兼容 SDK 直接返回数组与包一层 { data } 两种形状
    return items?.data ?? items ?? []
  })

  // 取消排队：用户动作类里「不等宿主」的那一档（与 permission:reply 一致）
  ipcMain.handle('engine:session:inbox:cancel', async (_e, args) => {
    if (!host) return { ok: false, error: 'host not running' }
    try {
      await host.session.inbox.cancel({ sessionID: args?.sessionID, inboxID: args?.inboxID })
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 检查点回滚（session.revert.*）：用户动作类 —— 点一下就要结果，等宿主就绪。
  // 三个方法都要求会话 idle，忙时内核回 BusyError —— 原样抛给渲染层，由界面提示，不要吞
  ipcMain.handle('engine:session:revert:stage', async (_e, args) => {
    const oc = await requireHost()
    const r = await oc.session.revert.stage({
      sessionID: args?.sessionID,
      messageID: args?.messageID,
      files: args?.files,
    })
    return r?.data ?? r ?? null
  })

  ipcMain.handle('engine:session:revert:clear', async (_e, sessionID) => {
    const oc = await requireHost()
    await oc.session.revert.clear({ sessionID })
    return { ok: true }
  })

  ipcMain.handle('engine:session:revert:commit', async (_e, sessionID) => {
    const oc = await requireHost()
    await oc.session.revert.commit({ sessionID })
    return { ok: true }
  })

  // 提问表单（session.form.*）：模型调 question 工具时内核先建表单、等答案（Deferred.await）——
  // 这一轮在答完之前一直是忙态。list 走列表刷新档（不主动起宿主，失败渲染层保留旧值）；
  // get / reply / cancel 走用户动作档（点一下就要结果），错误分类后返回给渲染层分流
  ipcMain.handle('engine:session:form:list', async (_e, sessionID) => {
    const oc = await requireHostForList()
    const r = await oc.session.form.list({ sessionID })
    return r?.data ?? r ?? []
  })

  ipcMain.handle('engine:session:form:get', async (_e, args) => {
    const oc = await requireHost()
    const r = await oc.session.form.get({ sessionID: args?.sessionID, formID: args?.formID })
    return r?.data ?? r ?? null
  })

  ipcMain.handle('engine:session:form:reply', async (_e, args) => {
    try {
      const oc = await requireHost()
      await oc.session.form.reply({
        sessionID: args?.sessionID,
        formID: args?.formID,
        answer: args?.answer ?? {},
      })
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e?.message || String(e), code: classifyFormError(e) }
    }
  })

  ipcMain.handle('engine:session:form:cancel', async (_e, args) => {
    try {
      const oc = await requireHost()
      const input = { sessionID: args?.sessionID, formID: args?.formID }
      if (typeof args?.message === 'string' && args.message) input.message = args.message
      await oc.session.form.cancel(input)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e?.message || String(e), code: classifyFormError(e) }
    }
  })

  // tail：只要最新 N 条。内核 message.list 默认只返回最新 50 条（DefaultMessagesLimit=50），
  // 打开长会话全量读取时走列表刷新档（宿主重启中短等、不可用则抛错由前端保留缓存，绝不返回 [] 清空当前对话）；
  // 轮询传 tail 只取最新 N 条，宿主未就绪直接返空不阻塞
  ipcMain.handle('engine:session:messages', async (_e, sessionID, opts) => {
    const tail = Number.isFinite(opts?.tail) && opts.tail > 0 ? Math.floor(opts.tail) : undefined
    if (tail) {
      const oc = host
      if (!oc) return []
      const r = await oc.message.list({ sessionID, order: 'desc', limit: tail })
      return r.data ?? r ?? []
    }
    const oc = await requireHostForList()
    const all = []
    const seen = new Set()
    let cursor
    for (let page = 0; page < 50; page++) {
      const input = cursor ? { sessionID, cursor, limit: 200 } : { sessionID, limit: 200 }
      const r = await oc.message.list(input)
      const items = r?.data ?? (Array.isArray(r) ? r : [])
      for (const it of items) {
        const id = it?.id
        if (id && seen.has(id)) continue
        if (id) seen.add(id)
        all.push(it)
      }
      const next = r?.cursor?.next
      if (!next || !items.length) break
      cursor = next
    }
    return all
  })

  ipcMain.handle('engine:skills', async () => {
    if (!host) return []
    const r = await host.skill.list()
    return r.data ?? r ?? []
  })

  ipcMain.handle('engine:providers', async () => {
    if (!host) return []
    // 实测 v2 的 provider.list / model.list 不含已配置目录（恒为空数组），
    // 已配置 Provider 目录从 config 文档流汇总（config.get 返回 [{ path, info }]，
    // provider 信息分散在 info.provider / info.providers 两处写法里）
    try {
      const r = await host.config.get()
      const docs = Array.isArray(r) ? r : (r?.data ?? [])
      const seen = new Map()
      for (const doc of docs) {
        const sources = [doc?.info?.provider, doc?.info?.providers]
        for (const src of sources) {
          if (!src || typeof src !== 'object') continue
          for (const [id, def] of Object.entries(src)) {
            if (!def || typeof def !== 'object') continue
            const entry = seen.get(id) ?? { id, name: def.name ?? id, models: {} }
            if (def.name && entry.name === id) entry.name = def.name
            for (const [mid, mdef] of Object.entries(def.models ?? {})) {
              entry.models[mid] = { id: mid, name: (mdef && mdef.name) || mid, providerID: id }
            }
            seen.set(id, entry)
          }
        }
      }
      return [...seen.values()].map(p => ({ id: p.id, name: p.name, type: 'openai-compatible', models: Object.values(p.models) }))
    } catch (e) {
      debugError('[engine] providers from config failed:', e.message)
      return []
    }
  })

  // 内核自带目录：opencode 官方端点的免费模型只在 model.list 里，
  // 配置流（config.get）读不到 —— 没有 Key 时内核会自动启用它并关掉收费模型
  ipcMain.handle('engine:models', async () => {
    if (!host) return []
    try {
      const r = await host.model.list()
      const list = r?.data ?? r ?? []
      return Array.isArray(list) ? list : []
    } catch (e) {
      debugError('[engine] model.list failed:', e.message)
      return []
    }
  })

  ipcMain.handle('engine:modelDefault', async () => {
    if (!host) return null
    try {
      const r = await host.model.default()
      return r?.data ?? r ?? null
    } catch (e) {
      debugError('[engine] model.default failed:', e.message)
      return null
    }
  })

  ipcMain.handle('engine:agents', async () => {
    if (!host) return []
    try {
      const r = await host.agent.list()
      const list = r?.data ?? r ?? []
      return Array.isArray(list) ? list : []
    } catch (e) {
      debugError('[engine] agent.list failed:', e.message)
      return []
    }
  })

  ipcMain.handle('engine:commands', async () => {
    if (!host) return []
    try {
      const r = await host.command.list()
      const list = r?.data ?? r ?? []
      return Array.isArray(list) ? list : []
    } catch (e) {
      debugError('[engine] command.list failed:', e.message)
      return []
    }
  })

  ipcMain.handle('engine:sessionCompact', async (_e, sessionID) => {
    if (!host) return { ok: false, error: 'host not running' }
    try {
      const r = await host.session.compact({ sessionID })
      return { ok: true, data: r?.data ?? r ?? null }
    } catch (e) {
      debugError('[engine] session.compact failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:sessionFork', async (_e, sessionID) => {
    if (!host) return { ok: false, error: 'host not running' }
    try {
      const r = await host.session.fork({ sessionID })
      return { ok: true, data: r?.data ?? r ?? null }
    } catch (e) {
      debugError('[engine] session.fork failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:switchAgent', async (_e, sessionID, agent) => {
    if (!host) return { ok: false, error: 'host not running' }
    try {
      await host.session.switchAgent({ sessionID, agent })
      return { ok: true }
    } catch (e) {
      debugError('[engine] session.switchAgent failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // 内核命令（command.list 里的 /init、/review 等）：走 session.command，
  // 它和 prompt 一样会起一轮执行，渲染层需要在调用后自己开始轮询回放
  ipcMain.handle('engine:sessionCommand', async (_e, args) => {
    if (!host) return { ok: false, error: 'host not running' }
    const { sessionID, name, text } = args ?? {}
    if (!sessionID || !name) return { ok: false, error: 'missing sessionID or name' }
    try {
      await host.session.command({ sessionID, name, text: text ?? '' })
      return { ok: true }
    } catch (e) {
      debugError('[engine] session.command failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:permission:reply', async (_e, args) => {
    if (!host) throw new Error('host not running')
    const { sessionID, requestID, reply, message } = args ?? {}
    // v2 的答复字段名是 decision（不是 reply）—— 名字对不上会被 SDK 的入参校验拒掉
    await host.permission.reply({ sessionID, requestID, decision: reply, message })
    return { ok: true }
  })

  // === MCP 服务器（opencode.jsonc 的 mcp 字段）===
  // 读写走 mcpConfig（保留用户手写注释）；配置真变了才重启宿主，让内核重新加载 MCP
  ipcMain.handle('engine:mcp:list', async () => {
    try {
      return Object.assign({ ok: true }, mcpConfig.readSnapshot())
    } catch (e) {
      debugError('[engine] mcp list failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:mcp:save', async (_e, input) => {
    try {
      const hadHost = hasActiveOrPendingHost()
      const r = mcpConfig.saveServer(input || {})
      if (!r.ok) return r
      const restarted = r.changed && hadHost ? await restartHostSerialized() : false
      return { ok: true, changed: !!r.changed, restarted }
    } catch (e) {
      debugError('[engine] mcp save failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:mcp:remove', async (_e, name) => {
    try {
      const hadHost = hasActiveOrPendingHost()
      const r = mcpConfig.removeServer(name)
      if (!r.ok) return r
      const restarted = r.changed && hadHost ? await restartHostSerialized() : false
      return { ok: true, changed: !!r.changed, restarted }
    } catch (e) {
      debugError('[engine] mcp remove failed:', e.message)
      return { ok: false, error: e.message }
    }
  })
  // === OpenCode 账号（device 登录）===
  // 账号连接决定免费模型走账号额度还是匿名 public key；凭据只落在应用自己的内核库里。
  const OPENCODE_INTEGRATION = 'opencode'

  async function opencodeCredential(oc) {
    const r = await oc.credential.list()
    const list = r?.data ?? r ?? []
    return (Array.isArray(list) ? list : []).find((c) => c?.integrationID === OPENCODE_INTEGRATION && c?.active !== false) ?? null
  }

  ipcMain.handle('engine:account:status', async () => {
    const oc = host
    if (!oc) return { ok: false, error: 'host not running' }
    try {
      await ensureLegacyAccountKeysPruned(oc)
      const cred = await opencodeCredential(oc)
      return { ok: true, connected: !!cred, type: cred?.value?.type ?? null, label: cred?.label ?? null }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:account:login:start', async () => {
    const oc = host
    if (!oc) return { ok: false, error: 'host not running' }
    try {
      const ready = await waitForKernelReady(oc)
      if (!ready) return { ok: false, error: '内核目录尚未就绪，请稍后重试' }
      const r = await oc.integration.oauth.connect({
        integrationID: OPENCODE_INTEGRATION,
        methodID: 'device',
        label: 'Default',
      })
      const a = r?.data ?? r
      return {
        ok: true,
        attemptID: a?.attemptID,
        url: a?.url,
        instructions: a?.instructions ?? '',
        expires: a?.time?.expires ?? null,
      }
    } catch (e) {
      debugError('[engine] account login start failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:account:login:status', async (_e, attemptID) => {
    const oc = host
    if (!oc) return { ok: false, error: 'host not running' }
    if (!attemptID) return { ok: false, error: 'missing attemptID' }
    try {
      const r = await oc.integration.oauth.status({ integrationID: OPENCODE_INTEGRATION, attemptID })
      const s = r?.data ?? r
      return { ok: true, status: s?.status ?? 'pending', message: s?.message ?? null }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:account:login:cancel', async (_e, attemptID) => {
    const oc = host
    if (!oc) return { ok: false, error: 'host not running' }
    if (!attemptID) return { ok: false, error: 'missing attemptID' }
    try {
      await oc.integration.oauth.cancel({ integrationID: OPENCODE_INTEGRATION, attemptID })
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:account:logout', async () => {
    const oc = host
    if (!oc) return { ok: false, error: 'host not running' }
    try {
      const r = await oc.credential.list()
      const list = r?.data ?? r ?? []
      const mine = (Array.isArray(list) ? list : []).filter((c) => c?.integrationID === OPENCODE_INTEGRATION)
      for (const c of mine) {
        try {
          await oc.credential.remove({ credentialID: c.id })
        } catch (e) {
          debugError(`[engine] 移除 opencode 凭据 ${c.id} 失败:`, e.message)
        }
      }
      debugLog(`[engine] 已退出 OpenCode 账号（移除 ${mine.length} 条凭据）`)
      return { ok: true, removed: mine.length }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })

  function readKeysWithStatus() {
    try {
      const res = require('./secret.cjs').getAllApiKeysWithStatus()
      return { ok: true, keys: res.keys, failedProviders: res.failedProviders }
    } catch (e) {
      // 读库异常绝不能返回空对象去同步，否则 planConfig 会把所有已托管 provider 当成已删除而清空 opencode.jsonc
      debugError('[engine] 读取加密 API Key 失败，中止同步以保护现有配置:', e?.message || e)
      return { ok: false, keys: {}, failedProviders: [], error: e?.message || String(e) }
    }
  }

  ipcMain.handle('engine:setAuth', async (_e, providerID, apiKey) => {
    // 借 secret 的解密存量合并（含本次传入的），写入 opencode v2 配置并重建宿主
    const stored = readKeysWithStatus()
    if (!stored.ok) return { ok: false, error: '读取本地加密凭据失败：' + stored.error }
    const keys = { ...stored.keys }
    if (providerID && apiKey) keys[providerID] = apiKey
    // 配置真有变化才重启宿主——重复 setAuth（双连接触发）不再制造重启竞态
    const r = syncOpenCodeConfig(keys, undefined, undefined, { skipRemoveProviders: stored.failedProviders })
    if (!r.ok) return { ok: false, error: r.error }
    await restartHostIfChanged(r.changed)
    return { ok: true }
  })

  // 批量同步全部 Key：启动时一次写盘即可。
  // 原先渲染层对每个 Provider 各调一次 setAuth，而 setAuth 每次都要
  // 解密 secret 里的全部 Key + 读写一遍 opencode.jsonc —— N 个 Provider
  // 就是 N 轮解密 + N 次文件读写，启动白白多花几百毫秒。
  ipcMain.handle('engine:syncKeys', async (_e, payload) => {
    // 与 secret 存量合并：逐个 setAuth 走的也是「存量 + 本次传入」，
    // known 集合必须一致 —— planConfig 会把「managed 里但不在 known 里」的 provider
    // 当成已删除而摘掉 apiKey，集合窄了就等于误删用户的配置。
    const stored = readKeysWithStatus()
    if (!stored.ok) return { ok: false, error: '读取本地加密凭据失败：' + stored.error }
    const keys = { ...stored.keys }
    if (payload && typeof payload === 'object') {
      for (const [providerID, apiKey] of Object.entries(payload)) {
        if (typeof apiKey === 'string' && apiKey.trim()) keys[providerID] = apiKey
      }
    }
    const r = syncOpenCodeConfig(keys, undefined, undefined, { skipRemoveProviders: stored.failedProviders })
    if (!r.ok) return { ok: false, error: r.error }
    await restartHostIfChanged(r.changed)
    return { ok: true }
  })

  ipcMain.handle('engine:sync-config', async (_e, payload) => {
    // 参数面板 → 内核配置：keys + params 一起合并进 opencode.jsonc，重启宿主生效
    const { params, modelsByProvider } = payload ?? {}
    const stored = readKeysWithStatus()
    if (!stored.ok) return { ok: false, error: '读取本地加密凭据失败：' + stored.error }
    const r = syncOpenCodeConfig(stored.keys, params, modelsByProvider, { skipRemoveProviders: stored.failedProviders })
    if (!r.ok) return { ok: false, error: r.error }
    await restartHostIfChanged(r.changed)
    return { ok: true }
  })

  // === 内核配置（opencode.jsonc）通用读写 ===
  // agents / commands 与其它根键都落在这一份文件里；写入走 opencodeConfig（只改目标节点、
  // 保留用户手写注释、语义无变化不落盘）。配置真变了才重启宿主。
  ipcMain.handle('engine:config:read', async () => {
    try {
      return Object.assign({ ok: true }, opencodeConfig.readSnapshot())
    } catch (e) {
      debugError('[engine] config read failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:config:write', async (_e, payload) => {
    try {
      const text = typeof payload?.text === 'string' ? payload.text : ''
      const r = opencodeConfig.writeText(text)
      if (!r.ok) return { ok: false, error: r.error }
      const restarted = await restartHostIfChanged(r.changed)
      return { ok: true, changed: !!r.changed, restarted }
    } catch (e) {
      debugError('[engine] config write failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // 自定义 Agent：agents.<name>（内核 v2 schema 的键是复数）
  ipcMain.handle('engine:config:agent:save', async (_e, input) => {
    try {
      const snap = opencodeConfig.readSnapshot()
      const name = typeof input?.name === 'string' ? input.name.trim() : ''
      const container = isRecord(snap.data?.agents) ? snap.data.agents : {}
      const built = opencodeConfig.buildAgentEntry(container[name], input || {})
      if (built.error) return { ok: false, error: built.error }
      const r = opencodeConfig.setNode(['agents', built.name], built.entry)
      if (!r.ok) return { ok: false, error: r.error }
      const restarted = await restartHostIfChanged(r.changed)
      return { ok: true, changed: !!r.changed, restarted }
    } catch (e) {
      debugError('[engine] agent save failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:config:agent:remove', async (_e, name) => {
    try {
      const key = typeof name === 'string' ? name.trim() : ''
      if (!key) return { ok: false, error: '名称不能为空' }
      const r = opencodeConfig.setNode(['agents', key], undefined)
      if (!r.ok) return { ok: false, error: r.error }
      const restarted = await restartHostIfChanged(r.changed)
      return { ok: true, changed: !!r.changed, restarted }
    } catch (e) {
      debugError('[engine] agent remove failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // 内核命令：commands.<name>（template 必填）
  ipcMain.handle('engine:config:command:save', async (_e, input) => {
    try {
      const snap = opencodeConfig.readSnapshot()
      const name = typeof input?.name === 'string' ? input.name.trim() : ''
      const container = isRecord(snap.data?.commands) ? snap.data.commands : {}
      const built = opencodeConfig.buildCommandEntry(container[name], input || {})
      if (built.error) return { ok: false, error: built.error }
      const r = opencodeConfig.setNode(['commands', built.name], built.entry)
      if (!r.ok) return { ok: false, error: r.error }
      const restarted = await restartHostIfChanged(r.changed)
      return { ok: true, changed: !!r.changed, restarted }
    } catch (e) {
      debugError('[engine] command save failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:config:command:remove', async (_e, name) => {
    try {
      const key = typeof name === 'string' ? name.trim() : ''
      if (!key) return { ok: false, error: '名称不能为空' }
      const r = opencodeConfig.setNode(['commands', key], undefined)
      if (!r.ok) return { ok: false, error: r.error }
      const restarted = await restartHostIfChanged(r.changed)
      return { ok: true, changed: !!r.changed, restarted }
    } catch (e) {
      debugError('[engine] command remove failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // === 定时任务（automations）===
  // 内核的自动化：一段 prompt / Code Mode 脚本 / shell 命令，按「一次性 / 间隔 / cron / MCP 事件」触发。
  // 改状态都是单条操作，入参字段名是 automationID（不是 id）。
  ipcMain.handle('engine:automation:list', async () => {
    if (!host) return { ok: false, error: 'host not running' }
    try {
      const r = await host.experimental.automation.list()
      return { ok: true, data: r?.data ?? r ?? [] }
    } catch (e) {
      debugError('[engine] automation.list failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:automation:create', async (_e, input) => {
    if (!host) return { ok: false, error: 'host not running' }
    try {
      const r = await host.experimental.automation.create(input)
      return { ok: true, data: r?.data ?? r ?? null }
    } catch (e) {
      debugError('[engine] automation.create failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // 暂停 / 恢复 / 立即运行 / 删除 / 读取：都是按 automationID 操作的同款调用
  function registerAutomationAction(channel, method) {
    ipcMain.handle(channel, async (_e, automationID) => {
      if (!host) return { ok: false, error: 'host not running' }
      const id = typeof automationID === 'string' ? automationID.trim() : ''
      if (!id) return { ok: false, error: '缺少自动化 ID' }
      try {
        const r = await host.experimental.automation[method]({ automationID: id })
        return { ok: true, data: r?.data ?? r ?? null }
      } catch (e) {
        debugError('[engine] automation.' + method + ' failed:', e.message)
        return { ok: false, error: e.message }
      }
    })
  }
  registerAutomationAction('engine:automation:get', 'get')
  registerAutomationAction('engine:automation:pause', 'pause')
  registerAutomationAction('engine:automation:resume', 'resume')
  registerAutomationAction('engine:automation:run', 'run')
  registerAutomationAction('engine:automation:delete', 'delete')

  // === 插件（plugins）===
  // 内核侧只有 list / gui / check / update —— 安装与移除不在 API 里，
  // 得改 opencode.jsonc 的 plugins 数组（内核启动时安装缺失的包并加载）。
  ipcMain.handle('engine:plugin:list', async () => {
    if (!host) return { ok: false, error: 'host not running' }
    try {
      const r = await host.plugin.list()
      return { ok: true, data: r?.data ?? r ?? [] }
    } catch (e) {
      debugError('[engine] plugin.list failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:plugin:check', async () => {
    if (!host) return { ok: false, error: 'host not running' }
    try {
      const r = await host.plugin.check()
      return { ok: true, data: r?.data ?? r ?? [] }
    } catch (e) {
      debugError('[engine] plugin.check failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:plugin:update', async (_e, targets) => {
    if (!host) return { ok: false, error: 'host not running' }
    const list = Array.isArray(targets) ? targets.filter((t) => typeof t === 'string' && t.trim()) : []
    try {
      await host.plugin.update({ targets: list })
      return { ok: true }
    } catch (e) {
      debugError('[engine] plugin.update failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:plugin:gui', async (_e, id) => {
    if (!host) return { ok: false, error: 'host not running' }
    const pluginID = typeof id === 'string' ? id.trim() : ''
    if (!pluginID) return { ok: false, error: '缺少插件 ID' }
    try {
      const r = await host.plugin.gui({ id: pluginID })
      return { ok: true, data: r?.data ?? r ?? null }
    } catch (e) {
      debugError('[engine] plugin.gui failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // plugins 数组的读与写：opencode.jsonc 的 plugins 根键
  // 条目形态：字符串（npm 名 / 版本 / git / 本地目录）或 { package, options }
  // 禁用用「-前缀」（上游约定：条目按顺序处理，-id 禁用，后续同 id 可再启用）
  function readPluginsEntries() {
    const snap = opencodeConfig.readSnapshot()
    const raw = snap.data?.plugins
    return Array.isArray(raw) ? raw : []
  }

  ipcMain.handle('engine:plugin:config', async () => {
    try {
      return { ok: true, entries: readPluginsEntries() }
    } catch (e) {
      debugError('[engine] plugin config read failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  async function writePluginsEntries(entries) {
    const r = opencodeConfig.setNode(['plugins'], entries)
    if (!r.ok) return { ok: false, error: r.error }
    const restarted = await restartHostIfChanged(r.changed)
    return { ok: true, changed: !!r.changed, restarted, entries }
  }

  ipcMain.handle('engine:plugin:install', async (_e, entry) => {
    try {
      const items = readPluginsEntries()
      const built = opencodeConfig.buildPluginsInstall(items, entry)
      if (built.error) return { ok: false, error: built.error }
      if (!built.changed) return { ok: true, changed: false, entries: built.entries }
      return await writePluginsEntries(built.entries)
    } catch (e) {
      debugError('[engine] plugin install failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:plugin:remove', async (_e, payload) => {
    try {
      // 兼容两种入参：字符串 id，或 { id, target }（target = 包的完整标识）
      const id = typeof payload === 'string' ? payload : typeof payload?.id === 'string' ? payload.id : ''
      const target = typeof payload === 'string' ? '' : typeof payload?.target === 'string' ? payload.target : ''
      const items = readPluginsEntries()
      const built = opencodeConfig.buildPluginsRemove(items, id, target)
      if (built.error) return { ok: false, error: built.error }
      if (!built.changed) return { ok: true, changed: false, entries: built.entries }
      // 内核配置 schema 只有 plugins（v2 键），v1 的 plugin 键内核并不读；
      // 这里顺手清掉用户配置里遗留的 v1 数组，纯属清理历史残留，不影响内核行为
      const snap = opencodeConfig.readSnapshot()
      const v1Raw = snap.data?.plugin
      if (Array.isArray(v1Raw)) {
        const v1Built = opencodeConfig.buildPluginsRemove(v1Raw, id, target)
        if (v1Built.changed) opencodeConfig.setNode(['plugin'], v1Built.entries)
      }
      return await writePluginsEntries(built.entries)
    } catch (e) {
      debugError('[engine] plugin remove failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:plugin:setEnabled', async (_e, payload) => {
    try {
      const items = readPluginsEntries()
      const built = opencodeConfig.buildPluginsEnabled(items, payload?.id, payload?.enabled !== false)
      if (built.error) return { ok: false, error: built.error }
      if (!built.changed) return { ok: true, changed: false, entries: built.entries }
      return await writePluginsEntries(built.entries)
    } catch (e) {
      debugError('[engine] plugin setEnabled failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // === 后台任务（jobs）===
  // 内核的后台任务：shell / subagent / image / video / codemode 五类，带状态与耗时。
  ipcMain.handle('engine:job:list', async () => {
    if (!host) return { ok: false, error: 'host not running' }
    try {
      const r = await host.experimental.job.list()
      return { ok: true, data: r?.data ?? r ?? [] }
    } catch (e) {
      debugError('[engine] job.list failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // === 用量与上下文 ===
  // 内核 stats 的入参只有 from / to / project / timezone / tools，**没有 sessionID**：
  // 之前这里透传 sessionID 会被内核忽略，界面却显示「单会话范围」—— 数字其实是全局的
  ipcMain.handle('engine:session:stats', async () => {
    if (!host) return { ok: false, error: 'host not running' }
    try {
      const r = await host.experimental.session.stats({})
      return { ok: true, data: r?.data ?? r ?? null }
    } catch (e) {
      debugError('[engine] session.stats failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:usage:limits', async () => {
    if (!host) return { ok: false, error: 'host not running' }
    try {
      const r = await host.usage.limits()
      return { ok: true, data: r?.data ?? r ?? null }
    } catch (e) {
      debugError('[engine] usage.limits failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // === 权限规则（v2 的 permissions 策略数组 + 已保存授权）===
  ipcMain.handle('engine:permission:rules', async () => {
    try {
      const snap = opencodeConfig.readSnapshot()
      const rules = Array.isArray(snap.data?.permissions) ? snap.data.permissions : []
      let saved = []
      if (host) {
        try {
          const r = await host.permission.saved.list()
          saved = r?.data ?? r ?? []
        } catch (e) {
          debugError('[engine] permission.saved.list failed:', e.message)
        }
      }
      return { ok: true, rules, saved }
    } catch (e) {
      debugError('[engine] permission rules read failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:permission:rule:save', async (_e, rules) => {
    try {
      const list = Array.isArray(rules)
        ? rules
            .filter((r) => r && typeof r.action === 'string' && typeof r.resource === 'string')
            .map((r) => ({
              action: r.action,
              resource: r.resource,
              effect: r.effect === 'allow' || r.effect === 'deny' || r.effect === 'ask' ? r.effect : 'ask',
            }))
        : []
      const r = opencodeConfig.setNode(['permissions'], list)
      if (!r.ok) return { ok: false, error: r.error }
      const restarted = await restartHostIfChanged(r.changed)
      return { ok: true, changed: !!r.changed, restarted, rules: list }
    } catch (e) {
      debugError('[engine] permission rule save failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // === 图片生成 ===
  ipcMain.handle('engine:generate:image', async (_e, input) => {
    if (!host) return { ok: false, error: 'host not running' }
    try {
      const r = await host.experimental.generate.image(input)
      return { ok: true, data: r?.data ?? r ?? null }
    } catch (e) {
      debugError('[engine] generate.image failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // 内核凭据删除：显式摘掉 opencode.jsonc 里该 provider 的 apiKey（顶层与 options 两种写法都摘），
  // 并清掉加密存储里的那份。不依赖 appManagedProviders 记账 —— 用户手写进配置的凭据也删得掉。
  ipcMain.handle('engine:removeAuth', async (_e, providerID) => {
    const id = typeof providerID === 'string' ? providerID.trim() : ''
    if (!id) return { ok: false, error: 'provider 名称不能为空' }
    try {
      try { require('./secret.cjs').deleteApiKey(id) } catch {}
      const r = opencodeConfig.removeProviderCredential(id)
      if (!r.ok) return { ok: false, error: r.error }
      const restarted = await restartHostIfChanged(r.changed)
      return { ok: true, changed: !!r.changed, restarted }
    } catch (e) {
      debugError('[engine] removeAuth failed:', e.message)
      return { ok: false, error: e.message }
    }
  })
}

module.exports = { register, ensureHost, stopHost, shutdown, syncOpenCodeConfig }
