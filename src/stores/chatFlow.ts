// chatFlow.ts — sendMessage 的两条路径编排（内核 Agent / 直连 fallback）
// 从 chatStore 抽出，store 只管状态，这里管业务流程

import { getEngine } from '@/lib/engine'
import { directChat, getDefaultProvider } from '@/lib/directChat'
import { isElectron, getAPI } from '@/lib/ipc'
import { getApiKey } from '@/lib/secret'
import { encodeFilePath } from '@/lib/fileUrl'
import { formatBytes } from '@/lib/attachments'
import {
  translateModelError,
  formatTranslatedError,
  toErrorInfo,
  appendSessionError,
  type TranslatedError,
} from '@/lib/errorTranslate'
import type { MessageWithParts, PartInput, DraftAttachment } from '@/lib/xiakeTypes'
import type { ChatState } from './chatStore'
import { selectors, pickDefaultDirectory } from './chatStore'

// ── 类型：sendMessage 需要从 store 读/写的接口 ──

// 离线（fallback）会话标记：不在 DB 里，刷新即丢
export const EPHEMERAL_SESSION_PREFIX = 'ephemeral-'

export function isEphemeralSessionId(id: string): boolean {
  return id.startsWith(EPHEMERAL_SESSION_PREFIX)
}

function makeEphemeralSessionId(): string {
  return EPHEMERAL_SESSION_PREFIX + crypto.randomUUID()
}

export interface ChatFlowDeps {
  get: () => ChatState
  set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => void
  trackSession: (id: string) => Promise<void>
  loadSessions: () => Promise<void>
  /** 新对话创建出真实/ephemeral sessionID 后，将当前请求的 AbortController 绑定到该 sessionID */
  bindAbortController?: (sessionID: string) => void
}

// ── 路径 1：Agent 模式（opencode-v2 内核在线） ──

// 正在等内核收下（admission）的排队消息条数：入队事件要 ~3 秒才到，
// 这期间用户按停止时队列列表还是空的 —— abortSession 靠它兜底打「已停止」标记
const pendingQueuedSends = new Map<string, number>()

export function pendingQueuedSendCount(sessionID: string): number {
  return pendingQueuedSends.get(sessionID) ?? 0
}

