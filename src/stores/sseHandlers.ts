// SSE 事件 → chatStore 状态更新
// 所有内核事件（主进程翻译后经 engine:event 推送）的处理逻辑，从 chatStore.initSSE() 抽出
// 每个 handler 返回 Partial<ChatState>（由调用方 set 进 store）

import type {
  MessageWithParts,
  SSEEventPayload,
  Part,
} from '@/lib/xiakeTypes'
import { partsEqual as partEqual, deepEqual } from '@/lib/engine/partEqual'
import { normalizeInboxItem, mergeInboxItem, removeInboxItem } from '@/lib/engine/inbox'
import { normalizeRevert } from '@/lib/engine/revert'
import { normalizeFormInfo } from '@/lib/engine/form'
import type { ChatState } from './chatStore'
import { translateModelError, formatTranslatedError, toErrorInfo, appendSessionError } from '@/lib/errorTranslate'
import {
  markFreeModelsUnavailable,
  noteModelFailure,
  noteProviderFailure,
  quotaFailureTtl,
} from '@/lib/freeModelState'

// ── 辅助：按 messageID 索引消息，避免 .map 遍历 ──

/** 只有「最近 5 分钟内」发生的失败才记进失败记忆（回填历史的旧失败不算） */
const FAILURE_RECORD_WINDOW_MS = 5 * 60 * 1000

interface MessageIndex {
  index: number
  msg: MessageWithParts
}

function findMessageIndex(msgs: MessageWithParts[], messageID: string): MessageIndex | null {
  const idx = msgs.findIndex(m => m.info.id === messageID)
  return idx >= 0 ? { index: idx, msg: msgs[idx] } : null
}

// ── 等价判定：内容没变就不返回更新 ──
// 轮询已按指纹过滤过一遍，这里是第二道防线（事件与轮询混用、重开会话回填后都靠它）：
// 不返回更新 = 不重建数组与对象 = MessageBubble 的 memo 保持生效、markdown 不重解析
//
// 判定实现在 @/lib/engine/partEqual（与引擎侧指纹共用一套）：
// 原先这里对 tool state / info 做 JSON.stringify 比较，工具输出几百 KB 时每次判定
// 要序列化两遍整段内容；改成结构化比较后不再有这份开销，键序差异也不再误判成「变了」。
function partsEqual(a: Part, b: Part): boolean {
  return partEqual(a, b)
}

function infosEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  return deepEqual(a, b)
}

// ── delta 更新：直接定位 message + part，O(1) 修改 ──

function applyDelta(
  state: ChatState,
  sessionID: string,
  messageID: string,
  partID: string,
  field: string,
  delta: string,
): Partial<ChatState> | null {
  const sessionMsgs = state.messages[sessionID]
  if (!sessionMsgs) return null

  const found = findMessageIndex(sessionMsgs, messageID)
  if (!found) return null

  const partIdx = found.msg.parts.findIndex(p => p.id === partID)
  if (partIdx < 0) return null

  // 最小化不可变更新：只重建目标 message + 目标 part
  const newParts = [...found.msg.parts]
  newParts[partIdx] = { ...newParts[partIdx], [field]: (newParts[partIdx] as any)[field] + delta }

  const newMsgs = [...sessionMsgs]
  newMsgs[found.index] = { ...found.msg, parts: newParts }

  return { messages: { ...state.messages, [sessionID]: newMsgs } }
}

/**
 * 批量 delta 合并模式：由 chatStore 的 rAF 批量机制调用——
 * flush 前可对同一 part 的多次 delta 合并追加，flush 时只做一次 set({ messages }) 触发一次 React 渲染。
 *
 * 实现仍是不可变更新（重建目标 message + part 数组），与 applyDelta 一致；
 * 区别在于由调用方批量攒 delta 后统一应用，避免每 token 一次不可变重建 + set。
 */
