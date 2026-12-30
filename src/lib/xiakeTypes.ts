// 暇客 — OpenCode v2 内核消息 / 事件类型定义（沿用上游 Zod schema 形状）
// 基于上游 OpenCode 源码 packages/opencode/src/session/message-v2.ts 等文件的 Zod schema

// ============================================================
// Session
// ============================================================

// 内核自带模型目录条目（model.list）：含 opencode 官方端点的免费模型，
// 配置流里读不到，只能从内核拿
/** OpenCode Zen 官方目录条目（主进程抓 https://opencode.ai/zen/v1/models 后精简，缓存 10 分钟） */
export interface ZenCatalogEntry {
  id: string
  name: string
  /** 零价（输入与输出单价都是 0） */
  free: boolean
  tools: boolean
  reasoning: boolean
  vision: boolean
  context: number | null
}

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

/** 内核项目：项目 = 工作目录（与 Claude Code / Codex / Cursor 的本地项目一致） */
export interface KernelProject {
  id: string
  /** 项目根目录（绝对路径，会话的 directory 与它对齐） */
  canonical: string
  vcs?: string
  /** 用户自定义名称；为空时界面用目录名 */
  name?: string
  icon?: { url?: string; override?: string; color?: string }
  time?: { created: number; updated: number; active: number; archived?: number }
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
    /** 回滚时被恢复的文件（内核 FileDiffInfo[]）；只在 stage 的返回值里可靠 */
    files?: Array<{ file: string; additions?: number; deletions?: number; status?: string }>
  }
}

/**
 * 界面用的回滚状态（内核 SessionRevert 的精简版）。
 * messageID 是回滚界限：确认（commit）时内核会删掉这条**及之后**的消息，界面上只显示到它之前。
 */