async function sendViaAgent(
  text: string,
  attachments: DraftAttachment[],
  deps: ChatFlowDeps,
  skills?: { id: string }[],
): Promise<boolean> {
  const state = deps.get()
  if (!selectors.serverConnected(state) || !getEngine().isConnected) return false

  let sessionID = state.currentSessionID

  // 如果没有当前 session，或当前是内核离线时创建的 ephemeral- 临时会话，在内核里新建真实会话
  // （直接把 ephemeral- ID 发给内核会必报 Session not found 且永久卡死）
  if (!sessionID || isEphemeralSessionId(sessionID)) {
    // title 优先用文本，否则用第一个附件文件名
    const titleSrc = text.trim() || attachments[0]?.filename || '新会话'
    try {
      const session = await getEngine().createSession({
        title: titleSrc.slice(0, 30) + (titleSrc.length > 30 ? '...' : ''),
        // 默认落在可用项目目录：会话从创建起就有正确 cwd（项目 = 工作目录）
        directory: pickDefaultDirectory(state),
      })
      sessionID = session.id
      deps.bindAbortController?.(sessionID)
      // 走 setCurrentSession 而不是裸 set：它会记一次「显式切换」，
      // 挂起的 createSession 回来时就不会把这条刚建好的会话抢走
      deps.get().setCurrentSession(sessionID)
      await deps.trackSession(sessionID)
      deps.loadSessions()
      deps.set((s) => ({ messages: { ...s.messages, [sessionID!]: [] } }))
    } catch (err) {
      deps.set({
        lastError: `创建会话失败: ${err instanceof Error ? err.message : String(err)}`,
        lastErrorInfo: null,
      })
      return true // 消费了这次调用，不要走 fallback
    }
  }

  // ── 构造 parts ──
  // 三类附件不同处理：
  //   - image：dataUrl 内联走 file part
  //   - text：file:// + 绝对路径走 file part，服务端 Read tool 按需读取
  //   - binary：不发 file part —— 把路径拼到 text part 末尾，让 Agent 自行用 Read/Bash 等工具按需打开
  //              （服务端 file:// 协议只把 text/plain 走 Read tool，binary mime 无内置处理通路）
  const parts: PartInput[] = []
  const binaryAtts = attachments.filter((a) => a.kind === 'binary' && a.absolutePath)
  const inlineAtts = attachments.filter((a) => a.kind !== 'binary')

  let finalText = text
  if (binaryAtts.length > 0) {
    // 路径用 backtick 包裹：Windows 反斜杠在 Markdown 里不会被吞，Agent 收到的 raw 字符串也保持原状
    const lines = binaryAtts
      .map((a) => `- \`${a.absolutePath}\`  (${a.mime}, ${formatBytes(a.sizeBytes)})`)
      .join('\n')
    const hint = `[用户附加了 ${binaryAtts.length} 个文件，请按需使用 Read/Bash 等工具读取：\n${lines}]`
    finalText = text.trim() ? `${text}\n\n${hint}` : hint
  }
  if (finalText.trim()) parts.push({ type: 'text', text: finalText })

  for (const att of inlineAtts) {
    if (att.dataUrl) {
      parts.push({ type: 'file', url: att.dataUrl, mime: att.mime, filename: att.filename })
    } else if (att.absolutePath) {
      parts.push({ type: 'file', url: encodeFilePath(att.absolutePath), mime: att.mime, filename: att.filename })
    }
    // 既无 dataUrl 也无 absolutePath：上游 buildAttachmentsBatch 不应产出这种附件，防御性跳过
  }
  // 防御：既没文本也没附件（入口已拦截）
  if (parts.length === 0) return true

  const opts: any = {}
  // @ 提及的技能：只带 id（内核 PromptInput.skills），@name 文本由输入框负责插入
  if (skills?.length) opts.skills = skills
  if (state.currentProvider && state.currentProvider !== 'xiake' && state.currentModel) {
    opts.model = { providerID: state.currentProvider, modelID: state.currentModel }
    try {
      if (isElectron()) {
        const key = await getApiKey(state.currentProvider)
        if (key) {
          await getEngine().setAuth(state.currentProvider, key)
        }
      }
    } catch (err) {
      console.warn('[chatFlow] sync apiKey to server failed:', err)
    }
  }

  // 会话正在跑：这条消息走内核队列（delivery: 'queue'），等这一轮结束自动发出 ——
  // 不再要求用户先按停止；界面上的排队条读的是同一个 session.inbox。
  // 判据放在置忙之前：一旦置忙，下一轮就会被误判成排队。
  const alreadyBusy = deps.get().sessionStatus[sessionID!]?.type === 'busy'
  if (alreadyBusy) opts.delivery = 'queue'
  // 在途排队发送登记：内核收下它要 2.4–3.3 秒，期间按停止也要能标上「已停止」
  const queueSessionID = alreadyBusy ? sessionID! : null
  if (queueSessionID) {
    pendingQueuedSends.set(queueSessionID, (pendingQueuedSends.get(queueSessionID) ?? 0) + 1)
  }

  // 发出去就置忙：内核从收下消息到开始执行有两三秒，这期间界面要是还能发送，连按两次就是两条消息。
  // 忙态随后由内核的 execution.started 事件兜底，收尾由引擎的 session.idle 恢复
  deps.set((s) => {
    const patch: Partial<import('./chatStore').ChatState> = {
      sessionStatus: { ...s.sessionStatus, [sessionID!]: { type: 'busy' as const } },
    }
    // 新一轮开始：之前「停止」留下的暂停标记直接 delete 清位，不残留 false 键
    if (s.inboxPaused?.[sessionID!] !== undefined) {
      const nextPaused = { ...s.inboxPaused }
      delete nextPaused[sessionID!]
      patch.inboxPaused = nextPaused
    }
    return patch
  })

  try {
    console.log('[chatFlow] sendViaAgent', {
      sessionID,
      provider: state.currentProvider,
      model: state.currentModel,
      partsCount: parts.length,
      opts,
    })
    await getEngine().sendMessage(sessionID, parts, opts)
    // 排队消息不在消息列表里（还在 inbox），补一次列表让排队条立刻出现
    if (alreadyBusy) void deps.get().refreshInbox(sessionID)
    return true // 成功
  } catch (err) {
    // 发送失败按「错误已消费」处理，不再自动降级到 directChat —— 请求可能已经发出，
    // 降级会重复发送、偷换 provider/model 并丢掉附件（见 AGENTS.md 发送路径约定）
    const raw = err instanceof Error ? err.message : String(err)
    const hasImage = attachments.some((a) => a.kind === 'image')
    const translated = translateModelError(raw, { hasImage })
    const friendly = formatTranslatedError(translated)
    const info = toErrorInfo(translated, sessionID)
    deps.set((s) => ({
      lastError: `发送失败：${friendly}`,
      lastErrorInfo: info,
      sessionErrors: { ...(s.sessionErrors || {}), [sessionID!]: appendSessionError(s.sessionErrors?.[sessionID!], info) },
      // 消息没发出去：只有本来空闲的会话才恢复忙态 —— 排队失败时这一轮还在跑，不能把忙碌状抹掉
      sessionStatus: alreadyBusy
        ? s.sessionStatus
        : { ...s.sessionStatus, [sessionID!]: { type: 'idle' as const } },
    }))
    return true
  } finally {
    if (queueSessionID) {
      const left = (pendingQueuedSends.get(queueSessionID) ?? 1) - 1
      if (left > 0) pendingQueuedSends.set(queueSessionID, left)
      else pendingQueuedSends.delete(queueSessionID)
    }
  }
}

