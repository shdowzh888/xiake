// 暇客 Xiake — 聊天状态管理
// 纯状态 + 薄 action 入口，业务逻辑在 chatFlow.ts / sseHandlers.ts

import { create } from 'zustand'
import { getEngine } from '@/lib/engine'
import { isElectron, getAPI } from '@/lib/ipc'
import { sendMessageFlow, pendingQueuedSendCount, isEphemeralSessionId } from './chatFlow'
import { pushRecentPrompt } from '@/lib/recentPrompts'
import { safeJsonParse } from '@/lib/safeJson'
import { translateModelError, toErrorInfo, appendSessionError, type ChatErrorInfo } from '@/lib/errorTranslate'
import { SSE_HANDLER_MAP, applyMergedDelta } from './sseHandlers'
import { buildProjectLookup, findProjectByLookup } from './projectIndex'
import { normalizeRevert } from '@/lib/engine/revert'
import { SKIP_FORM_MESSAGE } from '@/lib/engine/form'
import type {
  SessionInfo,
  MessageWithParts,
  SessionStatusInfo,
  PermissionRequest,
  FileDiff,
  DraftAttachment,
  KernelProject,
  InboxItem,
  RevertState,
  FormInfo,
  FormAnswer,
  FormActionResult,
} from '@/lib/xiakeTypes'

// === 本地 Session 追踪 ===
const MY_SESSIONS_KEY = 'mySessionIds'
const PINNED_SESSIONS_KEY = 'pinned-sessions'
// 项目 = 工作目录。内核 project 表是权威来源；这里只记「用户显式添加过的目录」和本地显示名，
// 不做任何会话归属记录 —— 归属完全由会话自己的 directory / projectID 决定。
const PROJECT_PATHS_KEY = 'project-paths'
const PROJECT_NAMES_KEY = 'project-names'
const LAST_PROJECT_DIR_KEY = 'last-project-directory'
// 被「从侧栏移除」的项目目录。内核没有 project.delete，而且项目里可能还有会话；
// 隐藏后不再显示为项目，其中的会话回到「对话」区
const HIDDEN_PROJECTS_KEY = 'hidden-projects'

// 「新建对话失败」错误条的前缀：失败时写进 lastError，成功时要认出来并清掉。
// 单独提出来是为了用同一个口径判断「这是不是新建对话留下的错误」。
const CREATE_FAILED_PREFIX = '新建对话失败：'

/** 侧栏项目条目：内核项目优先，本地新增的目录在内核登记前也能显示 */
export interface KernelProjectEntry {
  /** 内核 project id；本地新增、还没有会话的目录为空串 */
  id: string
  directory: string
  name: string
  vcs?: string
  /** 目录是否仍然存在：被移动 / 删除后会话绑定的 location 失效 */
  exists?: boolean
}

/** 路径归一化：统一分隔符、去尾斜杠、Windows 盘符与大小写不敏感 */
export function normalizeDir(dir: string): string {
  const unified = (dir || '').replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[a-zA-Z]:/.test(unified) ? unified.toLowerCase() : unified
}

function baseName(dir: string): string {
  const parts = normalizeDir(dir).split('/')
  return parts[parts.length - 1] || dir
}

/**
 * 项目显示名去重：多个项目可能同名（比如两个仓库都叫 app）。
 * 同名时补上父目录，菜单里才不会出现两条一模一样的「移到 app」。
 */
export function projectUniqueLabel(project: KernelProjectEntry, all: KernelProjectEntry[]): string {
  const sameName = all.filter((p) => p.name === project.name)
  if (sameName.length <= 1) return project.name
  const parts = normalizeDir(project.directory).split('/')
  const parent = parts.length >= 2 ? parts[parts.length - 2] : ''
  return parent ? `${project.name} · ${parent}` : project.name
}

/**
 * 新会话默认目录：优先「上次用的项目」，但它必须仍是可见项目；
 * 否则退回第一个可用项目，避免把新会话建到已移除/已不存在的目录。
 */
export function pickDefaultDirectory(state: {
  projects: KernelProjectEntry[]
  lastProjectDirectory: string | null
}): string | undefined {
  const visible = state.projects.filter((p) => p.exists !== false)
  const last = state.lastProjectDirectory
  if (last && visible.some((p) => normalizeDir(p.directory) === normalizeDir(last))) return last
  return visible[0]?.directory
}

// 按会话隔离的 AbortController：直连模式下会话 A 流式输出时切去会话 B 发消息，不再互相误杀
const abortControllers = new Map<string, AbortController>()

// 各异步刷新的请求序守卫：慢返回的旧响应绝不覆写新状态
let loadSessionsSeq = 0
let loadProjectsSeq = 0
const loadMessagesSeq = new Map<string, number>()
const refreshInboxSeq = new Map<string, number>()
const refreshFormsSeq = new Map<string, number>()

// 显式「切换当前会话」的计数。
// createSession 可能要等内核宿主启动（冷启动几秒），期间用户手动切了会话 ——
// 那就别把当前会话抢回来（不然后台完成的会话会顶掉用户刚点的那个）
let sessionSwitchSeq = 0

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

// === 项目：本地只存「添加过的目录」与显示名；会话归属由内核 directory / projectID 决定 ===

async function getProjectPaths(): Promise<string[]> {
  if (!isElectron()) return []
  const raw = await getAPI().settings.get(PROJECT_PATHS_KEY)
  return safeJsonParse<string[]>(raw, []).filter((p): p is string => typeof p === 'string' && !!p)
}

async function setProjectPaths(paths: string[]) {
  if (!isElectron()) return
  await getAPI().settings.set(PROJECT_PATHS_KEY, JSON.stringify(paths))
}

async function getProjectNames(): Promise<Record<string, string>> {
  if (!isElectron()) return {}
  const raw = await getAPI().settings.get(PROJECT_NAMES_KEY)
  return safeJsonParse<Record<string, string>>(raw, {})
}

