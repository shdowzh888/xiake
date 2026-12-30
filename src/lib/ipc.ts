// 类型安全的 Electron IPC 客户端
// 精简版：只保留原生能力和设置；聊天流量经 engine 桥接到主进程的 opencode-v2 宿主

import type {
  SkillInfo,
  McpServerConfig,
  McpServerInput,
  McpRuntimeServer,
  McpResourceItem,
  McpResourceTemplateItem,
  KernelConfigSnapshot,
  KernelConfigWriteResult,
  KernelAgentInput,
  KernelCommandInput,
  AutomationInfo,
  AutomationCreateInput,
  PluginInfo,
  PluginConfigEntry,
  JobInfo,
  KernelProject,
  SessionStatsInfo,
  UsageLimitsInfo,
  PermissionPolicy,
  PermissionSavedInfo,
  GenerateImageInput,
  ZenCatalogEntry,
  FormAnswer,
  FormActionResult,
} from './xiakeTypes'

export interface ElectronAPI {
  // === 本地设置 ===
  settings: {
    get: (key: string) => Promise<string | null>
    set: (key: string, value: string) => Promise<void>
  }

  // === API Key 加密存储（safeStorage）===
  secret: {
    getApiKey: (providerId: string) => Promise<string | null>
    setApiKey: (providerId: string, plain: string) => Promise<void>
    deleteApiKey: (providerId: string) => Promise<void>
    listApiKeyProviders: () => Promise<string[]>
    isEncryptionAvailable: () => Promise<boolean>
  }