export function applyMergedDelta(
  state: ChatState,
  sessionID: string,
  messageID: string,
  partID: string,
  field: string,
  delta: string,
): Partial<ChatState> | null {
  const sessionMsgs = state.messages[sessionID]
  if (!sessionMsgs) return null

  const msgIdx = sessionMsgs.findIndex(m => m.info.id === messageID)
  if (msgIdx < 0) return null

  const msg = sessionMsgs[msgIdx]
  const partIdx = msg.parts.findIndex(p => p.id === partID)
  if (partIdx < 0) return null

  const current = (msg.parts[partIdx] as any)[field] || ''
  const newParts = [...msg.parts]
  newParts[partIdx] = { ...newParts[partIdx], [field]: current + delta }

  const newMsgs = [...sessionMsgs]
  newMsgs[msgIdx] = { ...msg, parts: newParts }

  return { messages: { ...state.messages, [sessionID]: newMsgs } }
}

// ── 各事件处理器 ──

export function handlePartDelta(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const { sessionID, messageID, partID, field, delta } = payload.properties as any
  if (!sessionID || !messageID || !partID) return null
  return applyDelta(state, sessionID, messageID, partID, field, delta)
}

export function handlePartUpdated(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const { sessionID, part } = payload.properties as any
  if (!sessionID || !part) return null

  const messageID = part.messageID
  const sessionMsgs = state.messages[sessionID] || []

  const found = findMessageIndex(sessionMsgs, messageID)
  if (!found) {
    // 消息容器还没建（message.updated 还没到），先占位创建
    // 后续 message.updated 会通过 handleMessageUpdated 补全 info
    // part 先于 message.updated 到达时建占位消息。
    // 这类 part 都是 assistant 流式产出（用户消息由 chatFlow 本地构造），role 固定 assistant。
    const placeholder: MessageWithParts = {
      info: {
        id: messageID,
        sessionID,
        role: 'assistant',
        time: { created: Date.now() },
        agent: 'main',
        model: { providerID: '', modelID: '' },
      },
      parts: [part],
    }
    return {
      messages: { ...state.messages, [sessionID]: [...sessionMsgs, placeholder] },
    }
  }

  const partIndex = found.msg.parts.findIndex(p => p.id === part.id)
  // 内容没变就不动 store（原先每拍都会重建 parts 数组，把整条消息的 memo 全部打掉）
  if (partIndex >= 0 && partsEqual(found.msg.parts[partIndex], part)) return null
  const newParts = [...found.msg.parts]
  if (partIndex >= 0) {
    newParts[partIndex] = part
  } else {
    newParts.push(part)
  }

  const newMsgs = [...sessionMsgs]
  newMsgs[found.index] = { ...found.msg, parts: newParts }
  return { messages: { ...state.messages, [sessionID]: newMsgs } }
}

export function handlePartRemoved(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const { sessionID, messageID, partID } = payload.properties as any
  if (!sessionID || !messageID) return null

  const sessionMsgs = state.messages[sessionID]
  if (!sessionMsgs) return null

  const found = findMessageIndex(sessionMsgs, messageID)
  if (!found) return null

  const newMsgs = [...sessionMsgs]
  newMsgs[found.index] = { ...found.msg, parts: found.msg.parts.filter(p => p.id !== partID) }
  return { messages: { ...state.messages, [sessionID]: newMsgs } }
}

/** 内核失败消息上我们关心的那几个字段 */
interface FailedMessageInfo {
  model?: { providerID?: string; modelID?: string }
  error?: { name?: string; message?: string; data?: Record<string, unknown> }
  time?: { created?: number; completed?: number }
}

/**
 * 记一次失败：模型以**内核消息自带的 model** 为准。
 *
 * 原来在 session.error 事件里用「界面当前选中的模型」记 —— 用户在失败后手动换了模型、
 * 或内核自己 fallback 到了别的模型，就会把无辜的模型拉黑。2026-12-13 实测就是这个坑：
 * 真正失败的是 `opencode/mimo-v2.6-flash-free`，却被记到用户自己的
 * `deepseek/deepseek-flash` 名下（付费模型被「免费额度用完」误伤）。
 *
 * 额度类（429 / provider.free-limit）的处理：
 * - 冷却固定 2 分钟，**不看** `retryAfterMs` —— 那个值是账号日额度的重置时间
 *   （2026-12-13 实测 retry-after ≈ 47523 秒 → 次日 00:00 UTC），不是模型恢复时间；
 * - 只拉黑**实际失败的那个模型**，不再全局拉黑所有免费模型；
 * - 换另一个免费模型也绕不开（12-05 实测：切到 hy4-flash-free 同样 429），所以额度类失败
 *   别指望「换个免费模型就能继续」，文案也别这么引导；
 * - 非 opencode provider（用户自己的 Key）撞到同名文案时不记模型黑名单，别误伤付费模型。
 */
