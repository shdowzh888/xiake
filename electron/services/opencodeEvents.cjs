// opencode-v2 内核事件 → 应用归一化事件（纯函数，可单测）
//
// v2 事件信封 = { id, created, type, location?, data, durable? }，载荷在 data 下 —— 不是 v1 SSE 的
// properties。历史版本按 properties 取载荷，取不到就静默丢弃，结果除 server.connected（不需要载荷）
// 外全部丢失：权限弹窗、错误提示、收尾信号都到不了渲染层（2026-12-05 真机抓包定位）。
//
// 这里只转发「信号类」事件，消息内容（文本 / 推理 / 工具条目）一律由渲染层轮询 message.list：
// 轮询回放的是整条消息快照，流式 delta 用的是另一套 part id，两条路同时走会重复出文 / 出卡。
// 信号类事件是轮询拿不到、或者拿得不及时的：
//   - 忙态：execution.started（界面出停止按钮）
//   - 收尾：权限被拒后内核只发 session.execution.interrupted(reason=shutdown)，不落 idle 行
//   - 失败：execution.failed 要立刻把错误摆给用户
//   - 权限问答：permission.asked / replied
//   - 会话重命名 / 删除
//
// 白名单信号（插件 / 后台任务 / 产物 / 表单 / worktree / 终端 / 消息排队 / 回滚 / 用量 /
// MCP / 安装 / 版本控制 / 文件 / 配置面）只转发「有变化」这件事，载荷原样带出。
//
// 下方事件形状都来自 @opencode/schema 2.4.5 的定义 + 真机抓包，单测用真实样本覆盖。

function normalizeError(e) {
  if (!e || typeof e !== 'object') return { name: 'Error', message: String(e ?? 'Unknown error'), data: { message: String(e ?? 'Unknown error') } }
  const message = e.message ?? e.data?.message ?? 'Unknown error'
  return { name: e.type ?? e.name ?? 'Error', message, data: { ...(e.data ?? e), message } }
}

// v2 权限请求（{ id, sessionID, action, resources, save?, metadata?, source?, message? }）
// → 界面用的 PermissionRequest（{ id, sessionID, permission, patterns, metadata, always, tool? }）
function toPermissionRequest(data) {
  const { id, sessionID } = data
  if (typeof id !== 'string' || typeof sessionID !== 'string') return null
  const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])
  const source = data.source?.type === 'tool' ? data.source : undefined
  const req = {
    id,
    sessionID,
    permission: typeof data.action === 'string' ? data.action : 'unknown',
    patterns: strings(data.resources),
    metadata: data.metadata && typeof data.metadata === 'object' ? data.metadata : {},
    always: strings(data.save),
  }
  if (source) req.tool = { messageID: source.messageID, callID: source.id }
  return req
}

// ============================================================
// 白名单信号事件
// ============================================================
// 内核事件面有上百种，界面真正要消费的只是一批「信号」——
// 它们不带内容，只需要让界面知道「有变化」。
//
// 命名规则：内核事件名去掉 experimental.* 前缀后即应用事件名
// （experimental.job.updated → job.updated）。
//
// 内容类事件（文本 / 推理 / 工具条目 / 单步）永远不在白名单里 ——
// 那条路是渲染层轮询 message.list，两条路同时走会重复出文出卡。
const SIGNAL_EVENTS = {
  'plugin.updated': 'plugin.updated',
  'experimental.job.updated': 'job.updated',
  'artifact.updated': 'artifact.updated',
  'form.created': 'form.created',
  'form.replied': 'form.replied',
  'form.cancelled': 'form.cancelled',
  'worktree.updated': 'worktree.updated',
  'worktree.resolved': 'worktree.resolved',
  'pty.created': 'pty.created',
  'pty.updated': 'pty.updated',
  'pty.exited': 'pty.exited',
  'pty.deleted': 'pty.deleted',
  'persistent-pty.added': 'persistent-pty.added',
  'persistent-pty.updated': 'persistent-pty.updated',
  'persistent-pty.removed': 'persistent-pty.removed',
  'session.inbox.enqueued': 'session.inbox.enqueued',
  'session.inbox.delivered': 'session.inbox.delivered',
  'session.inbox.cancelled': 'session.inbox.cancelled',
  'session.inbox.delivery.changed': 'session.inbox.delivery.changed',
  'session.revert.staged': 'session.revert.staged',
  'session.revert.cleared': 'session.revert.cleared',
  'session.revert.committed': 'session.revert.committed',
  'session.usage.updated': 'session.usage.updated',
  'mcp.status.changed': 'mcp.status.changed',
  'mcp.resources.changed': 'mcp.resources.changed',
  'experimental.mcp.event': 'mcp.event',
  'installation.update-available': 'installation.update-available',
  'installation.updated': 'installation.updated',
  'vcs.branch.updated': 'vcs.branch.updated',
  'filesystem.changed': 'filesystem.changed',
  'skill.updated': 'skill.updated',
  'agent.updated': 'agent.updated',
  'command.updated': 'command.updated',
  'config.updated': 'config.updated',
  'session.tool.durable': 'session.tool.durable',
  'experimental.space.updated': 'space.updated',
  'experimental.space.deleted': 'space.deleted',
  'experimental.space.resync': 'space.resync',
}

