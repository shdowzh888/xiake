// 定时任务 / 插件 / 后台任务 / 用量 / 权限策略 / 图片生成 IPC 注册（从 opencodeHost.cjs 拆出）

const opencodeConfig = require('../opencodeConfig.cjs')

function registerExtensionsIpc(ctx) {
  const { ipcMain, getHost, restartHostIfChanged, debugError } = ctx

  // === 定时任务（automations）===
  // 内核的自动化：一段 prompt / Code Mode 脚本 / shell 命令，按「一次性 / 间隔 / cron / MCP 事件」触发。
  // 改状态都是单条操作，入参字段名是 automationID（不是 id）。
  ipcMain.handle('engine:automation:list', async () => {
    const host = getHost()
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
    const host = getHost()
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
      const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
      const host = getHost()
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
    const host = getHost()
    if (!host) return { ok: false, error: 'host not running' }
    try {
      const r = await host.experimental.generate.image(input)
      return { ok: true, data: r?.data ?? r ?? null }
    } catch (e) {
      debugError('[engine] generate.image failed:', e.message)
      return { ok: false, error: e.message }
    }
  })
}

module.exports = { registerExtensionsIpc }
