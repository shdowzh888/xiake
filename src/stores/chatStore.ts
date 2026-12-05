// 暇客 Xiake — 聊天状态管理
// 纯状态 + 薄 action 入口，业务逻辑在 chatFlow.ts / sseHandlers.ts

import { create } from 'zustand'
import { getEngine } from '@/lib/engine'
import { isElectron, getAPI } from '@/lib/ipc'
import { sendMessageFlow } from './chatFlow'
import { pushRecentPrompt } from '@/lib/recentPrompts'
import { safeJsonParse } from '@/lib/safeJson'
import type { ChatErrorInfo } from '@/lib/errorTranslate'
import {
  createFolderId,
  getSessionFolders,
  removeSessionFromFolders,
  setSessionFolders,
  type SessionFolder,
} from '@/lib/sessionFolders'
import { SSE_HANDLER_MAP, applyMergedDelta } from './sseHandlers'
import type {
  SessionInfo,
  MessageWithParts,
  SessionStatusInfo,
  PermissionRequest,
  FileDiff,
  DraftAttachment,
} from '@/lib/xiakeTypes'

// === 本地 Session 追踪 ===
const MY_SESSIONS_KEY = 'mySessionIds'
const PINNED_SESSIONS_KEY = 'pinned-sessions'

let currentAbortController: AbortController | null = null

async function getMySessionIds(): Promise<Set<string>> {
  if (!isElectron()) return new Set()
  const raw = await getAPI().settings.get(MY_SESSIONS_KEY)
  return new Set(safeJsonParse<string[]>(raw, []))
}

async function trackSession(sessionID: string) {
  if (!isElectron()) return
  const ids = await getMySessionIds()
  ids.add(sessionID)
  await getAPI().settings.set(MY_SESSIONS_KEY, JSON.stringify([...ids]))
}

async function untrackSession(sessionID: string) {
  if (!isElectron()) return
  const ids = await getMySessionIds()
  ids.delete(sessionID)
  await getAPI().settings.set(MY_SESSIONS_KEY, JSON.stringify([...ids]))
}

async function getPinnedSessionIds(): Promise<string[]> {
  if (!isElectron()) return []
  const raw = await getAPI().settings.get(PINNED_SESSIONS_KEY)
  return safeJsonParse<string[]>(raw, [])
}

async function setPinnedSessionIds(ids: string[]) {
  if (!isElectron()) return
  await getAPI().settings.set(PINNED_SESSIONS_KEY, JSON.stringify(ids))
}

function sortSessions(sessions: SessionInfo[], pinnedIds: string[]) {
  const pinned = new Set(pinnedIds)
  return [...sessions].sort((a, b) => {
    const ap = pinned.has(a.id) ? 1 : 0
    const bp = pinned.has(b.id) ? 1 : 0
    if (ap !== bp) return bp - ap
    return b.time.updated - a.time.updated
  })
}

// === 状态接口 ===

// 连接状态机：discriminated union，只允许合法组合
export type ServerState =
  | { status: 'disconnected' }
  | { status: 'connecting'; port: number; password: string; mode: string }
  | { status: 'initializing'; port: number; password: string; mode: string }
  | { status: 'ready'; port: number; password: string; mode: string }
  | { status: 'error'; error: string; port: number; password: string; mode: string }

// 便捷 selector（组件可以从 serverState 派生，不用记联合键）
export const selectors = {
  // 「已连接」= 服务真正可用（ready）。connecting/initializing/error 都不算：
  // 否则初始化中会被误判为已连接，Settings 的 CLI 安装入口因此永远不出现。
  serverConnected: (s: ChatState) => s.serverState.status === 'ready',
  serverReady: (s: ChatState) => s.serverState.status === 'ready',
  isAgentMode: (s: ChatState) => s.serverState.status === 'ready',
  isInitializing: (s: ChatState) => s.serverState.status === 'initializing',
  isDirectMode: (s: ChatState) => s.serverState.status === 'disconnected',
  initError: (s: ChatState) => (s.serverState.status === 'error' ? s.serverState.error : null),
  serveMode: (s: ChatState) => (s.serverState.status === 'disconnected' ? 'unknown' : s.serverState.mode),
  serverPort: (s: ChatState) => (s.serverState.status === 'disconnected' ? null : s.serverState.port),
  serverPassword: (s: ChatState) => (s.serverState.status === 'disconnected' ? '' : s.serverState.password),
}

