// 暇客 — OpenCode v2 内核消息 / 事件类型定义（沿用上游 Zod schema 形状）
// 基于上游 OpenCode 源码 packages/opencode/src/session/message-v2.ts 等文件的 Zod schema

// ============================================================
// Session
// ============================================================

// 内核自带模型目录条目（model.list）：含 opencode 官方端点的免费模型，
// 配置流里读不到，只能从内核拿
export interface KernelModelInfo {
  id: string
  providerID: string
  name?: string
  type?: string
  enabled?: boolean
  cost?: { input: number; output: number; cache_read?: number; cache_write?: number }[]
  limit?: { context?: number; output?: number }
  releaseDate?: string
}

// 内核 Agent（agent.list）：mode = primary 能在会话里直接切换，subagent 只能被主 Agent 派发
export interface KernelAgentInfo {
  name: string
  description?: string
  mode?: 'primary' | 'subagent' | string
  hidden?: boolean
  model?: { providerID: string; modelID: string } | string
}

// 内核注册的命令（command.list）：斜杠命令 / 插件命令
export interface KernelCommandInfo {
  id?: string
  name: string
  description?: string
  agent?: string
  source?: string
}

export interface SessionInfo {
  id: string
  slug: string
  projectID: string
  workspaceID?: string
  directory: string
  parentID?: string
  title: string
  version: string
  time: {
    created: number
    updated: number
    compacting?: number
    archived?: number
  }
  share?: { url: string }
  summary?: {
    additions: number
    deletions: number
    files: number
    diffs?: FileDiff[]
  }
  /** 会话级权限规则（内核 session.get / session.update 的 permissions） */
  permissions?: KernelPermissionRule[]
  revert?: {
    messageID: string
    partID?: string
    snapshot?: string
    diff?: string
  }
}

// ============================================================
// Message
// ============================================================

export interface MessageInfo {
  id: string
  sessionID: string
  agentID?: string
  role: 'user' | 'assistant'
  time: {
    created: number
    completed?: number
  }
  agent: string
  model: {
    providerID: string
    modelID: string
    variant?: string
  }
  cost?: number
  tokens?: TokenInfo
  error?: MessageError
  parentID?: string // assistant messages
  path?: { cwd: string; root: string }
  summary?: boolean
  finish?: string
}

export interface MessageWithParts {
  info: MessageInfo
  parts: Part[]
}

// ============================================================
// Part 多态类型
// ============================================================

export type Part =
  | TextPart
  | ReasoningPart
  | ToolPart
  | FilePart
  | StepStartPart
  | StepFinishPart
  | SnapshotPart
  | PatchPart
  | AgentPart
  | SubtaskPart

interface PartBase {
  id: string
  sessionID: string
  messageID: string
}

export interface TextPart extends PartBase {
  type: 'text'
  text: string
  synthetic?: boolean
  ignored?: boolean
  time?: { start: number; end?: number }
  metadata?: Record<string, unknown>
}

export interface ReasoningPart extends PartBase {
  type: 'reasoning'
  text: string
  time: { start: number; end?: number }
  metadata?: Record<string, unknown>
}

export interface ToolPart extends PartBase {
  type: 'tool'
  callID: string
  tool: string
  state: ToolState
  metadata?: Record<string, unknown>
}

export type ToolState = ToolStatePending | ToolStateRunning | ToolStateCompleted | ToolStateError

export interface ToolStatePending {
  status: 'pending'
  input: Record<string, unknown>
  raw: string
}

export interface ToolStateRunning {
  status: 'running'
  input: Record<string, unknown>
  title?: string
  metadata?: Record<string, unknown>
  time: { start: number }
}

export interface ToolStateCompleted {
  status: 'completed'
  input: Record<string, unknown>
  output: string
  title?: string
  metadata?: Record<string, unknown>
  time: { start: number; end: number; compacted?: boolean }
}

export interface ToolStateError {
  status: 'error'
  input: Record<string, unknown>
  error: string
  metadata?: Record<string, unknown>
  time: { start: number; end: number }
}

export interface FilePart extends PartBase {
  type: 'file'
  mime: string
  filename?: string
  url: string
  source?: FilePartSource
}

export type FilePartSource =
  | { type: 'file'; path: string; text?: { value: string; start: number; end: number } }
  | {
      type: 'symbol'
      path: string
      range: unknown
      name: string
      kind: number
      text?: { value: string; start: number; end: number }
    }
  | { type: 'resource'; clientName: string; uri: string; text?: { value: string; start: number; end: number } }

export interface StepStartPart extends PartBase {
  type: 'step-start'
  snapshot?: string
}

export interface StepFinishPart extends PartBase {
  type: 'step-finish'
  reason: string
  snapshot?: string
  cost: number
  tokens: TokenInfo
}

