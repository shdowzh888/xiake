// SSE 事件 → chatStore 状态更新
// 所有内核事件（主进程翻译后经 engine:event 推送）的处理逻辑，从 chatStore.initSSE() 抽出
// 每个 handler 返回 Partial<ChatState>（由调用方 set 进 store）

import type {
  MessageWithParts,
  SSEEventPayload,
  Part,
} from '@/lib/xiakeTypes'
import { partsEqual as partEqual, deepEqual } from '@/lib/engine/partEqual'
import type { ChatState } from './chatStore'
import { translateModelError, formatTranslatedError, toErrorInfo, appendSessionError } from '@/lib/errorTranslate'
import {
  markFreeModelsUnavailable,
  noteModelFailure,
  noteProviderFailure,
  QUOTA_FAILURE_TTL_MS,
} from '@/lib/freeModelState'

// ── 辅助：按 messageID 索引消息，避免 .map 遍历 ──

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

export function handleMessageUpdated(
  state: ChatState,
  payload: SSEEventPayload,
): Partial<ChatState> | null {
  const { sessionID, info } = payload.properties as any
  if (!sessionID || !info) return null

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
  if (!info) return null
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
  return {
    sessions: state.sessions.filter(s => s.id !== sessionID),
    messages: newMessages,
    sessionStatus: newStatus,
    sessionErrors: newErrors,
    currentSessionID: state.currentSessionID === sessionID ? null : state.currentSessionID,
  }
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
  // 记住这次撞的墙，缺省模型自动挑选时避开：
  // 额度用完是所有免费模型共享的（模型本身没坏）→ 只记 1 小时，
  // 记 24 小时会把当天剩下的时间都拉黑，额度重置了也不让再试；
  // 其余失败（地区限制、上游不可用等）按模型记 24 小时
  const quotaExhausted = translated.category === 'quota-exhausted'
  noteModelFailure(
    state.currentProvider,
    state.currentModel,
    raw,
    quotaExhausted ? QUOTA_FAILURE_TTL_MS : undefined,
  )
  if (quotaExhausted) {
    markFreeModelsUnavailable()
  } else if (/provider\.auth|api key has expired|not available in your country|request not allowed/i.test(raw)) {
    // 凭据坏了：这个 Provider 下的免费模型会一起失效，别一个个试
    noteProviderFailure(state.currentProvider, raw)
  }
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
  'form.created': handleKernelSignal,
  'form.replied': handleKernelSignal,
  'form.cancelled': handleKernelSignal,
  'worktree.updated': handleKernelSignal,
  'worktree.resolved': handleKernelSignal,
  'pty.created': handleKernelSignal,
  'pty.updated': handleKernelSignal,
  'pty.exited': handleKernelSignal,
  'pty.deleted': handleKernelSignal,
  'persistent-pty.added': handleKernelSignal,
  'persistent-pty.updated': handleKernelSignal,
  'persistent-pty.removed': handleKernelSignal,
  'session.inbox.enqueued': handleKernelSignal,
  'session.inbox.delivered': handleKernelSignal,
  'session.inbox.cancelled': handleKernelSignal,
  'session.inbox.delivery.changed': handleKernelSignal,
  'session.revert.staged': handleKernelSignal,
  'session.revert.cleared': handleKernelSignal,
  'session.revert.committed': handleKernelSignal,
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