function recordModelFailure(info: FailedMessageInfo): void {
  const providerID = info?.model?.providerID
  const modelID = info?.model?.modelID
  if (!providerID || !modelID) return
  const errName = typeof info?.error?.name === 'string' ? info.error.name : 'Error'
  const errMsg = typeof info?.error?.message === 'string' ? info.error.message : ''
  const raw = `[${errName}] ${errMsg}`.trim()
  const status = typeof info?.error?.data?.status === 'number' ? info.error.data.status : undefined
  const quota = status === 429 || /free-limit|freeusage|usage limit|quota/i.test(raw)
  if (quota && providerID !== 'opencode') return
  noteModelFailure(providerID, modelID, raw, quota ? quotaFailureTtl() : undefined)
  if (quota) {
    // 短冷却：只防「内核还没回放出失败消息、缺省模型又立刻选中同一个」这种瞬时重复
    markFreeModelsUnavailable()
  } else if (/provider\.auth|api key has expired|not available in your country|request not allowed/i.test(raw)) {
    // 凭据坏了：这个 Provider 下的模型会一起失效，别一个个试
    noteProviderFailure(providerID, raw)
  }
}

export function handleMessageUpdated(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const { sessionID, info } = payload.properties as any
  if (!sessionID || !info) return null

  // 这轮失败了？失败模型以消息自带的 model 为准（见 recordModelFailure 的说明）
  if (info.role === 'assistant' && info.error) {
    // 只认「刚发生」的失败：回填历史里的旧失败不该把模型重新拉黑
    const done = info.time?.completed ?? info.time?.created ?? 0
    if (Date.now() - done < FAILURE_RECORD_WINDOW_MS) recordModelFailure(info)
  }

  const sessionMsgs = state.messages[sessionID] || []
  const existingIndex = sessionMsgs.findIndex(m => m.info.id === info.id)

  if (existingIndex >= 0 && infosEqual(sessionMsgs[existingIndex].info, info)) return null

  const newMsgs = [...sessionMsgs]
  if (existingIndex >= 0) {
    newMsgs[existingIndex] = { ...newMsgs[existingIndex], info }
  } else {
    newMsgs.push({ info, parts: [] })
  }

  return { messages: { ...state.messages, [sessionID]: newMsgs } }
}

export function handleMessageRemoved(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const { sessionID, messageID } = payload.properties as any
  if (!sessionID) return null

  const sessionMsgs = state.messages[sessionID]
  if (!sessionMsgs) return null

  return {
    messages: {
      ...state.messages,
      [sessionID]: sessionMsgs.filter(m => m.info.id !== messageID),
    },
  }
}

export function handleSessionCreated(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const { info } = payload.properties as any
  if (!info || info.parentID) return null
  if (state.sessions.some(s => s.id === info.id)) return null
  return { sessions: [info, ...state.sessions] }
}

export function handleSessionUpdated(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const { info } = payload.properties as any
  if (!info) return null
  return { sessions: state.sessions.map(s => s.id === info.id ? { ...s, ...info } : s) }
}