async function setProjectNames(names: Record<string, string>) {
  if (!isElectron()) return
  await getAPI().settings.set(PROJECT_NAMES_KEY, JSON.stringify(names))
}

async function getLastProjectDir(): Promise<string | null> {
  if (!isElectron()) return null
  const v = await getAPI().settings.get(LAST_PROJECT_DIR_KEY)
  return v && v.trim() ? v : null
}

async function setLastProjectDir(dir: string) {
  if (!isElectron()) return
  await getAPI().settings.set(LAST_PROJECT_DIR_KEY, dir)
}

async function getHiddenProjects(): Promise<string[]> {
  if (!isElectron()) return []
  const raw = await getAPI().settings.get(HIDDEN_PROJECTS_KEY)
  return safeJsonParse<string[]>(raw, []).filter((p): p is string => typeof p === 'string' && !!p)
}

async function setHiddenProjects(dirs: string[]) {
  if (!isElectron()) return
  await getAPI().settings.set(HIDDEN_PROJECTS_KEY, JSON.stringify(dirs))
}

/**
 * 给会话找项目：
 * 1. projectID 精确命中（内核按项目登记，最可靠）；
 * 2. 内核已经给出 projectID 但不在可见项目里 → 不猜，交给「未归入项目」
 *    （否则被移除的子项目会被父目录项目吸收）；
 * 3. 没有 projectID 的旧会话才按目录路径兜底，取最深的根。
 */