export interface ChatState {
  // === 内核宿主连接状态（discriminated union）===
  serverState: ServerState
  setServerState: (state: ServerState) => void

  // === 当前 Session ===
  currentSessionID: string | null
  setCurrentSession: (id: string | null) => void

  // === Session 列表 ===
  sessions: SessionInfo[]
  setSessions: (sessions: SessionInfo[]) => void
  pinnedSessionIds: string[]
  /** 已归档会话：内核 list({ archived: true })，只出现在归档视图，不进主列表 */
  archivedSessions: SessionInfo[]

  // === 会话文件夹（手动分组，一个会话最多属于一个文件夹）===
  sessionFolders: SessionFolder[]

  // === 消息（按 sessionID 索引）===
  messages: Record<string, MessageWithParts[]>

  // === Session 状态 ===
  sessionStatus: Record<string, SessionStatusInfo>

  // === 权限请求 ===
  permissionRequests: Record<string, PermissionRequest[]>

  // === 文件 Diff ===
  sessionDiffs: Record<string, FileDiff[]>

  // === 草稿附件（按 sessionID 索引，切换 session 保留草稿）===
  draftAttachments: Record<string, DraftAttachment[]>
  addAttachment: (sessionID: string, att: DraftAttachment) => void
  addAttachments: (sessionID: string, atts: DraftAttachment[]) => void
  removeAttachment: (sessionID: string, id: string) => void
  clearAttachments: (sessionID: string) => void

  // === 错误 ===
  lastError: string | null
  /** 最近一次错误的结构化信息：状态条与失败气泡据此决定给「去配置 / 换模型」引导 */
  lastErrorInfo: ChatErrorInfo | null
  /** 按会话记住最后一次错误：失败留下的空助手消息靠它渲染引导卡片 */
  sessionErrors: Record<string, ChatErrorInfo>
  setLastError: (error: string | null, info?: Omit<ChatErrorInfo, 'at'> | null) => void
  clearSessionError: (sessionID: string) => void

  // === 当前模型/Provider ===
  currentProvider: string
  currentModel: string
  /** 用户是否显式选过模型：选过之后，模型目录刷新带来的自动缺省不再覆盖 */
  modelPickedByUser: boolean
  setModel: (providerId: string, modelId: string) => void
  /** 自动缺省模型（目录刷新时用）：用户显式选过就什么都不做 */
  applyDefaultModel: (providerId: string, modelId: string) => void

  // === 可用模型列表 ===
  availableProviders: Array<{ id: string; name: string; models: Array<{ id: string; name: string }> }>
  /** 内核目录里当前可用的模型数；null = 还没查到（宿主未就绪 / 离线） */
  availableModelCount: number | null
  setAvailableModelCount: (n: number | null) => void

  // === Actions ===
  loadSessions: () => Promise<void>
  /** 归档视图用：内核 list() 默认返回全部会话，只有显式 archived:true 才只给归档 */
  loadArchivedSessions: () => Promise<void>
  /** 归档 / 取消归档，成功返回 true */
  setSessionArchived: (sessionID: string, archived: boolean) => Promise<boolean>
  loadMessages: (sessionID: string) => Promise<void>
  sendMessage: (text: string, attachments?: DraftAttachment[], skills?: { id: string }[]) => Promise<void>
  abortSession: () => Promise<void>
  replyPermission: (sessionID: string, permissionID: string, reply: 'once' | 'always' | 'reject') => Promise<void>
  deleteSession: (sessionID: string) => Promise<void>
  createSession: (title?: string) => Promise<SessionInfo | null>
  renameSession: (sessionID: string, title: string) => Promise<void>
  loadPinnedSessions: () => Promise<void>
  togglePinSession: (sessionID: string) => Promise<void>
  loadSessionFolders: () => Promise<void>
  createSessionFolder: (name: string) => Promise<void>
  renameSessionFolder: (folderID: string, name: string) => Promise<void>
  deleteSessionFolder: (folderID: string) => Promise<void>
  moveSessionToFolder: (sessionID: string, folderID: string | null) => Promise<void>

  // === SSE ===
  initSSE: () => () => void
  retryInit: () => void
}