export function handleSessionDeleted(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const { sessionID } = payload.properties as any
  if (!sessionID) return null
  const newMessages = { ...state.messages }
  delete newMessages[sessionID]
  const newStatus = { ...state.sessionStatus }
  delete newStatus[sessionID]
  const newErrors = { ...(state.sessionErrors || {}) }
  delete newErrors[sessionID]
  const newInbox = { ...(state.sessionInbox || {}) }
  delete newInbox[sessionID]
  const newPaused = { ...(state.inboxPaused || {}) }
  delete newPaused[sessionID]
  const newRevert = { ...(state.sessionRevert || {}) }
  delete newRevert[sessionID]
  const newForms = { ...(state.sessionForms || {}) }
  delete newForms[sessionID]
  const newPerms = { ...(state.permissionRequests || {}) }
  delete newPerms[sessionID]
  const newDiffs = { ...(state.sessionDiffs || {}) }
  delete newDiffs[sessionID]
  const newDrafts = { ...(state.draftAttachments || {}) }
  delete newDrafts[sessionID]
  return {
    sessions: state.sessions.filter(s => s.id !== sessionID),
    archivedSessions: (state.archivedSessions || []).filter(s => s.id !== sessionID),
    pinnedSessionIds: (state.pinnedSessionIds || []).filter(id => id !== sessionID),
    sessionInbox: newInbox,
    inboxPaused: newPaused,
    sessionRevert: newRevert,
    sessionForms: newForms,
    permissionRequests: newPerms,
    sessionDiffs: newDiffs,
    draftAttachments: newDrafts,
    messages: newMessages,
    sessionStatus: newStatus,
    sessionErrors: newErrors,
    currentSessionID: state.currentSessionID === sessionID ? null : state.currentSessionID,
  }
}

// ── 消息队列：事件即数据，直接归约进 store（列表接口只负责首屏与兜底）──

export function handleInboxEnqueued(state: ChatState, payload: SSEEventPayload): Partial<ChatState> | null {
  const props = (payload.properties || {}) as any
  const sessionID = props.sessionID
  if (!sessionID) return null
  // 事件里的 item 不带 sessionID（它在外层 data 上），补齐再归一化
  const norm = normalizeInboxItem({
    ...props.item,
    id: props.item?.id ?? props.inboxID,
    sessionID: props.item?.sessionID ?? sessionID,
  })
  if (!norm) return null
  const list = state.sessionInbox?.[sessionID] || []
  return { sessionInbox: { ...state.sessionInbox, [sessionID]: mergeInboxItem(list, norm) } }
}

export function handleInboxRemoved(state: ChatState, payload: SSEEventPayload): Partial<ChatState> | null {
  const props = (payload.properties || {}) as any
  const { sessionID, inboxID } = props
  if (!sessionID || !inboxID) return null
  const list = state.sessionInbox?.[sessionID]
  if (!list?.length) return null
  const next = removeInboxItem(list, inboxID)
  if (next === list) return null
  // 队列被事件清空（delivered / cancelled）时，「已停止」标记一起清掉
  if (next.length === 0 && state.inboxPaused?.[sessionID] !== undefined) {
    const nextPaused = { ...state.inboxPaused }
    delete nextPaused[sessionID]
    return { sessionInbox: { ...state.sessionInbox, [sessionID]: next }, inboxPaused: nextPaused }
  }
  return { sessionInbox: { ...state.sessionInbox, [sessionID]: next } }
}

export function handleInboxDeliveryChanged(state: ChatState, payload: SSEEventPayload): Partial<ChatState> | null {
  const props = (payload.properties || {}) as any
  const { sessionID, inboxID, delivery } = props
  if (!sessionID || !inboxID || (delivery !== 'steer' && delivery !== 'queue')) return null
  const list = state.sessionInbox?.[sessionID]
  if (!list?.length) return null
  const idx = list.findIndex((i) => i.id === inboxID)
  if (idx === -1 || list[idx].delivery === delivery) return null
  const next = list.slice()
  next[idx] = { ...next[idx], delivery }
  return { sessionInbox: { ...state.sessionInbox, [sessionID]: next } }
}

// ── 检查点回滚（session.revert）：事件即数据，直接归约进 store ──

export function handleRevertStaged(state: ChatState, payload: SSEEventPayload): Partial<ChatState> | null {
  const props = (payload.properties || {}) as any
  const sessionID = props.sessionID
  if (!sessionID) return null
  const rv = normalizeRevert(props.revert)
  if (!rv) return null
  return { sessionRevert: { ...state.sessionRevert, [sessionID]: rv } }
}

export function handleRevertCleared(state: ChatState, payload: SSEEventPayload): Partial<ChatState> | null {
  const props = (payload.properties || {}) as any
  const sessionID = props.sessionID
  if (!sessionID || !state.sessionRevert?.[sessionID]) return null
  const next = { ...state.sessionRevert }
  delete next[sessionID]
  return { sessionRevert: next }
}