export interface RevertState {
  messageID: string
  /** 这次回滚连带恢复了几个文件（0 = 只回滚对话） */
  fileCount: number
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
  | KernelSignalPayload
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

// ============================================================
// 内核白名单信号事件
// ============================================================
// 内核事件面有上百种，界面只消费其中一批「信号」事件：插件、后台任务、产物、表单、
// worktree、终端、消息排队、回滚、用量、MCP、安装、版本控制、文件、配置面。
//
// 这些事件不带消息内容，只表示「有变化」—— 内容一律由渲染层轮询 message.list 取得。
// 载荷不承诺字段：内核给了什么就带什么（properties 是宽松记录）。
export type KernelSignalType =
  | 'plugin.updated'
  | 'job.updated'
  | 'artifact.updated'
  | 'form.created'
  | 'form.replied'
  | 'form.cancelled'
  | 'worktree.updated'
  | 'worktree.resolved'
  | 'pty.created'
  | 'pty.updated'
  | 'pty.exited'
  | 'pty.deleted'
  | 'persistent-pty.added'
  | 'persistent-pty.updated'
  | 'persistent-pty.removed'
  | 'session.inbox.enqueued'
  | 'session.inbox.delivered'
  | 'session.inbox.cancelled'
  | 'session.inbox.delivery.changed'
  | 'session.revert.staged'
  | 'session.revert.cleared'
  | 'session.revert.committed'
  | 'session.usage.updated'
  | 'mcp.status.changed'
  | 'mcp.resources.changed'
  | 'mcp.event'
  | 'installation.update-available'
  | 'installation.updated'
  | 'vcs.branch.updated'
  | 'filesystem.changed'
  | 'skill.updated'
  | 'agent.updated'
  | 'command.updated'
  | 'config.updated'
  | 'session.tool.durable'
  | 'space.updated'
  | 'space.deleted'
  | 'space.resync'

export interface KernelSignalPayload {
  type: KernelSignalType
  properties: Record<string, unknown>
}

// ============================================================
// 定时任务（内核自动化）
// ============================================================

export type AutomationTriggerType = 'at' | 'every' | 'cron' | 'event'
export type AutomationActionType = 'prompt' | 'code' | 'shell'

export interface AutomationTrigger {
  type: AutomationTriggerType
  // at：一次性时刻（可带时区）
  at?: string
  // every：间隔时长串（如 "5 minutes"）
  every?: string
  // cron：cron 表达式
  cron?: string
  // event：MCP 服务器推事件
  server?: string
  event?: string
  args?: Record<string, unknown>
  tz?: string
}

export interface AutomationAction {
  type: AutomationActionType
  // prompt：发给 Agent 的一段提示
  prompt?: string
  // code：Code Mode 脚本
  code?: string
  // shell：固定 shell 命令
  command?: string
  // prompt 的目标：现有会话或某个 subagent
  to?: { session?: string; subagent?: string }
  args?: unknown
}

export interface AutomationInfo {
  id: string
  name: string
  projectID?: string
  sessionID?: string
  directory?: string
  trigger: AutomationTrigger
  tz?: string
  action: AutomationAction
  expires?: string
  // 内核给的状态字面量随版本变，这里不写死
  status: string
  nextDueAt?: number
  runCount: number
  lastRunAt?: number
  lastOutcome?: string
  lastOutput?: string
  time: { created: number; updated: number }
}

export interface AutomationCreateInput {
  name: string
  trigger: AutomationTrigger
  action: AutomationAction
  sessionID?: string
  directory?: string
  expires?: string
}

// ============================================================
// 后台任务（内核 job）
// ============================================================

export type JobKind = 'shell' | 'subagent' | 'image' | 'video' | 'codemode'
export type JobStatus = 'running' | 'completed' | 'error' | 'cancelled'

export interface JobInfo {
  kind: JobKind
  id: string
  sessionID: string
  status: JobStatus
  title?: string
  time: { started: number; completed?: number }
  // shell
  shellID?: string
  command?: string
  // subagent
  childSessionID?: string
  agent?: string
  description?: string
  // image / video
  path?: string
  model?: string
}

// ============================================================
// 用量与上下文（内核 session.stats / usage.limits）
// ============================================================

export interface TokenUsageInfo {
  input: number
  output: number
  reasoning: number
  cache: { read: number; write: number }
}

export interface SessionStatsInfo {
  range?: { from?: number; to?: number }
  sessions?: number
  subagents?: number
  prompts?: number
  steps?: number
  tokens?: TokenUsageInfo
  cost?: number
  tools?: {
    mode?: string
    totals?: { calls: number; succeeded: number; failed: number; unfinished: number }
    usage?: Array<{ name: string; calls: number; succeeded: number; failed: number; unfinished: number; durationP50?: number }>
  }
  activity?: Array<{ date: string; steps: number }>
  models?: Array<{ model: { id: string; providerID: string }; steps: number; tokens?: TokenUsageInfo; cost?: number }>
}

export interface UsageMeter {
  percent: number
  limited: boolean
  resetsAt: number
}

export interface UsageBudgetInfo {
  id: string
  limit: number
  spent: number
  scope?: string
  per?: string
  coverage?: string
  resetsAt?: number
}

export interface UsageLimitsInfo {
  go?: {
    rolling?: UsageMeter
    weekly?: UsageMeter
    monthly?: UsageMeter
  }
  budgets?: UsageBudgetInfo[]
}

// ============================================================
// 权限规则（v2 的 permissions 策略数组）
// ============================================================

/** v2 的 permissions 策略条目（与上面的 v1 形状 PermissionRule 不是一回事） */
export interface PermissionPolicy {
  action: string
  resource: string
  effect: 'allow' | 'deny' | 'ask'
}

export interface PermissionSavedInfo {
  id?: string
  action?: string
  resource?: string
  effect?: string
  [key: string]: unknown
}

// ============================================================
// 图片生成（内核 generate.image）
// ============================================================

export interface GenerateImageInput {
  model: { id: string; providerID: string; variant?: string }
  prompt: string
  images?: Array<{ data: string; mime: string; name?: string }>
  n?: number
  aspect?: string
  resolution?: string
}

// ============================================================
// 插件
// ============================================================

export type PluginSourceType = 'builtin' | 'package' | 'local' | 'sdk'

export interface PluginSource {
  type: PluginSourceType
  // package：npm 名 / git 规格
  target?: string
  version?: string
  outdated?: boolean
  updating?: boolean
  // local：本地目录
  path?: string
}

export interface PluginFeatures {
  server?: boolean
  tui?: boolean
  rpc?: boolean
  gui?: boolean
}

export interface PluginState {
  status: 'active' | 'failed'
  error?: string
  ref?: string
}

export interface PluginInfo {
  id?: string
  source: PluginSource
  features: PluginFeatures
  state: PluginState
}

/** opencode.jsonc 的 plugins 数组条目：字符串或 { package, options } */
export type PluginConfigEntry = string | { package: string; options?: Record<string, unknown> }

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

/**
 * 内核消息队列（session.inbox）里的一条待发消息。
 * 内核条目是 union（user / synthetic / compaction / move），这里只保留界面要用的字段。
 */
export interface InboxItem {
  id: string
  sessionID: string
  /** 正文（合成类条目归一成固定文案，不会是空串） */
  text: string
  /** queue = 当前回答结束后再发；steer = 插队 */
  delivery: 'steer' | 'queue'
  /** 附件数：界面只显示「+N 个附件」，不展开列表 */
  fileCount: number
  createdAt: number
}

// ============================================================
// 提问与表单（内核 session.form / question 工具）
// ============================================================
//
// 模型调 question 工具后内核先 form.create 再 Deferred.await 答案 —— 没答完这一轮一直是忙态。
// 内核 FormInfo 只是「id + sessionID + title + fields」，界面侧把六种字段类型收成单一结构。

/** 表单字段的可填答案值（内核 FormAnswer 的 value 联合） */
export type FormValue = string | number | boolean | string[]

export interface FormOption {
  value: string
  label: string
  description?: string
}

/** 条件联动：依赖另一个字段的当前值（比字符串 / 数字 / 布尔） */
export interface FormWhen {
  key: string
  op: 'eq' | 'neq'
  value: string | number | boolean
}

export type FormFieldType = 'string' | 'number' | 'integer' | 'boolean' | 'multiselect' | 'external'

/** 界面渲染用的表单字段（内核字段定义的归一化；未知 type 在归一化时丢弃） */
export interface FormField {
  key: string
  type: FormFieldType
  title: string
  description?: string
  required: boolean
  hidden: boolean
  when: FormWhen[]
  // string
  format?: 'email' | 'uri' | 'date' | 'date-time'
  minLength?: number
  maxLength?: number
  pattern?: string
  placeholder?: string
  default?: FormValue
  options?: FormOption[]
  custom: boolean
  // number / integer
  minimum?: number
  maximum?: number
  // multiselect
  minItems?: number
  maxItems?: number
  // external（只给「打开链接」按钮，不做 iframe）
  url?: string
}

/** 一张待回答的表单（内核 FormInfo 的界面形态） */
export interface FormInfo {
  id: string
  sessionID: string
  title: string
  fields: FormField[]
}

export type FormState = 'pending' | 'answered' | 'cancelled'

/** 带结算状态的表单（session.form.get 的返回） */
export interface FormDetail extends FormInfo {
  state: FormState
}

export type FormAnswer = Record<string, FormValue>

/** 表单提交 / 跳过失败的分类：already_settled / not_found 说明表单已结束，卡片应收起 */
export type FormErrorCode = 'already_settled' | 'not_found' | 'invalid_answer' | 'error'

export interface FormActionResult {
  ok: boolean
  error?: string
  code?: FormErrorCode
}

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

export type ViewId = 'chat' | 'memory' | 'skills' | 'mcp' | 'automations' | 'settings'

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

export interface McpRuntimeStatus {
  status: 'connected' | 'pending' | 'disabled' | 'failed' | 'needs_auth'
  error?: string
}

export interface McpRuntimeServer {
  name: string
  title?: string
  status: McpRuntimeStatus
  integrationID?: string
}

export interface McpResourceItem {
  server: string
  name: string
  uri: string
  description?: string
  mimeType?: string
}

export interface McpResourceTemplateItem {
  server: string
  name: string
  uriTemplate: string
  description?: string
  mimeType?: string
}