/**
 * 一条 v2 事件 → 0..n 条应用事件（properties 形状与 sseHandlers 的契约一致）
 * 不转发的事件返回空数组
 */
function translateEvent(ev) {
  const out = []
  if (!ev || typeof ev !== 'object') return out
  const t = typeof ev.type === 'string' ? ev.type : ''
  // v2 载荷在 data；兼容 properties.data / properties 两种旧写法
  const data = ev.data ?? ev.properties?.data ?? ev.properties ?? {}
  const sessionID = typeof data.sessionID === 'string' ? data.sessionID : undefined

  switch (t) {
    case 'server.connected': {
      // v1 流程依赖此事件驱动 pollUntilReady（→ ready 状态），必须透传
      out.push({ type: t, properties: {} })
      break
    }
    case 'session.renamed': {
      // 只带内核给了的字段：time 缺省时不编造，免得覆盖列表里的真实时间
      if (sessionID && typeof data.title === 'string') {
        out.push({ type: 'session.updated', properties: { info: { id: sessionID, title: data.title } } })
      }
      break
    }
    case 'session.deleted': {
      if (sessionID) out.push({ type: t, properties: { sessionID } })
      break
    }
    case 'session.execution.started': {
      // 内核开始执行 → 界面进入忙态（出停止按钮、禁用发送）。Agent 模式下没有别的地方会置忙：
      // 这条事件丢了的话，整轮对话里界面都是空闲相，既停不了也能重复发送
      if (sessionID) out.push({ type: 'session.status', properties: { sessionID, status: { type: 'busy' } } })
      break
    }
    case 'session.execution.succeeded':
    case 'session.execution.interrupted':
    case 'session.idle': {
      // 本轮结束的信号。不直接发 session.idle 给界面：界面收到就置空闲，而最后一段内容要等轮询补齐，
      // 由引擎补齐后再发 session.idle（见 src/lib/engine/opencodev2.ts 的 pollMessages）
      if (sessionID) out.push({ type: 'session.turn.done', properties: { sessionID } })
      break
    }
    case 'session.execution.failed':
    case 'session.error': {
      if (sessionID) {
        out.push({ type: 'session.turn.done', properties: { sessionID } })
        out.push({ type: 'session.error', properties: { sessionID, error: normalizeError(data.error ?? data) } })
      }
      break
    }
    case 'permission.asked': {
      const req = toPermissionRequest(data)
      if (req) out.push({ type: t, properties: req })
      break
    }
    case 'permission.replied': {
      const requestID = typeof data.requestID === 'string' ? data.requestID : data.id
      if (sessionID && typeof requestID === 'string') out.push({ type: t, properties: { sessionID, requestID } })
      break
    }
    case 'session.status': {
      // 内核自己的会话状态事件：{ sessionID, status: { type: 'idle' | 'busy' | 'retry' } }
      const status = data && typeof data === 'object' ? data.status : null
      if (sessionID && status && typeof status === 'object') {
        out.push({ type: 'session.status', properties: { sessionID, status } })
      }
      break
    }
    default: {
      // 白名单信号：内核给了什么就带什么，不编造字段
      const normalized = SIGNAL_EVENTS[t]
      if (normalized && data && typeof data === 'object') {
        out.push({ type: normalized, properties: { ...data } })
      }
      break
    }
  }
  return out
}

module.exports = { translateEvent, normalizeError }