// ── 提问表单（session.form）：created 入列，replied / cancelled 出列 ──

export function handleFormCreated(state: ChatState, payload: SSEEventPayload): Partial<ChatState> | null {
  const props = (payload.properties || {}) as any
  // form.created 的载荷是 { form }；容错直接给表单对象
  const form = normalizeFormInfo(props.form ?? props)
  if (!form) return null
  const list = state.sessionForms?.[form.sessionID] || []
  // 同一张表单重复到达（事件 + list 补齐）不重复入列
  if (list.some((f) => f.id === form.id)) return null
  return { sessionForms: { ...state.sessionForms, [form.sessionID]: [...list, form] } }
}

export function handleFormRemoved(state: ChatState, payload: SSEEventPayload): Partial<ChatState> | null {
  const props = (payload.properties || {}) as any
  const { id, sessionID } = props
  if (!id || !sessionID) return null
  const list = state.sessionForms?.[sessionID]
  if (!list?.length) return null
  const next = list.filter((f) => f.id !== id)
  if (next.length === list.length) return null
  if (next.length === 0) {
    const rest = { ...state.sessionForms }
    delete rest[sessionID]
    return { sessionForms: rest }
  }
  return { sessionForms: { ...state.sessionForms, [sessionID]: next } }
}

export function handleSessionStatus(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const props = (payload.properties || {}) as any
  const sessionID = props.sessionID || state.currentSessionID
  if (!sessionID) return null
  const status = props.status || (props.type ? props : null)
  if (!status) return null
  return { sessionStatus: { ...state.sessionStatus, [sessionID]: status } }
}

export function handleSessionIdle(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  // session.idle 事件：不带 status 对象，直接标记 session 为空闲
  const sessionID = (payload.properties as any)?.sessionID || state.currentSessionID
  if (!sessionID) return null
  return { sessionStatus: { ...state.sessionStatus, [sessionID]: { type: 'idle' as const } } }
}

export function handleSessionDiff(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const { sessionID, diff } = payload.properties as any
  if (!sessionID) return null
  return { sessionDiffs: { ...state.sessionDiffs, [sessionID]: diff } }
}

export function handleSessionError(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const { error, sessionID } = payload.properties as any
  const sid = sessionID
  // 内核的 APIError 把真正的错误文案放在 data.message（顶层 message 常为空）
  const errMsg = error?.data?.message || error?.message || 'Unknown error'
  const raw = `[${error?.name || 'Error'}] ${errMsg}`
  // 检查这条会话的最近一条 user 消息是否带图片附件，辅助 vision 误判命中
  const lastUserMsg = sid
    ? [...(state.messages[sid] || [])].reverse().find((m) => m.info.role === 'user')
    : undefined
  const hasImage = !!lastUserMsg?.parts.some(
    (p: any) => p.type === 'file' && typeof p.mime === 'string' && p.mime.startsWith('image/'),
  )
  const translated = translateModelError(raw, { hasImage })
  // 失败「记账」不在这里做：session.error 事件里没有「实际失败的模型」，
  // 用界面当前选中的模型记会记错对象 —— 用户在失败后换了模型、或内核自己 fallback 过，
  // 就会把无辜的模型拉黑（2026-12-13 实测：真正失败的是 opencode/mimo-v2.6-flash-free，
  // 却被记到用户自己的 deepseek/deepseek-flash 名下，付费模型被「免费额度」误伤）。
  // 记账挪到 handleMessageUpdated：内核的失败消息自带 model，用它才准。
  const info = toErrorInfo(translated, sid ?? null)
  return {
    lastError: formatTranslatedError(translated),
    // 结构化信息一并落库：状态条与失败气泡要靠 category 给「去配置 / 换模型」引导
    lastErrorInfo: info,
    // 错误历史：失败引导卡要留在失败的那一轮上，不能只留最后一条
    sessionErrors: sid
      ? { ...(state.sessionErrors || {}), [sid]: appendSessionError(state.sessionErrors?.[sid], info) }
      : state.sessionErrors,
    sessionStatus: sid ? { ...state.sessionStatus, [sid]: { type: 'idle' as const } } : state.sessionStatus,
  }
}

