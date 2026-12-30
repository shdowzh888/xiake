// MCP / OpenCode 账号 / Provider 凭据与 opencode.jsonc 配置节点 IPC 注册（从 opencodeHost.cjs 拆出）

const mcpConfig = require('../mcpConfig.cjs')
const opencodeConfig = require('../opencodeConfig.cjs')

function isRecord(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function registerConfigIpc(ctx) {
  const {
    ipcMain,
    getHost,
    hasActiveOrPendingHost,
    restartHostSerialized,
    restartHostIfChanged,
    waitForKernelReady,
    ensureLegacyAccountKeysPruned,
    syncOpenCodeConfig,
    debugLog,
    debugError,
  } = ctx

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

  // MCP 运行时状态与资源目录（SDK 2.7.0：mcp.list / mcp.resource.catalog / experimental.mcp.connect|disconnect）
  ipcMain.handle('engine:mcp:status', async () => {
    const host = getHost()
    if (!host) return { ok: false, error: 'host not running', servers: [] }
    try {
      const r = await host.mcp.list()
      const list = r?.data ?? r ?? []
      return { ok: true, servers: Array.isArray(list) ? list : [] }
    } catch (e) {
      debugError('[engine] mcp.list failed:', e.message)
      return { ok: false, error: e.message, servers: [] }
    }
  })

  ipcMain.handle('engine:mcp:resources', async () => {
    const host = getHost()
    if (!host) return { ok: false, error: 'host not running', resources: [], templates: [] }
    try {
      const r = await host.mcp.resource.catalog()
      const data = r?.data ?? r ?? {}
      return {
        ok: true,
        resources: Array.isArray(data.resources) ? data.resources : [],
        templates: Array.isArray(data.templates) ? data.templates : [],
      }
    } catch (e) {
      debugError('[engine] mcp.resource.catalog failed:', e.message)
      return { ok: false, error: e.message, resources: [], templates: [] }
    }
  })

  ipcMain.handle('engine:mcp:connect', async (_e, server) => {
    const host = getHost()
    if (!host) return { ok: false, error: 'host not running' }
    const name = typeof server === 'string' ? server.trim() : ''
    if (!name) return { ok: false, error: '缺少服务器名称' }
    try {
      await host.experimental.mcp.connect({ server: name })
      return { ok: true }
    } catch (e) {
      debugError('[engine] mcp.connect failed:', e.message)
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('engine:mcp:disconnect', async (_e, server) => {
    const host = getHost()
    if (!host) return { ok: false, error: 'host not running' }
    const name = typeof server === 'string' ? server.trim() : ''
    if (!name) return { ok: false, error: '缺少服务器名称' }
    try {
      await host.experimental.mcp.disconnect({ server: name })
      return { ok: true }
    } catch (e) {
      debugError('[engine] mcp.disconnect failed:', e.message)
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
    const oc = getHost()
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
    const oc = getHost()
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
    const oc = getHost()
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
    const oc = getHost()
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
    const oc = getHost()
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
      const res = require('../secret.cjs').getAllApiKeysWithStatus()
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

  // 内核凭据删除：显式摘掉 opencode.jsonc 里该 provider 的 apiKey（顶层与 options 两种写法都摘），
  // 并清掉加密存储里的那份。不依赖 appManagedProviders 记账 —— 用户手写进配置的凭据也删得掉。
  ipcMain.handle('engine:removeAuth', async (_e, providerID) => {
    const id = typeof providerID === 'string' ? providerID.trim() : ''
    if (!id) return { ok: false, error: 'provider 名称不能为空' }
    try {
      try { require('../secret.cjs').deleteApiKey(id) } catch {}
      const r = opencodeConfig.removeProviderCredential(id)
      if (!r.ok) return { ok: false, error: r.error }
      const restarted = await restartHostIfChanged(r.changed)
      return { ok: true, changed: !!r.changed, restarted }
    } catch (e) {
      debugError('[engine] removeAuth failed:', e.message)
      return { ok: false, error: e.message }
    }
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
}

module.exports = { registerConfigIpc }
