// 会话 / 项目 / 消息 / 权限 / 目录 / 表单 / 回滚 / 队列 IPC 注册（从 opencodeHost.cjs 拆出）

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

function registerSessionIpc(ctx) {
  const { ipcMain, getHost, requireHost, requireHostForList, debugLog, debugError } = ctx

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
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
    return r.data ?? r
  })

  // 把已有会话挪到另一个项目目录：内核记录 location-switched，后续工具调用用新 cwd
  ipcMain.handle('engine:session:move', async (_e, args) => {
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
    if (!host) throw new Error('host not running')
    const r = await host.session.get({ sessionID })
    return r.data ?? r
  })

  ipcMain.handle('engine:session:update', async (_e, sessionID, data) => {
    const oc = getHost()
    if (!oc) throw new Error('host not running')
    // v2 的 session.update 没有返回值（契约是 void）：对 undefined 取 .data 会让重命名必报 TypeError
    // （历史缺陷），所以写完回读一次，把最新信息交给渲染层
    await oc.session.update({ sessionID, ...data })
    const r = await oc.session.get({ sessionID })
    return r.data ?? r
  })

  ipcMain.handle('engine:session:delete', async (_e, sessionID) => {
    const host = getHost()
    if (!host) throw new Error('host not running')
    await host.session.remove({ sessionID })
    return { ok: true }
  })

  ipcMain.handle('engine:session:prompt', async (_e, args) => {
    const oc = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
      const oc = getHost()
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
    const host = getHost()
    if (!host) return []
    const r = await host.skill.list()
    return r.data ?? r ?? []
  })

  ipcMain.handle('engine:providers', async () => {
    const host = getHost()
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
      return [...seen.values()].map((p) => ({ id: p.id, name: p.name, type: 'openai-compatible', models: Object.values(p.models) }))
    } catch (e) {
      debugError('[engine] providers from config failed:', e.message)
      return []
    }
  })

  // 内核自带目录：opencode 官方端点的免费模型只在 model.list 里，
  // 配置流（config.get）读不到 —— 没有 Key 时内核会自动启用它并关掉收费模型
  ipcMain.handle('engine:models', async () => {
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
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
    const host = getHost()
    if (!host) throw new Error('host not running')
    const { sessionID, requestID, reply, message } = args ?? {}
    // v2 的答复字段名是 decision（不是 reply）—— 名字对不上会被 SDK 的入参校验拒掉
    await host.permission.reply({ sessionID, requestID, decision: reply, message })
    return { ok: true }
  })
}

module.exports = { registerSessionIpc }