export function handlePermissionAsked(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const request = payload.properties as any
  if (!request?.sessionID) return null
  const existing = state.permissionRequests[request.sessionID] || []
  // 同一条权限请求重复到达时不堆叠多份
  if (request.id && existing.some((r) => r.id === request.id)) return null
  return {
    permissionRequests: {
      ...state.permissionRequests,
      [request.sessionID]: [...existing, request],
    },
  }
}

export function handlePermissionReplied(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const { sessionID, requestID } = payload.properties as any
  if (!sessionID) return null
  const requests = state.permissionRequests[sessionID]?.filter(r => r.id !== requestID) || []
  return {
    permissionRequests: { ...state.permissionRequests, [sessionID]: requests },
  }
}

// ── 内核白名单信号 ──

/**
 * 内核信号事件的统一入口。
 *
 * 这些事件只表示「有变化」，不带消息内容 —— 内容一律由渲染层轮询 message.list 取得。
 * 目前界面还没有对应消费方（定时任务 / 插件 / 终端等视图在 Phase 1 落地），
 * 这里安全忽略，等对应视图上线时再按事件类型分流到各自的 store。
 */
export function handleKernelSignal(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  void state
  void payload
  return null
}

// ── 事件类型 → handler 映射表 ──

type SseHandler = (state: ChatState, payload: SSEEventPayload) => Partial<ChatState> | null

export const SSE_HANDLER_MAP: Record<string, SseHandler> = {
  // 内核白名单信号：先占位，Phase 1 的各视图上线后按事件类型分流
  'plugin.updated': handleKernelSignal,
  'job.updated': handleKernelSignal,
  'artifact.updated': handleKernelSignal,
  'form.created': handleFormCreated,
  'form.replied': handleFormRemoved,
  'form.cancelled': handleFormRemoved,
  'worktree.updated': handleKernelSignal,
  'worktree.resolved': handleKernelSignal,
  'pty.created': handleKernelSignal,
  'pty.updated': handleKernelSignal,
  'pty.exited': handleKernelSignal,
  'pty.deleted': handleKernelSignal,
  'persistent-pty.added': handleKernelSignal,
  'persistent-pty.updated': handleKernelSignal,
  'persistent-pty.removed': handleKernelSignal,
  'session.inbox.enqueued': handleInboxEnqueued,
  'session.inbox.delivered': handleInboxRemoved,
  'session.inbox.cancelled': handleInboxRemoved,
  'session.inbox.delivery.changed': handleInboxDeliveryChanged,
  'session.revert.staged': handleRevertStaged,
  'session.revert.cleared': handleRevertCleared,
  // 确认回滚 = 消息被删：状态照旧清掉，消息重载由 chatStore 的事件钩子做（这里只有纯归约）
  'session.revert.committed': handleRevertCleared,
  'session.usage.updated': handleKernelSignal,
  'mcp.status.changed': handleKernelSignal,
  'mcp.resources.changed': handleKernelSignal,
  'mcp.event': handleKernelSignal,
  'installation.update-available': handleKernelSignal,
  'installation.updated': handleKernelSignal,
  'vcs.branch.updated': handleKernelSignal,
  'filesystem.changed': handleKernelSignal,
  'skill.updated': handleKernelSignal,
  'agent.updated': handleKernelSignal,
  'command.updated': handleKernelSignal,
  'config.updated': handleKernelSignal,
  'session.tool.durable': handleKernelSignal,
  'space.updated': handleKernelSignal,
  'space.deleted': handleKernelSignal,
  'space.resync': handleKernelSignal,
  'message.part.delta': handlePartDelta,
  'message.part.updated': handlePartUpdated,
  'message.part.removed': handlePartRemoved,
  'message.updated': handleMessageUpdated,
  'message.removed': handleMessageRemoved,
  'session.created': handleSessionCreated,
  'session.updated': handleSessionUpdated,
  'session.deleted': handleSessionDeleted,
  'session.status': handleSessionStatus,
  'session.idle': handleSessionIdle,
  'session.diff': handleSessionDiff,
  'session.error': handleSessionError,
  'permission.asked': handlePermissionAsked,
  'permission.replied': handlePermissionReplied,
}