export interface SnapshotPart extends PartBase {
  type: 'snapshot'
  snapshot: string
}

export interface PatchPart extends PartBase {
  type: 'patch'
  hash: string
  files: string[]
}

export interface AgentPart extends PartBase {
  type: 'agent'
  name: string
  source?: { value: string; start: number; end: number }
}

export interface SubtaskPart extends PartBase {
  type: 'subtask'
  prompt: string
  description: string
  agent: string
  model?: { providerID: string; modelID: string }
  command?: string
}

// ============================================================
// Token & Error
// ============================================================

export interface TokenInfo {
  total?: number
  input: number
  output: number
  reasoning: number
  cache: {
    read: number
    write: number
  }
}

export interface MessageError {
  name: string
  message: string
  data?: Record<string, unknown>
}

// ============================================================
// SSE 事件
// ============================================================

export type SSEEventPayload =
  | MessagePartDeltaPayload
  | MessagePartUpdatedPayload
  | MessagePartRemovedPayload
  | MessageUpdatedPayload
  | MessageRemovedPayload
  | SessionCreatedPayload
  | SessionUpdatedPayload
  | SessionDeletedPayload
  | SessionStatusPayload
  | SessionDiffPayload
  | SessionErrorPayload
  | PermissionAskedPayload
  | PermissionRepliedPayload
  | ServerConnectedPayload
  | ServerHeartbeatPayload

export interface GlobalSSEEvent {
  directory?: string
  project?: string
  workspace?: string
  payload: SSEEventPayload
}

// --- Message Events ---

export interface MessagePartDeltaPayload {
  type: 'message.part.delta'
  properties: {
    sessionID: string
    messageID: string
    partID: string
    field: string
    delta: string
  }
}

export interface MessagePartUpdatedPayload {
  type: 'message.part.updated'
  properties: {
    sessionID: string
    part: Part
    time: number
  }
}

export interface MessagePartRemovedPayload {
  type: 'message.part.removed'
  properties: {
    sessionID: string
    messageID: string
    partID: string
  }
}

export interface MessageUpdatedPayload {
  type: 'message.updated'
  properties: {
    sessionID: string
    info: MessageInfo
  }
}

export interface MessageRemovedPayload {
  type: 'message.removed'
  properties: {
    sessionID: string
    messageID: string
  }
}

// --- Session Events ---

export interface SessionCreatedPayload {
  type: 'session.created'
  properties: {
    sessionID: string
    info: SessionInfo
  }
}

export interface SessionUpdatedPayload {
  type: 'session.updated'
  properties: {
    sessionID: string
    info: Partial<SessionInfo> & { id: string }
  }
}

export interface SessionDeletedPayload {
  type: 'session.deleted'
  properties: {
    sessionID: string
    info: SessionInfo
  }
}

export interface SessionStatusPayload {
  type: 'session.status'
  properties: {
    sessionID: string
    status: SessionStatusInfo
  }
}

export type SessionStatusInfo =
  | { type: 'idle' }
  | { type: 'busy'; message?: string }
  | { type: 'retry'; attempt: number; message: string; next: number }

export interface SessionDiffPayload {
  type: 'session.diff'
  properties: {
    sessionID: string
    diff: FileDiff[]
  }
}

export interface SessionErrorPayload {
  type: 'session.error'
  properties: {
    sessionID?: string
    error: MessageError
  }
}

// --- Permission Events ---

export interface PermissionAskedPayload {
  type: 'permission.asked'
  properties: {
    id: string
    sessionID: string
    permission: string
    patterns: string[]
    metadata: Record<string, unknown>
    always: string[]
    tool?: {
      messageID: string
      callID: string
    }
  }
}

export interface PermissionRepliedPayload {
  type: 'permission.replied'
  properties: {
    sessionID: string
    requestID: string
    reply: PermissionReply
  }
}

// --- Server Events ---

export interface ServerConnectedPayload {
  type: 'server.connected'
  properties: Record<string, never>
}

export interface ServerHeartbeatPayload {
  type: 'server.heartbeat'
  properties: Record<string, never>
}

// ============================================================
// Permission
// ============================================================

export type PermissionReply = 'once' | 'always' | 'reject'

export type PermissionAction = 'allow' | 'deny' | 'ask'

export interface PermissionRule {
  permission: string
  pattern: string
  action: PermissionAction
}

export interface PermissionRequest {
  id: string
  sessionID: string
  permission: string
  patterns: string[]
  metadata: Record<string, unknown>
  always: string[]
  tool?: {
    messageID: string
    callID: string
  }
}

// ============================================================
// Skill
// ============================================================

export interface SkillInfo {
  // 内核 Skill.Info 的 id：@ 提及时要作为 PromptInput.skills 的 id 传给内核；
  // 本地文件兜底（files.readSkills）没有这个字段，那种技能只能插入 @name 文本
  id?: string
  name: string
  description: string
  location: string
  content: string
  hidden?: boolean
}