// 轮询 listSkills 直到内核宿主就绪或超时（30 次 × 1s）
// initSSE 的 server.connected 与 retryInit 共用，避免两份近乎复制的轮询逻辑分叉。
// 防重入：SSE 重连/用户重试会并发启动多条链，用代际计数让旧链在过期后停止 setState，
// 否则旧链的超时 error 会改写新链刚写入的 ready，状态机来回抖动。
let pollGeneration = 0
function pollUntilReady(get: () => ChatState, set: (partial: Partial<ChatState>) => void) {
  const gen = ++pollGeneration
  // 从当前 serverState 取 port/password/mode（disconnected 时填零/unknown）
  const baseFromState = () => {
    const s = get().serverState
    return s.status !== 'disconnected'
      ? { port: s.port, password: s.password, mode: s.mode }
      : { port: 0, password: '', mode: 'unknown' }
  }
  set({ serverState: { status: 'initializing', ...baseFromState() } })

  const checkReady = async (retries = 0) => {
    if (gen !== pollGeneration) return // 已有更新的轮询启动，本链作废
    const cur = baseFromState()
    if (retries > 30) {
      set({
        serverState: {
          status: 'error',
          error: '初始化超时 — 内核未能在 30 秒内就绪，请重试',
          ...cur,
        },
      })
      get().loadSessions()
      return
    }
    try {
      await getEngine().listSkills()
      if (gen !== pollGeneration) return // await 期间有新链启动，本链不得再写状态
      set({ serverState: { status: 'ready', ...baseFromState() } })
      get().loadSessions()
    } catch {
      setTimeout(() => checkReady(retries + 1), 1000)
    }
  }
  checkReady()
}

