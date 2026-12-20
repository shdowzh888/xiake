// EngineClient — 内核抽象层
//
// 暇客 的聊天流量全部经过这个接口。当前只有 opencode-v2 一个实现
// （上游 OpenCode v2，@opencode/sdk 进程内宿主，经 IPC 桥接）；旧 fork 内核实现已随 v1.7 单内核收敛移除。
//
// 约定：
// 1. 事件词表以本应用归一化后的 { type, properties } 为准（SSEEventPayload），
//    各实现负责把内核原生事件翻译成这个词表 —— 消费方（sseHandlers/chatFlow）不感知内核差异。
// 2. 所有方法签名与旧 HTTP/SSE 客户端的公共面一致，这是从实际调用点反推的契约。

import type {
  SessionInfo,
  InboxItem,
  RevertState,
  FormInfo,
  FormDetail,
  FormAnswer,
  FormActionResult,
  MessageWithParts,
  PartInput,
  SkillInfo,
  FileDiff,
  AgentInfo,
  ProviderInfo,
  KernelModelInfo,
  KernelCommandInfo,
  KernelAgentInfo,
  KernelProject,
  HealthResponse,
  PermissionReply,
  KernelPermissionRule,
  SavedPermission,
  GlobalSSEEvent,
  SSEEventPayload,
} from '../xiakeTypes'

export type EventHandler = (payload: SSEEventPayload, event: GlobalSSEEvent) => void

export interface EngineConnectOptions {
  port?: number
  password?: string
}

export interface EngineSendMessageOptions {
  model?: { providerID: string; modelID: string }
  agent?: string
  // @ 提及的技能：内核 PromptInput.skills 只认 { id, mention? }，文本里的 @name 才是给模型看的
  skills?: { id: string }[]
  /** 'queue' = 当前这一轮跑完再发（忙碌时用）；缺省 = 立即发送 */
  delivery?: 'queue' | 'steer'
}

export interface EngineClient {
  // === 生命周期 ===
  connect(opts: EngineConnectOptions, onConnectionChange?: (connected: boolean) => void): () => void
  disconnect(): void
  readonly isConnected: boolean
  readonly serverUrl: string
  onConnectionChange(cb: (connected: boolean) => void): () => void

  // === 事件订阅 ===
  on(eventType: string, handler: EventHandler): () => void

  // === Session API ===
  listSessions(opts?: { archived?: boolean }): Promise<SessionInfo[]>
  createSession(opts?: { title?: string; parentID?: string; contextFrom?: string; directory?: string }): Promise<SessionInfo>
  /** 把会话挪到另一个项目目录（内核 session.move，真正切换 cwd） */
  moveSession(sessionID: string, directory: string): Promise<{ ok: boolean; error?: string }>
  /** 内核项目目录清单（project.list） */
  listProjects(): Promise<{ ok: boolean; data: KernelProject[]; error?: string }>
  updateProject(projectID: string, data: { name?: string }): Promise<{ ok: boolean; data?: KernelProject | null; error?: string }>
  getSession(sessionID: string): Promise<SessionInfo>
  updateSession(sessionID: string, data: { title?: string; permissions?: KernelPermissionRule[]; archived?: boolean }): Promise<SessionInfo>
  deleteSession(sessionID: string): Promise<void>

  // === Message / Prompt API ===
  getMessages(sessionID: string, opts?: { limit?: number; before?: string }): Promise<MessageWithParts[]>
  sendMessage(sessionID: string, parts: PartInput[], opts?: EngineSendMessageOptions): Promise<void>
  abortSession(sessionID: string): Promise<void>
  /** 内核消息队列：当前会话里排队中（尚未发出）的消息 */
  listInbox(sessionID: string): Promise<InboxItem[]>
  /** 取消一条排队消息 */
  cancelInbox(sessionID: string, inboxID: string): Promise<{ ok: boolean; error?: string }>

  // === 检查点回滚（session.revert）===
  /** 在指定消息**之前**标记回滚点；files=true 时连带把文件恢复到那一步（默认不动文件） */
  stageRevert(sessionID: string, messageID: string, opts?: { files?: boolean }): Promise<RevertState>
  /** 取消已标记的回滚（被恢复过文件的话一起还原） */
  clearRevert(sessionID: string): Promise<void>
  /** 确认回滚：内核删除这条**及之后**的消息 */
  commitRevert(sessionID: string): Promise<void>

  // === 提问表单（session.form / question 工具）===
  /** 当前会话里待回答的表单（内核只返回 pending；没答完这一轮一直是忙态） */
  listForms(sessionID: string): Promise<FormInfo[]>
  getForm(sessionID: string, formID: string): Promise<FormDetail | null>
  /** 提交答案；结果形状与 cancelForm 一致，AlreadySettled 等分类交给调用方分流 */
  replyForm(sessionID: string, formID: string, answer: FormAnswer): Promise<FormActionResult>
  /** 取消（跳过）表单；带 message 时内核会把它作为工具失败回给模型 */
  cancelForm(sessionID: string, formID: string, message?: string): Promise<FormActionResult>

  // === Permission API ===
  replyPermission(sessionID: string, permissionID: string, reply: PermissionReply, message?: string): Promise<void>

  // === Skill API ===
  listSkills(): Promise<SkillInfo[]>

  // === Diff API ===
  getSessionDiff(sessionID: string, opts?: { from?: string; to?: string; context?: number }): Promise<FileDiff[]>

  // === 已保存授权（「始终允许」落地的规则）===
  listSavedPermissions(): Promise<{ ok: boolean; data?: SavedPermission[]; error?: string }>
  removeSavedPermission(id: string): Promise<{ ok: boolean; error?: string }>

  // === Agent / Provider API ===
  listAgents(): Promise<AgentInfo[]>
  listProviders(): Promise<ProviderInfo[]>

  // === 内核自带模型目录（含 opencode 官方免费模型）与默认模型 ===
  listModels(): Promise<KernelModelInfo[]>
  getDefaultModel(): Promise<KernelModelInfo | null>

  // === 内核命令 / 会话动作 ===
  listKernelAgents(): Promise<KernelAgentInfo[]>
  listCommands(): Promise<KernelCommandInfo[]>
  runCommand(sessionID: string, name: string, text?: string): Promise<{ ok: boolean; error?: string }>
  compactSession(sessionID: string): Promise<{ ok: boolean; error?: string }>
  forkSession(sessionID: string): Promise<{ ok: boolean; data?: any; error?: string }>
  switchAgent(sessionID: string, agent: string): Promise<{ ok: boolean; error?: string }>

  // === PTY（终端）API ===
  listPtys(): Promise<any[]>
  createPty(opts?: { shell?: string; cwd?: string; env?: Record<string, string> }): Promise<{ id: string }>
  connectPty(ptyID: string): WebSocket
  deletePty(ptyID: string): Promise<void>

  // === Auth API ===
  setAuth(providerID: string, apiKey: string): Promise<void>
  /** 批量同步全部 Provider 的 Key（启动路径：一次 IPC 抵 N 次） */
  syncKeys(keys: Record<string, string>): Promise<void>
  removeAuth(providerID: string): Promise<void>

  // === Health ===
  health(): Promise<HealthResponse>
  isAvailable(): Promise<boolean>
}