// ── 路径 2：Fallback 模式（直连 Provider API） ──

async function sendViaDirectChat(
  text: string,
  attachments: DraftAttachment[],
  abortSignal: AbortSignal,
  deps: ChatFlowDeps,
): Promise<void> {
  const state = deps.get()
  let sessionID = state.currentSessionID

  // fallback 是纯文本路径，不支持多模态文件 part：附件丢弃并提示，若有文本则继续发文本
  if (attachments.length > 0) {
    deps.set({
      lastError: '附件需内核在线时发送，当前为直连 fallback 模式，附件已忽略。请待内核就绪后重试。',
      lastErrorInfo: null,
    })
  }

  if (!sessionID) {
    sessionID = makeEphemeralSessionId()
    deps.bindAbortController?.(sessionID)
    // 同上：离线兜底建的会话也要算一次「显式切换」
    deps.get().setCurrentSession(sessionID)
  }

  // 创建用户消息
  const userMsgId = crypto.randomUUID()
  const userMsg: MessageWithParts = {
    info: {
      id: userMsgId,
      sessionID,
      role: 'user',
      time: { created: Date.now() },
      agent: 'main',
      model: { providerID: '', modelID: '' },
    },
    parts: [{ type: 'text', id: crypto.randomUUID(), sessionID, messageID: userMsgId, text }],
  }

  let providerId = state.currentProvider || 'openai'
  let modelId = state.currentModel || ''
  // provider/model 必须同源：默认 provider 是 'xiake'（本应用内置 Agent），directChat 不认识它，
  // 此时或未选模型时统一回落到 getDefaultProvider 的同源组合，避免 provider/model 错配
  if (!modelId || providerId === 'xiake') {
    const dp = await getDefaultProvider()
    if (dp) {
      providerId = dp.providerId
      modelId = dp.modelId
    } else {
      const noProvider: TranslatedError = {
        category: 'auth',
        friendly: '还没有可用的模型',
        suggestion: '去「设置 → Provider」填一个 API Key，或登录 OpenCode 账号用官方免费模型',
        raw: 'no available provider',
      }
      const info = toErrorInfo(noProvider, sessionID)
      deps.set((s) => ({
        lastError: formatTranslatedError(noProvider),
        lastErrorInfo: info,
        sessionErrors: { ...(s.sessionErrors || {}), [sessionID!]: appendSessionError(s.sessionErrors?.[sessionID!], info) },
      }))
      return
    }
  }

  // 先把用户消息写进本地状态（离线/直连模式也能立即看到输入）
  if (!deps.get().messages[sessionID]?.some((m) => m.info.id === userMsgId)) {
    deps.set((s) => ({
      messages: {
        ...s.messages,
        [sessionID!]: [...(s.messages[sessionID!] || []), userMsg],
      },
    }))
  }

  // 收集对话历史
  const msgs = deps.get().messages[sessionID] || [userMsg]
  const history = msgs.map((m) => ({
    role: m.info.role,
    content: m.parts
      .filter((p): p is import('@/lib/xiakeTypes').TextPart => p.type === 'text')
      .map((p) => p.text)
      .join('\n'),
  }))

  // 加载 Memory + Skills 作为系统上下文
  if (isElectron()) {
    try {
      const api = getAPI()
      const [userMd, memoryMd] = await Promise.all([api.files.readMemory('user'), api.files.readMemory('memory')])
      let systemContext = ''
      if (userMd) systemContext += `## 用户画像（USER.md）\n\n${userMd}\n\n`
      if (memoryMd) systemContext += `## 项目记忆（MEMORY.md）\n\n${memoryMd}\n\n`

      const skills = await api.files.readSkills()
      if (skills && skills.length > 0) {
        systemContext += `## 技能规则（强制遵守）\n\n`
        for (const skill of skills) {
          systemContext += `### ${skill.name}\n${skill.content}\n\n`
        }
      }
      if (systemContext) {
        history.unshift({ role: 'system' as any, content: systemContext })
      }
    } catch (err) {
      console.warn('[chatFlow] load system context failed:', err)
    }
  }

  // 准备助手消息占位
  const assistantMsgId = crypto.randomUUID()
  const textPartId = crypto.randomUUID()

  const assistantMsg: MessageWithParts = {
    info: {
      id: assistantMsgId,
      sessionID: sessionID!,
      role: 'assistant',
      time: { created: Date.now() },
      agent: 'direct',
      model: { providerID: providerId, modelID: modelId },
    },
    parts: [
      {
        type: 'text',
        id: textPartId,
        sessionID: sessionID!,
        messageID: assistantMsgId,
        text: '',
      },
    ],
  }

  deps.set((s) => ({
    messages: {
      ...s.messages,
      [sessionID!]: [...(s.messages[sessionID!] || []), assistantMsg],
    },
    sessionStatus: {
      ...s.sessionStatus,
      [sessionID!]: { type: 'busy' as const, message: '直接连接中...' },
    },
  }))

  // 调用 directChat，流式回调更新
  try {
    await directChat(
      providerId,
      modelId,
      history,
      {
        onTextDelta: (delta: string) => {
          deps.set((s) => {
            const sessionMsgs = s.messages[sessionID!]
            if (!sessionMsgs) return {}
            const msgIdx = sessionMsgs.findIndex((m) => m.info.id === assistantMsgId)
            if (msgIdx < 0) return {}
            const msg = sessionMsgs[msgIdx]
            const partIdx = msg.parts.findIndex((p) => p.id === textPartId)
            if (partIdx < 0) return {}
            const newParts = [...msg.parts]
            const oldPart = newParts[partIdx] as import('@/lib/xiakeTypes').TextPart
            newParts[partIdx] = { ...oldPart, text: oldPart.text + delta }
            const newMsgs = [...sessionMsgs]
            newMsgs[msgIdx] = { ...msg, parts: newParts }
            return { messages: { ...s.messages, [sessionID!]: newMsgs } }
          })
        },
        onDone: (final: MessageWithParts) => {
          deps.set((s) => {
            const sessionMsgs = s.messages[sessionID!]
            if (!sessionMsgs) return {}
            const normalized: MessageWithParts = {
              info: {
                ...final.info,
                id: assistantMsgId,
                sessionID: sessionID!,
              },
              parts: final.parts.map((p) => ({ ...p, sessionID: sessionID!, messageID: assistantMsgId })),
            }
            const newMsgs = sessionMsgs.map((m) => (m.info.id === assistantMsgId ? normalized : m))
            return {
              messages: { ...s.messages, [sessionID!]: newMsgs },
              sessionStatus: { ...s.sessionStatus, [sessionID!]: { type: 'idle' } },
            }
          })
        },
        onError: (error: string) => {
          const hasImage = attachments.some((a) => a.kind === 'image')
          const translated = translateModelError(error, { hasImage })
          const friendly = formatTranslatedError(translated)
          const info = toErrorInfo(translated, sessionID)
          deps.set((s) => {
            const sessionMsgs = s.messages[sessionID!]
            if (!sessionMsgs) return {}
            const newMsgs = sessionMsgs.map((m) => {
              if (m.info.id !== assistantMsgId) return m
              return {
                ...m,
                parts: [
                  {
                    type: 'text' as const,
                    id: textPartId,
                    sessionID: sessionID!,
                    messageID: assistantMsgId,
                    text: `⚠️ ${friendly}`,
                  },
                ],
              }
            })
            return {
              messages: { ...s.messages, [sessionID!]: newMsgs },
              sessionStatus: { ...s.sessionStatus, [sessionID!]: { type: 'idle' } },
              lastError: friendly,
              lastErrorInfo: info,
              sessionErrors: { ...(s.sessionErrors || {}), [sessionID!]: appendSessionError(s.sessionErrors?.[sessionID!], info) },
            }
          })
        },
      },
      abortSignal,
    )
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      // 用户主动中止或同会话被新请求打断：确保恢复空闲，且移除空壳占位
      deps.set((s) => {
        const sessionMsgs = s.messages[sessionID!] || []
        const cleaned = sessionMsgs.filter((m) => {
          if (m.info.id !== assistantMsgId) return true
          return m.parts.some((p) => p.type === 'text' && p.text.length > 0)
        })
        return {
          messages: { ...s.messages, [sessionID!]: cleaned },
          sessionStatus: { ...s.sessionStatus, [sessionID!]: { type: 'idle' } },
        }
      })
    } else {
      const raw = err instanceof Error ? err.message : String(err)
      const hasImage = attachments.some((a) => a.kind === 'image')
      const translated = translateModelError(raw, { hasImage })
      const friendly = formatTranslatedError(translated)
      const info = toErrorInfo(translated, sessionID)
      deps.set((s) => {
        const sessionMsgs = s.messages[sessionID!] || []
        // 移除预插的空壳助手占位（或保留已有流式文本），失败原因由状态栏与失败引导卡展示
        const cleaned = sessionMsgs.filter((m) => {
          if (m.info.id !== assistantMsgId) return true
          return m.parts.some((p) => p.type === 'text' && p.text.length > 0)
        })
        return {
          messages: { ...s.messages, [sessionID!]: cleaned },
          lastError: `发送消息失败: ${friendly}`,
          lastErrorInfo: info,
          sessionErrors: { ...(s.sessionErrors || {}), [sessionID!]: appendSessionError(s.sessionErrors?.[sessionID!], info) },
          sessionStatus: { ...s.sessionStatus, [sessionID!]: { type: 'idle' } },
        }
      })
    }
  }
}

// ── 入口：编排三条路径 ──

export async function sendMessageFlow(
  text: string,
  attachments: DraftAttachment[],
  abortController: AbortController,
  deps: ChatFlowDeps,
  skills?: { id: string }[],
): Promise<void> {
  const hasText = text.trim().length > 0
  const hasAtt = attachments.length > 0
  if (!hasText && !hasAtt) return

  // 新一轮开始：清掉状态栏上的错误条
  // 但不清会话错误历史 —— 失败引导卡要留在失败的那一轮上，
  // 新一轮就抹掉的话，上一轮的失败提示会跟着消失
  deps.set({ lastError: null, lastErrorInfo: null })

  // 先尝试 Agent 模式
  const handled = await sendViaAgent(text, attachments, deps, skills)
  if (handled) return

  // fallback 到直连
  await sendViaDirectChat(text, attachments, abortController.signal, deps)
}