export const useChatStore = create<ChatState>()((set, get) => ({
  // === 连接状态 ===
  serverState: { status: 'disconnected' },
  setServerState: (state) => set({ serverState: state }),

  // === 当前 Session ===
  currentSessionID: null,
  setCurrentSession: (id) => set({ currentSessionID: id }),

  // === Session 列表 ===
  sessions: [],
  setSessions: (sessions) => set({ sessions }),
  pinnedSessionIds: [],
  archivedSessions: [],

  // === 会话文件夹 ===
  sessionFolders: [],

  // === 消息 ===
  messages: {},

  // === Session 状态 ===
  sessionStatus: {},

  // === 权限请求 ===
  permissionRequests: {},

  // === 文件 Diff ===
  sessionDiffs: {},

  // === 草稿附件 ===
  draftAttachments: {},
  addAttachment: (sessionID, att) =>
    set((s) => ({
      draftAttachments: {
        ...s.draftAttachments,
        [sessionID]: [...(s.draftAttachments[sessionID] || []), att],
      },
    })),
  // 批量添加（paste / drop 一次性 N 条），单次 set 避免 N 次 re-render
  // 空数组直接返回，避免无谓的引用变更
  addAttachments: (sessionID, atts) => {
    if (atts.length === 0) return
    set((s) => ({
      draftAttachments: {
        ...s.draftAttachments,
        [sessionID]: [...(s.draftAttachments[sessionID] || []), ...atts],
      },
    }))
  },
  removeAttachment: (sessionID, id) =>
    set((s) => ({
      draftAttachments: {
        ...s.draftAttachments,
        [sessionID]: (s.draftAttachments[sessionID] || []).filter((a) => a.id !== id),
      },
    })),
  clearAttachments: (sessionID) =>
    set((s) => {
      const next = { ...s.draftAttachments }
      delete next[sessionID]
      return { draftAttachments: next }
    }),

  // === 错误 ===
  lastError: null,
  lastErrorInfo: null,
  sessionErrors: {},
  setLastError: (error, info) =>
    set((s) => {
      if (!error) return { lastError: null, lastErrorInfo: null }
      if (!info) return { lastError: error, lastErrorInfo: null }
      const full: ChatErrorInfo = { ...info, at: Date.now() }
      return {
        lastError: error,
        lastErrorInfo: full,
        sessionErrors: full.sessionID ? { ...s.sessionErrors, [full.sessionID]: full } : s.sessionErrors,
      }
    }),
  clearSessionError: (sessionID) =>
    set((s) => {
      if (!s.sessionErrors[sessionID]) return {}
      const next = { ...s.sessionErrors }
      delete next[sessionID]
      return { sessionErrors: next }
    }),

  // === 当前模型/Provider ===
  currentProvider: 'xiake',
  currentModel: '',
  modelPickedByUser: false,
  setModel: (providerId: string, modelId: string) =>
    set({ currentProvider: providerId, currentModel: modelId, modelPickedByUser: true }),
  applyDefaultModel: (providerId: string, modelId: string) => {
    if (get().modelPickedByUser) return
    set({ currentProvider: providerId, currentModel: modelId })
  },

  // === 可用模型列表 ===
  availableProviders: [],
  availableModelCount: null,
  setAvailableModelCount: (n) => {
    if (get().availableModelCount !== n) set({ availableModelCount: n })
  },

  // ============================================================
  // Actions
  // ============================================================

  loadSessions: async () => {
    try {
      const myIds = await getMySessionIds()
      const pinnedIds = await getPinnedSessionIds()
      // 内核 list() 默认返回全部会话（含归档），主列表必须显式排除，否则归档会话会回到列表里
      const allSessions = await getEngine().listSessions({ archived: false })
      const sessions = allSessions.filter((s) => myIds.has(s.id))
      set({ sessions: sortSessions(sessions, pinnedIds), pinnedSessionIds: pinnedIds })
    } catch (err) {
      console.error('loadSessions error:', err)
    }
  },

  loadArchivedSessions: async () => {
    try {
      const myIds = await getMySessionIds()
      const all = await getEngine().listSessions({ archived: true })
      set({ archivedSessions: sortSessions(all.filter((s) => myIds.has(s.id)), []) })
    } catch (err) {
      console.error('loadArchivedSessions error:', err)
    }
  },

  setSessionArchived: async (sessionID: string, archived: boolean) => {
    try {
      // 内核 session.update 无返回值，主进程写完回读一次，这里拿到的是最新会话
      const updated = await getEngine().updateSession(sessionID, { archived })
      set((state) => ({
        sessions: archived
          ? state.sessions.filter((s) => s.id !== sessionID)
          : sortSessions(
              [updated, ...state.sessions.filter((s) => s.id !== sessionID)],
              state.pinnedSessionIds,
            ),
        archivedSessions: archived
          ? sortSessions([updated, ...state.archivedSessions.filter((s) => s.id !== sessionID)], [])
          : state.archivedSessions.filter((s) => s.id !== sessionID),
        // 归档的若是当前会话，主区不留会话：归档会话不该继续停在聊天面上
        currentSessionID: archived && state.currentSessionID === sessionID ? null : state.currentSessionID,
      }))
      return true
    } catch (err) {
      console.error('setSessionArchived error:', err)
      return false
    }
  },

  loadMessages: async (sessionID: string) => {
    try {
      const msgs = await getEngine().getMessages(sessionID)
      set((state) => ({
        messages: { ...state.messages, [sessionID]: msgs },
      }))
    } catch (err) {
      console.error('loadMessages error:', err)
    }
  },

  sendMessage: async (text: string, attachments?: DraftAttachment[], skills?: { id: string }[]) => {
    // 若上一条请求仍在进行，先中止它，避免 currentAbortController 被覆盖后失联
    if (currentAbortController) {
      currentAbortController.abort()
    }
    const abortController = new AbortController()
    currentAbortController = abortController
    // T3.7：记录最近 prompt（仅文本，附件不进最近 prompt 避免路径噪音）
    if (text.trim()) pushRecentPrompt(text).catch(() => {})
    try {
      await sendMessageFlow(text, attachments || [], abortController, {
        get,
        set,
        trackSession,
        loadSessions: get().loadSessions,
      }, skills)
    } finally {
      // 仅当仍是自己的 controller 时才清空，避免误清掉后续消息的 controller
      if (currentAbortController === abortController) {
        currentAbortController = null
      }
    }
  },

  abortSession: async () => {
    const state = get()

    if (currentAbortController) {
      currentAbortController.abort()
      currentAbortController = null
      if (state.currentSessionID) {
        set((s) => ({
          sessionStatus: { ...s.sessionStatus, [state.currentSessionID!]: { type: 'idle' } },
        }))
        // Agent 模式下 AbortController 只是个占位，真正在跑的是内核 —— 必须让内核也停下，
        // 否则界面已经空闲、内核还在继续执行并继续往会话里写内容
        if (selectors.isAgentMode(state)) {
          try {
            await getEngine().abortSession(state.currentSessionID)
          } catch (err) {
            console.error('abortSession (kernel) error:', err)
          }
        }
      }
      return
    }

    if (!state.currentSessionID) return
    try {
      await getEngine().abortSession(state.currentSessionID)
    } catch (err) {
      console.error('abortSession error:', err)
    }
  },

  replyPermission: async (sessionID: string, permissionID: string, reply: 'once' | 'always' | 'reject') => {
    try {
      await getEngine().replyPermission(sessionID, permissionID, reply)
      set((state) => {
        const requests = state.permissionRequests[sessionID]?.filter((r) => r.id !== permissionID) || []
        return {
          permissionRequests: { ...state.permissionRequests, [sessionID]: requests },
        }
      })
    } catch (err) {
      console.error('replyPermission error:', err)
    }
  },

  deleteSession: async (sessionID: string) => {
    try {
      await untrackSession(sessionID)
      const nextPinned = get().pinnedSessionIds.filter((id) => id !== sessionID)
      await setPinnedSessionIds(nextPinned)
      // 会话被删掉后同步从所属文件夹摘掉；落盘失败不阻断删除本身
      const prevFolders = get().sessionFolders
      const nextFolders = removeSessionFromFolders(prevFolders, sessionID)
      if (nextFolders !== prevFolders) {
        try {
          await setSessionFolders(nextFolders)
        } catch (err) {
          console.error('deleteSession (folder) error:', err)
        }
      }
      await getEngine().deleteSession(sessionID)
      set((state) => {
        const newSessions = state.sessions.filter((s) => s.id !== sessionID)
        const newMessages = { ...state.messages }
        delete newMessages[sessionID]
        const newStatus = { ...state.sessionStatus }
        delete newStatus[sessionID]
        const newPerms = { ...state.permissionRequests }
        delete newPerms[sessionID]
        return {
          sessions: newSessions,
          archivedSessions: state.archivedSessions.filter((s) => s.id !== sessionID),
          messages: newMessages,
          sessionStatus: newStatus,
          permissionRequests: newPerms,
          pinnedSessionIds: nextPinned,
          sessionFolders: nextFolders,
          currentSessionID: state.currentSessionID === sessionID ? null : state.currentSessionID,
        }
      })
    } catch (err) {
      console.error('deleteSession error:', err)
    }
  },

  createSession: async (title?: string) => {
    try {
      const session = await getEngine().createSession({ title })
      await trackSession(session.id)
      set((state) => ({
        sessions: sortSessions([session, ...state.sessions], state.pinnedSessionIds),
        currentSessionID: session.id,
      }))
      return session
    } catch (err) {
      console.error('createSession error:', err)
      return null
    }
  },

  renameSession: async (sessionID: string, title: string) => {
    try {
      const updated = await getEngine().updateSession(sessionID, { title })
      set((state) => ({
        sessions: sortSessions(
          state.sessions.map((s) => (s.id === sessionID ? { ...s, ...updated, title } : s)),
          state.pinnedSessionIds,
        ),
      }))
    } catch (err) {
      console.error('renameSession error:', err)
    }
  },

  loadPinnedSessions: async () => {
    const pinnedIds = await getPinnedSessionIds()
    set((state) => ({
      pinnedSessionIds: pinnedIds,
      sessions: sortSessions(state.sessions, pinnedIds),
    }))
  },

  togglePinSession: async (sessionID: string) => {
    const current = get().pinnedSessionIds
    const next = current.includes(sessionID) ? current.filter((id) => id !== sessionID) : [...current, sessionID]
    await setPinnedSessionIds(next)
    set((state) => ({
      pinnedSessionIds: next,
      sessions: sortSessions(state.sessions, next),
    }))
  },

  // === 会话文件夹 ===

  loadSessionFolders: async () => {
    try {
      const folders = await getSessionFolders()
      set({ sessionFolders: folders })
    } catch (err) {
      console.error('loadSessionFolders error:', err)
    }
  },

  createSessionFolder: async (name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const folder: SessionFolder = { id: createFolderId(), name: trimmed, sessionIds: [] }
    const next = [...get().sessionFolders, folder]
    await setSessionFolders(next)
    set({ sessionFolders: next })
  },

  renameSessionFolder: async (folderID: string, name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const current = get().sessionFolders
    if (!current.some((f) => f.id === folderID)) return
    const next = current.map((f) => (f.id === folderID ? { ...f, name: trimmed } : f))
    await setSessionFolders(next)
    set({ sessionFolders: next })
  },

  // 只删文件夹，其中的会话回到时间分组
  deleteSessionFolder: async (folderID: string) => {
    const current = get().sessionFolders
    if (!current.some((f) => f.id === folderID)) return
    const next = current.filter((f) => f.id !== folderID)
    await setSessionFolders(next)
    set({ sessionFolders: next })
  },

  // 一个会话最多属于一个文件夹：先从所有文件夹摘掉，再挂到目标
  moveSessionToFolder: async (sessionID: string, folderID: string | null) => {
    const stripped = get().sessionFolders.map((f) => ({
      ...f,
      sessionIds: f.sessionIds.filter((id) => id !== sessionID),
    }))
    const next = folderID
      ? stripped.map((f) => (f.id === folderID ? { ...f, sessionIds: [...f.sessionIds, sessionID] } : f))
      : stripped
    await setSessionFolders(next)
    set({ sessionFolders: next })
  },

  // ============================================================
  // SSE 事件处理（委托给 sseHandlers.ts）
  // 使用 rAF 批量合并 set()，避免每个 token 都触发一次 React 渲染
  // ============================================================

  initSSE: () => {
    const handlers: Array<() => void> = []

    // ── 批量更新机制 ──
    // 高频 delta 事件攒到 requestAnimationFrame 统一刷一次
    // 同一个 part 的多个 delta 会合并追加（避免中间态的不可变重建开销）
    const pendingDeltas: Map<
      string,
      { sessionID: string; messageID: string; partID: string; field: string; delta: string }
    > = new Map()
    let rafId: number | null = null

    function flushDeltas() {
      rafId = null
      if (pendingDeltas.size === 0) return
      const state = get()
      // 逐条套用不可变更新：applyMergedDelta 不改原 state，只返回新的 messages
      let newMessages = state.messages
      let dirty = false
      for (const [, d] of pendingDeltas) {
        const update = applyMergedDelta(
          { ...state, messages: newMessages } as any,
          d.sessionID,
          d.messageID,
          d.partID,
          d.field,
          d.delta,
        )
        if (update?.messages) {
          newMessages = update.messages
          dirty = true
        }
      }
      pendingDeltas.clear()
      if (dirty) set({ messages: newMessages })
    }

    function scheduleFlush() {
      if (!rafId) {
        rafId = requestAnimationFrame(flushDeltas)
      }
    }

    // delta 专用：合并同一 part 的多次追加
    function queueDelta(props: { sessionID: string; messageID: string; partID: string; field: string; delta: string }) {
      const key = `${props.sessionID}:${props.messageID}:${props.partID}:${props.field}`
      const existing = pendingDeltas.get(key)
      if (existing) {
        existing.delta += props.delta
      } else {
        pendingDeltas.set(key, { ...props })
      }
      scheduleFlush()
    }

    // 注册所有事件 handler
    for (const [eventType, handler] of Object.entries(SSE_HANDLER_MAP)) {
      handlers.push(
        getEngine().on(eventType, (payload) => {
          // delta 事件走专用队列（高频，需合并），合并后一次 set
          if (eventType === 'message.part.delta') {
            const { sessionID, messageID, partID, field, delta } = payload.properties as any
            if (sessionID && messageID && partID) {
              queueDelta({ sessionID, messageID, partID, field, delta })
              return
            }
          }
          // 非 delta 事件：即时 set()，确保后续 handler 看到最新状态
          // （message.updated 创建 message → message.part.updated 立即能找到）
          const state = get()
          const update = handler(state, payload)
          if (update) {
            set(update)
            // 同时刷 pending deltas（用最新状态计算，避免目标 part 被覆盖）
            if (pendingDeltas.size > 0) {
              const latest = get()
              let newMessages = latest.messages
              let dirty = false
              for (const [, d] of pendingDeltas) {
                const du = applyMergedDelta(
                  { ...latest, messages: newMessages } as any,
                  d.sessionID,
                  d.messageID,
                  d.partID,
                  d.field,
                  d.delta,
                )
                if (du?.messages) {
                  newMessages = du.messages
                  dirty = true
                }
              }
              pendingDeltas.clear()
              if (dirty) set({ messages: newMessages })
            }
          }
        }),
      )
    }

    // server.connected — 标记连接已建立，轮询直到初始化完成
    handlers.push(
      getEngine().on('server.connected', () => {
        pollUntilReady(get, set)
      }),
    )

    return () => {
      handlers.forEach((unsub) => unsub())
    }
  },

  retryInit: () => {
    // 重试要走完整连接流程（重新探测 + startServer）：轮询只对已建立连接的客户端有意义，
    // 服务都没起来的场景下 pollUntilReady 只会空转 30 秒再报超时。
    import('@/lib/api').then(({ connectToServer }) => connectToServer()).catch(() => {})
  },
}))