  // === OpenCode v2 引擎（SDK 进程内宿主，IPC 桥）===
  engine: {
    ensureHost: () => Promise<{ ok: boolean; reused?: boolean; running?: boolean; error?: string }>
    stopHost: () => Promise<{ ok: boolean }>
    sessionList: (opts?: { archived?: boolean }) => Promise<any[]>
    sessionDiff: (args: { sessionID: string; from?: string; to?: string; context?: number }) => Promise<any[]>
    sessionCreate: (opts?: { title?: string; parentID?: string; model?: unknown; directory?: string }) => Promise<any>
    sessionMove: (args: { sessionID: string; directory: string }) => Promise<{ ok: boolean; error?: string }>
    // 内核项目 = 真实工作目录（project 表），不是渲染层自己记的名单
    projectList: () => Promise<{ ok: boolean; data?: KernelProject[]; error?: string }>
    projectUpdate: (args: { projectID: string; name?: string }) => Promise<{ ok: boolean; data?: KernelProject | null; error?: string }>
    sessionGet: (sessionID: string) => Promise<any>
    sessionUpdate: (sessionID: string, data: Record<string, unknown>) => Promise<any>
    sessionDelete: (sessionID: string) => Promise<{ ok: boolean }>
    sessionPrompt: (args: {
      sessionID: string
      text: string
      files?: { uri: string; name?: string }[]
      model?: { providerID: string; modelID: string }
      // @ 提及的技能（内核 PromptInput.skills）
      skills?: { id: string; mention?: { start: number; end: number; text: string } }[]
      /** 'queue' = 当前这一轮跑完再发（忙碌时排队） */
      delivery?: 'queue' | 'steer'
    }) => Promise<any>
    sessionAbort: (sessionID: string) => Promise<{ ok: boolean }>
    /** opts.tail：只取最新 N 条（轮询用）；不传则返回整段历史 */
    sessionMessages: (sessionID: string, opts?: { tail?: number }) => Promise<any[]>
    sessionInboxList: (sessionID: string) => Promise<any[]>
    sessionInboxCancel: (args: { sessionID: string; inboxID: string }) => Promise<{ ok: boolean; error?: string }>
    /** 检查点回滚：在 messageID 之前标记回滚点（files=true 连带恢复文件） */
    sessionRevertStage: (args: { sessionID: string; messageID: string; files?: boolean }) => Promise<any>
    sessionRevertClear: (sessionID: string) => Promise<{ ok: boolean }>
    sessionRevertCommit: (sessionID: string) => Promise<{ ok: boolean }>
    /** 提问表单（内核 session.form）：list 只返回 pending；reply / cancel 返回分类后的结果 */
    sessionFormList: (sessionID: string) => Promise<any[]>
    sessionFormGet: (args: { sessionID: string; formID: string }) => Promise<any>
    sessionFormReply: (args: { sessionID: string; formID: string; answer: FormAnswer }) => Promise<FormActionResult>
    sessionFormCancel: (args: { sessionID: string; formID: string; message?: string }) => Promise<FormActionResult>
    skills: () => Promise<any[]>
    providers: () => Promise<any[]>
    models: () => Promise<any[]>
    modelDefault: () => Promise<any>
    agents: () => Promise<any[]>
    commands: () => Promise<any[]>
    sessionCompact: (sessionID: string) => Promise<{ ok: boolean; data?: any; error?: string }>
    sessionFork: (sessionID: string) => Promise<{ ok: boolean; data?: any; error?: string }>
    switchAgent: (sessionID: string, agent: string) => Promise<{ ok: boolean; error?: string }>
    sessionCommand: (args: { sessionID: string; name: string; text?: string }) => Promise<{ ok: boolean; error?: string }>
    permissionReply: (args: { sessionID: string; requestID: string; reply: string; message?: string }) => Promise<{ ok: boolean }>
    permissionSavedList: () => Promise<{ ok: boolean; data?: any[]; error?: string }>
    permissionSavedRemove: (id: string) => Promise<{ ok: boolean; error?: string }>
    // OpenCode 账号（device 登录）：type = 'oauth'（应用内登录）| 'key'（遗留 API key）
    accountStatus: () => Promise<{ ok: boolean; connected?: boolean; type?: 'oauth' | 'key' | null; label?: string | null; error?: string }>
    accountLoginStart: () => Promise<{ ok: boolean; attemptID?: string; url?: string; instructions?: string; expires?: number | null; error?: string }>
    accountLoginStatus: (attemptID: string) => Promise<{ ok: boolean; status?: 'pending' | 'complete' | 'failed' | 'expired'; message?: string | null; error?: string }>
    accountLoginCancel: (attemptID: string) => Promise<{ ok: boolean; error?: string }>
    accountLogout: () => Promise<{ ok: boolean; removed?: number; error?: string }>
    setAuth: (providerID: string, apiKey: string) => Promise<{ ok: boolean; error?: string }>
    /** 批量同步全部 Provider 的 Key：一次解密 + 一次写盘（启动时用） */
    syncKeys: (keys: Record<string, string>) => Promise<{ ok: boolean; error?: string }>
    // 内核凭据删除：显式摘掉 opencode.jsonc 里该 provider 的 apiKey，并清掉加密存储里的那份
    removeAuth: (providerID: string) => Promise<KernelConfigWriteResult>
    // 内核配置（opencode.jsonc）通用读写：agents / commands / 其它根键
    configRead: () => Promise<KernelConfigSnapshot>
    configWrite: (text: string) => Promise<KernelConfigWriteResult>
    agentSave: (input: KernelAgentInput) => Promise<KernelConfigWriteResult>
    agentRemove: (name: string) => Promise<KernelConfigWriteResult>
    commandSave: (input: KernelCommandInput) => Promise<KernelConfigWriteResult>
    commandRemove: (name: string) => Promise<KernelConfigWriteResult>
    syncConfig: (payload: {
      params: Record<
        string,
        {
          baseURL?: string
          temperature?: number
          maxTokens?: number
          topP?: number
          limit?: { context?: number; output?: number }
          customModels?: { id: string; name?: string }[]
        }
      >
      modelsByProvider?: Record<string, string[]>
    }) => Promise<{ ok: boolean; error?: string }>
    // 定时任务（内核自动化）：一次性 / 间隔 / cron / MCP 事件触发
    automation: {
      list: () => Promise<{ ok: boolean; data?: AutomationInfo[]; error?: string }>
      create: (input: AutomationCreateInput) => Promise<{ ok: boolean; data?: AutomationInfo | null; error?: string }>
      get: (automationID: string) => Promise<{ ok: boolean; data?: AutomationInfo | null; error?: string }>
      pause: (automationID: string) => Promise<{ ok: boolean; data?: AutomationInfo | null; error?: string }>
      resume: (automationID: string) => Promise<{ ok: boolean; data?: AutomationInfo | null; error?: string }>
      run: (automationID: string) => Promise<{ ok: boolean; data?: AutomationInfo | null; error?: string }>
      delete: (automationID: string) => Promise<{ ok: boolean; error?: string }>
    }
    // 插件：安装 / 移除 / 启用靠改 opencode.jsonc 的 plugins 数组，内核负责装包与加载
    plugin: {
      list: () => Promise<{ ok: boolean; data?: PluginInfo[]; error?: string }>
      check: () => Promise<{ ok: boolean; data?: PluginInfo[]; error?: string }>
      update: (targets: string[]) => Promise<{ ok: boolean; error?: string }>
      gui: (id: string) => Promise<{ ok: boolean; data?: unknown; error?: string }>
      config: () => Promise<{ ok: boolean; entries?: PluginConfigEntry[]; error?: string }>
      install: (entry: string | { package: string; options?: Record<string, unknown> }) => Promise<KernelConfigWriteResult & { entries?: PluginConfigEntry[] }>
      remove: (payload: { id: string; target?: string }) => Promise<KernelConfigWriteResult & { entries?: PluginConfigEntry[] }>
      setEnabled: (payload: { id: string; enabled: boolean }) => Promise<KernelConfigWriteResult & { entries?: PluginConfigEntry[] }>
    }
    // 后台任务（shell / subagent / image / video / codemode）
    job: {
      list: () => Promise<{ ok: boolean; data?: JobInfo[]; error?: string }>
    }
    sessionStats: () => Promise<{ ok: boolean; data?: SessionStatsInfo | null; error?: string }>
    usageLimits: () => Promise<{ ok: boolean; data?: UsageLimitsInfo | null; error?: string }>
    // 权限规则：v2 的 permissions 策略数组 + 已保存授权
    permissionRules: () => Promise<{ ok: boolean; rules?: PermissionPolicy[]; saved?: PermissionSavedInfo[]; error?: string }>
    permissionRuleSave: (rules: PermissionPolicy[]) => Promise<{ ok: boolean; changed?: boolean; restarted?: boolean; rules?: PermissionPolicy[]; error?: string }>
    // 图片生成（内核 generate.image）
    generateImage: (input: GenerateImageInput) => Promise<{ ok: boolean; data?: unknown; error?: string }>
    // 桌面通知
    notify: (title: string, body: string) => Promise<{ ok: boolean; error?: string }>
    // MCP 服务器：读写 opencode.jsonc 的 mcp 字段（主进程内保留 headers / environment，不下发）
    mcpList: () => Promise<{
      ok: boolean
      path?: string
      exists?: boolean
      shape?: 'legacy' | 'native'
      parseErrors?: number
      servers?: McpServerConfig[]
      error?: string
    }>
    mcpSave: (server: McpServerInput) => Promise<{ ok: boolean; changed?: boolean; restarted?: boolean; error?: string }>
    mcpRemove: (name: string) => Promise<{ ok: boolean; changed?: boolean; restarted?: boolean; error?: string }>
    mcpStatus: () => Promise<{ ok: boolean; servers?: McpRuntimeServer[]; error?: string }>
    mcpResources: () => Promise<{
      ok: boolean
      resources?: McpResourceItem[]
      templates?: McpResourceTemplateItem[]
      error?: string
    }>
    mcpConnect: (server: string) => Promise<{ ok: boolean; error?: string }>
    mcpDisconnect: (server: string) => Promise<{ ok: boolean; error?: string }>
    onEvent: (callback: (payload: { type: string; properties?: Record<string, unknown> }) => void) => () => void
  }