// ============================================================
// 内核配置（opencode.jsonc）
// ============================================================

// 配置快照：原始文本 + 解析结果（面板据此显示路径、是否存在、解析是否出错）
export interface KernelConfigSnapshot {
  ok: boolean
  path?: string
  exists?: boolean
  text?: string
  data?: Record<string, unknown>
  parseErrors?: number
  error?: string
}

// agents.<name> 的表单入参：未传的字段保持文件里的原样，空串表示摘除该字段
export interface KernelAgentInput {
  name: string
  description?: string
  mode?: 'subagent' | 'primary' | 'all' | ''
  model?: string
  system?: string
  hidden?: boolean
  disabled?: boolean
  steps?: number | '' | null
}

// commands.<name> 的表单入参：template 是 schema 里唯一必填字段
export interface KernelCommandInput {
  name: string
  template?: string
  description?: string
  agent?: string
  model?: string
  subagent?: boolean
  subtask?: boolean
}

// 配置写入类 IPC 的统一回执
export interface KernelConfigWriteResult {
  ok: boolean
  changed?: boolean
  restarted?: boolean
  error?: string
}

// ============================================================
// File Diff
// ============================================================

export interface FileDiff {
  path: string
  content: string // unified diff format
  type?: 'added' | 'modified' | 'deleted'
  additions?: number
  deletions?: number
  /** 内核只回了 diff 的开头（FileDiffInfo.more） */
  truncated?: boolean
}

/** 内核会话级权限规则：action / resource 是内核自己的词表，effect 决定放行与否 */
export interface KernelPermissionRule {
  action: string
  resource: string
  effect: 'allow' | 'deny' | 'ask'
}

/** 「始终允许」落地的已保存授权（permission.saved.list） */
export interface SavedPermission {
  id: string
  projectID?: string
  action: string
  resource: string
  time?: { created: number; updated: number }
}

// ============================================================
// Prompt Input
// ============================================================

export type PartInput = TextPartInput | FilePartInput

export interface TextPartInput {
  type: 'text'
  text: string
}

export interface FilePartInput {
  type: 'file'
  url: string
  mime: string
  filename?: string
}

export interface PromptInput {
  sessionID: string
  parts: PartInput[]
  model?: { providerID: string; modelID: string }
  modelRef?: string
  agent?: string
  agentID?: string
  noReply?: boolean
  tools?: Record<string, boolean>
  format?: string
  system?: string
  variant?: string
}

// ============================================================
// Agent & Provider
// ============================================================

export interface AgentInfo {
  id: string
  name: string
  model?: { providerID: string; modelID: string }
}

export interface ProviderInfo {
  id: string
  name: string
  type: string
  models: ModelInfo[]
}

export interface ModelInfo {
  id: string
  name: string
  providerID: string
}

// ============================================================
// Health
// ============================================================

export interface HealthResponse {
  healthy: true
  version: string
}

// ============================================================
// View & Local Types (保留)
// ============================================================

export type ViewId = 'chat' | 'memory' | 'skills' | 'mcp' | 'settings'

// ============================================================
// Draft Attachment（草稿附件，渲染端持有，未发送）
// 与发送态 FilePartInput 分离：草稿轻量，文本文件只存路径不读内容
// ============================================================

export interface DraftAttachment {
  id: string // crypto.randomUUID()，chip 的 key + 删除定位
  filename: string // 显示名 + 发送时 filename 字段
  mime: string // 'image/png' | 'text/plain' | 'application/json' ...
  kind: 'image' | 'text' | 'binary' // 决定 chip 图标 + 构造哪种 FilePartInput
  // 文本文件走 file:// 时用；剪贴板截图等"无路径源"为 undefined，必须走 dataUrl 内联
  absolutePath?: string
  dataUrl?: string // 图片：主进程读出的 'data:image/...;base64,...'；剪贴板截图同样走这里
  sizeBytes: number // 边界检查用
}

// ============================================================
// MCP 服务器（opencode.jsonc 的 mcp 字段）
// 内核认两种形状：legacy 扁平 mcp.<name>（enabled）与 native mcp.servers.<name>（disabled）
// 渲染层只拿到展示所需字段；headers / environment 的值留在主进程
// ============================================================

export interface McpServerConfig {
  name: string
  type: 'local' | 'remote'
  command?: string[]
  url?: string
  enabled: boolean
  hasEnvironment: boolean
  hasHeaders: boolean
}

export interface McpServerInput {
  name: string
  type?: 'local' | 'remote'
  /** 本地服务器命令行，按 shell 习惯切分（含引号参数） */
  command?: string
  url?: string
  enabled?: boolean
}