export function findProjectForSession(
  session: SessionInfo,
  projects: KernelProjectEntry[],
): KernelProjectEntry | undefined {
  // 规则只实现一份（projectIndex.ts 的 findProjectByLookup）：这里仅把项目数组包成索引。
  // 早先这里另写了一份同样的规则，与 projectIndex 那份出现过分歧
  // （projectID 命中不了时，一份返回 undefined、另一份按路径兜底）——
  // 侧栏归属与输入框项目 chip 因此可能显示不同项目。
  return findProjectByLookup(session, buildProjectLookup(projects))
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

  // === 项目（= 工作目录，数据来自内核 project 表）===
  projects: KernelProjectEntry[]
  /** 被「从侧栏移除」的项目目录：会话不删，界面据此标「未归入项目」 */
  hiddenProjects: string[]
  /** 最近一次「新建对话 / 移入」用的目录，新会话默认落在它里面 */
  lastProjectDirectory: string | null

  // === 消息（按 sessionID 索引）===
  messages: Record<string, MessageWithParts[]>

  // === Session 状态 ===
  sessionStatus: Record<string, SessionStatusInfo>
  /** 内核消息队列：按会话存「排队中（尚未发出）的消息」 */
  sessionInbox: Record<string, InboxItem[]>
  /** 队列暂停态：本轮被用户停止后置位 —— 排队消息要等下一次正常结束才发（文案据此改） */
  inboxPaused: Record<string, boolean>
  /** 检查点回滚：按会话存「已标记的回滚点」（内核 SessionInfo.revert 的精简版） */
  sessionRevert: Record<string, RevertState>
  /** 提问表单（session.form）：按会话存「待回答的表单」—— 没答完这一轮一直是忙态 */
  sessionForms: Record<string, FormInfo[]>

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
  /**
   * 按会话记住错误历史（按时间递增）：
   * 失败留下的空助手消息靠它渲染引导卡片 —— 卡片要留在失败的那一轮上，
   * 所以存的是历史而不是「最后一次」。
   */
  sessionErrors: Record<string, ChatErrorInfo[]>
  setLastError: (error: string | null, info?: Omit<ChatErrorInfo, 'at'> | null) => void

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
  /** 重新拉取排队消息（缺省当前会话）；宿主没就绪时保留上一次结果，不清空 */
  refreshInbox: (sessionID?: string | null) => Promise<void>
  /** 取消一条排队消息 */
  cancelInboxItem: (sessionID: string, inboxID: string) => Promise<void>
  /** 在指定消息**之前**标记回滚点；files=true 时连带恢复工作区文件。成功返回 true */
  stageRevert: (sessionID: string, messageID: string, files?: boolean) => Promise<boolean>
  /** 取消已标记的回滚（文件一并还原） */
  clearRevert: (sessionID: string) => Promise<void>
  /** 确认回滚：内核删除这条**及之后**的消息，之后重载消息列表 */
  commitRevert: (sessionID: string) => Promise<void>
  /** 重新拉取待回答的表单（缺省当前会话）；宿主没就绪时保留上一次结果，不清空 */
  refreshForms: (sessionID?: string | null) => Promise<void>
  /** 提交表单答案；成功或表单已结束（already_settled / not_found）都会把卡片收起 */
  replyForm: (sessionID: string, formID: string, answer: FormAnswer) => Promise<FormActionResult>
  /** 跳过表单：「用户跳过了这个问题」作为 tool failure 回给模型 */
  cancelForm: (sessionID: string, formID: string) => Promise<FormActionResult>
  replyPermission: (sessionID: string, permissionID: string, reply: 'once' | 'always' | 'reject') => Promise<void>
  deleteSession: (sessionID: string) => Promise<void>
  createSession: (title?: string, directory?: string) => Promise<SessionInfo | null>
  renameSession: (sessionID: string, title: string) => Promise<void>
  loadPinnedSessions: () => Promise<void>
  togglePinSession: (sessionID: string) => Promise<void>

  // === 项目（目录型）：新建/加载/重命名/移除/移动会话 ===
  loadProjects: () => Promise<void>
  addProject: (directory: string) => Promise<void>
  renameProject: (directory: string, name: string) => Promise<void>
  removeProject: (directory: string) => Promise<void>
  createSessionInProject: (directory: string, title?: string) => Promise<SessionInfo | null>
  /** 只改「新会话默认目录」：输入框顶部选中项目时用，不立刻建会话 */
  setDefaultDirectory: (directory: string) => Promise<void>
  moveSessionToProject: (sessionID: string, directory: string) => Promise<{ ok: boolean; error?: string }>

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
  // 已经 ready 时不把状态倒退回 initializing（避免 server.connected 晚于 connectToServer 造成状态闪烁）
  if (get().serverState.status !== 'ready') {
    set({ serverState: { status: 'initializing', ...baseFromState() } })
  }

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
  setCurrentSession: (id) => {
    sessionSwitchSeq++
    set({ currentSessionID: id })
    // 切到有排队消息 / 待答表单的会话要能立刻看到；失败不影响切换本身
    if (id) {
      void get().refreshInbox(id)
      void get().refreshForms(id)
    }
  },

  // === Session 列表 ===
  sessions: [],
  setSessions: (sessions) => set({ sessions }),
  pinnedSessionIds: [],
  archivedSessions: [],

  // === 会话文件夹 ===
  projects: [],
  hiddenProjects: [],
  lastProjectDirectory: null,

  // === 消息 ===
  messages: {},

  // === Session 状态 ===
  sessionStatus: {},
  sessionInbox: {},
  inboxPaused: {},
  sessionRevert: {},
  sessionForms: {},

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
        sessionErrors: full.sessionID
          ? { ...s.sessionErrors, [full.sessionID]: appendSessionError(s.sessionErrors[full.sessionID], full) }
          : s.sessionErrors,
      }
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
    const seq = ++loadSessionsSeq
    try {
      // 内核离线 / 宿主重启中：保留现有列表，别把界面清成「暂无对话」
      if (!getEngine().isConnected) return
      const pinnedIds = await getPinnedSessionIds()
      // 内核 list() 默认返回全部会话（含归档），主列表必须显式排除，否则归档会话会回到列表里。
      // 内核库是应用私有的（~/.xiake/opencode），不再按 mySessionIds 过滤：
      // 那份 id 名单会被多实例并发写坏，导致真实会话「凭空消失」；子代理会话（有 parentID）不进主列表。
      const allSessions = await getEngine().listSessions({ archived: false })
      if (seq !== loadSessionsSeq) return
      const sessions = allSessions.filter((s) => !s.parentID)
      // 回滚点挂在会话字段上：启动 / 切回会话时靠它恢复回滚条与消息截断
      const reverts: Record<string, RevertState> = {}
      for (const s of sessions) {
        const rv = normalizeRevert(s.revert)
        if (rv) reverts[s.id] = rv
      }
      set({ sessions: sortSessions(sessions, pinnedIds), pinnedSessionIds: pinnedIds, sessionRevert: reverts })
      // 会话带目录信息，项目清单跟着会话一起刷新（首次加载时内核项目表才完整）
      void get().loadProjects()
    } catch (err) {
      console.error('loadSessions error:', err)
    }
  },

  loadArchivedSessions: async () => {
    try {
      const all = await getEngine().listSessions({ archived: true })
      set({ archivedSessions: sortSessions(all.filter((s) => !s.parentID), []) })
    } catch (err) {
      console.error('loadArchivedSessions error:', err)
    }
  },

  setSessionArchived: async (sessionID: string, archived: boolean) => {
    if (isEphemeralSessionId(sessionID)) return false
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
    // 离线直连的 ephemeral 会话不在内核库中，内核断连时也不应用空数组覆盖本地缓存
    if (isEphemeralSessionId(sessionID) || !getEngine().isConnected) return
    const seq = (loadMessagesSeq.get(sessionID) ?? 0) + 1
    loadMessagesSeq.set(sessionID, seq)
    try {
      const msgs = await getEngine().getMessages(sessionID)
      if (loadMessagesSeq.get(sessionID) !== seq) return
      set((state) => ({
        messages: { ...state.messages, [sessionID]: msgs },
      }))
    } catch (err) {
      console.error('loadMessages error:', err)
    }
  },

  sendMessage: async (text: string, attachments?: DraftAttachment[], skills?: { id: string }[]) => {
    let controllerKey = get().currentSessionID || '__pending__'
    // 仅中止同一会话上一条仍在直连中的请求，不误伤其他会话
    const prev = abortControllers.get(controllerKey)
    if (prev) prev.abort()
    const abortController = new AbortController()
    abortControllers.set(controllerKey, abortController)
    const bindAbortController = (realSessionID: string) => {
      if (!realSessionID || realSessionID === controllerKey) return
      if (abortControllers.get(controllerKey) === abortController) {
        abortControllers.delete(controllerKey)
      }
      controllerKey = realSessionID
      abortControllers.set(controllerKey, abortController)
    }
    // T3.7：记录最近 prompt（仅文本，附件不进最近 prompt 避免路径噪音）
    if (text.trim()) pushRecentPrompt(text).catch(() => {})
    try {
      await sendMessageFlow(text, attachments || [], abortController, {
        get,
        set,
        trackSession,
        loadSessions: get().loadSessions,
        bindAbortController,
      }, skills)
    } finally {
      if (abortControllers.get(controllerKey) === abortController) {
        abortControllers.delete(controllerKey)
      }
    }
  },

  // === 消息队列（内核 session.inbox）===

  refreshInbox: async (sessionID?: string | null) => {
    const sid = sessionID ?? get().currentSessionID
    if (!sid) return
    const seq = (refreshInboxSeq.get(sid) ?? 0) + 1
    refreshInboxSeq.set(sid, seq)
    if (!selectors.isAgentMode(get())) {
      // 直连 fallback 没有内核队列：清掉残留，免得排队条挂在离线会话上
      set((s) => {
        if (!s.sessionInbox[sid]) return {}
        const next = { ...s.sessionInbox }
        delete next[sid]
        return { sessionInbox: next }
      })
      return
    }
    try {
      const items = await getEngine().listInbox(sid)
      if (refreshInboxSeq.get(sid) !== seq) return
      set((s) => {
        const prev = s.sessionInbox[sid] || []
        // 内容没变就不写回：轮询 / 事件频繁触发时避免无谓重建 store
        const same =
          prev.length === items.length &&
          prev.every(
            (p, i) =>
              p.id === items[i].id &&
              p.text === items[i].text &&
              p.delivery === items[i].delivery &&
              p.fileCount === items[i].fileCount &&
              p.createdAt === items[i].createdAt,
          )
        // 队列空了就顺手清掉「已停止」标记，下次排队从正常文案开始。
        // 这一支要放在 same 短路之前：列表本来就空时 same 为真，标记会永远留着
        if (items.length === 0 && s.inboxPaused[sid]) {
          const nextPaused = { ...s.inboxPaused }
          delete nextPaused[sid]
          return {
            ...(same ? {} : { sessionInbox: { ...s.sessionInbox, [sid]: items } }),
            inboxPaused: nextPaused,
          }
        }
        if (same) return {}
        return { sessionInbox: { ...s.sessionInbox, [sid]: items } }
      })
    } catch {
      // 宿主没就绪就保留上一次的队列 —— 不能清空，否则排队条凭空消失（同陷阱 17 的列表降级口径）
    }
  },

  cancelInboxItem: async (sessionID: string, inboxID: string) => {
    // 递增序防止在途的旧 refreshInbox 把刚取消的条目写回
    refreshInboxSeq.set(sessionID, (refreshInboxSeq.get(sessionID) ?? 0) + 1)
    try {
      const r = await getEngine().cancelInbox(sessionID, inboxID)
      if (!r.ok) {
        set({ lastError: `取消排队失败：${r.error || '未知错误'}`, lastErrorInfo: null })
        return
      }
      set((s) => {
        const list = s.sessionInbox[sessionID]
        if (!list) return {}
        const next = list.filter((i) => i.id !== inboxID)
        // 最后一条取消了就把「已停止」标记一起清掉
        if (next.length === 0 && s.inboxPaused[sessionID]) {
          const nextPaused = { ...s.inboxPaused }
          delete nextPaused[sessionID]
          return { sessionInbox: { ...s.sessionInbox, [sessionID]: next }, inboxPaused: nextPaused }
        }
        return { sessionInbox: { ...s.sessionInbox, [sessionID]: next } }
      })
    } catch (e) {
      set({ lastError: `取消排队失败：${e instanceof Error ? e.message : String(e)}`, lastErrorInfo: null })
    }
  },

  // === 检查点回滚（session.revert）===
  // 内核三个方法都要求会话 idle：忙时回 BusyError，这里统一转成 lastError 提示，不静默

  stageRevert: async (sessionID: string, messageID: string, files?: boolean) => {
    if (isEphemeralSessionId(sessionID)) {
      set({ lastError: '离线临时对话不支持检查点回滚', lastErrorInfo: null })
      return false
    }
    try {
      const rv = await getEngine().stageRevert(sessionID, messageID, files ? { files: true } : undefined)
      set((s) => ({ sessionRevert: { ...s.sessionRevert, [sessionID]: rv } }))
      return true
    } catch (e) {
      // lastErrorInfo 必须一起清：状态栏按钮只看分类，留着上一条的分类会给出错误的「去配置 / 换模型」引导
      set({ lastError: `回滚失败：${e instanceof Error ? e.message : String(e)}`, lastErrorInfo: null })
      return false
    }
  },

  clearRevert: async (sessionID: string) => {
    if (isEphemeralSessionId(sessionID)) return
    try {
      await getEngine().clearRevert(sessionID)
      set((s) => {
        if (!s.sessionRevert[sessionID]) return {}
        const next = { ...s.sessionRevert }
        delete next[sessionID]
        return { sessionRevert: next }
      })
    } catch (e) {
      set({ lastError: `取消回滚失败：${e instanceof Error ? e.message : String(e)}`, lastErrorInfo: null })
    }
  },

  commitRevert: async (sessionID: string) => {
    if (isEphemeralSessionId(sessionID)) return
    try {
      await getEngine().commitRevert(sessionID)
      set((s) => {
        const next = { ...s.sessionRevert }
        delete next[sessionID]
        return { sessionRevert: next }
      })
      // 内核已把这批消息删掉：不重载的话界面还挂着已经不存在的消息
      await get().loadMessages(sessionID)
    } catch (e) {
      set({ lastError: `确认回滚失败：${e instanceof Error ? e.message : String(e)}`, lastErrorInfo: null })
    }
  },

  // === 提问表单（session.form）===
  // 内核的 question 工具没答完之前这一轮一直是忙态：表单入列即出卡，答完 / 跳过 / 别的窗口答了都出列。

  refreshForms: async (sessionID?: string | null) => {
    const sid = sessionID ?? get().currentSessionID
    if (!sid) return
    const seq = (refreshFormsSeq.get(sid) ?? 0) + 1
    refreshFormsSeq.set(sid, seq)
    if (!selectors.isAgentMode(get())) {
      // 直连 fallback 没有内核表单：清掉残留，免得卡片挂在离线会话上
      set((s) => {
        if (!s.sessionForms[sid]) return {}
        const next = { ...s.sessionForms }
        delete next[sid]
        return { sessionForms: next }
      })
      return
    }
    try {
      const forms = await getEngine().listForms(sid)
      if (refreshFormsSeq.get(sid) !== seq) return
      set((s) => {
        const prev = s.sessionForms[sid] || []
        // 表单创建后内容不会变（只增删）：id 序列一致就不写回，避免无谓重建 store
        const same = prev.length === forms.length && prev.every((p, i) => p.id === forms[i].id)
        if (same) return {}
        if (forms.length === 0) {
          const next = { ...s.sessionForms }
          delete next[sid]
          return { sessionForms: next }
        }
        return { sessionForms: { ...s.sessionForms, [sid]: forms } }
      })
    } catch {
      // 宿主没就绪就保留上一次的表单 —— 不能清空，否则卡片凭空消失（同陷阱 17 / 22 的列表降级口径）
    }
  },

  replyForm: async (sessionID: string, formID: string, answer: FormAnswer) => {
    // 递增序防止在途的旧 refreshForms 把刚答完的表单写回
    refreshFormsSeq.set(sessionID, (refreshFormsSeq.get(sessionID) ?? 0) + 1)
    // 出列：卡片收起（成功 / 已结束都走这里；失败保留卡片）
    const remove = () =>
      set((s) => {
        const list = s.sessionForms[sessionID]
        if (!list?.length) return {}
        const next = list.filter((f) => f.id !== formID)
        if (next.length === list.length) return {}
        if (next.length === 0) {
          const rest = { ...s.sessionForms }
          delete rest[sessionID]
          return { sessionForms: rest }
        }
        return { sessionForms: { ...s.sessionForms, [sessionID]: next } }
      })
    try {
      const r = await getEngine().replyForm(sessionID, formID, answer)
      if (r.ok) {
        remove()
        return { ok: true }
      }
      // 表单已被别处回答 / 已不存在：卡片收起，界面给一条轻提示（不写 lastError）
      if (r.code === 'already_settled' || r.code === 'not_found') {
        remove()
        return {
          ok: false,
          code: r.code,
          error: r.code === 'already_settled' ? '这张表单已经在别处回答了' : '这张表单已失效',
        }
      }
      return { ok: false, error: r.error || '提交失败', code: r.code || 'error' }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), code: 'error' }
    }
  },

  cancelForm: async (sessionID: string, formID: string) => {
    // 递增序防止在途的旧 refreshForms 把刚跳过的表单写回
    refreshFormsSeq.set(sessionID, (refreshFormsSeq.get(sessionID) ?? 0) + 1)
    const remove = () =>
      set((s) => {
        const list = s.sessionForms[sessionID]
        if (!list?.length) return {}
        const next = list.filter((f) => f.id !== formID)
        if (next.length === list.length) return {}
        if (next.length === 0) {
          const rest = { ...s.sessionForms }
          delete rest[sessionID]
          return { sessionForms: rest }
        }
        return { sessionForms: { ...s.sessionForms, [sessionID]: next } }
      })
    try {
      const r = await getEngine().cancelForm(sessionID, formID, SKIP_FORM_MESSAGE)
      if (r.ok) {
        remove()
        return { ok: true }
      }
      if (r.code === 'already_settled' || r.code === 'not_found') {
        remove()
        return {
          ok: false,
          code: r.code,
          error: r.code === 'already_settled' ? '这张表单已经在别处回答了' : '这张表单已失效',
        }
      }
      return { ok: false, error: r.error || '跳过失败', code: r.code || 'error' }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), code: 'error' }
    }
  },

  abortSession: async () => {
    const state = get()

    // 停止后排队消息不会立刻发出（内核只在「正常收尾」时排空 inbox）：给这一轮记个标记，
    // 排队条据此换成「已停止」文案，别再说「当前回答结束后自动发送」
    const markInboxPaused = (sessionID: string) =>
      set((s) => {
        // 队列可能还在 admission 路上（入队事件 ~3 秒才到）：有排队发送在途也算有队列，
        // 否则这期间按停止会漏标，排队条回头仍显示「当前回答结束后自动发送」
        const hasQueue = (s.sessionInbox[sessionID]?.length ?? 0) > 0 || pendingQueuedSendCount(sessionID) > 0
        if (!hasQueue || s.inboxPaused[sessionID]) return {}
        return { inboxPaused: { ...s.inboxPaused, [sessionID]: true } }
      })

    const sid = state.currentSessionID
    const ctrlKey = sid || '__pending__'
    // 严格按当前会话查 controller：有明确 sessionID 时不回退查 '__pending__'，防止误杀另一条新建对话的直连请求
    const ctrl = abortControllers.get(ctrlKey)
    if (ctrl) {
      ctrl.abort()
      if (abortControllers.get(ctrlKey) === ctrl) abortControllers.delete(ctrlKey)
      if (sid) {
        set((s) => ({
          sessionStatus: { ...s.sessionStatus, [sid]: { type: 'idle' } },
        }))
        // Agent 模式下 AbortController 只是个占位，真正在跑的是内核 —— 必须让内核也停下，
        // 否则界面已经空闲、内核还在继续执行并继续往会话里写内容
        if (selectors.isAgentMode(state)) {
          try {
            await getEngine().abortSession(sid)
          } catch (err) {
            console.error('abortSession (kernel) error:', err)
          }
        }
        markInboxPaused(sid)
      }
      return
    }

    if (!sid) return
    try {
      await getEngine().abortSession(sid)
    } catch (err) {
      console.error('abortSession error:', err)
      // 内核断连/重启时兜底恢复空闲，避免界面永久卡在忙碌态
      set((s) => ({
        sessionStatus: { ...s.sessionStatus, [sid]: { type: 'idle' } },
      }))
    }
    markInboxPaused(sid)
  },

  replyPermission: async (sessionID: string, permissionID: string, reply: 'once' | 'always' | 'reject') => {
    const removeReq = () =>
      set((state) => {
        const requests = state.permissionRequests[sessionID]?.filter((r) => r.id !== permissionID) || []
        return {
          permissionRequests: { ...state.permissionRequests, [sessionID]: requests },
        }
      })
    try {
      await getEngine().replyPermission(sessionID, permissionID, reply)
      removeReq()
    } catch (err) {
      console.error('replyPermission error:', err)
      const msg = err instanceof Error ? err.message : String(err)
      // 已失效 / 已在别处答复的权限请求收起弹窗，其余失败给用户可见提示
      if (/not found|already|settled|expired/i.test(msg)) {
        removeReq()
      } else {
        set({ lastError: `权限答复失败：${msg}`, lastErrorInfo: null })
      }
    }
  },

  deleteSession: async (sessionID: string) => {
    try {
      // 离线直连的 ephemeral 会话不在内核库中，直接清理本地状态；真实会话先删内核再改本地置顶
      if (!isEphemeralSessionId(sessionID)) {
        await getEngine().deleteSession(sessionID)
      }
      await untrackSession(sessionID)
      const latestPinned = get().pinnedSessionIds.filter((id) => id !== sessionID)
      await setPinnedSessionIds(latestPinned)
      const ctrl = abortControllers.get(sessionID)
      if (ctrl) {
        ctrl.abort()
        abortControllers.delete(sessionID)
      }
      set((state) => {
        const newSessions = state.sessions.filter((s) => s.id !== sessionID)
        const newMessages = { ...state.messages }
        delete newMessages[sessionID]
        const newStatus = { ...state.sessionStatus }
        delete newStatus[sessionID]
        const newPerms = { ...state.permissionRequests }
        delete newPerms[sessionID]
        const newInbox = { ...state.sessionInbox }
        delete newInbox[sessionID]
        // 其余按会话索引的本地状态（含草稿附件 base64 与 diff）一并清掉，防内存泄漏
        const newPaused = { ...state.inboxPaused }
        delete newPaused[sessionID]
        const newRevert = { ...state.sessionRevert }
        delete newRevert[sessionID]
        const newErrors = { ...state.sessionErrors }
        delete newErrors[sessionID]
        const newForms = { ...state.sessionForms }
        delete newForms[sessionID]
        const newDiffs = { ...state.sessionDiffs }
        delete newDiffs[sessionID]
        const newDrafts = { ...state.draftAttachments }
        delete newDrafts[sessionID]
        return {
          sessions: newSessions,
          archivedSessions: state.archivedSessions.filter((s) => s.id !== sessionID),
          messages: newMessages,
          sessionStatus: newStatus,
          sessionInbox: newInbox,
          inboxPaused: newPaused,
          sessionRevert: newRevert,
          sessionForms: newForms,
          sessionErrors: newErrors,
          sessionDiffs: newDiffs,
          draftAttachments: newDrafts,
          permissionRequests: newPerms,
          pinnedSessionIds: state.pinnedSessionIds.filter((id) => id !== sessionID),
          currentSessionID: state.currentSessionID === sessionID ? null : state.currentSessionID,
        }
      })
    } catch (err) {
      console.error('deleteSession error:', err)
      set({
        lastError: `删除会话失败：${err instanceof Error ? err.message : String(err)}`,
        lastErrorInfo: null,
      })
    }
  },

  createSession: async (title?: string, directory?: string) => {
    // 判据：等待期间用户有没有手动切过会话（切换计数变了就说明切过）
    const seq = sessionSwitchSeq
    try {
      // 目录优先级：显式传入 > 上次用的项目（仍可见）> 第一个可用项目
      const dir = directory || pickDefaultDirectory(get()) || undefined
      const session = await getEngine().createSession({ title, directory: dir })
      await trackSession(session.id)
      if (dir) await setLastProjectDir(dir)
      set((state) => ({
        // 按 id 去重：避免与并发的 loadSessions / session.created 事件重复插入同一条会话
        sessions: sortSessions(
          [session, ...state.sessions.filter((s) => s.id !== session.id)],
          state.pinnedSessionIds,
        ),
        // 等待期间用户切走了会话：新会话照进列表，但不抢当前会话
        currentSessionID: sessionSwitchSeq === seq ? session.id : state.currentSessionID,
        lastProjectDirectory: dir ?? state.lastProjectDirectory,
        // 新建成功：把上次「新建对话失败」那条清掉 —— 否则用户失败一次、重试成功，
        // 状态栏还挂着一条已经过期的错误（ChatStatusBar 里 lastError 优先级最高）。
        // 只清自己那一条：发送失败等提示留着，发送路径不经过这个 action。
        // 判定必须按**写回这一刻**的 state.lastError 现算：await 期间可能又冒出一条
        // 新的发送失败错误 —— 拿 await 之前的旧值判，会把那条新错误一起清掉。
        lastError: state.lastError?.startsWith(CREATE_FAILED_PREFIX) ? null : state.lastError,
        lastErrorInfo: state.lastError?.startsWith(CREATE_FAILED_PREFIX) ? null : state.lastErrorInfo,
      }))
      return session
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      console.error('createSession error:', err)
      // 失败也要给「这条错误属于哪一类」：上一条发送失败留下的额度分类还挂着时，
      // 状态栏文本说「内核未运行」、按钮却还在催你去充额度（ChatStatusBar 只看
      // lastErrorInfo 决定给不给「去配置 / 换个模型」），排查方向直接被带偏。
      // 按本次错误重新分类；分类不了就置 null，绝不留着上一条的分类。
      let info: ChatErrorInfo | null = null
      try {
        info = toErrorInfo(translateModelError(reason))
      } catch {
        info = null
      }
      set((state) => ({
        // 新建失败必须清掉当前会话：否则用户点「新建对话」后紧接着发消息，
        // 消息会落进上一条对话（真机 2026-12-11 复现）
        currentSessionID: sessionSwitchSeq === seq ? null : state.currentSessionID,
        // 真实原因给出去：原来只写 console，用户只看到「啥都没有」
        lastError: `${CREATE_FAILED_PREFIX}${reason}`,
        lastErrorInfo: info,
      }))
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
      // 向上抛出以便重命名弹窗保留并提示真实原因，不再静默关闭
      throw err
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

  // === 项目（目录型） ===

  loadProjects: async () => {
    const seq = ++loadProjectsSeq
    try {
      const [paths, names, lastDir, hidden, kernel] = await Promise.all([
        getProjectPaths(),
        getProjectNames(),
        getLastProjectDir(),
        getHiddenProjects(),
        // 内核项目表拿不到 ≠ 整个刷新放弃：降级成 kernel.ok=false，
        // 本地 project-paths / hidden-projects 的变更照样生效（沿用上一次的 id）。
        // 以前这里是裸调 listProjects()，它一抛（宿主没就绪）整个 Promise.all 就 reject，
        // set({ projects }) 不执行 —— 宿主挂着时「移除项目」这类本地变更全都不生效。
        getEngine().listProjects().catch((err) => {
          console.error('loadProjects: 内核项目表不可用:', err)
          return { ok: false, data: [] as KernelProject[], error: String((err as Error)?.message || err) }
        }),
      ])
      if (seq !== loadProjectsSeq) return
      const kernelProjects: KernelProject[] = kernel.ok ? kernel.data : []
      const sessions = get().sessions
      // 内核没就绪且本地也没有项目清单时，保留上一次的项目，避免视图切换闪没。
      // 但**本地变更必须照样生效**：移除（写 hidden-projects）与改名（写 project-names）
      // 都落在本地设置里，整段放弃会让用户看到「点了没反应」——
      // 设置其实已经保存，要等内核恢复才生效，表现为「这次点击丢了」。
      if (!kernel.ok && paths.length === 0 && get().projects.length > 0) {
        const hiddenDirs = new Set(hidden.map(normalizeDir))
        set({
          // 被移除的目录从列表里去掉；内核独有（本地没有清单）的项目原样保留，避免闪没
          projects: get()
            .projects.filter((p) => !hiddenDirs.has(normalizeDir(p.directory)))
            .map((p) => ({ ...p, name: names[normalizeDir(p.directory)] || p.name })),
          hiddenProjects: hidden,
          lastProjectDirectory: lastDir,
        })
        return
      }
      const hiddenSet = new Set(hidden.map(normalizeDir))
      const isDirOrAncestorHidden = (dir: string) => {
        const norm = normalizeDir(dir)
        if (!norm) return false
        if (hiddenSet.has(norm)) return true
        for (const h of hiddenSet) {
          if (h && norm.startsWith(h + '/')) return true
        }
        return false
      }

      // 候选目录 = 用户显式添加的 + 内核里「确实有我会话」的目录（过滤掉 home / 安装目录一类噪声）
      const byDir = new Map<string, KernelProjectEntry>()
      const addEntry = (dir: string, project?: KernelProject) => {
        const key = normalizeDir(dir)
        if (!key || byDir.has(key) || hiddenSet.has(key)) return
        const display = names[key] || project?.name || baseName(dir)
        byDir.set(key, { id: project?.id ?? '', directory: dir, name: display, vcs: project?.vcs })
      }

      // 「这个项目有没有我的会话」：原来对每个项目都全量扫一遍 sessions，
      // 还会重复做路径归一化 —— 会话上千、项目几十时就是几万次字符串运算。
      // 现在先把会话的 projectID 与归一化目录各收成一份集合，查询变 O(1)。
      const sessionProjectIDs = new Set<string>()
      const sessionDirs = new Set<string>()
      for (const s of sessions) {
        if (s.projectID) sessionProjectIDs.add(s.projectID)
        const d = normalizeDir(s.directory)
        if (d) sessionDirs.add(d)
      }

      for (const p of kernelProjects) {
        const hasMine =
          (!!p.id && sessionProjectIDs.has(p.id)) || sessionDirs.has(normalizeDir(p.canonical))
        if (!hasMine) continue
        addEntry(p.canonical, p)
      }
      // 归一化目录 → 内核项目：同样预先建表，避免每个本地目录都全量找一遍
      const kernelByDir = new Map<string, KernelProject>()
      for (const p of kernelProjects) {
        const key = normalizeDir(p.canonical)
        if (key && !kernelByDir.has(key)) kernelByDir.set(key, p)
      }
      for (const dir of paths) {
        addEntry(dir, kernelByDir.get(normalizeDir(dir)))
      }

      // 有会话但目录没登记的（例如旧版本建的会话）：按目录兜底成项目，避免会话在侧栏里"消失"
      // 匹配用项目索引（预先算好归一化根目录），不再为每个会话重建一份项目数组去扫
      const lookup = buildProjectLookup([...byDir.values()])
      const kernelByID = new Map<string, KernelProject>()
      for (const p of kernelProjects) {
        if (p.id && !kernelByID.has(p.id)) kernelByID.set(p.id, p)
      }
      for (const s of sessions) {
        const dir = s.directory
        if (!dir) continue
        const known = findProjectByLookup(s, lookup)
        if (known) continue
        const project = kernelByID.get(s.projectID ?? '')
        const targetDir = project?.canonical || dir
        // 内核离线降级时 kernelByID 为空：若该会话目录属于某个已隐藏项目的子目录，绝不能让子目录凭空复活
        if (!kernel.ok && isDirOrAncestorHidden(targetDir)) continue
        addEntry(targetDir, project)
      }

      // 内核不可用时别把条目的 id 抹成空串：会话带 projectID，条目没 id 就全部失配，
      // 会话会整片掉进「对话」区、项目计数归零（宿主重启那几秒特别明显）。
      // 顺序有讲究：必须放在**自动项目补建之后** —— 自动发现的项目（只有会话、
      // 不在 project-paths 里）正是在上面那个循环里才进 byDir 的，放前面沿用不到它，
      // id 留空 → 会话失去项目归属（findProjectByLookup 命中不了 projectID）。
      if (!kernel.ok) {
        const prevByDir = new Map(get().projects.map((p) => [normalizeDir(p.directory), p]))
        for (const entry of byDir.values()) {
          const prev = prevByDir.get(normalizeDir(entry.directory))
          if (prev?.id && !entry.id) entry.id = prev.id
        }
      }

      const projects = [...byDir.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))

      // 有会话的目录**不写回 project-paths**：那个键的语义是「用户显式添加过的目录」
      // （见 CLAUDE.md）。自动并进来有三重代价：读路径（loadProjects 被 loadSessions 调用）
      // 偷偷改用户设置；用户再也分不清哪些是自己加的、哪些是它自作主张加的；
      // 想撤销只能走 removeProject，而那条路是塞进 hidden-projects（隐藏，不是取消添加）。
      // 这里只在内存里把它当项目：会话还在就显示，会话删光就消失；
      // 想长期保留的目录，用户自己添加一次即可。

      // 目录可能被移动 / 删除：标出来，新建对话与项目操作据此提示
      // 批量查：一次 IPC 往返拿到全部结果（原写法每个项目一次往返，项目多就是 N 次）
      let checked = projects.map((p) => ({ ...p, exists: true }))
      if (isElectron()) {
        try {
          const flags = await getAPI().native.pathExistsMany(projects.map((p) => p.directory))
          // 只有明确的 false 才算「目录不存在」：结果缺位 / 调用失败都按存在处理，
          // 误标会让用户以为项目丢了
          checked = projects.map((p, i) => ({ ...p, exists: flags[i] !== false }))
        } catch {
          // 查不到就保持 exists: true（与原来逐个 catch(() => true) 的行为一致）
        }
      }
      if (seq !== loadProjectsSeq) return
      set({ projects: checked, hiddenProjects: hidden, lastProjectDirectory: lastDir })
    } catch (err) {
      console.error('loadProjects error:', err)
    }
  },

  addProject: async (directory: string) => {
    const dir = directory.trim()
    if (!dir) return
    const key = normalizeDir(dir)
    const paths = await getProjectPaths()
    if (!paths.some((p) => normalizeDir(p) === key)) {
      await setProjectPaths([...paths, dir])
    }
    // 重新添加 = 取消之前的隐藏
    const hidden = await getHiddenProjects()
    if (hidden.some((p) => normalizeDir(p) === key)) {
      await setHiddenProjects(hidden.filter((p) => normalizeDir(p) !== key))
    }
    // 添加即视为「上次用的项目」：下一次新建对话直接落在这个目录
    await setLastProjectDir(dir)
    set({ lastProjectDirectory: dir })
    await get().loadProjects()
  },

  renameProject: async (directory: string, name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const key = normalizeDir(directory)
    const names = await getProjectNames()
    names[key] = trimmed
    await setProjectNames(names)
    // 内核里有这个项目就同步改名，跨设备/CLI 看到的也是新名字；失败不阻断本地显示
    const entry = get().projects.find((p) => normalizeDir(p.directory) === key)
    if (entry?.id) {
      const r = await getEngine().updateProject(entry.id, { name: trimmed })
      if (!r.ok) console.error('renameProject (kernel) error:', r.error)
    }
    await get().loadProjects()
  },

  // 从侧栏移除项目：内核没有 project.delete（且项目里可能还有会话），
  // 所以只隐藏该目录；其中的会话回到「对话」区，会话本身不删
  removeProject: async (directory: string) => {
    const key = normalizeDir(directory)
    const paths = await getProjectPaths()
    await setProjectPaths(paths.filter((p) => normalizeDir(p) !== key))
    const names = await getProjectNames()
    if (names[key]) {
      delete names[key]
      await setProjectNames(names)
    }
    const hidden = await getHiddenProjects()
    if (!hidden.some((p) => normalizeDir(p) === key)) {
      await setHiddenProjects([...hidden, directory])
    }
    await get().loadProjects()
  },

  createSessionInProject: async (directory: string, title?: string) => {
    const session = await get().createSession(title, directory)
    if (session) {
      await setLastProjectDir(directory)
      set({ lastProjectDirectory: directory })
    }
    return session
  },

  setDefaultDirectory: async (directory: string) => {
    if (!directory.trim()) return
    await setLastProjectDir(directory)
    set({ lastProjectDirectory: directory })
  },

  // 移到项目 = 内核 session.move：真正把会话的 cwd 换到目标目录，不是本地记一笔归属
  moveSessionToProject: async (sessionID: string, directory: string) => {
    if (isEphemeralSessionId(sessionID)) {
      await setLastProjectDir(directory)
      set({ lastProjectDirectory: directory })
      return { ok: true }
    }
    const r = await getEngine().moveSession(sessionID, directory)
    if (!r.ok) return r
    await setLastProjectDir(directory)
    set({ lastProjectDirectory: directory })
    await get().loadSessions()
    await get().loadProjects()
    return { ok: true }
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
          // 非 delta 事件：先刷新队列中更早攒下的 delta，再应用当前完整事件，避免顺序反置造成文本重复
          if (pendingDeltas.size > 0) flushDeltas()
          const state = get()
          const update = handler(state, payload)
          if (update) {
            set(update)
          }
          // 别的客户端确认回滚时内核已经删了消息：本端要重载，否则界面上还挂着已删除的内容。
          // 这条判断必须在 if (update) 外面：本地没有这个回滚点时 handleRevertCleared 返回 null，
          // 放进 if 里会让重载被一起跳过
          if (eventType === 'session.revert.committed') {
            const sid = (payload.properties as any)?.sessionID
            if (sid && get().currentSessionID === sid) void get().loadMessages(sid)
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
      pollGeneration++
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      pendingDeltas.clear()
      handlers.forEach((unsub) => unsub())
    }
  },

  retryInit: () => {
    // 重试要走完整连接流程（重新探测 + startServer）：轮询只对已建立连接的客户端有意义，
    // 服务都没起来的场景下 pollUntilReady 只会空转 30 秒再报超时。
    import('@/lib/api').then(({ connectToServer }) => connectToServer()).catch(() => {})
  },
}))