  // === 文件 I/O ===
  files: {
    readMemory: (type: 'user' | 'memory') => Promise<string | null>
    writeMemory: (type: 'user' | 'memory', content: string) => Promise<void>
    readSkills: () => Promise<SkillInfo[]>
    readSkill: (name: string) => Promise<string | null>
    writeSkill: (name: string, content: string) => Promise<void>
    deleteSkill: (name: string) => Promise<void>
    readAsDataUrl: (path: string) => Promise<string>
    stat: (path: string) => Promise<{ size: number; isDirectory: boolean }>
  }

  // === 原生功能 ===
  native: {
    openDirectory: () => Promise<string | null>
    /** 批量查目录是否存在且确实是目录（项目目录可能被移动 / 删除）；返回与入参同序的布尔数组 */
    pathExistsMany: (paths: string[]) => Promise<boolean[]>
    openFile: (filters?: { name: string; extensions: string[] }[]) => Promise<string | null>
    showItemInFolder: (path: string) => Promise<void>
    /** OpenCode Zen 官方模型目录：免费模型的能力（工具 / 推理 / 视觉）与下架判定都靠它 */
    zenCatalog: () => Promise<{ ok: boolean; data?: ZenCatalogEntry[]; cached?: boolean; error?: string }>
    /** 整页缩放（webContents.setZoomFactor）；非 Electron 环境由渲染层退回 CSS zoom */
    setZoomFactor: (factor: number) => Promise<{ ok: boolean; error?: string }>
    /** 写入系统剪贴板（走 Electron 主进程 clipboard，不受窗口焦点限制） */
    writeClipboard: (text: string) => Promise<{ ok: boolean; error?: string }>
    // 从拖入 / 粘贴的 File 对象取磁盘绝对路径。截图等无路径源返回 '' —— 调用方判空走 dataUrl 内联分支
    getPathForFile: (file: File) => string
  }

  // === 自动更新 ===
  updater: {
    status: () => Promise<{ status: 'idle' | 'available' | 'downloading' | 'downloaded' | 'error'; version: string | null; percent: number }>
    check: () => Promise<{ available: boolean; version?: string | null; error?: string }>
    install: () => Promise<void>
    onAvailable: (callback: (data: { version: string }) => void) => () => void
    onProgress: (callback: (data: { percent: number; transferred: number; total: number }) => void) => () => void
    onDownloaded: (callback: (data: { version: string }) => void) => () => void
  }

  // === 平台标识（来自主进程的 process.platform） ===
  platform: NodeJS.Platform

  // === 窗口控制（frame:false 自绘三按钮调用） ===
  window: {
    minimize: () => Promise<void>
    maximize: () => Promise<boolean>
    close: () => Promise<void>
    isMaximized: () => Promise<boolean>
    onMaximizeChange: (callback: (isMaximized: boolean) => void) => () => void
  }
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI
  }
}

// 安全获取 electronAPI
export function getAPI(): ElectronAPI {
  if (!window.electronAPI) {
    throw new Error('electronAPI not available — not running in Electron?')
  }
  return window.electronAPI
}

// 检测是否在 Electron 环境中
export function isElectron(): boolean {
  return !!window.electronAPI
}
