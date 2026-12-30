# 暇客（Xiake）— 项目文档

> 命名沿革：产品名 旧产品名 → **暇客（Xiake）**（v1.6.0 后）。2026-12-06 起项目标识整体改名：npm 包名 / 仓库名 / 本地目录旧标识 → `xiake`、协议旧标识 → `xiake-app://`、数据目录旧标识 → `~/.xiake`（启动自动迁移）、日志旧文件名 → `xiake-debug.log`、类型文件旧文件名 → `src/lib/xiakeTypes.ts`。下文历史章节中的旧产品名 / 旧包名为当时名称，按上下文理解。
>
> **架构时效**：第 1–9 章描述的是旧 fork 内核 serve 时代的架构；v1.7 起已收敛为 opencode-v2 单内核（主进程 SDK 宿主 + IPC 桥），第 1–9 章保留作历史参考。
>
> **校正记录（2026-12-04）**：第 10 章操作手册（安装包名、首次启动、终端下线、模型选择、MCP 读写 `opencode.jsonc`）与第 11 章开发指南（调试、技术债务）已按单内核现状校正；文末追加「未发版（main）」改动记录。当前架构以 [AGENTS.md](AGENTS.md) / [CLAUDE.md](CLAUDE.md) 为准。

## 目录
1. [项目概述](#1-项目概述)
2. [设计理念](#2-设计理念)
3. [系统架构](#3-系统架构)
4. [技术栈](#4-技术栈)
5. [目录结构](#5-目录结构)
6. [核心模块详解](#6-核心模块详解)
7. [数据流](#7-数据流)
8. [通信协议](#8-通信协议)
9. [改动记录](#9-改动记录)
10. [操作手册](#10-操作手册)
11. [开发指南](#11-开发指南)

> ⚠️ **第 1–9 章是旧 fork 内核时代（v1.7 之前）的架构存档** —— 里面的「旧 fork 内核」「终端 spawn」「`terminal:*` IPC」「`opencode:build` 脚本」等描述**都已不存在**，别照着改代码。当前架构与约定看 `CLAUDE.md`（陷阱清单）、本文件第 10 章往后、以及各版本章节。

---

## 1. 项目概述

**旧产品名** 是小米旧 fork 内核的桌面客户端。旧 fork 内核是一个 AI 编码 Agent，能够执行工具调用（读写文件、运行命令、搜索代码等），而不仅仅是聊天。本项目将其完整能力封装为跨平台桌面应用，提供简洁高效的交互界面。

### 核心目标
- **不是又一个聊天客户端** — 完整呈现 Agent 的工具调用、文件变更、权限请求
- **基于上游 Agent 引擎源码** — 深入研读上游 Agent 引擎仓库，复用其 SSE 实时推送、Part 多态消息、Session 管理、Skill 发现等能力
- **开箱即用** — 内置旧免费 provider 模型（已停服），同时支持 OpenAI、Anthropic、DeepSeek、阿里百炼等外部 Provider
- **本地优先** — API Key 存储于本地 SQLite，不上传任何第三方

### 与上游 Agent 引擎的关系
```
上游 Agent 引擎 (官方)        旧产品名 (本项目)
┌─────────────────┐      ┌──────────────────────────┐
│  CLI / TUI       │      │  Electron 桌面应用          │
│  旧 fork 内核 (服务器)  │◀────│  渲染器直连 HTTP/SSE       │
│  SSE 事件推送    │      │  Part 多态渲染             │
│  16 个内置技能   │      │  模型选择 & Provider 管理   │
│  Agent 循环      │      │  终端（PTY/本地）          │
└─────────────────┘      └──────────────────────────┘
```

---

## 2. 设计理念

### 2.1 瘦客户端原则
旧 fork 内核 serve 本身就是完整的 Agent 服务器。本项目**不重新实现**会话管理、Provider 管理、技能系统，而是通过 HTTP/SSE 直连复用其全部能力。

### 2.2 双模式运行
| 模式 | 通道 | 能力 |
|------|------|------|
| **Agent 模式** | 旧 fork 内核 serve SSE | 完整 Agent：工具调用、文件 Diff、权限、16 个内置技能 |
| **直连模式** (Fallback) | 直接调 OpenAI/Anthropic API | 纯聊天：流式文本输出，无工具调用 |

模式切换对用户透明：旧 fork 内核 serve 在线 → Agent 模式；离线 → 自动 fallback。

### 2.3 Part 多态渲染
区别于传统聊天客户端的扁平 `{role, content}` 结构，上游 Agent 引擎的消息由 **多态 Part** 组成：

```
Message
├── info (sessionID, role, model, tokens, cost)
└── parts[]
    ├── TextPart      → Markdown 渲染
    ├── ReasoningPart → 可折叠思考过程
    ├── ToolPart      → 工具调用卡片 (pending/running/completed/error)
    ├── StepStartPart / StepFinishPart → 步骤标记
    ├── FilePart      → 附件
    └── PatchPart     → 文件变更
```

### 2.4 模型配置模板化
不要求用户手动填写端点、模型 ID。8 个知名 Provider 预置模板，只需填入 API Key 即可使用。已配置的才出现在模型选择器中。

---

## 3. 系统架构

> 存档章：以下架构图是旧 fork 内核时代的，**已不适用** —— 终端与旧内核都已下线（见 v1.7.1 / v1.7.2 章节）。

```
┌─────────────────────────────────────────────────────┐
│                   Electron Main Process             │
│  ┌──────────────┐  ┌────────────┐  ┌─────────────┐ │
│  │ 旧 fork 内核    │  │ SQLite     │  │ 终端 spawn  │ │
│  │ 进程管理     │  │ 设置/Key   │  │ cmd.exe     │ │
│  └──────────────┘  └────────────┘  └─────────────┘ │
│         │                │               │         │
│    IPC: 旧内核:start   IPC: settings:  IPC: terminal: │
│         │           get/set         create/write   │
└─────────┼────────────────┼───────────────┼─────────┘
          │                │               │
    preload.cjs (contextBridge)
          │                │               │
┌─────────┼────────────────┼───────────────┼─────────┐
│         ▼                ▼               ▼         │
│              Electron Renderer (React 19)           │
│  ┌──────────────────────────────────────────────┐   │
│  │               Zustand Stores                 │   │
│  │  chatStore │ uiStore │ themeStore            │   │
│  └──────────────────────────────────────────────┘   │
│  ┌──────────────────────────────────────────────┐   │
│  │              旧 HTTP/SSE 客户端                   │   │
│  │  Session API │ Message API │ Skill API       │   │
│  │  Provider API │ PTY API    │ Permission API  │   │
│  └──────────────────────────────────────────────┘   │
│  ┌──────────────────────────────────────────────┐   │
│  │           directChat (Fallback)              │   │
│  │  OpenAI / Anthropic API streaming            │   │
│  └──────────────────────────────────────────────┘   │
│  ┌──────────────────────────────────────────────┐   │
│  │                     UI                        │   │
│  │  ChatView │ TerminalView │ SkillsView        │   │
│  │  SettingsView │ MemoryView │ McpView         │   │
│  └──────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────┘
```

### 关键设计决策

**为什么渲染器直连旧 fork 内核 serve 而不是通过 IPC 代理？**
- 上游 Agent 引擎官方桌面端也是这个架构（主进程启动服务器，渲染器直连）
- IPC 代理会增加延迟和复杂度
- SSE 事件需要低延迟实时推送，IPC 序列化/反序列化开销大

**为什么保留 SQLite？**
- 本地设置（主题、字体大小、Session 追踪列表、API Keys）需要持久化
- 旧 fork 内核 serve 的 SQLite 存储的是完整的会话/消息/事件日志，属于服务端数据

**为什么有两种聊天模式？**
- Agent 模式依赖旧 fork 内核 serve 进程（需要安装旧版内置 CLI）
- 直连模式确保用户在没装 CLI 时也能用 OpenAI/Anthropic 聊天
- 自动切换，用户无需手动选择

---

## 4. 技术栈

| 层 | 技术 |
|---|---|
| 桌面框架 | Electron 35 |
| 前端 | React 19 + TypeScript 5.8 |
| 状态管理 | Zustand 5 |
| 样式 | Tailwind CSS 3 + CSS 变量主题 |
| 构建 | Vite 6 + electron-builder |
| 终端 | xterm.js 5 + PTY WebSocket / child_process |
| Markdown | marked + DOMPurify |
| 本地存储 | better-sqlite3 |
| 图标 | lucide-react |

---

## 5. 目录结构

```
xiake/
├── electron/                    # Electron 主进程
│   ├── main.cjs                 # 入口：窗口创建、IPC 注册、server 管理
│   ├── preload.cjs              # contextBridge：安全暴露 IPC API
│   └── services/
│       ├── streaming.cjs        # 旧 fork 内核 serve 启动/停止（旧 serve 启停模块）
│       ├── database.cjs         # SQLite：settings 表
│       ├── files.cjs            # 文件 I/O：Memory、Skills 读写
│       ├── 旧 CLI 安装器            # 旧版内置 CLI 检测与安装
│       └── secret.cjs            # safeStorage 封装（API Key 加密）
├── src/                         # 渲染进程
│   ├── lib/
│   │   ├── xiakeTypes.ts        # 类型定义（Part 多态、SSE 事件、Session、Skill 等）
│   │   ├── 旧 HTTP/SSE 客户端       # 与旧 fork 内核 serve 的 HTTP/SSE API 通信
│   │   ├── directChat.ts        # 直连 Provider API fallback（OpenAI/Anthropic）
│   │   ├── api.ts               # 便捷方法 + connectToServer
│   │   ├── ipc.ts               # ElectronAPI 类型定义 + isElectron/getAPI
│   │   ├── secret.ts            # API Key 读写封装（渲染层，走 secret IPC）
│   │   ├── logger.ts            # 统一日志工具（分级 + 模块前缀）
│   │   ├── types.ts             # 重导出 + 本地类型
│   │   ├── formatTime.ts        # 消息时间格式化
│   │   ├── attachments.ts       # 附件工厂：path/clipboard → DraftAttachment
│   │   ├── fileUrl.ts           # encodeFilePath：复刻上游文件路径编码
│   │   ├── modelCapabilities.ts # 模型能力三态查询（yes/no/unknown）
│   │   ├── errorTranslate.ts    # Provider 报错 → 中文友好提示
│   │   ├── providerModels.ts    # Provider API 动态模型获取
│   │   ├── recentPrompts.ts     # 最近 prompt 持久化
│   │   ├── safeJson.ts          # JSON.parse 安全兜底
│   │   └── *.test.ts            # 单测（attachments/directChat/errorTranslate/fileUrl/旧 HTTP/SSE 客户端/modelCapabilities）
│   ├── stores/
│   │   ├── chatStore.ts         # 纯状态 + 薄 action（discriminated union 状态机）
│   │   ├── chatFlow.ts          # 业务编排：sendMessage 三条路径分流
│   │   ├── sseHandlers.ts       # SSE 事件 → Partial<ChatState> 纯函数（SSE_HANDLER_MAP）
│   │   ├── themeStore.ts        # system / light / dark 三态主题
│   │   ├── uiStore.ts           # 导航、侧边栏状态
│   │   ├── skillsStore.ts       # 技能全局状态（搜索/SkillsView 共享）
│   │   └── *.test.ts            # 单测（chatStore/sseHandlers）
│   ├── config/
│   │   └── providerTemplates.ts # 8 个知名 Provider 模板
│   ├── hooks/
│   │   └── useStream.ts         # 精简版流式 hook
│   ├── views/
│   │   ├── ChatView/
│   │   │   ├── index.tsx         # 入口：连接初始化
│   │   │   ├── ChatHeader.tsx    # 面包屑 + 状态徽标
│   │   │   ├── ChatStatusBar.tsx # 优先级整合的聊天状态横幅
│   │   │   ├── ConversationList.tsx # Session 列表（搜索/分组/右键菜单）
│   │   │   ├── MessageList.tsx   # 消息列表 + 权限浮层
│   │   │   ├── MessageBubble.tsx # Part 多态渲染（双边气泡）
│   │   │   ├── MessageInput.tsx  # 大卡片输入框
│   │   │   ├── ContextUsageBar.tsx # 上下文 token 提示
│   │   │   ├── ModelPicker.tsx   # 模型选择器
│   │   │   ├── EmptyState.tsx    # 空状态
│   │   │   ├── ToolCallCard.tsx  # 工具调用卡片
│   │   │   ├── AttachmentChip.tsx # 草稿附件 chip（图片预览/扩展名徽章/⚠️ 能力提示）
│   │   │   └── PermissionDialog.tsx # 权限确认对话框
│   │   ├── TerminalView/        # xterm.js 终端
│   │   ├── SkillsView/          # 技能浏览/下载
│   │   ├── SettingsView/        # 外观 + Provider 配置 + 关于
│   │   ├── MemoryView/          # 记忆文件编辑
│   │   └── McpView/             # MCP 服务器管理
│   ├── components/
│   │   ├── Onboarding/          # 首次启动引导
│   │   ├── Sidebar/             # 导航侧边栏
│   │   │   ├── index.tsx        # 220px 宽侧边栏
│   │   │   └── SidebarItem.tsx  # 展开/折叠双态导航项
│   │   ├── Layout/              # 布局
│   │   │   ├── AppLayout.tsx    # 全局布局骨架
│   │   │   ├── AppHeader.tsx    # 全局顶栏：搜索/主题/窗口控件
│   │   │   └── GlobalSearch.tsx # ⌘K 全局搜索
│   │   └── ui/                  # 通用组件 (Button/Input/Modal/Toast/Spinner/StatusDot/EmptyHint/ContextMenu/WindowControls)
│   ├── styles/
│   │   └── globals.css          # light/dark CSS 变量 + mc-* token + 通用样式
│   ├── App.tsx                  # 根组件
│   └── main.tsx                 # 入口
├── build/                       # 应用图标
│   ├── icon.png                 # macOS 图标源（1024×1024）
│   ├── icon.ico                 # Windows 图标
│   └── generate_icon.py         # 图标生成脚本（Pillow）
├── package.json
├── index.html
├── tailwind.config.js
├── vite.config.ts
├── tsconfig.json
├── .gitee-ci.yml                # Gitee CI 流水线（Linux 构建+发布）
├── .github/workflows/
│   ├── ci.yml                   # GitHub CI：lint + typecheck + test + build
│   ├── release.yml              # GitHub Release：质量门 + 全平台构建 + GitHub Release
│   └── gitee-release.yml        # 码云发布页同步（只源码归档 + 正文指向 GitHub，不传二进制）
└── PROJECT.md                   # 本文档
```

---

## 6. 核心模块详解

### 6.1 旧 HTTP/SSE 客户端

```typescript
class 旧 HTTP/SSE 客户端 {
  // 生命周期
  connect(port: number, password?: string): void
  disconnect(): void
  get isConnected(): boolean

  // SSE 事件订阅
  on(eventType: string, handler: EventHandler): () => void

  // Session API
  listSessions(): Promise<SessionInfo[]>
  createSession(opts?): Promise<SessionInfo>
  getSession(sessionID): Promise<SessionInfo>
  deleteSession(sessionID): Promise<void>

  // Message API
  sendMessage(sessionID, parts, opts?): Promise<void>  // prompt_async → 204
  getMessages(sessionID, opts?): Promise<MessageWithParts[]>
  abortSession(sessionID): Promise<void>

  // Permission
  replyPermission(sessionID, permID, reply): Promise<void>

  // Skill
  listSkills(): Promise<SkillInfo[]>

  // Provider
  listProviders(): Promise<ProviderListResult>

  // PTY
  createPty(opts?): Promise<{ id: string }>
  connectPty(ptyID): WebSocket

  // Health
  health(): Promise<HealthResponse>
}
```

**SSE 解析细节：**
- 连接 `GET /global/event`，使用 `fetch` + `ReadableStream`
- 心跳检测：15 秒无事件 → 自动重连（250ms 起指数退避，封顶 8s）
- SyncEvent 解包：`{type:"sync", syncEvent:{type:"message.updated.v1", data:{...}}}` → 去除 `.v1` 后缀 → 转为 BusEvent 格式分发

### 6.2 chatStore.ts — 核心状态管理

```typescript
// serverState 是 discriminated union，组件通过 selectors 派生，不直接比较 status 字符串
type ServerState =
  | { status: 'disconnected' }
  | { status: 'connecting' | 'initializing' | 'ready'; port: number; password: string; mode: string }
  | { status: 'error'; error: string; port: number; password: string; mode: string }

interface ChatState {
  serverState: ServerState       // 旧 fork 内核 serve 连接状态机
  currentSessionID: string|null  // 当前会话
  sessions: SessionInfo[]        // 本应用创建的 Session 列表
  pinnedSessionIds: string[]     // 置顶会话 ID（存本地设置）
  messages: Record<string, MessageWithParts[]>   // sessionID → messages
  sessionStatus: Record<string, SessionStatusInfo>  // idle/busy/retry
  permissionRequests: Record<string, PermissionRequest[]>
  sessionDiffs: Record<string, FileDiff[]>
  draftAttachments: Record<string, DraftAttachment[]>  // 草稿附件（按 sessionID 索引，切换会话保留）

  currentProvider: string        // 当前选中的 Provider
  currentModel: string           // 当前选中的模型
  availableProviders: Array<{ id: string; name: string; models: Array<{ id: string; name: string }> }>

  // Actions：纯状态 + 薄入口，业务编排在 chatFlow.ts
  sendMessage(text, attachments?): Promise<void>
  abortSession(): Promise<void>
  replyPermission(sessionID, permissionID, reply): Promise<void>
  deleteSession(sessionID): Promise<void>
  createSession(title?): Promise<SessionInfo | null>
  renameSession(sessionID, title): Promise<void>
  togglePinSession(sessionID): Promise<void>
  loadSessions(): Promise<void>
  loadMessages(sessionID): Promise<void>
  initSSE(): () => void         // 注册 SSE 事件处理，返回 unsubscribe
}

// selectors（chatStore.ts 内置）：serverConnected / serverReady / isAgentMode / isInitializing /
// isDirectMode / initError 等派生函数，组件禁用 status === 'ready' 字符串比较
```

**sendMessage 三条路径（chatFlow.ts 的 sendMessageFlow 编排）：**
```
用户发送消息
    ↓
chatStore.sendMessage → chatFlow.sendMessageFlow(text, attachments, abortController)
    ├── ① Agent 模式（selectors.serverConnected && 旧 HTTP/SSE 客户端.isConnected）
    │     创建服务端 Session → POST prompt_async → 等 SSE 推送（工具调用/权限/文件 Diff）
    ├── ② Fallback（serve 离线）→ directChat() 流式调用 → 本地更新消息
    │     会话 ID 带 ephemeral- 前缀（刷新即丢，不入 DB）
    └── ③ 错误消费后不自动降级，避免重复副作用
```

**SSE 事件 → Store 映射：**

| SSE 事件 | Store 操作 |
|----------|-----------|
| `message.part.delta` | 增量追加 part.text（rAF 批量合并：同一 part 的多次 delta 合并后一次 set） |
| `message.part.updated` | 替换/插入 part（消息容器不存在时先建占位消息） |
| `message.part.removed` | 删除 part |
| `message.updated` | 创建/更新消息 info |
| `message.removed` | 删除消息 |
| `session.created` / `session.updated` / `session.deleted` | 会话列表增改删（deleted 同时清 messages/status） |
| `session.status` / `session.idle` | 更新 busy/idle 状态 |
| `session.diff` | 存储文件变更 |
| `session.error` | 错误转译 + 显示提示 |
| `permission.asked` / `permission.replied` | 权限请求增删 |
| `server.connected` | 触发 pollUntilReady：轮询 listSkills 直到 ready 或 30s 超时 |

> 处理器集中在 `sseHandlers.ts` 的 `SSE_HANDLER_MAP`（纯函数，返回 `Partial<ChatState>`），`chatStore.initSSE()` 只负责注册 + rAF 批量机制。

### 6.3 MessageBubble.tsx — Part 多态渲染

**分组策略：**
```
parts 列表
    ↓ groupPartsBySteps()
    ├── preStep: 第一个 step-start 之前的 parts (reasoning)
    ├── steps[]: 每对 step-start/step-finish 之间
    │   ├── tool → ToolCallCard
    │   ├── text → Markdown
    │   └── reasoning → ReasoningBlock
    └── postStep: 最后一个 step-finish 之后的 parts (text)
```

**ToolCallCard 状态：**
| 状态 | 图标 | 显示 |
|------|------|------|
| pending | 脉冲圆点 | "正在调用 {tool}..." |
| running | 旋转 spinner | "执行 {tool}..." + 耗时 |
| completed | ✓ 绿色勾 | 展开：input/output |
| error | ✗ 红色叉 | 错误信息 |

### 6.4 主题系统

3 套主题通过 CSS 变量实现，`<html data-theme="...">` 切换：
- `system` — 跟随 OS 自动解析为 light 或 dark
- `light` — 浅色 + 珊瑚粉品牌色
- `dark` — Zinc 色系深色 + 珊瑚粉品牌色

所有组件使用 `mc-*` 前缀的 Tailwind 颜色类，映射到 CSS 变量。

---

## 7. 数据流

### 7.1 Agent 模式消息流
```
用户输入 "帮我创建一个 React 组件"
    ↓
MessageInput → chatStore.sendMessage → chatFlow.sendMessageFlow（三条路径编排）
    ↓
selectors.serverConnected? YES（Agent 模式）
    ↓
旧 HTTP/SSE 客户端.createSession({title}) → POST /session → 返回 SessionInfo
    ↓
旧 HTTP/SSE 客户端.sendMessage(sessionID, [{type:'text', text}]) → POST prompt_async → 204
    ↓
旧 fork 内核 serve Agent 循环开始：
    推理 → 工具调用(read_file/write_file/bash) → 代码生成
    ↓ 发布 SSE 事件
    ↓
旧 HTTP/SSE 客户端 SSE 监听 → 解包 SyncEvent → dispatchEvent
    ↓
chatStore 事件处理：
    message.part.delta → 逐字追加 text
    message.part.updated (tool:running) → ToolCallCard 显示 spinner
    message.part.updated (tool:completed) → ToolCallCard 显示结果
    message.part.updated (text) → Markdown 渲染
    permission.asked → PermissionDialog 弹出
    session.status (idle) → 隐藏 busy 指示器
    ↓
MessageBubble 重渲染，显示每一步的工具调用和文本输出
```

### 7.2 直连模式消息流
```
用户输入 "你好"
    ↓
chatFlow.sendMessageFlow → selectors.serverConnected? NO（fallback 模式）
    ↓
创建 ephemeral- 会话 → 注入 USER.md/MEMORY.md/Skills 为 system context
    ↓
同步当前 Provider 的 API Key → directChat(providerId, modelId, messages, callbacks)
    ├── OpenAI: fetch POST /chat/completions (stream:true) → SSE 解析
    └── Anthropic: fetch POST /messages (stream:true) → SSE 解析
    ↓
onTextDelta → store 更新 part.text（逐字追加）
onDone → store 写入完整消息 + idle 状态
```

---

## 8. 通信协议

### 8.1 旧 fork 内核 serve HTTP API（实例路由）

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/session` | 列出所有 Session |
| `POST` | `/session` | 创建 Session |
| `GET` | `/session/:id` | 获取 Session 详情 |
| `DELETE` | `/session/:id` | 删除 Session |
| `PATCH` | `/session/:id` | 更新 Session（标题/权限/存档） |
| `GET` | `/session/:id/message` | 获取消息列表（分页） |
| `POST` | `/session/:id/prompt_async` | 发送消息（异步，返回 204） |
| `POST` | `/session/:id/abort` | 中止执行 |
| `POST` | `/session/:id/permissions/:pid` | 回复权限请求 |
| `GET` | `/session/:id/diff` | 获取文件变更 Diff |
| `GET` | `/skill` | 列出所有技能 |
| `GET` | `/provider/` | 列出所有 Provider |
| `GET` | `/agent` | 列出所有 Agent |
| `GET` | `/pty/` | 列出 PTY 会话 |
| `POST` | `/pty/` | 创建 PTY 会话 |
| `GET` | `/pty/:id/connect` | PTY WebSocket 连接 |
| `GET` | `/global/health` | 健康检查 |
| `GET` | `/global/event` | **SSE 事件流**（核心实时通道） |

### 8.2 SSE 事件类型

**Global SSE (`GET /global/event`)：**
```json
{
  "directory": "/path/to/worktree",
  "project": "proj-id",
  "payload": {
    "type": "message.part.delta",
    "properties": { "sessionID": "...", "messageID": "...", "partID": "...", "field": "text", "delta": "Hello" }
  }
}
```

**SyncEvent 格式（需解包）：**
```json
{
  "payload": {
    "type": "sync",
    "syncEvent": {
      "type": "message.updated.v1",
      "id": "evt-123",
      "seq": 42,
      "aggregateID": "session-456",
      "data": { "sessionID": "session-456", "info": {...} }
    }
  }
}
```

**关键事件：**
| 事件 | 含义 |
|------|------|
| `message.part.delta` | 逐字流式推送 |
| `message.part.updated` | Part 完整更新（工具状态变更） |
| `message.updated` | 消息创建/完成 |
| `message.removed` | 消息删除 |
| `session.created` | 新 Session |
| `session.updated` | Session 变更 |
| `session.deleted` | Session 删除 |
| `session.status` | Agent 状态（idle/busy/retry） |
| `session.diff` | 文件变更 |
| `session.error` | 错误通知 |
| `permission.asked` | 权限请求 |
| `permission.replied` | 权限回复 |
| `server.connected` | 初始连接确认 |
| `server.heartbeat` | 服务端心跳（约 10s 间隔）；客户端侧 15s 无事件判定断开并重连 |

### 8.3 Electron IPC 通道

| 通道 | 方向 | 说明 |
|------|------|------|
| `旧内核:startServer` | renderer→main | 启动旧 fork 内核 serve，返回 `{port, password}` |
| `旧内核:stopServer` | renderer→main | 停止旧 fork 内核 serve |
| `旧内核:serverStatus` | renderer→main | 查询 server 状态 |
| `旧内核:detect` | renderer→main | 检测 CLI 安装状态 |
| `旧内核:install` | renderer→main | 安装 CLI |
| `settings:get` | renderer→main | 读取设置 |
| `settings:set` | renderer→main | 写入设置 |
| `terminal:create` | renderer→main | 创建本地终端，返回 id |
| `terminal:write` | renderer→main | 写入 stdin |
| `terminal:data:{id}` | main→renderer | stdout 输出 |
| `terminal:exit:{id}` | main→renderer | 进程退出 |
| `terminal:kill` | renderer→main | 终止终端 |
| `files:readSkills` | renderer→main | 读取技能文件列表 |
| `files:writeSkill` | renderer→main | 写入技能文件 |
| `files:deleteSkill` | renderer→main | 删除技能文件 |
| `files:readMemory` | renderer→main | 读取记忆文件 |
| `files:writeMemory` | renderer→main | 写入记忆文件 |

---

## 9. 改动记录

### V1 → V2 架构重构（2026-06-14）

**背景：** 初始版本自建了 SQLite 会话管理、自定义 IPC 流式协议、硬编码 Provider、手动技能系统，但未复用旧 fork 内核 serve 的核心能力。通过深入研读上游 Agent 引擎源码发现消息是 Part 多态结构、SSE 是主要实时通道、服务端自带技能发现和 Provider 管理。

**核心变更：**

| 模块 | 旧实现 | 新实现 |
|------|--------|--------|
| 通信层 | Renderer→IPC→Main→旧 fork 内核 serve (阻塞HTTP) | Renderer→HTTP/SSE→旧 fork 内核 serve (直连) |
| 流式推送 | `chat:chunk/done/error` 自定义 IPC 事件 | SSE `message.part.delta` 逐字推送 |
| 消息结构 | `Message { content: string }` 扁平 | Part 多态（text/reasoning/tool/step-* 等 10 种） |
| 会话管理 | 自建 SQLite conversations/messages 表 | 服务端 Session API + SSE 实时同步 |
| 技能系统 | `builtinSkills.ts` 写死 4 个 | `GET /skill` 加载 16+ compose 技能 |
| Provider | `config/models.ts` 硬编码 4 个 | 模板化 8 个 + 旧 fork 内核 serve 原生 Provider API |
| 工具调用 | 无 | ToolCallCard 可视化 + PermissionDialog |
| Agent 元数据 | `streamingMeta: any[]` hack | 原生 part 类型（step-start/step-finish） |
| 终端 | IPC stub | PTY WebSocket + 本地 cmd.exe 双模式 |
| IPC 层 | 30+ 通道 | 精简到 20 通道（移除聊天相关） |

**新建文件：**
- `src/lib/xiakeTypes.ts` — 完整 Part/SSE/Session 类型定义
- `旧 HTTP/SSE 客户端` — 与旧 fork 内核 serve 通信的 HTTP/SSE 客户端
- `src/lib/directChat.ts` — 直连 Provider Fallback
- `src/views/ChatView/ToolCallCard.tsx` — 工具调用可视化
- `src/views/ChatView/PermissionDialog.tsx` — 权限确认
- `src/config/providerTemplates.ts` — Provider 模板

**重写文件：**
- `src/stores/chatStore.ts` — SQLite→SSE 驱动
- `src/views/ChatView/MessageBubble.tsx` — Part 多态渲染
- `src/views/ChatView/ChatHeader.tsx` — 模型选择器
- `src/views/ChatView/ConversationList.tsx` — Session API
- `src/views/SkillsView/index.tsx` — 旧 fork 内核 serve Skill API
- `src/views/SettingsView/index.tsx` — 模板化 Provider 配置
- `src/views/TerminalView/index.tsx` — PTY+本地双模式
- `electron/main.cjs` — 精简 IPC + server 管理 + 本地终端
- `electron/preload.cjs` — 精简 IPC 桥接

**删除文件：**
- `src/config/builtinSkills.ts` — 被旧 fork 内核 serve Skill API 替代
- `src/config/models.ts` — 被 providerTemplates 替代
- `src/config/theme.ts` — inline 到 themeStore
- `src/views/ChatView/AddProviderModal.tsx` — 合并到 SettingsView

### V2 → V3 功能完善（2026-06-14）

**核心变更：**

| 模块 | 旧实现 | 新实现 |
|------|--------|--------|
| 模型选择 | isActive 加载时固化，切换无响应 | 动态计算 currentProvider/currentModel，选中立即反映 |
| 模型获取 | 仅硬编码 Provider 模板 | 并行从 Provider API 动态拉取 + 模板回退 |
| API Key | 仅存本地 SQLite | 本地存储 + 自动同步到旧 fork 内核 serve（PUT /auth） |
| 聊天模式 | 无视觉区分 | 横幅标识：在线 Agent 模式 vs 离线纯文本模式 |
| Fallback 对话 | 无上下文 | 注入 USER.md/MEMORY.md/Skills 作为 system prompt |
| Provider | 仅 7 个模板 | +自定义 OpenAI 兼容 Provider（Ollama 等） |
| 错误处理 | lastError 不显示 | 红色错误横幅 + 可关闭 |
| 终端 | xterm CSS 未导入，PTY 报错 | 导入 CSS，PTY 失败静默回退本地终端 |
| 旧 fork 内核模型 | 离线时消失 | 始终显示，离线标注"需连接" |

**新建文件：**
- `src/lib/providerModels.ts` — Provider API 动态模型获取
- `scripts/release.cjs` — 跨平台发布脚本
- `README.md` / `LICENSE` / `CONTRIBUTING.md` — 开源文档

**修改文件：**
- `src/views/ChatView/ChatHeader.tsx` — 动态 isActive、始终显示旧 fork 内核模型、并行加载
- `src/views/ChatView/index.tsx` — 模式横幅、错误显示
- `src/lib/directChat.ts` — 模板 Provider 支持、Anthropic system prompt
- `旧 HTTP/SSE 客户端` — setAuth/removeAuth API
- `src/lib/api.ts` — 连接时自动同步 Key
- `src/stores/chatStore.ts` — 发消息前同步 Key、错误恢复、Memory+Skill 注入
- `src/stores/uiStore.ts` — settingsTab 状态
- `src/views/SettingsView/index.tsx` — Key 同步、自定义 Provider
- `src/views/TerminalView/index.tsx` — CSS 导入、PTY 回退、错误显示
- `src/main.tsx` — xterm CSS 导入
- `electron/services/files.cjs` — bootstrap 完整 workflow 模板

### V3 → V4 稳定性与体验（2026-06-14）

**核心变更：**

| 模块 | 旧实现 | 新实现 |
|------|--------|--------|
| 进程退出 | 旧 serve 进程对象的 `kill()` | 确认弹窗 + `taskkill /f /t` 杀进程树，不再残留 |
| 模型路由 | 旧 fork 内核模型=Agent，外部模型=直连 | 在线时所有模型统一经上游 Agent 引擎 Provider 系统 |
| 空状态 | 显示"正在连接..."，快捷提示禁用 | 智能引导：安装 CLI 或配置 API Key |
| 旧版内置 CLI | 仅在引导中安装，跳过无法再装 | 设置 → 旧 fork 内核 serve 区域常驻安装按钮 |
| 崩溃 | terminalSessions 作用域错误导致退出崩溃 | 提升到模块顶层作用域 |
| 制品 | 仅 NSIS 安装包 | NSIS 安装包 + macOS DMG (x64/arm64) + Linux deb + 全平台 tar.xz |
| 文件锁 | 退出后旧 CLI 进程残留锁住文件 | 退出时 `taskkill /f /t /im <旧 CLI 可执行文件>` 彻底清理 |

**修改文件：**
- `electron/main.cjs` — 关闭确认弹窗、taskkill 杀进程树、terminalSessions 作用域修复
- `src/views/ChatView/index.tsx` — Agent 模式判定改为仅看 serverConnected
- `src/views/ChatView/ChatHeader.tsx` — 模型分组标签统一
- `src/views/ChatView/EmptyState.tsx` — 新用户引导（安装 CLI / 配置 Key）
- `src/views/SettingsView/index.tsx` — 旧 CLI 安装组件
- `README.md` / `package.json` — 制品列表、构建目标更新
- `.github/workflows/release.yml` — 全平台 CI
- `~/.xiake/MEMORY.md` — 引用 [[xiake-workflow]] 技能

### V4 → V5 macOS 构建与启动体验（2026-06-15）

**核心变更：**

| 模块 | 旧实现 | 新实现 |
|------|--------|--------|
| macOS 构建 | DMG 打包失败（图标太小 + 无代码签名 + 缺 vite build） | 图标放大到 1024px + 跳过签名 + CI 加 vite build 步骤 |
| 旧版内置 CLI 安装 | 引导页从 GitHub 下载（国内慢，30+ 秒） | 内置 CLI 秒装 → Gitee 镜像 → GitHub → npm |
| CLI 覆盖 | 无检查，直接覆盖已安装版本 | 检测已有版本，已装则跳过避免降级 |
| 启动速度 | `connectToServer()` 阻塞 UI 渲染，黑屏数秒 | 异步连接，UI 先渲染，后台建立连接 |
| CLI 未安装 | 启动旧 CLI 可执行文件失败后等 15 秒超时 | 启动前先调用旧 CLI 检测函数，未装直接跳过 |
| 服务初始化 | 连接即显示"Agent 模式"（实际技能不可用） | `serverReady` 状态：初始化中蓝色横幅 → 完成后绿色 Agent 模式 |
| macOS 布局 | 交通灯按钮被对话列表遮挡 | 所有视图顶部加 36px drag region |
| 技能加载 | 旧 fork 内核 serve 初始化期间技能列表空 | `serverReady` 后自动刷新技能 |
| Electron 下载 | 默认从 GitHub 下载二进制（国内慢） | `.npmrc` 配置 npmmirror 镜像 |

**新建/修改文件：**
- `build/icon.png` — 256×256 → 1024×1024
- 旧 CLI 安装器 — `installFromBundled()` + 本项目码云 release 下载 + 已安装检测
- `electron/services/streaming.cjs` — CLI 不存在时自动从内置安装
- `src/lib/api.ts` — `connectToServer()` 改为非阻塞
- `src/stores/chatStore.ts` — `serverReady` 状态 + 初始化完成自动加载 sessions/skills
- `src/views/ChatView/index.tsx` — 初始化中蓝色横幅 + Agent 模式用 `serverReady` 判断
- `src/views/ChatView/EmptyState.tsx` — 初始化中/连接中/离线三种文案
- `src/views/ChatView/ConversationList.tsx` — 顶部 drag region + 对话标题上移
- `src/views/ChatView/ChatHeader.tsx` — 顶部 padding 对齐
- `src/views/*/index.tsx` — 所有视图加 36px drag region
- `scripts/release.cjs` — 构建前自动下载旧版内置 CLI
- `.github/workflows/release.yml` — 三平台下载 CLI + vite build + 跳过 >100MB Gitee 上传
- `.gitignore` — 排除 `cli/` 目录

### V5 → V6 稳定性与体验优化（2026-06-16）

**Bug 修复：**

| 模块 | 问题 | 修复 |
|------|------|------|
| directChat Fallback | `abortController` 未定义导致消息发送必然崩溃 | 模块级 `currentAbortController`，`sendMessage` 声明 + `finally` 清理，`abortSession` 优先 abort fallback |
| CLI 安装 | `execFileSync` 未导入导致版本检测静默失败 | 补充 import |
| CLI 安装 | `streaming.cjs` 调用旧 CLI 安装函数（传入 null）丢弃所有进度消息 | 新增 `installSilent()` 函数，控制台输出安装日志 |
| 连接状态 | `旧 HTTP/SSE 客户端.connect()` 覆盖 `onConnectionChange` 导致 zustand 不同步 | 改为 `Set` 多回调模式，`notifyConnectionChange()` 遍历通知 |
| 自动安装 | `autoInstallIfNeeded` 定义但无人调用 | `main.cjs` 启动时调用；`preload.cjs` 桥接 `旧内核:status` 事件 |
| 初始化超时 | `serverReady` 30s 盲超时设 true 导致虚假就绪 | 超时设 `initError` 错误状态 + `retryInit()` 重试 |
| 连接重试 | `connectToServer` 一次失败永久离线 | 3 次指数退避重试（1s/2s/4s）+ EmptyState 重试按钮 |
| 设置页 | `serverOk` 一次性检查，服务器上线后不更新 | 改用 zustand 响应式订阅 `serverConnected` / `serverReady` |

**体验优化：**

| 模块 | 旧实现 | 新实现 |
|------|--------|--------|
| 技能商店 | 特色卡片点击打开空 URL 输入弹窗 | 直接下载（15s 超时 + YAML 验证 + Toast 通知） |
| CLI 安装进度 | 原始文本 + pulse 动画 | 百分比解析 → 真实进度条 + 步骤标签 |
| CLI 下载可靠性 | 每源无重试无整体超时（累计可达 10 分钟） | 每源 2 次重试 + 5 分钟整体超时 + `Promise.race` |
| 安装后体验 | 安装完无反应，用户需手动切换 | 安装成功自动调用 `connectToServer()` + 显示连接过渡状态 |
| 安装代码 | SettingsView 和 Onboarding 两套重复实现 | 提取共享旧 CLI 安装 Hook |
| Windows 安装 | `oneClick: true` 无法选目录 | `oneClick: false` + `allowToChangeInstallationDirectory: true` |
| 服务端嵌入 | 仅 spawn 模式 | 新增 `startEmbedded()` 支持直接 import opencode 编译产物（`opencode-dist/`），spawn 保留为 fallback |

**新建文件：**
- `src/hooks/` 旧 CLI 安装 Hook 文件 — 共享 CLI 安装 Hook（状态检测/下载进度/自动重试/安装后连接）
- `scripts/build-opencode.cjs` — 从旧 fork 内核编译嵌入模式服务端

**修改文件：**
- `electron/services/streaming.cjs` — 嵌入模式 + spawn fallback 双模式重构 + `installSilent`
- 旧 CLI 安装器 — 修复 `execFileSync` + `installSilent` + 下载重试 + 整体超时
- `electron/main.cjs` — `autoInstallIfNeeded` 调用 + `getServeMode` 导入
- `electron/preload.cjs` — 桥接 `旧内核:status` 事件
- `src/stores/chatStore.ts` — `abortController` + `initError` + `retryInit` + `serveMode`
- `旧 HTTP/SSE 客户端` — `onConnectionChange` 多回调模式
- `src/lib/api.ts` — 连接重试 + 响应式 `serveMode` 同步 + 移除旧 monkey-patch
- `src/lib/ipc.ts` — `serverStatus.mode` / `onStatus` 类型
- `src/App.tsx` — 改用 `旧 HTTP/SSE 客户端.onConnectionChange()`
- `src/views/ChatView/index.tsx` — `initError` 横幅 + 重试按钮 + `serveMode` 标识
- `src/views/ChatView/EmptyState.tsx` — `initError` 提示 + 重试连接按钮
- `src/views/SettingsView/index.tsx` — 响应式 `serverOk` + 进度条 + 旧 CLI 安装 Hook
- `src/views/SkillsView/index.tsx` — 直接下载 + 超时验证 + Toast
- `src/components/Onboarding/index.tsx` — 进度条 + 旧 CLI 安装 Hook
- `package.json` — NSIS 安装目录选择 + `opencode:build` 脚本 + `opencode-dist/` 打包配置
- `scripts/release.cjs` — 构建前尝试编译 opencode
- `.gitignore` — 排除 `opencode-dist/`

### V6 → V7 打包后启动黑屏与对话流稳定性（2026-06-18）

**背景：** V6 打包后双击 exe 出现黑屏不显示界面，即使界面出来也卡在「正在初始化旧 fork 内核服务...」、对话发出后无回复、技能页打开崩溃、终端不可用。逐项排查后发现一连串相互独立的问题，从 Electron 协议加载、SSE 鉴权、状态机、SSE 事件批量更新顺序到服务端 PTY 路径都有 bug。

**故障根因（排查顺序）：**

| # | 现象 | 根因 |
|---|------|------|
| 1 | 双击 exe 黑屏，无任何报错 | Electron 用 `file://` 加载页面，`<script type="module">` 触发 CORS 检查，`file://` 不返 CORS 头被 Chromium 拦截 |
| 2 | electron-updater 抛 `ENOENT app-update.yml` | 打包配置缺少 `publish` 字段时 `electron-updater` 直接 require 即抛 |
| 3 | 启动失败完全静默 | `app.whenReady` 链没有 try-catch，初始化任意一步抛错窗口都不出现 |
| 4 | SSE 流到来后渲染层 ReferenceError | `chatStore.ts` 用了 `applyMergedDelta` 但漏 import |
| 5 | 自定义 Provider 保存失败 | `SettingsView` 用 `useState` 解构出 `setApiKey`，遮蔽了 `@/lib/secret` 同名函数 |
| 6 | 技能页一打开就 `Cannot read properties of undefined (reading 'includes')` | 本地 `files.cjs` 的 `readSkills()` 返回的对象缺 `location` 字段，渲染层直接调 `skill.location.includes('.bundle')` 崩溃 |
| 7 | 自定义协议返回 403 | `path.normalize('/dist/index.html')` 在 Windows 上被解释为绝对路径 `D:\dist\...`，落到 baseDir 之外被防穿越拦截 |
| 8 | SSE 始终 401 | streaming.cjs 给旧 fork 内核的 server 密码环境变量生成了随机密码，但旧 fork 内核 serve 的 `/global/event` 仅在空密码时放行，密码注入反而打破契约 |
| 9 | 服务卡在「正在初始化」 | SSE 401 后没通知 `connectionChange(false)`，store 永远停在 `initializing` |
| 10 | 第一句回复后续不更新 | rAF 批量更新里同帧 `message.updated` 被同帧 `part.updated` 浅合并覆盖；`pendingUpdates.reduce({...})` 浅合并 `messages` 字段直接丢失先到的更新 |
| 11 | 一直「Agent 执行中」无法发新消息 | `session.idle` 事件未注册 handler，busy 状态无法回到 idle |
| 12 | 消息已到达但界面不显示 | Virtuoso 容器 `flex-1` 但父容器 flex 收缩导致高度为 0，频繁报 `Zero-sized element` 警告 |
| 13 | `applyMergedDelta` 直接 mutate part 对象 | Zustand 浅比较看不到引用变化，渲染层不更新 |
| 14 | 终端开不起来 | 旧 fork 内核 serve PTY 接口路径是 `/pty`，旧代码写成 `/pty/`，服务端返 503「Web UI is temporarily unavailable」，fallback 到本地 cmd 又不是真 PTY |

**关键修复：**

| 模块 | 旧实现 | 新实现 |
|------|--------|--------|
| 协议加载 | `mainWindow.loadFile()` 走 file:// | 注册 `xiake-app://` 自定义协议（`registerSchemesAsPrivileged` + `protocol.handle`），返回 `Access-Control-Allow-Origin: *`，所有静态资源走该协议 |
| 路径解析 | `path.normalize(url.pathname.replace(/^\/app\//, ''))` | `replace(/^\//, '')` 去前导 `/` 避免 Windows 把 pathname 当绝对路径 |
| 启动健壮性 | 无错误兜底 | `app.whenReady` 全程 try-catch + `dialog.showErrorBox` + `process.on('uncaughtException')` 兜底；electron-updater 加 try/catch require + 调用前空值检查 |
| 文件日志 | 无 | `xiake-debug.log` 写到 exe 同目录，记录主进程事件 + 渲染进程 console + 协议每次请求 + WebContents `did-fail-load` |
| Serve 密码 | 随机 32 byte | 强制空密码（旧 fork 内核 serve 的 SSE 端点契约）|
| `applyMergedDelta` 导入 | 缺 | `chatStore.ts` 导入 |
| `applyMergedDelta` 实现 | mutate 原 part | 不可变更新（新 parts、新 msg、新 messages map） |
| SSE 批量更新 | rAF 队列 + reduce 浅合并 | 非 delta 事件即时 set；delta 走 rAF 队列；处理 delta 时若有未刷的 message.updated 走最新 state |
| `handlePartUpdated` | sessionMsgs 不存在直接 return null | sessionMsgs 不存在时创建 placeholder message，等 `message.updated` 补齐 info |
| `session.idle` | 无 handler | 新增 `handleSessionIdle`，sessionID 缺失时用 `state.currentSessionID` 兜底 |
| `session.status` | 假定 `payload.properties.status` | 兼容 raw payload + `status` / `type` 两种结构 |
| SSE 401 | 不通知 store | 通知 `connectionChange(false)`，状态机退出 initializing |
| 消息列表 | react-virtuoso（容器高度 0 时不渲染） | 普通滚动列表 + auto scroll-to-bottom；移除虚拟滚动避免高度依赖 |
| `skill.location` | 渲染层假定存在 | 服务端返回的本地技能现在带 `location: <skillsDir/name>`；渲染层加 `(skill.location \|\| '')` 兜底 |
| Settings setApiKey 遮蔽 | `setApiKey` 与 import 同名 | 重命名 useState setter 为 `setApiKeyInput` |
| 终端 PTY 路径 | `/pty/` | `/pty`（trailing slash 触发 503）|
| 终端 fallback shell | `windowsHide: true` 无 args | `windowsHide: false`，cmd 加 `/K` 保持交互 |
| 终端容器 | `flex-1` | `flex-1 + minHeight: 0`，避免 flex 收缩导致 xterm 容器高度 0 |
| 直连模式用户消息 | onTextDelta 才入 store | 进入 `sendViaDirectChat` 立即把 user message 写入 store；directChat `onDone` 把返回消息的 `id/sessionID` 规范化到 placeholder ID |
| ChatView showEmpty | `messages[currentSessionID]?.length`（messages 已经是数组） | `!messages.length` |
| ChatView messages selector | 每次返回新数组导致 React 18 抛 #185 | `useMemo([currentSessionID, allMessages])` |

**新建文件：**
- 无（全部为修复，未新增模块）

**修改文件：**
- `electron/main.cjs` — 自定义协议 + path 兜底 + 启动 try-catch + 全局异常 handler + 文件日志 + electron-updater 安全加载
- `electron/services/streaming.cjs` — 强制空密码（保留旧 serve 密码获取函数兼容已调用点）
- `electron/services/files.cjs` — 本地技能补 `location` 字段
- `index.html` — 启动期诊断 overlay（加载中 / JS 错误 / 模块加载失败 / 3s 后 root 仍为空），方便用户在 prod 排错
- `src/main.tsx` — React 渲染前隐藏诊断 loading
- `vite.config.ts` — `transformIndexHtml` 移除 `crossorigin` 属性（防御性，配合协议改造）
- `src/App.tsx` — `旧 HTTP/SSE 客户端.onConnectionChange` 触发 `retryInit()`，避免依赖 `server.connected` SSE 事件
- `旧 HTTP/SSE 客户端` — SSE 401 通知 `connectionChange(false)`、不带 `properties` 时自动展平 raw 字段、`pty/` → `pty`
- `src/stores/chatStore.ts` — 即时 set 非 delta 事件 + rAF 仅 delta + 多次 delta 合并使用最新 state + `applyMergedDelta` 导入
- `src/stores/sseHandlers.ts` — `applyMergedDelta` 改为不可变更新；`handlePartUpdated` 创建 placeholder；新增 `handleSessionIdle`；`handleSessionStatus` 兜底
- `src/stores/chatFlow.ts` — 直连用户消息立即入 store；`onDone` 规范化 final 消息 id/sessionID
- `src/views/ChatView/index.tsx` — `showEmpty` 修正 + messages selector `useMemo`
- `src/views/ChatView/MessageList.tsx` — react-virtuoso → 普通滚动列表 + auto-scroll
- `src/views/ChatView/ToolCallCard.tsx` — `toolName` 兜底防 undefined.includes
- `src/views/SettingsView/index.tsx` — `useState setApiKey` 改名 `setApiKeyInput`
- `src/views/SkillsView/index.tsx` — `skill.location` 兜底
- `src/views/TerminalView/index.tsx` — 容器 `minHeight: 0`，setup 加 try-catch
- `package.json` — 版本 1.0.0 → 1.1.0

**调试与诊断方案（沉淀）：**
- 凡是 prod 黑屏 / 无报错的问题，**先加 `xiake-debug.log` 文件日志**（exe 同目录），把主进程 + 渲染进程 console + 协议请求 + WebContents fail/finish 事件全写进去。比凭直觉改代码省 5 倍以上时间。
- Electron 主进程加载 ESM 必须用自定义协议或 dev server，`file://` 不行。
- SSE rAF 批量更新需要保证「依赖事件先 set」+「自身事件再合并」的顺序；reduce 浅合并 `messages` 是隐式 bug。
- 不可变更新原则：handler 内不能 mutate 入参，否则 zustand/React 渲染失效。
- 服务端 API 路径要逐个测，trailing slash 是常见 503 来源。

### V7 → V8 CI/CD 与制品优化（2026-06-19）

**背景：** GitHub Actions 流水线从未成功跑通过，码云 Release 上传持续失败，macOS DMG 体积达 225MB 远超码云 100MB 限制。逐个修复 CI 配置、ESLint/Typecheck/Test 错误、electron-builder 自动发布报错，移除旧版内置 CLI 减小包体积，新增 macOS tar.xz 格式适配码云分发。

**CI 修复（共 4 轮迭代 v1.1.1→v1.1.6）：**

| 轮次 | 问题 | 修复 |
|------|------|------|
| v1.1.1 | ESLint 12 error + 88 warning 导致 `npm run lint` 失败 | 降级 `react-hooks` error→warn；修复 `no-useless-assignment` 和测试文件 TypeScript 错误 |
| v1.1.1 | `chatStore.test.ts` 引用已移除的 `serverConnected`/`serverReady` 属性 | 改为 `serverState.status` 结构 |
| v1.1.1 | `providerModels.ts` 死代码赋值 | 移除不可达的 `= []` 初始化 |
| v1.1.2 | 所有平台 electron-builder 报 `GH_TOKEN not set` | `package.json` 的 `publish.owner/repo` 指向了上游 Agent 引擎仓库，且 CI 未设 `--publish never` |
| v1.1.2 | Release 缺少 tar.xz 制品上传 | Windows/Linux 构建产 tar.xz 但未 upload-artifact |
| v1.1.3 | Gitee 上传脚本 `python3 -c` JSON 解析崩溃 | 改为 `jq` 解析；后续又改为 Node.js 行内脚本 |
| v1.1.4 | `GITEE_TOKEN` secret 过期 | 通过 `gh secret set` 更新为有效 token |
| v1.1.6 | macOS 构建产出一式两份文件（arm64 构建产 x64+arm64 两个文件） | `package.json` mac target 移除内嵌 `arch: ["x64", "arm64"]`，由 CI `--x64`/`--arm64` 控制 |

**制品策略变更：**

| 项目 | 旧 (V7 及以前) | 新 (V8) |
|------|------|------|
| 旧版内置 CLI | 构建时下载打进安装包（~25MB 额外体积） | 不内置，用户首次启动自动下载（码云镜像→GitHub→npm fallback） |
| macOS 格式 | 仅 DMG | DMG + tar.xz（tar.xz 压缩率 ~2.4x，从 225MB→77MB） |
| 码云分发 | 尝试上传所有（>100MB 跳过） | 仅上传 <100MB：exe/portable/deb/tar.xz；DMG/AppImage 走 GitHub Releases |
| 构建目标 | Win nsis / Mac dmg / Linux AppImage+deb | 全平台增加 tar.xz（macOS / Linux）；Windows 仅 NSIS exe |
| 本地构建 | `electron-builder` 默认尝试验 publish | 所有 script 加 `--publish never` |

**实际制品大小（v1.1.5 构建日志）：**

| 制品 | 大小 | 上传码云 | 上传 GitHub |
|------|------|:--:|:--:|
| Windows NSIS exe | 86 MB | ✅ | ✅ |
| Linux tar.xz | 77 MB | ✅ | ✅ |
| Linux deb | 90 MB | ✅ | ✅ |
| Linux AppImage | 116 MB | ❌ >100MB | ✅ |
| macOS x64 tar.xz | 77 MB | ✅ | ✅ |
| macOS arm64 tar.xz | 70 MB | ✅ | ✅ |
| macOS x64 DMG | 114 MB | ❌ >100MB | ✅ |
| macOS arm64 DMG | 110 MB | ❌ >100MB | ✅ |

**CI/CD 架构：**

```
GitHub Actions (push tag v*)
  ├── macos (x64)     → DMG + tar.xz  → upload-artifact
  ├── macos (arm64)   → DMG + tar.xz  → upload-artifact
  ├── linux           → AppImage+deb+tar.xz → upload-artifact
  ├── windows         → exe → upload-artifact
  └── gitee-release   → download-artifact → 筛选 <100MB → curl 上传 Gitee
```

Gitee CI（`.gitee-ci.yml`）配置已就绪，但需在 Gitee 项目手动开通 Gitee Go 服务并设置 `GITEE_TOKEN` 变量后方可使用。

**新建/修改文件：**
- `.gitee-ci.yml` — Gitee CI Linux 构建流水线（待开通）
- `.github/workflows/release.yml` — CI 修复 + tar.xz artifact + jq Gitee 上传
- `package.json` — mac 加 tar.xz target + publish owner/repo 修正 + build script 加 `--publish never`
- `eslint.config.js` — react-hooks error→warn
- `src/lib/providerModels.ts` — 移除 dead code 赋值
- 旧 HTTP/SSE 客户端测试 — ts 类型断言修复
- `src/stores/chatStore.test.ts` — 迁移到 `serverState` 结构
- `README.md` — 制品列表 + 版本号 + CLI 安装说明更新

### V8 → V9 OpenClaw 风格重设计 + 新图标（2026-06-20）

**背景：** V8 功能稳定但视觉体验粗糙——深色优先、冷色调、Win/Mac 窗口框架不统一、各 View 顶栏散落拖拽占位、消息气泡布局跳动、Settings/Skills 等子页信息密度低。用户希望改为参考 OpenClaw 的浅色 Web App 风格：珊瑚粉品牌色、大圆角、宽侧边栏、面包屑顶栏、双边消息气泡。分 4 个 PR 批次完成全站改造，并重新设计应用图标。

**PR1 — 窗口框架 + Token 重写 + 品牌色：**

| 模块 | 旧实现 | 新实现 |
|------|--------|--------|
| 窗口框架 | mac `titleBarStyle:hiddenInset` / Win `titleBarOverlay` 写死黑色 | `frame:false` 自绘；mac 保留系统交通灯；Win/Linux 右上角自绘三按钮；主题切换时颜色同步 |
| 平台暴露 | preload 无平台/窗口控制 | `electronAPI.platform` + `window.minimize/maximize/close/isMaximized/onMaximizeChange` |
| 主题数量 | 5 套（dark/light/nord/catppuccin/one-dark） | 3 套：system / light / dark，监听 `prefers-color-scheme` |
| 品牌色 | 无统一强调 / 多主题各自为政 | 珊瑚粉 `#FB7185` 贯穿 light/dark；新增 `mc-brand` / `mc-brand-hover` / `mc-brand-soft` / `mc-brand-text` |
| 语义 token | 颜色硬编码散落 | 完整 `mc-*` token 体系：`mc-bg` / `mc-surface` / `mc-elevated` / `mc-hover` / `mc-bg-active` / `mc-border` / `mc-border-subtle` / `mc-text` / `mc-text-secondary` / `mc-text-muted` |
| 主题持久化 | 5 主题 ID 存 settings | `ThemeId: 'system' \| 'light' \| 'dark'`，`resolvedTheme` 计算属性 |
| 字体 | gstatic CDN Inter | 保留 CDN，统一回退链 |

**PR2 — 全局 AppHeader + 宽 Sidebar：**

| 模块 | 旧实现 | 新实现 |
|------|--------|--------|
| 顶栏 | 每 View 自己写 drag 占位 + header | 全局 `AppHeader`（44px）：mac 左侧交通灯留白、中央搜索、右侧主题切换 + 窗口控件 |
| 面包屑 | 无 | `ChatHeader` 显示 `聊天 › 当前会话标题` |
| Sidebar | 52px 图标列 | 默认展开 220px，可折叠为 52px；分组：聊天 / 控制（概览/活动/终端/记忆/技能/MCP） |
| 新对话 | 创建空 session | 清空当前 session，用户发第一条消息后 chatFlow 自动创建真实 session |
| 导航项 | 旧 `NavItem.tsx` | 新 `SidebarItem.tsx` 支持展开/折叠双态；active 态 `bg-mc-bg-active` + 左侧品牌指示条 |
| 版本信息 | 无 | Sidebar 底部显示 `v{x.x.x}` + 绿色状态点 |

**PR3 — ChatView 消息区 + 输入区：**

| 模块 | 旧实现 | 新实现 |
|------|--------|--------|
| 消息布局 | 用户右对齐、Assistant 左对齐，75% 宽度 | 双边圆角气泡；用户右对齐带玫瑰色气泡；Assistant 左对齐；均显示头像/角色/时间戳 |
| 时间戳 | 无 | 新增 `formatTime.ts`：当天 HH:mm / 昨天 / 周X / 更早 |
| 助手名称 | 固定显示「团子」 | 显示真实模型名 `message.info.model` |
| 输入区 | 裸 textarea + 顶部 + 菜单 | 大圆角卡片：顶部 `ContextUsageBar`、中间 textarea、底部工具栏（附件/@/设置 + ModelPicker + 圆形发送按钮） |
| 模型选择器 | 在 `ChatHeader` 下拉 | 下沉到 `MessageInput` 底部工具栏；`ModelPicker.tsx` 独立组件 |
| 上下文条 | 假进度条 | 移除进度条，仅显示当前 session token 总数 |
| ChatHeader | 36px drag + 模型选择器 | 44px 工具栏：面包屑 + 状态徽标；模型选择器移除 |

**PR4 — 各 View 视觉收口 + Onboarding + 全局搜索：**

| 模块 | 旧实现 | 新实现 |
|------|--------|--------|
| 共享组件 | `mc-card` hover 有阴影；Modal `rounded-xl shadow-2xl`；Toast 边框色条 | `mc-card` 去阴影；Modal `rounded-2xl shadow-xl` + 150ms 动画；Toast `rounded-xl` + 左侧品牌色圆点；ContextMenu 项 `rounded-md` + danger hover |
| EmptyHint | 小图标小字 | 图标 36px / title 14px / desc 13px |
| Button brand | 带 `shadow-sm shadow-mc-brand/20` | 去阴影 |
| SkillsView | 分类/列表 active 态用 `bg-mc-brand-soft text-mc-brand` | 统一 `bg-mc-bg-active text-mc-brand-text` + 左侧品牌指示条 |
| SettingsView | tab active `bg-mc-brand-soft` | `bg-mc-bg-active text-mc-brand-text` |
| MemoryView | tab active `bg-mc-elevated` | `bg-mc-bg-active text-mc-brand-text` |
| McpView | 类型选择 `bg-mc-brand-soft` | `bg-mc-bg-active text-mc-brand-text` |
| ConversationList | active `bg-mc-brand-soft` | `bg-mc-bg-active` + 左侧品牌指示条 |
| Onboarding | `mc-accent` 进度条/图标；`variant="primary"` 主按钮 | 全部改 `mc-brand`；按钮改 `variant="brand"`；卡片加 `rounded-2xl` |
| 全局搜索 | AppHeader 搜索框纯 UI | `GlobalSearch.tsx` 接入 sessions / skills / settings；⌘K 唤醒；Enter 跳转 |
| 技能数据 | 仅在 `SkillsView` 本地 state | 新建 `skillsStore.ts` 供搜索和后续视图共享 |

**新图标：**

- 重新设计 `build/icon.svg` / `build/icon.png` / `build/icon.ico`
- 设计：macOS Big Sur 圆角方形；浅玫瑰到白色渐变背景；珊瑚粉对话气泡；白色圆角 "M" 标识
- 生成脚本：`build/generate_icon.py`（Pillow，1024px 源 + 多尺寸 ICO）

**新建文件：**
- `src/components/ui/WindowControls.tsx` — 自绘 Win/Linux 窗口控件
- `src/components/Layout/AppHeader.tsx` — 全局顶栏（搜索 + 主题切换 + 窗口控件）
- `src/components/Layout/GlobalSearch.tsx` — ⌘K 全局搜索
- `src/views/ChatView/ContextUsageBar.tsx` — 输入卡片顶部上下文 token 提示
- `src/views/ChatView/ModelPicker.tsx` — 底部工具栏模型选择器
- `src/lib/formatTime.ts` — 消息时间格式化
- `src/stores/skillsStore.ts` — 技能全局状态
- `build/generate_icon.py` — 新图标生成脚本

**修改文件：**
- `electron/main.cjs` — `frame:false`；mac `titleBarStyle:'hiddenInset'`；新增 window IPC handlers
- `electron/preload.cjs` — 暴露 `platform` 与 `window.*`
- `src/lib/ipc.ts` — `ElectronAPI` 类型扩展
- `src/styles/globals.css` — 删除 nord/catppuccin/one-dark；重写 light/dark 珊瑚粉 token
- `tailwind.config.js` — 新增 `mc-bg-active` / `mc-brand-text` / `mc-user-bubble` / `mc-assistant-bubble` 等
- `src/stores/themeStore.ts` — 三态主题模型 + `resolvedTheme`
- `src/stores/uiStore.ts` — `sidebarCollapsed` 默认 `false`；新增 `sidebarGroups`
- `src/components/Layout/AppLayout.tsx` — 改用 `AppHeader` + Sidebar + main 布局
- `src/components/Sidebar/index.tsx` / `SidebarItem.tsx` — 宽栏 + 分组 + 新 active 态
- `src/views/ChatView/ChatHeader.tsx` — 面包屑 + 状态徽标
- `src/views/ChatView/MessageBubble.tsx` — 双边气泡 + 时间戳
- `src/views/ChatView/MessageInput.tsx` — 大输入卡片 + 底部工具栏
- `src/views/ChatView/ConversationList.tsx` — active 态统一
- `src/views/SkillsView/index.tsx` / `MemoryView/index.tsx` / `McpView/index.tsx` / `SettingsView/index.tsx` / `TerminalView/index.tsx` — active 态与组件阴影统一
- `src/components/Onboarding/index.tsx` — 珊瑚粉配色
- `src/components/ui/Button.tsx` / `Modal.tsx` / `ContextMenu.tsx` / `Toast.tsx` / `EmptyHint.tsx` — 视觉统一
- `README.md` — V1.3.0 特性、下载链接、文档链接

**删除文件：**
- `src/components/ui/TitleBar.tsx` — 被 AppHeader + 各 view 内部工具栏替代
- `src/components/Sidebar/NavItem.tsx` — 被 `SidebarItem.tsx` 替代
- `src/components/Sidebar/ServerStatusBadge.tsx` — 孤儿文件

**设计约定（新代码必须遵守）：**
- 禁止写死颜色，一律用 `bg-mc-*` / `text-mc-*` / `border-mc-*` 类名
- 字号收敛到 `text-2xs` / `text-xs` / `text-sm` / `text-base` / `text-lg`
- 优先复用原子组件：`Button` / `Spinner` / `StatusDot` / `EmptyHint` / `Modal` / `ContextMenu`
- active 列表项统一用 `bg-mc-bg-active` + `text-mc-brand-text` + 左侧品牌指示条
- 不可变更新原则：SSE handler 和 zustand updater 必须返回新对象/数组
- Win/Mac 窗口框架：mac 系统交通灯、Win/Linux 自绘按钮，统一 `no-drag`/`drag` 类

---

## 10. 操作手册

### 10.1 安装与启动

**Windows — NSIS 安装包**
下载 `Xiake-Setup-<version>-win-x64.exe`，双击安装到 Program Files（支持自定义目录）。

**Linux — tar.xz**
下载 `Xiake-<version>-linux-x64.tar.xz`，解压即用：
```bash
tar xf Xiake-<version>-linux-x64.tar.xz
./xiake
```

**Linux — deb**
下载 `Xiake-<version>-linux-amd64.deb`：
```bash
sudo dpkg -i Xiake-<version>-linux-amd64.deb
```

**macOS — tar.xz**（GitHub Releases 下载）
下载对应架构的 tar.xz：
- Apple Silicon (M1/M2/M3/M4)：`Xiake-<version>-mac-arm64.tar.xz`
- Intel：`Xiake-<version>-mac-x64.tar.xz`

```bash
tar xf Xiake-<version>-mac-arm64.tar.xz
open 暇客.app
```

**macOS — DMG**（GitHub Releases 下载）
下载对应架构的 DMG，双击打开 → 将「暇客」拖入 Applications 文件夹。

> **macOS 用户**：首次打开可能会提示"无法验证开发者"，请在系统设置 → 隐私与安全性中点击"仍要打开"。
>
> **码云没有安装包**：v1.7.1 起全部制品都超过码云单文件 100MB 限制，码云 release 只保留源码归档；安装包与历史版本请到 GitHub Releases（`shdowzh888/xiake`）下载。

**首次启动**
1. 显示欢迎引导 → 点击「开始使用」
2. 内核（OpenCode v2 进程内 SDK 宿主）自动就绪，不需要下载或安装任何 CLI 二进制
3. 宿主创建期间显示「正在初始化」横幅
4. 初始化完成后切换为「Agent 模式」

> **不需要旧版内置 CLI**：v1.7 起启动不再检测 / 安装旧版内置 CLI，`~/.xiake/bin/` 下是否存在旧 CLI 可执行文件都不影响使用。

**退出程序**
- 点击 ✕ 按钮弹出确认对话框，防止误关
- 确认退出后 `cleanupAll()` 停掉 OpenCode 宿主并关闭数据库（单内核无终端子进程需要清理）

### 10.2 基本使用

**发送消息**
- 在底部输入框输入文本，Enter 发送（Shift+Enter 换行）
- Agent 收到消息后会自主执行任务：读文件、写代码、运行命令等
- 思考过程可折叠查看（点击"查看思考"）
- 工具调用过程显示为卡片（展开可查看输入/输出）
- 当 Agent 需要写文件时会弹出权限确认

**管理对话**
- 左侧对话列表：点击切换，悬停显示删除按钮
- 点击 + 新建对话
- 顶栏显示当前对话标题

**选择模型**
- 输入框底部工具栏的模型选择器（`ModelPicker`）：
  - 宿主在线时所有模型统一经 OpenCode v2 内核，享受完整 Agent 能力
  - 宿主不可用时仅显示已配置 API Key 的外部模型（纯文本降级）
  - 下拉底部「管理 Provider 配置」→ 跳转到设置页
- 设置 → Provider 里填 Key 即可，不需要安装任何 CLI

### 10.3 配置外部 AI Provider

1. 点击输入框底部模型选择器 → "管理 Provider 配置"
2. 或点击左侧"设置"→ Provider 标签
3. 在卡片中输入对应 Provider 的 API Key
4. Key 安全存储于本地，仅用于 API 调用
5. 填入 Key 后，该 Provider 的模型自动出现在模型选择器中

**获取 API Key 的链接：**
| Provider | 获取 Key |
|----------|---------|
| OpenAI | https://platform.openai.com/api-keys |
| Anthropic | https://console.anthropic.com/settings/keys |
| DeepSeek | https://platform.deepseek.com/api_keys |
| Groq | https://console.groq.com/keys |
| 阿里云百炼 | https://bailian.console.aliyun.com/ |
| 智谱 GLM | https://open.bigmodel.cn/ |
| 硅基流动 | https://siliconflow.cn/ |

### 10.4 终端（已下线）

v1.7 起单内核 opencode-v2 未接入 PTY：终端视图（`src/views/TerminalView/`）、xterm 三件套依赖与 `terminal:*` IPC 已全部删除，导航中不再有「终端」入口。需要执行命令时让 Agent 用 Bash 工具。

### 10.5 管理技能

1. 点击左侧"技能"图标
2. **可用技能**：显示所有已发现的技能（由 OpenCode v2 内核列出，含内置与用户目录技能）
3. **技能商店**：
   - 魔搭社区专区（modelscope.cn/skills）：点击打开官网浏览
   - 下载技能：点击"下载"按钮 → 输入 SKILL.md 的 URL → 自动安装
4. **新建技能**：点击"新建" → 编写 YAML frontmatter + Markdown → 保存
5. 内置技能标记为"内置"，不可删除；用户自建可删除

### 10.6 管理记忆

1. 点击左侧"记忆"图标
2. **User 记忆**：关于用户的偏好、背景等信息
3. **Memory 记忆**：Agent 自动记录的重要信息
4. 编辑后实时保存

### 10.7 MCP 服务器

1. 点击左侧「MCP」图标，页面直接读写内核真正加载的 `~/.config/opencode/opencode.jsonc` 的 `mcp` 字段
2. 添加服务器：填名称 + 类型（本地命令 / 远程 URL）；停用 / 启用点右侧按钮；删除需两步（先点垃圾桶，再点「确认删除」）
3. 保存或删除后会自动重启内核宿主让改动生效，toast 提示「内核已重启生效」；配置无实际变化时不重启
4. `headers` / `environment` 等密钥字段只在主进程内读写，页面只显示「含请求头 / 含环境变量」标记；改这些值请直接编辑配置文件
5. 写入用 jsonc-parser 保留文件里的手写注释，沿用文件既有形状（扁平 `mcp.<name>.enabled` 或 `mcp.servers.<name>` + `disabled`），不做迁移

### 10.8 自定义外观

1. 点击左侧"设置"→ 外观
2. 3 种主题可选：跟随系统 / 浅色 / 深色
3. 字体大小：12-18px 滑块调节

---

## 11. 开发指南

### 11.1 环境准备
```bash
# 安装依赖
npm install

# 开发模式（Vite + Electron）
npm run electron:dev

# 仅构建前端
npm run build

# 打包
npm run electron:build
```

### 11.2 关键代码路径

**添加新的 Part 类型：**
1. `src/lib/xiakeTypes.ts` — 添加类型定义
2. `src/views/ChatView/MessageBubble.tsx` — 添加渲染分支（`renderPart` 函数）
3. 如果是工具类 Part → `ToolCallCard.tsx`

**添加新的 SSE 事件处理：**
`src/stores/sseHandlers.ts` → 在 `SSE_HANDLER_MAP` 注册 `事件类型 → handler`（纯函数，返回 `Partial<ChatState>`）

**添加新的 Provider 模板：**
`src/config/providerTemplates.ts` → `PROVIDER_TEMPLATES` 数组添加条目（填模板即可在设置页出现，无需改别处）

**修改 Electron IPC：**
1. `electron/main.cjs` → 添加 `ipcMain.handle('channel', handler)`
2. `electron/preload.cjs` → 添加 `channel: (args) => ipcRenderer.invoke(...)`
3. `src/lib/ipc.ts` → `ElectronAPI` 接口添加类型

### 11.3 调试

**主进程日志：** `xiake-debug.log` 写在 exe 同目录（开发时在项目根目录），打包后看不到控制台，靠它排查；关键路径用 `debugLog` / `debugError`，别用裸 `console.log`。

**内核事件：** 主进程 `electron/services/opencodeHost.cjs` 订阅 SDK 事件流、翻译后经 `engine:event` 推给渲染层，`src/stores/sseHandlers.ts` 分发。要看原始事件，在 `opencodeHost.cjs` 的事件泵里加 `debugLog`。

**查看 chatStore 状态：**
```typescript
// 在浏览器 DevTools console 中
window.__ZUSTAND__ = useChatStore.getState()
```

### 11.4 项目约定

- 颜色一律走 `mc-*` 语义 token（`bg-mc-bg` / `text-mc-text` / `border-mc-border` 等），禁止写死色值
- token 两层结构：Tailwind `mc.*` 颜色类（tailwind.config.js）→ 底层 CSS 变量（globals.css 的 `:root` / `[data-theme]`：`--bg-*` / `--text-*` / `--accent*` / `--brand-*`）
- 字号收敛 `text-2xs(11) / xs(12) / sm(13) / base(14) / lg(16)`，禁止 `text-[Npx]`；圆角分级 4/6/8/12px
- IPC 通道命名：`namespace:verb`（如 `旧内核:startServer`, `settings:get`）
- 文件命名：Component PascalCase / module camelCase
- 类型优先从 `xiakeTypes.ts` 导入，`types.ts` 仅重导出 + 本地类型

### 11.5 技术债务（截至 2026-12-05）

- **安装包仍超码云单文件上限 3.9MB**：v1.7.2 瘦身后 Windows 包 108.7MB（上限 104.9MB）。余下几乎全是 Electron 自身载荷 —— NSIS 压缩级别调到 maximum 体积不变；内核 bundle 压缩后只占约 3MB（minify 也只再省 0.75MB，不值得冒反射 / 可读性的风险）。还能动的只有裁剪 Electron 可选 DLL（`dxcompiler.dll` / `vk_swiftshader.dll` / `d3dcompiler_47.dll` / `ffmpeg.dll`，压缩后合计约 10MB，需 `afterPack` 钩子，有渲染降级风险）或分卷 / 直链分发，待定（v1.8.0 起码云不再上传二进制，该上限不再阻塞发版）
- **lint warning 136 条**（2026-12-12 实测，0 error / 136 warning，多为 `any` + react-hooks 规则）：按「宽松模式、逐步收紧」策略处理（eslint.config.js 注释），warning 清零另开议题
- **无入库的 e2e/集成测试**：打包后行为（协议加载、事件流、更新器）依赖手动验证。v1.7.2 的单测（`opencodev2.test.ts` / `opencodeConfig.test.cjs` / `opencodeEvents.test.cjs`）都 mock 了内核；真机回归靠一次性 CDP 脚本驱动打包版（多轮对话 / 工具 / 权限 / 停止），脚本未入库
- **会话持久化已修、兜底未做**：`opencodeHost.cjs` 现在带 `database: { path }` 调用 `OpenCode.create()`，内核库落 `~/.xiake/opencode/opencode.db`（本条原描述「内存库 / 会话不跨重启保留」已过时）。仍缺「打开失败回退内存库」的兜底与重启回归，待补
- **权限弹窗遮挡输入区（已修，2026-12-06）**：`PermissionDialog` 原先固定在右下角、盖住模型选择与停止按钮；现改挂到消息区容器（空态也能弹出），不再遮挡输入区
- **文本非逐字流式**：回复由 `message.list` 轮询回放。**轮询节奏 v1.8.0 起已变**（首拍立即 + 300/600/1000/1500ms 退避、每拍只取尾部 30 条、按内容指纹去重），但仍是「一拍整段刷新」而非逐字流式。要接上流式仍需让轮询跳过已有流式 part 的消息，见 v1.7.2 小节
- **正文同步滞后**：第 1–9 章仍是旧 fork 时代架构存档（文首已标注），改动信息以 changelog 为准
- **安全取舍**：`webSecurity:false` 为已知取舍。当前真正依赖它的是渲染层 directChat（fallback 直连各 Provider API）的跨域请求，SSE 时代的理由已失效；把 directChat 迁到主进程（`net.fetch`）后即可恢复并收紧 `connect-src`，待做
- **宿主未就绪时的发送**：~~`sendMessageFlow` 会落到不入库的 `ephemeral-` 直连会话（刷新即丢）~~（**已修（v1.8.1）**：引擎层 `ensureReady()` 在新建会话前确认宿主在线，主进程 `requireHost()` 让用户动作类 IPC 等宿主就绪，首条消息不再被当成「内核离线」走 directChat）。仍缺：输入框未按就绪状态禁用发送（`canSend` 只看文本与附件）
- **零散残留**：~~输入框 `@` 按钮无 onClick~~（已过时：工具栏现在是 `SkillMentionMenu` 的 @ 提及技能入口，没有死按钮）；`files.cjs` 预置技能已改名「Xiake Workflow」；开发态下宿主日志写在 `node_modules/electron/dist/xiake-debug.log`（与主日志不在一处）
- **已收口（v1.7.2）**：无用依赖（`react-virtuoso` / `react-router-dom` / `@types/better-sqlite3` / `@types/dompurify`）已删；旧链路脚本 `build-opencode.cjs` 与一次性补丁脚本 `patch-builtin-shim.cjs` 已删；`build-sdk-bundle.cjs` 的死垫片插件与过时注释已清；孤儿设置键 `mcpServers` 已由 migration 3 → 4 清理

### 11.6 发布与退出行为约定（2026-11-26 定稿）

**唯一发布链路 = GitHub Actions**（`.github/workflows/release.yml`）

- `.gitee-ci.yml`（GiteeGo）已停用：只产 Linux 制品、缺 CLI 转存、缺 Windows 更新清单，且与 GitHub Actions 并行会在同一码云 release 上重复上传制品。
- 发版：`git tag -a vX.X.X && git push github vX.X.X`（`github` remote = github.com/shdowzh888/xiake 发布仓；`origin` = Gitee 主仓库）。
- 质量门（v1.7.2 起）：`release.yml` 先跑 lint / typecheck / test（依赖用 `npm ci`），不过不建包、不发布；三个平台 job 都 `needs: quality`。
- 产物分工（v1.8.0 起）：GitHub Release 放全部平台安装包 + `latest.yml` / `blockmap`（Windows 自动更新读它）；**码云 release 只同步「发布页 + 源码归档」，不再上传任何二进制**，正文给出 GitHub Release 链接。

**码云发布页同步（2026-12-08 起，独立工作流 `gitee-release.yml`）**

码云不再上传二进制制品，工作流只有两步（tag 推送自动触发；也可 `gh workflow run gitee-release.yml -f tag=vX.X.X` 手动补跑）：

1. **确保标签存在** —— 码云建 release 要求 tag 已存在；码云主仓库若没同步本次代码，tag 会缺失 → 先按码云 main 的 SHA 建 tag（`POST /repos/{owner}/{repo}/tags`）。
2. **建或更新发布页并核对** —— 按 `tag_name` 找 release，没有就建、有就 `PATCH /releases/{id}` 改标题与正文（正文写明二进制去 GitHub Release 下载），最后回读 `GET /releases/{id}` 确认正文里确有 GitHub 链接，否则 job 失败。

**为什么不再上传（v1.7.2 / v1.8.0 两次实测）**

- 两次发版的 `Upload to Gitee Release` 步骤都卡在**第一个大文件**上，直到 job 60 分钟超时被取消：v1.7.2 卡在 ~90MB 的 `.deb`，v1.8.0 跳过 AppImage / deb 后卡在 87.8MB 的 `linux-x64.tar.xz` 上再没动过。v1.8.0 的结果：码云 release 建成但**零附件**，而清理步骤已把旧 release 全删。
- 本机从 GitHub 下载同一批制品也只有约 25 KB/s（109MB 下了 25 分钟才到 37MB）—— GitHub ↔ 国内链路双向都窄，不是脚本问题。
- 码云单文件硬限 100MB：Windows 包 ~104MB、DMG、AppImage、deb（100.5MB）本来就传不上去，能传的只有三个 tar.xz。
- 结论：码云保留「发布页 + 源码归档」即可，二进制统一在 GitHub Release；**也不再删旧码云 release**（没有附件就没有 1GB 配额压力）。
- 码云 `PATCH /releases/{id}` 也强制要求 `tag_name`（v1.8.0 补跑实测：只传 name / body 会返回 `{"messages":["tag_name is missing"]}`）。

**已知坑（v1.5.0 实测；v1.8.0 起码云不再上传二进制，以下仅作历史参考）**

- v1.5.0 的 `gitee-release` job 失败（"Upload to Gitee Release" 步骤），码云 release 少了 90MB 的 `.deb`。
  - 成因：上传写成 `curl ... | jq ...`，管道退出码取的是 jq 的 —— curl 挂了 jq 仍拿到空输入并返回 0，**上传失败被静默吞掉**；而 `set -e` 反而让后面的解析错误直接终止脚本，报错信息还指向错误的行。
  - 现在改为显式判 HTTP 码 + 回读核对：宁可 job 变红，也不要静默少文件。
- 码云单文件硬限 100MB → `.dmg`（109–113MB）与 `.AppImage`（116MB）会被跳过，**码云 release 上没有 macOS dmg 和 AppImage**，这两个需回 GitHub Release 下载。
- `GITEE_TOKEN` secret 失效时码云一律返回 `{"message":"401 Unauthorized"}`，脚本会先校验 token 再干活，避免后面 jq 解析错误体时报出看不懂的错。

> **已过时（v1.7 起）**：单内核不再需要旧版内置 CLI。当前 `release.yml` 里没有任何 CLI 下载 / 转存步骤，`scripts/release.cjs` 的下载步骤也已删除；下面整段保留作历史参考。

**旧版内置 CLI 归档转存（国内下载源）**

- CI 从上游 Agent 引擎仓库的固定 tag（CLI 版本变量，当前 v0.1.17）拉归档，转存到本项目同名 tag 的码云 release；安装器按应用版本（`app.getVersion()`）寻址，CLI 版本由 CI 固定。
- **版本号必须真实存在** —— 填一个上游没有的 tag 会让 curl 404 → 整个发版 job 挂掉。
- 上游为 **MIT** 许可：再分发二进制必须附带许可声明，CI 一并转存上游的 MIT LICENSE 文件。
- 覆盖平台 = 应用实际发布的平台：`windows-x64` / `darwin-arm64` / `darwin-x64`（macOS 同时发 x64 与 arm64）/ `linux-x64`。
- 校验：同 release 下 `SHA256SUMS`，有则强校验、无则记录哈希放行（fail-open 取舍，上游源本身没有 sums）。
- **配额与清理**：码云附件总配额 1GB，应用制品约 400MB + CLI 归档 157MB ≈ 560MB/版本，**装不下两个版本**。
  - `gitee-release` job 的第一个步骤就是清理：**发版前删掉本仓库的全部 release 记录**，再重建当前版本。
  - 原因：码云 API v5 **没有"删除单个附件"的端点**（`DELETE /releases/{id}/attach_files/{name}` 实测 404），只能整体删 release（`DELETE /releases/{id}` 可用）。
  - 副作用：码云上只保留最新版 release 页面；历史版本安装包在 GitHub Release 仍有，CLI 回退 GitHub 上游；旧 tag 的 release 源码包链接失效（tag 与源码不受影响）。
  - 附带好处：当前版本重建为全新 release，重跑 workflow 不会撞同名附件。
  - 手工清理（无 CI 时）：码云 release 页面直接删 release，或 `DELETE /api/v5/repos/shdowzh/xiake/releases/{id}?access_token=...`。

**仓库与发布位置（2026-11-26 起）**

- 代码主仓库 = Gitee `shdowzh/xiake`（国内下载源）；**发布仓 = GitHub `shdowzh888/xiake`**（GitHub Actions 构建 + GitHub Release + 自动更新 feed）。
- 起因：原 GitHub 镜像 `shdowzh/xiake` 的属主账号在本机取不到写权限 —— gh 的 `ghu_`（GitHub App 用户令牌）受 App 安装范围限制，既不能推代码也不能改协作者；故 v1.6.0 起改在 `shdowzh888` 名下发布。
- 代价：v1.5.0 及更早版本的自动更新 feed 仍指向 `shdowzh/xiake` 改名前的旧路径，**老用户收不到 v1.6.0 的自动更新**，需手动下载；新版本 feed 随 `build.publish.owner` 指向新仓。
- 新仓必须配置 `GITEE_TOKEN` 仓库密钥（码云私人令牌，projects 权限），否则 `gitee-release` job 失败 —— 码云 release 不会产出。
- 旧镜像 `shdowzh/xiake` 冻结在 v1.5.0；等属主账号恢复写权限后，再把 main 与标签同步过去。
- 2026-12-06：仓库统一改名 `xiake`；旧镜像 `shdowzh/xiake` 与本地 `github-mirror` remote 一并弃用，只保留 Gitee `shdowzh/xiake` + GitHub `shdowzh888/xiake`。

**退出确认框行为约定**

- 窗口关闭按钮（X）→ **弹三选一确认框**（退出应用 / 最小化到托盘 / 取消；保留产品决策，不改成静默退出）。
- 设置「后台运行」（`keep-running-in-background` = `'true'`）→ 关闭按钮**直接缩到托盘、不弹框**。托盘常驻，右键菜单「显示窗口 / 退出应用」；托盘不可用时回落成弹框（否则用户点了缩托盘就找不回窗口）。
- 程序化退出（Cmd+Q / 自动更新 `quitAndInstall`）→ **静默退出不弹框**：自动更新重装必须能直接退出，macOS 惯例亦如此。自动更新那次退出由 `isUpdating` 标记豁免，`before-quit` 不拦截 `quitAndInstall` 的退出流程。
- `before-quit` 先置 `isQuitting` 再 `cleanupAll()`：目的是避免 close 事件重复弹框、`cleanupAll()` 双跑（双跑才是真 bug），不是为了让所有退出路径都静默。
- `cleanupAll()` 改成**异步单例**：`stopHost()` 是 async，必须等内核宿主真正停下再关数据库；退出路径统一 `cleanupAll().then(() => app.quit())`。
- 托盘图标：打包后 `build/` 不进 asar，靠 `package.json` 的 `extraResources` 把 `build/icon.ico` 拷到 resources 根目录（单一来源，仓库里不再放二进制副本）。

> **已过时**：旧 HTTP/SSE 客户端（`src/lib/` 下的客户端模块）已删除。当前事件流由主进程 `electron/services/opencodeHost.cjs` 订阅 SDK 事件、翻译后经 `engine:event` 桥接到渲染层，连接生命周期由宿主负责；下面这段保留作历史参考。

**SSE 连接生命周期**（旧 HTTP/SSE 客户端）

- `connect()` 语义 = 开启一段新连接：必须先 abort 上一条 SSE 流（否则旧流的 `abortController` 被覆盖成孤儿，新旧两条流同时推送事件 = 事件双发），并重置 `connecting`/`connected`。
- `startSSE()` 带"身份标记" `isCurrent()`：被更新连接取代的旧流在成功路径、事件分发、流结束、异常四个出口都不再改共享状态。
- `connect()` 内联回调与 `onConnectionChange()` 公共订阅分两个集合管理：前者在重连时被清空，避免回调无限累积导致重复下发 API Key。

---

## v1.5.0 — 任意文件附件 + 模型能力提示（feat）

**背景：** v1.4.0 把附件限制在"图片 + 文本/代码"，二进制文件（pdf/xlsx/docx 等）直接抛错"不支持"。但用户的真实需求是"AI 帮我看看这个文件"——文件类型本身不应阻塞，能不能解析是 Agent 的工具能力问题。同时 v1.4.0 之前 Provider 报错（特别是模型不支持图片输入）以英文 stack trace 形式呈现，用户看不懂也不知道下一步该怎么办。

**核心变更：**

| 模块 | 旧实现 | 新实现 |
|------|--------|--------|
| binary 附件 | `attachmentFromPath` 直接抛错"不支持此类型文件" | 放开通过，仅校验大小（≤100MB）；仅保留 `absolutePath`，不读 dataUrl |
| binary 发送 | 防御性 `continue` 跳过 | `chatFlow.ts` 把 binary 路径拼进 text part：`[用户附加了 N 个文件，请按需使用 Read/Bash 等工具读取：- ${path} (${mime}, ${size})]`，路径用 backtick 包裹避免 Markdown 吞反斜杠 |
| chip 视觉 | `FileText`/`FileCode` 图标统一显示 | binary 用 `File` 通用图标 + 扩展名徽章（PDF/XLSX/DOCX）+ `border-dashed` + ring 区分"路径附件"vs"内联附件" |
| 模型能力查询 | 无 | `modelCapabilities.ts`：`modelSupports(provider, model, 'vision' \| 'tools' \| 'reasoning')` → `'yes' \| 'no' \| 'unknown'`；先查 `PROVIDER_TEMPLATES.capabilities` 再走启发式（claude-*/gpt-4o/-vl-/qwen3-/deepseek- 等正则）|
| Provider 模板 | `models: [{id, name, description?}]` | 加 `capabilities?: ('vision' \| 'tools' \| 'reasoning')[]` 字段，给 8 个 provider 的 24 个模型补声明 |
| vision 事前提示 | 无 | `AttachmentChip` 加 `warning?: string` prop；图片附件 + `modelSupports === 'no'` 时显示 ⚠️ 黄色角标 + ring 描边，hover 提示切换模型 |
| 错误转译 | `[Error] does not support image_url` 原文塞 lastError | `errorTranslate.ts`：6 类匹配（vision-unsupported/auth/rate-limit/context-too-long/network/unknown）→ 中文 friendly + suggestion；接入 `sseHandlers.handleSessionError` + `chatFlow` 的 onError/catch |
| fallback binary 拦截 | 无 | `MessageInput.ingestSources` + `handleAttach`：`!isAgentMode && kind === 'binary'` 时 toast 拒绝，避免发出去白挨骂 |
| 文案 | "仅支持图片和文本/代码文件" | placeholder 改成"可拖入/粘贴图片，或附加任意文件"；剪贴板 binary 错误改成"如需附加其他文件，请拖入或点附件按钮" |

**新建文件：**
- `src/lib/modelCapabilities.ts` — 模型能力三态查询（yes/no/unknown，保守原则：未知不冤枉）
- `src/lib/modelCapabilities.test.ts` — 模板优先 / 启发式 / 未知模型 / 旧内核 provider 用例
- `src/lib/errorTranslate.ts` — 错误转译表 + `formatTranslatedError`
- `src/lib/errorTranslate.test.ts` — 6 类错误正则 + hasImage 上下文加权

**修改文件：**
- `src/lib/attachments.ts` — 加 `MAX_BINARY_BYTES = 100MB` + `formatBytes()`；`attachmentFromPath` 不再拒绝 binary；剪贴板拒绝文案精简
- `src/lib/attachments.test.ts` — 新增 `formatBytes` 用例
- `src/stores/chatFlow.ts` — binary 拼 text part；onError/catch 走 `translateModelError`
- `src/stores/sseHandlers.ts` — `handleSessionError` 看最近一条 user 消息有无图片 part，调 `translateModelError`
- `src/config/providerTemplates.ts` — 加 `ModelCapability` 类型 + 24 个模型补 `capabilities`
- `src/views/ChatView/AttachmentChip.tsx` — binary 专属视觉 + `warning?` prop ⚠️ 角标
- `src/views/ChatView/MessageInput.tsx` — fallback binary 拦截 + image chip vision warning 计算 + placeholder 文案

**设计决策：**
- **binary 不读内容**：路径作为字符串拼到 text part，Agent 自行决定何时用什么工具读（Read 读 pdf 是乱码，Bash 调 pdftotext / python 才合适，让 LLM 判断）。这样客户端零服务端依赖，立即可用
- **能力三态**：`'yes' | 'no' | 'unknown'`。**未声明 ≠ 不支持** —— 只对显式声明 capabilities 但不含 vision 的模型提示，避免冤枉新模型 / 第三方自定义 provider。旧内核 / `opencode` provider 路由下游模型不可见，一律 'unknown' 不打扰
- **事前提示不阻塞发送**：白名单可能过时，最终真相在 Provider API 响应。chip 显示 ⚠️ 即可，仍允许发送。事后由 `errorTranslate` 兜底转译
- **路径 backtick 包裹**：避免 Windows 反斜杠路径 `C:\Users\foo` 被 Markdown 吞掉变成 `C:Usersfoo`，Agent 收到的 raw 字符串保持原样
- **fallback 阻塞 binary**：图片在 fallback 下也能发（dataUrl 内联），但 binary 只有路径，纯文本 Provider 拿到一行路径字符串毫无意义，事前拦截比事后报错更好
- **错误转译不吞 raw**：`TranslatedError.raw` 永远保留原文，UI 可选展开。category 字段供未来扩展操作按钮（如"切换模型"快捷入口）
- **跨平台**：所有改动都是纯 JS/React + 正则 + 字符串拼接，无平台差异。`encodeFilePath` 未触碰，image/text 附件的 Windows 盘符/反斜杠处理沿用 v1.4.0 + commit `65b4504` 的修复

**测试覆盖：**
- 新增 21 个用例（modelCapabilities 11 + errorTranslate 10）
- 全部测试：60 passed | 1 skipped（v1.4.0 是 39 passed | 1 skipped）

## v1.4.0 — 聊天附件（feat）

**背景：** V1.3.x 只支持纯文本输入，无法向 AI 传递文件上下文（代码片段、截图、日志等）。上游 Agent 引擎已支持多模态 Part（`FilePartInput`：`data:` base64 内联图片 + `file://` 路径引用文本），客户端缺的是完整的附件收集 → 草稿管理 → 发送编排链路。

**核心变更：**

| 模块 | 旧实现 | 新实现 |
|------|--------|--------|
| 附件工厂 | 无 | `attachments.ts`：`attachmentFromPath`（磁盘路径→草稿）、`attachmentFromClipboardFile`（剪贴板→dataUrl 内联）、`buildAttachmentsBatch`（批量+部分成功） |
| 文件 URL 编码 | 无 | `fileUrl.ts`：`encodeFilePath` 精确复刻上游 `packages/app/src/context/file/path.ts`，Windows 盘符/空格/中文正确编码 |
| 草稿状态 | 无 | `chatStore.ts`：`draftAttachments` Map（按 sessionID 索引），`addAttachment`/`addAttachments`/`removeAttachment`/`clearAttachments` |
| 发送编排 | `sendMessage(text)` 纯文本 | `chatFlow.ts`：`sendMessage(text, attachments)`，图片走 dataUrl 内联，文本走 `file://` + 绝对路径 |
| 输入交互 | 无 | `MessageInput.tsx`：paperclip 按钮 + drag/drop（depth 计数器+overlay）+ paste（ClipboardEvent.items） |
| 附件展示 | 无 | `AttachmentChip.tsx`：图片缩略图/代码图标 + 文件名 + 删除按钮 + slide-up/slide-down-out 进出场动画 |
| 历史消息 | 无附件渲染 | `MessageBubble.tsx`：`UserFileChip` 展示用户消息中的 FilePart |
| 文件选择器 | 无 | `main.cjs`：`native:openFile` IPC；Windows 不传 filters（Electron #19492：`*.*` 不能做默认 filter），macOS/Linux 保留筛选下拉 |
| 文件读取 IPC | 无 | `files.cjs`：`readAsDataUrl`（图片→base64）、`statFile`（大小校验） |
| 拖放防护 | 无 | `main.cjs`：`will-navigate` 拦截，防止拖文件到窗口非接收区被当 navigation 打开 |
| 类型安全 | 无 | `preload.cjs`：`webUtils.getPathForFile`（Electron 32+ API）；`ipc.ts`：补类型 |
| 二进制拦截 | 无 | `kindFromMime` 返回 `'binary'`，`attachmentFromPath` 拒绝 xlsx/pdf 等二进制文件，提示"仅支持文本/代码和图片"（**v1.5.0 已放开，改为路径附件**） |

**新建文件：**
- `src/lib/attachments.ts` — 附件边界常量 + mime/kind 判定 + 工厂函数 + 批量入口
- `src/lib/attachments.test.ts` — mime/kind/batch 单测
- `src/lib/fileUrl.ts` — `encodeFilePath` / `encodeFilePathWithRange`
- `src/lib/fileUrl.test.ts` — Windows/Unix 路径编码 + `fileURLToPath` 还原验证
- `src/views/ChatView/AttachmentChip.tsx` — 草稿附件 chip 组件

**修改文件：**
- `src/lib/xiakeTypes.ts` — 新增 `DraftAttachment` 类型（`absolutePath?` 可选，`kind` 含 `'binary'`）
- `src/stores/chatStore.ts` — `draftAttachments` 状态 + 4 个 action + `sendMessage` 签名加 `attachments?`
- `src/stores/chatFlow.ts` — parts 构造逻辑（dataUrl 内联 / file:// 路径 / binary 跳过）
- `src/views/ChatView/MessageInput.tsx` — drag/paste 事件 + overlay + 批量错误 toast
- `src/views/ChatView/MessageBubble.tsx` — `UserFileChip` 历史附件渲染
- `tailwind.config.js` — `slideDownOut` keyframe（chip 出场动画）
- `electron/main.cjs` — `will-navigate` 拦截 + `native:openFile` Windows 平台特殊处理
- `electron/preload.cjs` — `webUtils.getPathForFile` + `files:readAsDataUrl` / `files:stat`
- `electron/services/files.cjs` — `readAsDataUrl` / `statFile` + mime 判定表
- `src/lib/ipc.ts` — 补 `getPathForFile` 类型

**设计决策：**
- **协议层 0 改动**：`encodeFilePath` 精确复刻上游，不发明新编码
- **判定单一准则**：`att.dataUrl ? 内联 : file://`，不按 kind 分支
- **部分成功语义**：`buildAttachmentsBatch` 每项独立 try/catch，失败的逐条 toast，不拖死整批
- **截图无路径**：`absolutePath` 改可选，剪贴板截图只走 dataUrl 内联
- **Windows 文件选择器**：不传 filters 绕过 Electron #19492（`extensions:['*']` 不能做默认 filter）

## v1.3.1 — 稳定性修复（bugfix）

V1.3.0 OpenClaw 重设计后的一轮稳定性修复，无新功能：

| 问题 | 根因 | 修复 |
|------|------|------|
| 窗口拖不动 | `AppHeader` 中央搜索容器 `flex-1` + `no-drag` 铺满标题栏，无拖动余地 | 容器恢复可拖动，仅搜索框/按钮保留 `no-drag` |
| 搜索框偏左 | 中央容器用 `flex-1 justify-center`，仅在左右两 div 间居中；Win/Linux 右侧自绘窗口按钮重、左侧轻致偏左（mac 无按钮故居中） | 改为相对 header `absolute left-1/2 -translate-x-1/2` 绝对居中，三平台一致 |
| MemoryView 内存泄漏 | Cmd+S 的 `useEffect` 无依赖数组，每次渲染重复注册 keydown 监听 | 补 `[handleSave]` 依赖，并前移 `handleSave` 定义避免初始化前引用 |
| 并发发送丢 abort | 模块级 `currentAbortController` 被第二次发送覆盖，首条请求失联 | 发送前先 abort 上一条；`finally` 仅清自己的 controller |
| JSON.parse 崩溃 | 9 处持久化数据直接 `JSON.parse`，数据损坏时崩渲染进程白屏 | 新增 `lib/safeJson.ts` 统一安全解析兜底 |
| CI gitee 上传卡死 | `attach_files` 的 `curl` 无超时/重试，单文件传输挂起致 job 无限空转 | 加 `--max-time 600 --retry 3 --retry-all-errors` + job `timeout-minutes: 30` 兜底 |

**未改动（评估后判定为设计取舍或本地软件低风险）：** `webSecurity: false`（自定义协议 SSE 跨域所需）、`ensurePassword` 空串（旧 fork 内核 serve SSE 不支持非空密码）、路径遍历 / 终端 spawn（本地单机操作，无外部攻击面）。

---

## v1.7.1 — 单内核收敛后的遗留清理（bugfix）

> 归档更正（2026-12-05）：这一节对应的提交 `4c1477f` 在 `v1.7.1` tag（`76f2004`）之后，实际随 **v1.7.2** 发布。`v1.7.1` 线上包只有 `76f2004` 一笔：事件泵自愈、switchModel 形状、setAuth 竞态、发送后轮询补发渲染事件、默认模型选择、quota-exhausted 错误类。

**背景：** v1.7 把内核收敛为 opencode-v2（`@opencode/sdk` 进程内宿主），但启动链路、附件链路与文案仍停留在旧 fork 时代，实际行为与界面/文档描述不一致。

| 问题 | 根因 | 修复 |
|------|------|------|
| 新用户启动静默下载旧版内置 CLI | `main.cjs` 在 app ready 后无条件 `autoInstallIfNeeded()`，而 opencode-v2 不消费 CLI；渲染层对 `旧内核:*` IPC 零引用 | 移除启动时的自动检测/安装调用 |
| 退出时误杀同名进程 | `cleanupAll()` 里 `taskkill /f /t /im <旧 CLI 可执行文件>` | 单内核不再拉起旧 fork 内核 serve，整段兜底删除 |
| 图片/文本附件被静默丢弃 | `opencodev2.sendMessage` 只取 text part，file part 直接过滤掉 | 映射成 SDK `PromptInput.files`（`{ uri, name? }`，uri 支持 `data:` / `file:` URL，单个上限 20MB），经 IPC 透传到 `host.session.prompt` |
| 发送失败后自动降级 | `sendViaAgent` catch 后 `return false`，与「错误消费后不要自动降级」约定相反 | 改为消费错误（`lastError` 走 `translateModelError`）并 `return true`，不再重发 |
| 指引失效 | 多处文案仍写「安装旧版内置 CLI」「双内核」「切换旧 fork 内核」 | 逐处改为当前内核语义；README / package.json / AGENTS.md / CLAUDE.md 同步 |

**验证：** `npm run typecheck` 通过；`npm run test` 86 passed / 2 skipped。

**同批清理（已删除）：** 旧 HTTP/SSE 客户端及其测试、`src/views/TerminalView/`、`electron/services/streaming.cjs` 与旧 CLI 安装器、`preload` / `ipc.ts` 的旧内核与 `terminal` 命名空间、`main.cjs` 的 `旧内核:*` 与 `terminal:*` IPC、`ViewId` 的 `terminal`、`package.json` 的 xterm 三件套。

**仍待处理：** `chatStore.test.ts` 未 mock `@/lib/engine`，agent 路径零覆盖；README 码云列因 v1.7.1 制品全部超 100MB 而无安装包。

---

## v1.7.2（12-03 / 12-04）— MCP 视图接入内核配置 + 保存后刷新加固

**背景：** MCP 视图此前读本地 DB 的 `settings.mcpServers`，与内核实际加载的配置无关，界面上的增删改对 Agent 不生效；同时保存后列表偶发不刷新。

| 问题 | 根因 | 修复 |
|------|------|------|
| MCP 页面与内核实际配置脱节 | 数据源是本地 DB 的 `settings.mcpServers`，内核只认 `~/.config/opencode/opencode.jsonc` 的 `mcp` 字段 | 新增 `electron/services/mcpConfig.cjs`（jsonc-parser 保留注释读写、原子写、语义无变化不落盘）+ `engine:mcp:list/save/remove` IPC，McpView 改为读写内核配置 |
| 密钥可能下发到渲染层 | 读写链路要经过 IPC | `headers` / `environment` 的值只在主进程内读写，渲染层只拿 `hasHeaders` / `hasEnvironment` 布尔位 |
| 保存 / 删除后改动不生效 | 内核只在启动时加载 MCP 配置 | 配置真变化时 `stopHost() + ensureHost()` 重启宿主，并在 toast 提示 |
| 保存后列表不刷新、无提示 | 三个 handler 只有 `finally` 没有 `catch`，IPC reject 变成 unhandled rejection：无 toast、列表停在旧状态 | 补 `catch` 出错误提示；回读移入 `finally`（无论成败都重读配置）；`loadServers(silent)` 回读不闪「加载中」；刷新按钮改 `() => loadServers()`，避免事件对象被当第一个参数 |
| 侧边栏死入口 | 「概览 / 活动」两个入口无对应视图 | 从 Sidebar 移除；SkillsView / McpView 过期文案一并修正 |

**验证：** `npm run typecheck` 0 错；`npm run lint` 0 error / 95 warnings；`npm run test` 8 文件 99 passed / 2 skipped（含新增 `mcpConfig.test.cjs` 20 用例）；`npm run build` 通过。真实配置副本验证读到 5 个服务器、密钥零泄漏、增删后集合不变且可解析；真机「停用 → 启用」实测确认配置与内核进程均按预期变化。

**未验证：** 刷新加固后的 UI 行为未做真机复测（当次会话桌面自动化工具不可用）。

**同批代码清理（2026-12-04）：**

- `scripts/release.cjs`：删除旧版内置 CLI 下载步骤与 `getAssetName` / `downloadBundledCli`（连带 `os` / `cliDir` / `GITHUB_RELEASE_BASE`），第 0 步由 `build-opencode.cjs` 改为 `build-sdk-bundle.cjs` —— 原步骤会清空 `opencode-dist/` 并删掉宿主需要的 `sdk.mjs`
- 源码里 12 处「旧 fork 内核 serve」注释改为单内核现状（`main.cjs` CSP 注释、`opencodeHost.cjs`、`secret.cjs` / `secret.ts`、`sseHandlers.ts`、`chatStore.ts`、`xiakeTypes.ts`、`ConversationList.tsx`、`ChatView/index.tsx`）；`main.cjs` 的 CSP 策略本身未改动
- `electron/services/database.cjs` 追加 migration 3 → 4：启动时删除孤儿设置键 `mcpServers`（本机实测该键不存在，删 0 行）
- 验证：`node --check` 7 个改动文件全过；`typecheck` 0 错；`lint` 0 error / 95 warnings；`test` 8 文件 99 passed / 2 skipped；`build` exit 0

**仍待处理：** 刷新加固后的 UI 行为未做真机复测。`scripts/build-opencode.cjs` 与 `build-sdk-bundle.cjs` 的过时注释已于 12-05 处理（见下节）。

---

## v1.7.2 — 内核事件链路修复、多轮对话收尾、内核配置保留注释与安装包瘦身（2026-12-05）

**背景：** 项目审视发现三类问题：`v1.7.1` tag 指向 `76f2004`，其后 main 上的 5 个修复提交未发版；内嵌宿主靠轮询补发渲染事件，但收尾判定与时长上限有缺陷；安装包里九成是用不到的依赖。发版前的真机回归又暴露出一批存量缺陷，根因是同一个：内核事件在主进程就被丢掉了。

**内核行为核实（bundle 源码 + 真机抓包，2026-12-05）：**

- 内核是事件溯源的：投影器在 `session.execution.succeeded / failed` 时各追加一条 `idle` 行（`outcome` 分别为 `succeeded` / `failed`），`interrupted` 仅在 `reason ≠ shutdown` 时追加 `idle("interrupted")`；没有任何代码路径删除旧行 —— 多轮会话里 idle 行逐轮累积
- 权限被拒后内核发的是 `session.execution.interrupted(reason=shutdown)`，**不落 idle 行** —— 这类收尾只能靠事件
- v2 事件信封是 `{ id, created, type, location?, data, durable? }`，载荷在 `data`；权限请求是 `{ id, sessionID, action, resources, save?, metadata?, source? }`
- `session.update` / `permission.reply` / `session.remove` 在 SDK 里没有返回值；`permission.reply` 的答复字段叫 `decision`
- 工具条目在 `message.list` 里的 `id`（`call_xxx`）从 running 到 completed 不变
- 内嵌宿主不带参数调用 `OpenCode.create()`，内核库是**内存库**（`:memory:`）：实测换一个进程后 `session.list` 为空。会话不跨重启保留，见 11.5（**该结论已过时**：现在带 `database: { path }` 落盘到 `~/.xiake/opencode/opencode.db`）

**核心变更：**

| 问题 | 根因 | 修复 |
|------|------|------|
| 权限弹窗 / 忙态 / 错误提示 / 收尾信号全部到不了界面（v1.7.0 起） | `translateEvent` 按 v1 的 `ev.properties` 取载荷，v2 在 `ev.data`，取不到就静默丢弃 —— 除 `server.connected` 外全丢 | 翻译逻辑抽成 `electron/services/opencodeEvents.cjs`（纯逻辑、带单测），按真实形状只转发信号：忙态、收尾（`session.turn.done`）、失败（`session.error`）、权限问答、重命名、删除 |
| 生成期间没有停止按钮，能重复发送 | Agent 模式下没有任何地方置忙态（忙态事件被丢） | `sendViaAgent` 发出即置忙；内核 `execution.started` 事件兜底；发送失败恢复空闲 |
| 「停止」只改界面，内核继续跑 | `abortSession` 在 Agent 模式下只中止本地 AbortController，不通知内核 | Agent 模式下同时调 `session.interrupt`；实测点停止后内核追加 `interrupted` 的 idle 行 |
| 权限弹窗出现后答复必失败 | `permission.reply` 传的是 `reply`，SDK 要的是 `decision` | 字段名改正 |
| 权限被拒后界面卡在生成中 | 内核不落 idle 行，轮询永远等不到 | 轮询同时认收尾信号，补拍 3 次后收尾 |
| 会话重命名必报错 | `session.update` 返回 `undefined`，宿主对它取 `.data` | 写完回读 `session.get` |
| 工具调用在界面上完全不显示 | `mapV2Message` 只映射 text / reasoning；流式工具事件又被丢弃 | 轮询回放与历史回填都带工具条目（`mapV2Tool`，id 稳定） |
| 第二轮起回复不再刷新 | `pollMessages` 用 `list.find(type === 'idle')` 收尾，命中上一轮遗留的 idle 行 | `findTurnIdle(list, sentAt)`：只认创建时间 ≥ 本次发送时刻的 idle 行 |
| 超过 5 分钟的任务断流 | 轮询上限 200 拍（× 1.5s） | 上限提到 2 小时；收到收尾信号后补拍 3 次即停 |
| 写 `opencode.jsonc` 抹掉注释 | 凭据同步 `JSON.parse` + 整文件 `JSON.stringify` 写回，解析失败还静默返回 | 新增 `electron/services/opencodeConfig.cjs`：jsonc-parser 只改变化节点、无变化不落盘、非法 JSONC 拒绝写入并回传错误；设置页同步失败弹 toast |
| 安装包九成是依赖 | `@opencode/sdk` 与渲染层库放在 `dependencies`，electron-builder 把整棵树打进包 | 运行时依赖只留 `electron-updater` / `jsonc-parser`；删无用依赖；`electronLanguages` 只留中英文；测试文件不进包 |
| 发版无质量门 | `release.yml` 推 tag 即建包，用 `npm install` | 新增 `quality` job（lint / typecheck / test），平台 job `needs: quality`；改 `npm ci` |

**为什么内容不走事件流：** 内核的文本 / 推理 / 工具事件是流式增量，part id 与 `message.list` 回放的整条快照不是一套；两条路同时走会重复出文、重复出卡。v1.7.2 让 `message.list` 轮询独占消息内容（1.5s 一拍），事件只当信号。真正的逐字流式留作后续：需要让轮询跳过已有流式 part 的消息。

**验证：** typecheck 0 错；lint 0 error / 95 warning（与改动前持平）；test 11 文件 150 passed / 2 skipped（新增 `opencodeConfig.test.cjs` 17 例、`opencodeEvents.test.cjs` 15 例、`opencodev2.test.ts` 14 例，chatStore 增 5 例）。凭据同步在真实 `opencode.jsonc` 的临时副本上与旧实现做了 8 步差分，语义结果逐步一致，注入的注释全部保留。Windows 安装包 108.7MB：`app.asar` 241MB → 2.8MB、`resources` 目录 322MB → 35MB，只保留中英文语言包再省 8.5MB。**真机回归（CDP 驱动打包版，28/28 通过）：** 同一会话连发两轮各收到正确回复且顺序正确；生成期间出停止按钮、输入框禁用、结束后恢复；两轮各落一条 idle 行且晚于各自发送时刻；工具任务进行中出现工具卡片、回复正确、切走再切回恰好一张卡片；命中 ask 规则的命令弹出权限确认：点「仅本次」后工具执行、本轮正常收尾；点「拒绝」后弹窗消失、本轮靠事件收尾（不落 idle 行）；长任务进行中点「停止生成」后界面恢复空闲、内核追加 `interrupted` 的 idle 行、不再冒出新内容。

**未验证：** 真实内核下的超长任务（仅单测覆盖上限）；「始终」放行后的执行与规则落盘（只测了拒绝与仅本次）；mac / Linux 包只有 CI 构建结果。仍高于码云单文件上限 3.9MB，见 11.5。

**已知问题（未在本次处理）：** 会话不跨重启保留（内存库，见 11.5）；权限弹窗固定在右下角，会盖住输入框右侧的模型选择与停止按钮（弹窗此前从未出现过，布局没被看到过）；文本是 1.5s 一拍的整段刷新而非逐字流式。

**同批清理：** 删除 `scripts/build-opencode.cjs` 与 `npm run opencode:build`（会清空 `opencode-dist/`）、一次性补丁脚本 `patch-builtin-shim.cjs`、`build-sdk-bundle.cjs` 里从未注册的 `builtinShimPlugin` 与 `globalThis` 上的旧 require 垫片变量（bundle 内零引用）；过时文案（「旧 fork 内核服务」「终端会话」）；`release.cjs` 补 `--publish never`；文档更正（改名自 v1.7.0 起、README 技术栈与功能描述、v1.7.1 归档范围）。

---

## 功能入口补齐 Phase 0（2026-12-06，v1.8.0）

**背景**：项目盘点发现内核（opencode v2）能力远大于应用暴露面——SDK 客户端 30+ 个 API 分组，宿主只用了 13 个左右，用户点名的「定时任务」「插件」在内核里都是一等公民，缺的纯粹是入口。方案见 `FEATURE-GAP-PLAN.md`（4 项决策已定稿：托盘后台 / 升 SDK / 完整交互终端 / Phase 1 两线并行）。

**内核升级**

- `@opencode/sdk` 2.4.2 → 2.4.5（package.json + lockfile），`scripts/build-sdk-bundle.cjs` 重建 `opencode-dist/sdk.mjs`。
- 客户端 API 逐组比对：**无破坏性变更**。2.4.5 把 `session` / `event` 标为 deprecated 但未移除，宿主现用调用（`host.session.*`、`host.events.subscribe()`、`host.message.list`、`host.permission.saved.*` 等）全部有效。
- 新增能力：`automation.run`、`job.cancel`、`session.form.{create,get,reply,cancel}`、`persistentPty.shutdown`、`experimental.mcp.*`、`experimental.file.*`、`experimental.browser.tunnel`、`experimental.space.*`、流式 `session.log`。
- 未变：`plugin` 仍只有 list/gui/check/update → 插件安装与移除依然只能改 `opencode.jsonc` 的 `plugins` 数组。

**托盘与后台运行**

- 窗口关闭弹三选一（退出应用 / 最小化到托盘 / 取消）；新增设置「后台运行」（`keep-running-in-background`），开启后关闭按钮直接缩托盘不弹框。
- 托盘常驻，右键「显示窗口 / 退出应用」；托盘图标经 `extraResources` 从 `build/icon.ico` 单源供给（不再在仓库里放二进制副本）。
- `cleanupAll()` 改异步单例，等宿主真停下再关库；`before-quit` 统一 `preventDefault` + 清理 + `app.quit()`（自动更新不再豁免）；`window-all-closed` 除 macOS 外一律退出。**该条已被同日「退出卡死修复」重写**（`shutdown()` + 3 秒超时兜底），以新章节为准。
- 端到端验证：主进程语法检查通过、托盘创建与三选一弹框走通（dev 态真机运行实证，全程 0 ERROR）。

**事件层扩容（Phase 0）**

- 主进程 `opencodeEvents.cjs` 加白名单信号，共 38 类：插件 / 后台任务 / 产物 / 表单 / worktree / 终端 / 消息排队 / 回滚 / 用量 / MCP / 安装 / 版本控制 / 文件 / 配置面 / 工具持久标记 / 协作空间。载荷原样带出，不编造字段；`experimental.*` 去掉前缀做归一化（`experimental.job.updated` → `job.updated`、`experimental.mcp.event` → `mcp.event`、`experimental.space.*` → `space.*`）。
- 内核自己的 `session.status` 事件单独归一化成界面认识的 `{ sessionID, status }` 形状。
- 渲染层 `SSEEventPayload` 新增 `KernelSignalPayload`（宽松载荷），`SSE_HANDLER_MAP` 注册 38 个信号入口（当前统一安全忽略，等 Phase 1 各视图上线再按事件类型分流）。
- **内容类事件仍然不转发** —— 那条路是渲染层轮询 `message.list`，两条路同时走会重复出文出卡；单测里加了防回归断言。
- 单测从 195 条增到 201 条通过 + 2 条 skipped（含白名单归一化、内容类不转发、未知事件丢弃）。

**Phase 1：定时任务 + 插件（两线并行，已落地）**

- **定时任务**：侧边栏「自动化」分组新增「定时任务」一级入口（命令面板也能搜到）。后端 `engine:automation:*`（list / create / get / pause / resume / run / delete），前端 `automationsStore` 5s 轮询 + 窗口聚焦补拉（内核没有 `automation.*` 事件）。触发器支持 at / every / cron / event，动作支持 prompt / code / shell。
- **插件**：设置里新增「插件」tab。已装列表（来源 / 特性 / 状态 / outdated 标记）、启用禁用开关、检查更新、更新、移除、批量安装入口；**安装前强制「来源可信」确认**（插件 server 部分在宿主进程内执行任意代码）。内核只有 list / gui / check / update，安装与移除走 `opencode.jsonc` 的 `plugins` 数组（禁用 = 加 `-id` 前缀），写入后重启宿主。
- **纯逻辑抽离**：插件数组的安装 / 移除 / 启用归一化落在 `opencodeConfig.cjs`（`buildPluginsInstall / buildPluginsRemove / buildPluginsEnabled / normalizePluginTarget`）并带单测。
- **真机测出来的内核约束**（SDK 2.4.5 实测，文档没写）：prompt 动作必须有落点、subagent 目标必须有父会话、subagent 必须是可作子代理的 agent（primary-only 会被拒）、单条操作入参是 `automationID`、内核**没有** update 方法（编辑 = 新建 + 删除）、event 触发不能立即运行。界面与 store 都按这些约束做了兜底。
- **验证**：typecheck / lint / test 全绿（201 通过）；并用真实内核直接跑通 automation 的 list / create / pause / resume / run / get / delete 与 plugin 的 list / check。

**真机点击验收（CDP 驱动，2026-12-06）**

沿用项目既有的 CDP 回归做法（11.5 提到的一次性 CDP 脚本）：`--remote-debugging-port` 起 Electron 实例，CDP 真点真填。

- **定时任务全链路**：新建（间隔 + 提示 + 当前会话）→ 列表出现 → 立即运行（运行次数 +1、结果「已触发」）→ 暂停（状态「已暂停」）→ 恢复（状态「运行中」）→ 编辑（表单正确回填）→ 删除（二次确认 → 列表清空）。全部通过。
- **插件页**：105 个内置插件正确列出；安装入口弹「来源可信」确认（自动识别来源类型「npm 包」）；取消后不写任何配置。

**验收中发现并修掉的问题**

1. 内置 / SDK 插件挂着「检查更新」「移除」——内置插件不在 plugins 数组里，移除无意义，检查又是全局动作 → 内置行改只读，「检查更新」提到区块头部做成一个全局入口。
2. 定时任务在「没有打开会话」时默认落进 subagent 模式 → 改成默认「当前会话」（store 会自动建运行容器）。
3. **插件禁用后启用不回来**：`changed` 判定用了数组长度比较，而 `['-id'] → [id]` 长度相同被误判成「无变化」不写盘 → 改成内容比较。
4. **插件被禁用后从列表里彻底消失**：内核不加载被禁用的插件，`plugin.list` 里没有它，界面就没那一行，用户再也点不回来 → store 用配置里的 `-id` 补一条占位行（已禁用 + 开关）。
5. **启用时不该补正向条目**：插件可能来自目录自动发现（本来就不在数组里），补一条正向条目会让内核去装同名 npm 包 → 启用只去掉 `-id` 标记。
6. **v1 配置的 `plugin` 键**：老配置里插件登记在 v1 的 `plugin` 数组（v2 是 `plugins`）。**内核 schema（`@opencode/schema` 的 config）只有 `plugins` 根键、根本不读 `plugin`** —— 所以两者不是并集，移除时顺手清 v1 键只是清理历史残留（清理逻辑保留，但别当成内核会加载它）；匹配按「包名」（v1 里是 `@openviking/opencode-plugin`，内核给的是 id `openviking`）。
7. **shell 动作也要会话**：`A shell action needs a session` —— 动作是 shell / code 时同样要带 `sessionID`，不只是 prompt。
8. **shell 动作还要过权限**：`Permission denied: shell` —— 定时任务里的 shell 动作首次运行会走权限弹窗，界面该提前说明。
9. **code 动作的 code 是函数体**：写 `export default ...` 会被内核拒（`Exports aren't available. Return the result instead.`），要直接 `return` 结果。

**验证过的内核语义**

- 暂停确实拦得住调度：建一条每分钟的任务、创建后立刻暂停、等 75 秒（超过一个调度周期），`runCount` 仍是 0 → 暂停有效，不会继续触发。

**Batch A：todo 面板 / 后台任务 / 桌面通知 / 图片生成 / 权限规则 / 用量额度（2026-12-06）**

按调研过的主流 harness 摆放方式落的入口：

- **todo 清单**：停靠在**输入框正上方**（Kilo / DeepAgents / Claude Code 1.0.98 起的共识）。数据不是 API —— 内核的 todo 是 Agent 调的工具（工具名 `todowrite`），所以从当前会话消息里取**最后一条** `todowrite` 工具 part 的 `state.input.todos`。无 todo 时整块不渲染。
- **后台任务抽屉**：聊天工具条入口，五类（shell / subagent / image / video / codemode）+ 状态 + 耗时；订阅 `job.updated` 事件实时刷新。
- **桌面通知**：任务从 running 变 completed / error 时弹系统通知（托盘后台的价值兑现点）。Windows 下补了 `app.setAppUserModelId`，否则通知中心显示成 "electron"、点击不聚焦窗口。
- **图片生成**：聊天工具条 → 对话框（模型下拉按 Provider 分组 + 提示词）→ 结果转成附件**插入输入框**（不自动发送）。
- **权限规则页**（设置 → 权限）：v2 的 `permissions` 策略数组（action / resource / effect=allow|deny|ask）增删改，保存后重启内核生效；旁边只读展示内核的「已保存授权」。
- **用量与额度页**（设置 → 用量）：`session.stats`（token / 成本 / 工具调用 / 按模型分布）+ `usage.limits`（Go 额度三个计量 + 预算）。额度百分比两种口径（0–1 比例 / 0–100 百分数）都能正确显示。**只有全局口径**：内核 `ExperimentalSessionStatsInput` 只接受 `from / to / project / timezone / tools`，**没有 `sessionID`**，原「按会话统计」入口传的是无效参数，已移除（2026-12-06）。

**验收中发现并修掉的问题**

1. **删除最后一条权限规则后存不下去**：保存按钮跟规则列表绑在一起，列表空了就一起消失 → 把保存区移出条件块，删除后仍能保存。
2. **规则加载完成前保存按钮就亮着**：加载期间 draft 还是空、rules 已到，dirty 误判为真 —— 用户手快点保存会把自己的规则清空 → dirty 加上 `!loading` 前置条件。
3. **Windows 通知显示成 "electron"**：缺 `app.setAppUserModelId`。

**未完成 / 待排期**

- **todo 面板的端到端验证被模型额度挡住**：free 模型（subq-savant）与编码套餐（Token Plan）都撞了限额，Agent 没能调出 `todowrite`；组件逻辑与内核契约（工具名 `todowrite`、载荷在 `state.input.todos`）已逐条核对，用户会话里也没有现成的 `todowrite` 样本可比对。额度恢复后重跑一次即可。
- **语音输入**与**内置浏览器**不在本批：内核的 `voice.session` 返回的是 transport（还要自己做麦克风采集 + STT），`experimental.browser.tunnel` 只是布尔开关（没有现成浏览器视图与导航工具）。这两项要单独排期。

**待办（Phase 2）**

- 完整交互终端：内核 PTY 依赖 `@lydell/node-pty`，而打包脚本把它 stub 掉了 → 需按方案附录 E 改为真实依赖（`OPENCODE_NODE_PTY_PATH` 指向），并解决原生模块打包与体积问题。
- worktree / 回滚 / 消息排队 / 提问表单 / Artifacts 预览。

## 项目 = 工作目录 + 侧栏重构（2026-12-06，v1.8.0）

**背景**：侧栏是「220px 导航 + 220px 会话列表」的双栏结构，「聊天 / 项目」在两个栏里各有一套入口；项目本身是本地 settings 里的一条假分组（名字 + 会话 id 列表），删项目只是删记录，会话归属靠人工维护 —— 用户的评价是「假归档」。

**选型**：对照主流实现，编码 Agent 一致用「目录即项目」——Claude Code 的会话按目录存储、`/cd` 迁移；Codex CLI 的 cwd 即项目、resume 按目录过滤；Cursor CLI 的 chats 按目录分组；OpenCode 自身也是 `projectID + location.directory`。Claude.ai / ChatGPT 的「项目」是知识容器（文件 + 指令），适合网页版，不适合本地编码 Agent。结论：**目录型**，并且内核已经原生支持，不需要自建一套。

**界面结构（定稿）**

- 左侧 52px 图标轨：聊天 / 定时任务 / 记忆 / 技能 / MCP / 设置；新建对话是唯一高亮动作。
- 268px 对话栏：项目（可整体折叠）→ 置顶 → 对话。会话行单行 32px（标题省略、时间靠右），列表独立滚动，新建与搜索固定。
- 项目行悬停动作：`+` 在该目录新建、`…`（重命名 / 从侧栏移除）；右键同样可用。
- 输入框卡片顶部常驻项目 chip（`📁 xiake ⌄`）：显示本条消息落哪个目录；没有会话时选中即定新会话目录，已有会话时切换走 `session.move`。
- 项目选择统一用 `ProjectPicker`（搜索 + ↑↓ + Enter + Esc）：新建对话、右键「移到项目…」、输入框切换三处共用；项目多了不再平铺成右键菜单。
- 文案从这版起固定为「项目 / 置顶 / 对话」，不再有「未归入项目」等试验性标签。

**内核契约（已实测）**

- `session.create({ location: { directory } })`：会话从创建起绑定项目目录。
- `session.move({ sessionID, directory })`：真正切换 cwd 并落一条 location-switched 记录；返回 void。
- `project.list()` / `project.update({ projectID, name })`：项目表按目录登记，支持改名；**没有 project.delete**。
- `SessionInfo.location.directory` 才是目录，顶层没有 `directory`；`projectID` 在顶层。

**本地持久化（settings 表）**

- `project-paths`：用户显式添加过的目录（**只有显式添加才进这个键** —— v1.8.1 起「有会话的目录」不再自动并入，见「项目自动路径不再落盘」一节）。
- `project-names`：本地显示名（内核项目名同步写回）。
- `last-project-directory`：新会话默认目录；目录失效时回退到第一个可用项目。
- `hidden-projects`：被「从侧栏移除」的目录。内核删不掉项目、项目里还可能挂着会话，所以移除 = 隐藏；会话落到「对话」区并标注来源。

**新增 / 调整的 IPC**

- `engine:session:create` 接受 `directory` → `location.directory`。
- `engine:session:move`（`opencodeHost.cjs`）。
- `engine:project:list` / `engine:project:update`（`opencodeHost.cjs`）。
- `native:pathExists`（`main.cjs`）：项目目录是否还在，界面据此标「目录缺失」并禁用新建。**（v1.8.1 改名 `native:pathExistsMany` 并改批量：一次 IPC 往返拿全部项目目录的结果。）**

**本轮修掉的缺陷**

1. **会话目录读错字段**：`mapSession` 读顶层 `directory`，v2 实际在 `location.directory` → 所有会话目录为空，项目分组全错、项目也建不出来。
2. **会话「凭空消失」**：主列表按 `mySessionIds` 过滤，多实例并发会互相覆盖名单；改为展示内核真实会话（排除有 `parentID` 的子代理会话）。用户的三条「验收」会话就是因此长期不显示。
3. **右键菜单刚开就被关**：`ContextMenu` 在 effect 里同步给 document 挂 `contextmenu` 关闭监听，触发菜单的同一次事件命中它 → 菜单出现即消失。改为 `setTimeout(0)` 延迟挂载，并在触发点 `stopPropagation`。
4. **项目删不掉**：移除只清本地清单，加载时又因「内核里还有会话」被自动加回。改为 `hidden-projects` 隐藏。
5. **父项目吞子项目会话**：`D:/Projects` 与 `D:/Projects/xiake` 并存时，路径匹配会把子项目会话算到父目录。改为 projectID 精确匹配优先；内核已知 projectID 但不在可见项目里时不再按路径猜。
6. **同名项目分不清**：菜单里两条「移到 app」；走 `projectUniqueLabel`（同名补父目录名）。
7. **新会话默认目录失效**：上次用的项目被移除 / 目录不存在时仍往里建；改为回退到第一个可用项目，Agent 模式下没有目录时先弹选择器。
8. **离线时列表被清空**：内核未连接时仍拉列表并写回空结果，视图切换那几秒侧栏变成「暂无对话」、项目消失。`loadSessions` 在未连接时直接返回，`loadProjects` 失败时保留上一次结果。
9. **「对话」区被空态顶掉**：空会话时整栏替换成空态，连项目一起隐藏；改为只有项目与会话都为空才显示空态。
10. **项目计数忽多忽少 / 项目消失**：内核 `session.list` 默认只返回最新 50 条，宿主只请求了一页。新会话一多，旧会话被挤出列表，项目计数随之变小；某个项目的会话全被挤出时，该项目直接从侧栏消失。改为宿主按 `cursor.next` 翻页（每页 200、上限 50 页）并传 `parentID: 'null'` 只取根会话。项目行数字 = 该目录下的根会话数（不含归档与子代理会话；置顶会话同时计入项目与置顶区）。

**验证**

- `npm run typecheck` / `npm run lint`（0 error）/ `npm run test`（201 passed / 2 skipped）。
- 内核探针：`session.create(location)` 后 projectID 正确；`session.move` 后 `location.directory` 与 projectID 同步更新；`project.list` 出现新目录。
- 真机：双项目（`D:/Projects` + `D:/Projects/xiake`）下父子不互抢；ProjectPicker 可搜索并正确列出两个项目；项目内新建对话、右键「移到项目…」、输入框切换均走同一弹层。
- 数据修复：把仍绑在 `D:/Projects/mimo-studio` 的三条旧会话迁到 `D:/Projects/xiake`（会话内容与 id 不变）。

**已知限制**

- 内核没有 `project.delete`：项目只能从侧栏隐藏，重新添加同目录即可恢复。
- 内核以绝对路径识别项目：整个目录被改名 / 搬走后会话会失效（与 Claude Code 一致），需要 `session.move` 迁移。
- 项目行暂不支持拖拽归组；移动统一走「移到项目…」。
- 子代理会话（`parentID` 非空）不显示在主列表；fork 出来的会话是否带 `parentID` 取决于内核实现，若被隐藏需要再确认过滤规则。

**涉及文件**

- 主进程：`electron/main.cjs`（pathExistsMany）、`electron/preload.cjs`、`electron/services/opencodeHost.cjs`
- 内核适配：`src/lib/engine/{types.ts,opencodev2.ts}`、`src/lib/ipc.ts`、`src/lib/xiakeTypes.ts`
- 状态与业务：`src/stores/{chatStore.ts,chatFlow.ts,uiStore.ts}`
- 界面：`src/components/Sidebar/index.tsx`（52px 轨道）、`src/views/ChatView/{ConversationList.tsx,MessageInput.tsx}`、`src/components/ui/ProjectPicker.tsx`（新增）、`src/components/ui/ContextMenu.tsx`、`src/lib/guides.ts`
- 删除：`src/lib/sessionFolders.ts`、`src/components/Sidebar/SidebarGroups.tsx`、`src/components/ui/NewFolderInput.tsx`
- 样式：`tailwind.config.js`（`conv-list` 268px，移除 `sidebar-expanded`）

## 打包后窗口 / 托盘图标修复（2026-12-06，v1.8.0）

**背景**：用户报「启动没有图标」。查下来是两个不同现象叠在一起：

- 任务栏上那个是 **Electron 默认原子标**（与 `node_modules/electron/dist/electron.exe` 内嵌图标逐像素一致）—— 开发态跑的就是这个 exe，Windows 找不到 `com.shdwzh.xiake` 对应的已注册快捷方式，任务栏只能回退到 exe 自带图标。窗口自身的 `WM_GETICON` 却是对的（1024×1024 项目图标），只是任务栏按钮没采用。
- **正式安装版是真的没图标**：`WM_GETICON(ICON_BIG) = 0`，托盘也是空图标。

**根因**：`createWindow()` 里写的是 `icon: path.join(__dirname, '../build/icon.png')`。打包后 `__dirname` = `resources/app.asar/electron`，指向 `app.asar/build/icon.png`；而 `package.json` 的 `build.files` 只有 `dist/ electron/ opencode-dist/` —— **`build/` 不进 asar**，路径必然落空，窗口设不上图标。托盘侧 `resolveTrayImage()` 的候选虽含 `process.resourcesPath/icon.ico`，但当时装的是加 `extraResources` 之前的旧包，`resources/` 下根本没有 `icon.ico`，三个候选全落空。

**改法**：抽 `resolveAppIconPath()`，窗口与托盘共用同一份解析：

- `process.resourcesPath/icon.ico` —— 打包态，由 `package.json` 的 `extraResources` 拷到 `resources/` 根目录
- `__dirname/../build/icon.ico` —— 开发态，多尺寸 16→256（小尺寸是加粗版，任务栏更清晰）
- `__dirname/../build/icon.png` —— 开发态兜底（1024 位图）

拿不到就返回 `null`（窗口退化为系统默认、托盘退化为空图标），全程不抛错。

**验证**（真机，非推断）

- `npm run typecheck` / `npm run lint`（0 error）/ `npm run test`（201 passed）。
- `electron-builder --win dir` 产物：`resources/icon.ico` 就位（19.2 KB / 7 个尺寸）；asar 顶层只有 `node_modules / dist / electron / opencode-dist / package.json`，确认**没有 build/**，旧路径确实落空。
- 启动打包版量窗口：`WM_GETICON(ICON_BIG)` 从 `0` 变成 `64×64`，抠出来就是「瓷与墨」那枚 chevron + 绿光标块。
- 应用日志 `托盘图标: ...\resources\icon.ico`，`createTray` 无异常、无 ERROR 行。
- 静默安装（`/S`）：旧 `暇客.exe` 随卸载移除，新 `xiake.exe` + `resources/icon.ico` 就位。

**涉及文件**

- 主进程：`electron/main.cjs`（`resolveAppIconPath()` / `resolveTrayImage()` / `createWindow()` 的 `icon`）
- 打包配置：`package.json`（`build.extraResources`：`build/icon.ico` → `icon.ico`）

**遗留**

- 开发态任务栏按钮仍显示 Electron 默认原子标（exe 自带图标），属预期；要连这个一起改，得给 dev 态也注册 AUMID / 快捷方式。
- `build.executableName` 已改为 `xiake`，新装出来的 exe 名是 `xiake.exe`（开始菜单与产品名仍显示「暇客」）。

## 退出卡死与本轮缺陷修复（2026-12-06，v1.8.0）

**背景**：对 `c63a2b5..HEAD`（4 个提交、123 文件、+13997/−3112）做整轮审查后，用户实测反馈「点退出有弹窗但不生效，需要再关闭一次」。

**退出卡死的三个根因（叠加，缺一不可）**

1. **事件泵自愈重建了正在被停止的宿主**：`opencodeHost.cjs` 的事件泵在事件流结束时无条件按 `if (host === oc || ended)` 重建宿主；而主动停止（重启宿主 / 退出）同样会让流结束 → 退出流程里又多起一个内核，进程退不掉、内核库被重复打开。
2. **`eventUnsub` 声明后从未赋值**：事件订阅走的是 `for await (const ev of oc.events.subscribe())`，`stopHost()` 手里没有断流句柄，只能靠 dispose 被动等流结束。
3. **`app.quit()` 被 `await cleanupAll()` 挡住，且 `isQuitting` 置位后 `window-all-closed` 什么都不做**：最坏会留下「窗口没了、托盘已销毁、进程还在」的僵尸态。

**改法**

- `opencodeHost.cjs`：新增 `stoppedHosts`（WeakSet）标记主动停止的实例，事件泵遇到直接 return、不再自愈；新增 `finalShutdown` 终局标志，`ensureHost()` 在终局关闭时返回 `{ ok: false, error: 'host is shutting down' }`，创建落地时直接 dispose；`stopHost()` 先登记再 dispose；新增并导出 `shutdown()`（置终局标志 + 停宿主 + 等在途创建完成）。
- `main.cjs`：`cleanupAll()` 改调 `opencodeHost.shutdown()`，并加 **3 秒超时兜底**（`HOST_STOP_TIMEOUT_MS`，`finally` 清 timer）；close 处理器改 `await quitApp()`；`window-all-closed` 除「macOS 且非退出流程」外一律 `isQuitting = true` + 清理后 `app.quit()`；`before-quit` 统一 `preventDefault` + 清理 + `app.quit()`，**自动更新不再豁免**（代价：更新最多延迟 3 秒，换来内核库不留 WAL）。
- `isKeepRunningInBackground()` 读设置加 `trim()`，避免空白字符串让「后台运行」判定失灵。

**同批修掉的其余缺陷**

| 位置 | 问题 | 改法 |
| --- | --- | --- |
| `engine:session:list` | 只有第一页带 `limit: 200`，翻页页退化成内核默认 50 条；宿主未起 / 查询出错时 `return []`，界面把真实会话整片清空 | 每页都显式带 `limit` 与过滤条件（游标带 filters 与 order，但**不带 limit**）；出错改为抛错，渲染层保留上一次结果 |
| `engine:session:stats` | 传了内核不认的 `sessionID` | 去掉该入参 |
| `chatStore.loadProjects` | 内核不可用时回填空 id 列表，带 `projectID` 的会话整片失配 | 用上一次条目的 `id` 回填 |
| `pluginsStore.update` | 传 `plugin.id`，内核 `plugin.update` 按包 target 校验库存 → 报 `Plugin packages are not in the current server inventory` | 改传 `plugin.source.target` |
| `usageStore` / `UsageTab` / `ipc.ts` / `preload.cjs` | 「按会话统计」入口传了内核没有的 `sessionID` | 移除该入口与参数，只留全局口径 |
| `ChatView` / `MessageList` | `PermissionDialog` 挂在 `MessageList` 内，空态（无消息）时权限弹窗根本出不来 | 移到消息区容器 |
| `ProjectPicker` | Enter 选中「当前」项目等于没换；高亮下标会越界 | Enter 跳过当前项目；改用渲染期派生 `activeIndex` 夹住越界 |
| `ImageGenDialog` | 重开时残留上一次的错误提示 | open effect 里 `setError(null)` |

**验证**：`npm run typecheck`（0 错）/ `npm run lint`（0 error、128 warnings）/ `npm run test`（14 文件，201 passed / 2 skipped）。**退出链路已真机复测**（2026-12-06，dev 态）：对主窗口发 WM_CLOSE → 确认框 → 点「退出应用」→ 全部 electron 进程 **2.76 秒**内退干净、无僵尸；日志确认「事件流因主动停止而结束，不重建宿主」。

**已知问题（未修，根因在内核侧）**：内核 `dispose`（= `host.close`，要释放 router / Location / fiber / 插件 / MCP 连接）**稳定不返回** —— 两次真机退出都在上限处超时（日志 `宿主 dispose 未在 2000ms 内返回`）。应用侧用 `disposeHost()` 的超时上限兜住：重启宿主 `HOST_DISPOSE_TIMEOUT_MS = 2000`（MCP 保存 / 插件启用 / 模型切换不会让 IPC 永久挂住），**退出路径 `HOST_DISPOSE_TIMEOUT_ON_QUIT_MS = 200` + 收尾后 `app.exit(0)` 硬退**（等满 2 秒就是「退出卡一会」）；代价是极端情况下旧宿主未完全释放，重启时可能与新宿主短暂共存。待上游修。

**核实后未改动**：插件禁用逻辑（`PluginSupervisor.resolve` 的 remove 按 `plugin.id` 匹配）本来就对；翻页游标携带 filters 与 order，归档 / 子代理会话不会漏进主列表（审查子任务此处的告警是误报）。

**涉及文件**：`electron/main.cjs`、`electron/preload.cjs`、`electron/services/opencodeHost.cjs`、`src/lib/ipc.ts`、`src/stores/{chatStore,pluginsStore,usageStore}.ts`、`src/components/ui/ProjectPicker.tsx`、`src/components/ChatView/ImageGenDialog.tsx`、`src/views/ChatView/{index.tsx,MessageList.tsx}`、`src/views/SettingsView/{PluginsTab,UsageTab}.tsx`、`src/components/Sidebar/index.tsx`、`CLAUDE.md`、`AGENTS.md`、`PROJECT.md`、`FEATURE-GAP-PLAN.md`。

## 轮询提速与整轮活动行（2026-12-06，v1.8.0）

**背景**：长会话里助手一轮会堆出几十条工具 / 思考 / 中间文本，原先按 `step-start` / `step-finish` 分组成多个可折叠块，噪音大；同时轮询固定 1.5s 一拍、每拍全量回放整段历史并重复派发 —— 发送后要等 1.5s 才有第一个字，且每拍都重建 store、打掉 `MessageBubble` 的 memo、重解析 markdown。

**轮询改造**（`src/lib/engine/opencodev2.ts`）

- 首拍立即（不再先睡 1.5s），之后按 300 / 600 / 1000 / 1500ms 退避；这一拍有变化就回到最快档，收尾信号（`session.turn.done` / `session.idle` / `session.error`）会叫醒正在睡的那一拍。
- 每拍只取尾部 30 条：`engine:session:messages` 新增 `tail` 入参（内核 `message.list` 按 seq 排序 + SQL LIMIT）；打开会话 / 回填历史仍走全量，`getMessages` 顺带清掉该会话指纹，让后续轮询重新对齐。
- 派发前按 part id 比内容指纹（长度 + 简易哈希，不把整段 JSON 留在内存），没变就不派发；`sseHandlers` 里另有第二道等价判定（`partsEqual` / `infosEqual`），事件与轮询混用时也不重复 set。
- 上限从「拍数」改成「时长」（2 小时兜底）；收到收尾信号后的宽限从 3 拍改成 4.5 秒。

**整轮活动行**（`src/views/ChatView/`）

- 助手消息不再套气泡、按 step 分块：最终回答直接落在纸上，带工具的一轮把「中间工作」折成一行 `TurnActivity` —— 运行中显示「正在 Read src/app.ts · 已用时 3s」，结束后显示「用时 12s · 8 个工具 · 1 失败」，失败数在折叠态也标红；展开后按时间线逐条列出，每条仍可看输入 / 输出。纯文本回答不折叠。
- 拆分与摘要抽成纯函数 `toolMeta.ts`（`splitTurnParts` / `summarizeTurn` / `formatDuration` / `formatToolName` / `getInputSummary`），`messageParts.tsx` 统一单个 part 的渲染（`MessageBubble` 与 `TurnActivity` 共用，避免循环依赖），`ToolCallCard` 改用 `toolMeta` 里的名称与摘要。
- `MessageList` 改为「贴底才跟随」：距底 48px 内才算贴着底部，滚动位置写入放到 rAF 里；用户往上翻时不再被新内容拽到底。

**退出收尾**（`electron/main.cjs` / `electron/services/opencodeHost.cjs`）

- 退出路径的宿主 dispose 只给 `HOST_DISPOSE_TIMEOUT_ON_QUIT_MS = 200`（重启宿主仍是 2000），收尾后走 `exitApp()` → `app.exit(0)` 硬退（SQLite WAL 崩溃安全，未提交事务回滚）；自动更新装包（`isUpdating`）仍走 `app.quit()`。`cleanupAll()` 结束打一条总耗时日志。

**验证**：`npm run typecheck`（0 错）/ `npm run lint`（0 error、126 warnings）/ `npm run test`（15 文件，217 passed / 2 skipped）。

**涉及文件**：`src/lib/engine/{opencodev2.ts,opencodev2.test.ts}`、`src/lib/ipc.ts`、`electron/preload.cjs`、`electron/services/opencodeHost.cjs`、`electron/main.cjs`、`src/stores/{sseHandlers.ts,sseHandlers.test.ts}`、`src/views/ChatView/{MessageBubble.tsx,MessageList.tsx,ToolCallCard.tsx,TurnActivity.tsx,messageParts.tsx,toolMeta.ts,toolMeta.test.ts}`、`CLAUDE.md`、`AGENTS.md`、`PROJECT.md`。

## 免费模型挑选 / 失效兜底 + 外观设置（2026-12-06，v1.8.0）

**背景**：用户反馈两点 —— 默认选中的免费模型泛用性不够（目录里第一个免费的可能是 `jev-1.13-free` 这种不支持工具调用的模型，等于 Agent 没法干活），以及「以后这些模型失效了怎么办」；另外希望设置里能调外观（侧边、界面大小、调用链 / 工具调用 / 思考链的显示隐藏）。

**免费模型**（`src/lib/freeModelState.ts` / `src/views/ChatView/ModelPicker.tsx`）

- 缺省挑选从「第一个免费的」改成 **能力过滤 + 偏好名单**：不支持工具调用的免费模型直接淘汰（能力未知不冤枉），剩下按 DeepSeek V4.1 Flash → MiMo V2.6 Flash（家族正则不绑版本号，目录轮换到 v5 仍认得）→ 能力分（工具 + 推理 + 视觉）→ 上下文长度排序。
- 失效**自动换下一个并提示**：当前免费模型额度用完 / 失败过 / 已从官方目录下架时自动切到下一个可用免费模型，Toast 说明「哪个模型、为什么、换成了谁」；免费全军覆没才退到内核默认模型或有 Key 的 Provider。**不自动重发失败的那一轮**（避免重复副作用），只换选择。
- 失败记录**落盘**（settings 键 `free-model-failures`）：模型 / Provider 失败记 24 小时、额度用完记 1 小时，重启不再重试坏模型；设置 → Provider → 「免费模型」可查看原因与剩余时间、一键清除。
- 能力与下架判定的数据源：内核 `model.list` 不带能力字段，新增主进程 `native:zenCatalog`（抓 `https://opencode.ai/zen/v1/models`，缓存 10 分钟，带运行日志）；模板里的免费 ID 同步更新为当前目录（`deepseek-v4.1-flash-free` / `mimo-v2.6-flash-free` / `big-pickle`）。

**外观设置**（`src/stores/appearanceStore.ts` / `src/views/SettingsView/AppearanceTab.tsx`）

- 新增：整页缩放 90%–125%（`native:setZoomFactor` → `webContents.setZoomFactor`，与浏览器缩放同一套机制）、图标轨 / 对话栏显示开关、对话栏宽度三档（220 / 268 / 320px）、活动行（调用链）/ 工具调用 / 思考过程显示开关。
- 修掉一个老问题：**界面字号以前只在设置页拖动时写 `<html>`，重启后不生效** —— 现在统一由 store 在启动时 `load()` 应用。
- 语义说明：关掉「活动行」= 中间工作整块不渲染，只剩最终回答；工具调用 / 思考过程的开关只影响活动行展开后的内容与最终回答里的思考块。

**验证**：`npm run typecheck`（0 错）/ `npm run lint`（0 error、134 warnings）/ `npm run test`（15 文件，227 passed / 2 skipped，含 `freeModelState` 挑选与失败记忆的新用例）。

**涉及文件**：`src/lib/freeModelState.ts`（重写）、`src/lib/freeModelState.test.ts`、`src/views/ChatView/ModelPicker.tsx`、`src/views/ChatView/{ConversationList.tsx,MessageBubble.tsx,TurnActivity.tsx,messageParts.tsx}`、`src/stores/appearanceStore.ts`（新增）、`src/views/SettingsView/{index.tsx,AppearanceTab.tsx（新增）,FreeModelsPanel.tsx（新增）}`、`src/components/Layout/AppLayout.tsx`、`src/App.tsx`、`src/config/providerTemplates.ts`、`src/lib/{ipc.ts,xiakeTypes.ts}`、`electron/{main.cjs,preload.cjs}`、`CLAUDE.md`、`AGENTS.md`、`PROJECT.md`。

## 模型目录并发加载守卫 + 真机点击验收（2026-12-06，v1.8.0）

**背景**：上一节的两项功能做完只过了质量门。2026-12-06 夜里按用户要求做真机点击验收（CDP 驱动真实鼠标事件，不占系统光标），验收中发现一个真缺陷。

**缺陷**：`ModelPicker` 的 `loadModels` 会随 `serverStatus` / `lastError` 变化重跑，两次加载并发时**晚完成的旧请求会覆盖新结果**。启动时第一轮赶上宿主未就绪 → 走兜底目录（模板 / 动态拉取，要发网络请求、慢）；宿主就绪后第二轮拿到内核目录并自动选好了免费模型；但第一轮的兜底结果后到，把 `options` 覆盖成 2 个 DeepSeek 模板模型 —— 结果是**模型其实已选好，界面却显示「选择模型」、弹层里只剩模板模型**，而且重试次数用尽后不会自愈（要切一次视图才恢复）。

**修法**（`src/views/ChatView/ModelPicker.tsx` + 新增 `src/views/ChatView/modelOptions.ts`）：

- 并发守卫：每次加载领一个序号（`loadSeqRef`），只有仍是最后一次加载时才写 `options` / 上报模型数 / 挑缺省；旧请求在每个 await 之后直接返回。
- 内核目录优先：兜底目录（`dynamic` / `template`）不许盖掉已经拿到的内核目录（`kernelOptionsRef` + 纯函数 `pickAppliedOptions`，带单测）。
- 兜底目录的重试从「最多 5 次、约 15 秒」放宽到「前 5 次每 3 秒、之后每 15 秒，合计约 9 分钟」—— 宿主挂着一堆 MCP 启动时目录可能来得慢，不能试几次就永久停在兜底目录。
- 按钮文案兜底：目录里找不到当前模型时显示原始模型 id，不再显示「选择模型」（模型其实已经选好了）。

**真机点击验收结果**（新构建 + CDP 真实鼠标事件，逐项记录 DOM 与设置落盘值）：

- 外观：主题（深 / 浅 / 跟随系统，`data-theme` 与 settings 均正确）；界面字号 14→16→14（`<html>` 与 settings 同步）；界面缩放 100%→110%→100%（`devicePixelRatio` 2→2.2，证明走的是 `webContents.setZoomFactor`）；图标轨开关（导航按钮 6→0→6）；对话栏开关（列表消失 / 恢复）；对话栏宽度三档（220 / 268 / 320px，实测渲染宽度一致）；活动行 / 工具调用 / 思考过程三个开关（活动行整块消失且最终回答保留；工具调用关→输入输出块消失；思考过程关→思考块消失）。
- 免费模型：设置 → Provider 面板显示当前模型与失效记录；写入一条落盘失效记录并重启后，缺省模型避开坏模型选了 MiMo V2.6 Flash；手动选回坏模型后重载 → Toast「deepseek-v4.1-flash-free 刚才请求失败，已自动切换到 MiMo-V2.6-Flash Free」并自动换回；「清除记录」把记录清零并落盘。

**验证**：`npm run typecheck`（0 错）/ `npm run lint`（0 error）/ `npm run test`（16 文件，232 passed / 2 skipped，含 `modelOptions` 新用例）。

## 性能优化三线并行（2026-12-11，v1.8.1）

**背景**：用户要求「优化这个项目」，确认后分三条线全做：① 流式响应与渲染热路径 ② 启动速度与包体积 ③ 主进程与 IPC 开销。每项改动都要有实测支撑 —— 核实过不是瓶颈的不动。

**渲染热路径**

- **轮询指纹不再全量 JSON.stringify**（`src/lib/engine/opencodev2.ts`）：原先对每个 part 先序列化再哈希，工具输出几百 KB 时每拍都要造一份大字符串。改成按类型挑关键字段：文本 / 推理只哈希 `text`，工具哈希 `status + output + error + title + input`，结构未知的类型才退回 JSON 路径。哈希输入与长度都参与，等长不同内容照样分辨。实测 marked 累积解析 400 次 = 130.65 ms（O(n²) 特征明显）。
- **等价判定改结构化比较**（新增 `src/lib/engine/partEqual.ts`）：`sseHandlers` 里原先对 tool state / info 做 `JSON.stringify` 比较，工具输出几百 KB 时每次判定序列化两遍；且对象键序不同会被误判成「变了」→ 重建 store、打掉 `MessageBubble` 的 memo、markdown 重解析。新实现按「有值的键」逐键比（跳过 undefined 键，与 JSON 语义对齐）。
- **`isLastAssistant` 从 O(N²) 降到 O(N)**（`MessageList.tsx` / `MessageBubble.tsx`）：原先每个气泡都在 store 里倒序全表扫一遍找「最后一条助手消息」，N 条消息就是 N² 次比较、每次流式更新都要重扫。改为父组件一次算好当 prop 传下去。
- **订阅收窄到当前会话**（`MessageList.tsx` / `ChatView/index.tsx`）：原先订阅整张 `s.messages` 映射，别的会话有更新也把本视图拖着重渲染；现在只订阅 `s.messages[s.currentSessionID]`，空值用常量 `EMPTY_MESSAGES` 保持引用稳定。
- **待办提取倒扫命中即停**（`TodoPanel.tsx`）：取「最后一个 todowrite」原是正序扫全量；倒着扫命中第一个即停。

**包体积 / 启动**

- **marked + DOMPurify 拆出主 chunk**（新增 `src/lib/markdown.ts`）：原先两个库（约 178 KB 原始体积）被 ChatView 静态导入拖进主 chunk，而首屏往往还没有任何消息。改成动态导入 + 并发共用同一个 Promise，渲染路径仍保持同步，**首帧直接取已就绪的解析器**（详见下节「真机验收」）。**主 chunk 492 kB（gzip 151 kB）→ 426.50 kB（gzip 128.85 kB）**，marked / purify 各自成为独立 chunk（v1.8.1 发布构建实测 **427.01 kB / gzip 128.98 kB**）。
- **启动时一次同步全部 Key**（新增 `engine:syncKeys`）：原先对每个 Provider 各调一次 `setAuth`，而每次 `setAuth` 都要解密 secret 里的**全部** Key 并重写一遍 `opencode.jsonc` —— N 个 Provider 就是 N 轮解密 + N 次文件读写。现在一次 IPC 传全部 Key，主进程一次解密一次写盘。

**主进程 / IPC**

- **目录存在性改批量查**（`native:pathExists` → `native:pathExistsMany`）：侧栏加载项目时原先每个项目一次 IPC 往返（N 个项目 = N 次），现在一次往返拿全部结果；主进程侧顺带把 `existsSync + statSync` 两次系统调用压成一次（`statSync(..., { throwIfNoEntry: false })`）。语义保持：**只有明确的 `false` 才标「目录不存在」**，查询失败 / 结果缺位一律按存在处理 —— 误标会让用户以为项目丢了。
- **主进程日志不再同步刷盘**（`main.cjs`）：`debugError` 里的 `fs.fsyncSync` 去掉（同步阻塞调用，报错风暴能把主进程卡住几百毫秒）；渲染层 console 转发只保留 warning / error 两级，info 级量太大（流式轮询每次都打）。
- **项目匹配改索引查找**（新增 `src/stores/projectIndex.ts`）：`loadProjects` 与侧栏原先都是「每个会话 × 每个项目」两重循环，循环里还反复做路径归一化（正则 + 替换 + 小写化）—— 会话上千、项目几十时几十万次字符串分配。现在预建索引（projectID → 条目 + 按根目录长度降序的根数组），查询变查表。匹配口径：**projectID 精确优先**（命中不了也不按路径猜）、无 projectID 才按路径取最深根、前缀相同归父项目。（首版实现把「projectID 命中不了」也接到了路径兜底，与原规则有出入 —— 见「项目归属规则漂移修正」一节。）

**核实后未改动**

- Vite 的三条 chunk 警告（`secret.ts` / `chatStore.ts` / `api.ts`）是动态 + 静态双导入，与懒加载视图无关；dist 里确实有多个独立 chunk，懒加载生效 —— 不去「修」一个不存在的问题。
- `lucide-react` 摇树正常（chunk 内探测若干图标名全部 absent）。
- 主进程事件转发去重：内核信号事件经 `translateEvent` 白名单过滤后频次很低，且 `emit()` 在本应用只有 1 个窗口，不构成真实热点 —— 不做无实测支撑的改动。

**验证**：`npm run typecheck`（0 错）/ `npm run lint`（0 error、136 warnings）/ `npm run test`（22 文件，282 passed / 2 skipped）/ `npm run build`（通过，主 chunk 426.50 kB / gzip 128.85 kB）。

**真机验收（2026-12-11）—— markdown 首帧闪烁，抓到并修掉**

首版改动把 marked + DOMPurify 改成动态导入后，首帧渲染是「先出 markdown 原文、再 upgrade 成排版」，看起来像闪烁。用 CDP 真机量到了：

- 探针（`MutationObserver` 挂在 `body` 上）记录每次 `.markdown-content` 的首帧 HTML：首帧是 `## 📌 一句话` + `**暇客（Xiake）**` 这种未解析原文，**66 ms 后**才变成 `<h2>📌 一句话</h2><p><strong>暇客（Xiake）</strong>...`。
- 根因不是网络慢，是**结构性的**：`TextPartView` 的 `useState` 初始值是 `null`，解析器只在 `useEffect` 里拿 —— 而 `useEffect` 在首帧之后才跑，所以即使解析器早已预热，首帧也必然是原文。`requestIdleCallback` 预热没用：它只决定「什么时候开始加载」，管不到「组件首帧有没有解析器」。

**改法**（`src/lib/markdown.ts` / `src/views/ChatView/messageParts.tsx` / `src/App.tsx`）：

- `markdown.ts` 增加 `readyParser` 与同步出口 `getMarkdownParser()`：解析器一旦就绪就存下来。
- `TextPartView` 的 `useState` 初始值改成 `() => getMarkdownParser()` —— 首帧同步取，解析器已就绪就直接输出排版好的 HTML，不再等 `useEffect`。
- 解析器还没就绪时**这段先不渲染**（而不是渲染原文再 upgrade）；加载失败则退回转义后的纯文本，不会让整条消息消失。
- `loadMarkdown()` 改成**链式重试**（节奏 0 / 500 / 1500 / 4000 ms，累计约 6 秒）：只重试一次不够 —— 组件的 effect 只跑一次，用户不切会话、不重载，一次失败就永久停在纯文本降级上。没有 DOM（Node / 测试）时直接失败，不进重试。
- `App.tsx` 的预热去掉 `requestIdleCallback`（窗口未获焦时 rIC 会被节流甚至迟迟不触发），改为挂载即预热 —— 动态 import 取文件是异步的，不跟首屏渲染抢主线程。

**验收结果**（真机 + CDP，Electron 45，`NODE_ENV=development` 走 Vite dev server `http://localhost:5173/`，已关缓存）：

| 场景 | 首帧 | 结论 |
| --- | --- | --- |
| dev server 正常路径 | 首帧即 `<p>` / `<h2>` / `<strong>` / `<ul>` / `<table>` / `<pre><code>` | 无闪烁 |
| chunk 延迟 9s，点击早于解析器就绪 | 消息区**留空**（不是原文），chunk 到达后自动升级为排版好的 HTML | 无原文闪现 |
| chunk 被 `Network.setBlockedURLs` 阻断 | 留空 + 降级纯文本，**不崩溃**，无 `vite-error-overlay` | 降级可接受 |
| 阻断解除后**不重载** | 9 秒内自动重试成功，消息升级为排版好的 HTML | 自愈有效 |

- 首帧与后续二次写入的 HTML **逐字节相同**（探针 `same: true`）—— React 重渲染会重设 `innerHTML`，但内容一致，视觉上无变化。
- 渲染审计（dev server 同一轮，6 个消息块）：`<strong>` 29、`<h2>` 14、`<table>` 5、`<pre>` 2、`<li>` 28、`<code>` 83；**消息正文里没有残留的 `**` / `## ` / 反引号**（唯二两处在表格单元格里，见下）。
- **新旧输出逐字节一致**：在渲染层直接跑 `DOMPurify.sanitize(marked.parse(rawText))` 与实际渲染的 `innerHTML` 比对，`identical: true`（两者均 2600 字符）—— 新实现与原先静态导入版的输出完全相同。
- DOMPurify 净化在真实浏览器里实测生效：`<img src=x onerror="alert(1)"><a href="javascript:alert(2)">x</a>` → `<img src="x"><a>x</a>`（`onerror` 与 `javascript:` 都被剥掉）。

**已知遗留（非本次改动引入）**：marked 的 GFM 表格单元格里若混有裸 HTML（如 `<code>`），同格里的 `**粗体**` 不会被解析 —— 上面「新旧输出逐字节一致」的比对证明这是 marked 自身行为，与本次改动无关。

**新增单测**：`src/lib/engine/partEqual.test.ts`、`partEqual.bench.test.ts`（断言新方案 JSON.stringify 调用次数为 0 —— 测「做的功更少」而不是墙钟耗时）、`fingerprint.test.ts`、`src/lib/markdown.test.ts`、`src/stores/projectIndex.test.ts`、`src/stores/chatStore.projects.test.ts`。

**两处踩坑（已记）**：`console-message` 在 Electron 35+ 的事件对象里 `level` 是字符串（info/warning/error/debug），老位置参数才是 0..3 数字 —— 过滤要两边都读，否则新签名下 `level < 2` 恒不成立。`DOMPurify` 在没有 DOM 的环境只导出工厂函数、没有 `sanitize` —— 解析器要显式判掉，否则「就绪」后一调用就抛，把整条消息渲染崩掉。

**涉及文件**：新增 `src/lib/{markdown.ts,engine/partEqual.ts,stores/projectIndex.ts}` 及配套测试；改动 `src/lib/{api.ts,ipc.ts,engine/opencodev2.ts,engine/types.ts}`、`src/stores/{chatStore.ts,sseHandlers.ts,chatStore.test.ts}`、`src/views/ChatView/{index.tsx,MessageList.tsx,MessageBubble.tsx,ConversationList.tsx,messageParts.tsx}`、`src/components/ChatView/TodoPanel.tsx`、`src/App.tsx`、`electron/{main.cjs,preload.cjs,services/opencodeHost.cjs}`、`CLAUDE.md`、`AGENTS.md`、`PROJECT.md`。

## 新建对话静默失败 + 消息接到别的对话后面（2026-12-11，v1.8.1）

**用户报的两个现象**：

1. 「项目 对话列表那里，我新建对话时啥都没有，发了一个对话就有出来了」
2. 「有时出现我发一条消息，明明是新建的对话，却会接到其他对话后面」

**根因**：内核宿主是**异步**启动的（`initSSE` → `connect` → `ensureHost`），应用一启动界面就能点 —— 这时主进程 `host` 还是 null，`engine:session:create` 直接抛 `host not running`。渲染层 `src/stores/chatStore.ts` 的 `createSession` 把异常吞进 `console.error` 并 `return null`，界面以为「新建好了」：

- 现象 1：会话没建、侧栏没有新会话、`currentSessionID` 没变；用户发消息时 `chatFlow.sendViaAgent` 才补建会话并刷新列表 → 「发了一个对话就有出来了」。
- 现象 2：`currentSessionID` 仍指向**上一条对话** → 下一条消息被送进旧会话 → 「接到其他对话后面」。

两个入口都会踩到：对话栏顶栏「新建对话」（`handleNew`，失败时**连 toast 都没有**）与图标轨「+」（`Sidebar.startNewChat` → `setCurrentSession(null)` → 项目选择 → `handleNewInProject`，失败 toast 写死「目录可能已被移动或删除」，与真实原因无关）。

**改法**：

- **主进程**（`electron/services/opencodeHost.cjs`）：新增 `requireHost()` —— `host` 为空时先 `ensureHost()` 等宿主就绪（上限 30s，超时/失败抛真实原因）。用在 `engine:session:create`（关键）、`engine:session:list`、`engine:project:list`；**轮询类 `engine:session:messages` 不动**（阻塞在宿主启动上会拖垮轮询）。它复用 `ensureHost()` 的同一个 `hostStarting` promise，所以并发调用只起一个内核。
- **渲染层**（`src/stores/chatStore.ts`）：`createSession` 失败时 `currentSessionID` 置空并把真实原因写进 `lastError`（原来只写 console，用户什么都看不到）。用 `sessionSwitchSeq`（`setCurrentSession` 递增）做判据：等待期间用户手动切过会话就不抢回来 —— 既不吞掉「新建失败」，也不会把用户刚点的会话顶掉。
- **引擎层**（`src/lib/engine/opencodev2.ts`）：`createSession` 之前先 `ensureReady()` —— 顺带确认宿主活着并把 `isConnected` 置上，否则首条消息会被 `chatFlow` 判成「内核离线」走 directChat，消息只留在渲染层、不进内核库。
- **发送路径**（`src/stores/chatFlow.ts`）：补建会话时改走 `setCurrentSession`（而不是裸 `set`）—— 它会记一次「显式切换」，挂起的 `createSession` 回来时就不会把刚发过消息的会话顶掉。
- **UI**（`src/views/ChatView/ConversationList.tsx`、`src/components/Layout/CommandPalette.tsx`）：三个新建入口失败时都给出真实原因 toast；新建成功后**展开对应项目组**（用户手动折叠过时，新会话建好了却看不见）。

**真机验收**（Electron dev + CDP，`NODE_ENV=development`）：

| 场景 | 结果 |
| --- | --- |
| 冷启动（`connectedBefore: false`，宿主未就绪就新建） | 新建成功 581ms，会话进列表、成为当前会话，`lastError` 为 null |
| 宿主被停掉后立刻新建（确定性复现 `host not running`） | 新建成功 147ms，宿主自动重启，**只起一个内核**（日志：一次 `creating OpenCode SDK host`，旧实例「事件流因主动停止而结束，不重建宿主」） |
| 有旧对话时新建 | 当前会话 = 新会话（旧会话没有被选中），新会话在列表里 |
| 界面点击：顶栏「新建对话」→ 选项目 | 侧栏行数 +1、「新对话」行 +1、当前会话标题 = 「新对话」 |
| 项目组折叠时在该项目新建 | 组自动展开、会话行可见（折叠态行数 0 → 可见） |
| 新会话里发消息 | 消息落在**新**会话（`inNew: true`），19 个其它会话**一个都没被污染**（`leaked: []`） |

**新增单测**：`src/stores/chatStore.createSession.test.ts`（5 例：失败清当前会话并给出真实原因 / 成功切到新会话 / 等待期间用户切走不抢回 / 发送时新建的会话不被挂起的 create 抢走 / 切走后失败不动用户的选择）。

**验证**：`npm run typecheck`（0 错）/ `npm run lint`（0 error、136 warnings）/ `npm run test`（23 文件，287 passed / 2 skipped）/ `npm run build`（通过，主 chunk 427.20 kB / gzip 129.04 kB）。

**退出路径真机复验（2026-12-11 补做）** —— 退出确认框是 Windows 原生 MessageBox，`computer_*` 工具本会话未接入，改用**主进程 inspector 触发 `app.quit()`**（与 Cmd+Q / 自动更新装包同一条 `before-quit → cleanupAll → exitApp` 链路，退出路径代码本次一行未动）。带 Vite 的真实实例实测：宿主 14:02:04.052 创建（423ms）→ 14:02:09.242 调用 `app.quit()`（inspector 往返 2ms）→ 14:02:09.244 `before-quit`（**间隔 2ms**）→ 14:02:09.251 引擎「事件流因主动停止而结束，不重建宿主」→ 14:02:09.460 dispose 未在 200ms 内返回（退出路径专属上限）→ 14:02:09.462 `cleanupAll 完成，总耗时 218ms`（与 2026-12-06 真机的 217ms 一致）→ 退出后 electron 进程 0、5173/9222/9229 全部释放、残留 vite/node 进程 0。注：中途几轮测出「退出耗时 40 秒」是**测量假象**——轮询脚本每 100ms 启一个 PowerShell 把机器打满，app 的退出本身始终是毫秒级。

**遗留（未修，非本次范围）**：① 渲染层 `isConnected` 不知道宿主已被停掉（`engine:stopHost` 之后仍为 true，`serverState` 也不变）—— 内核停掉期间界面仍显示「已就绪」。② 脚本化验收期间日志里出现过几次没有前置 stop 记录的宿主重建（每次重建后内核都正常工作）；**空闲 70 秒复测只有一次宿主创建且稳定**，未能定性其触发方，暂记为待查。

**涉及文件**：改动 `electron/services/opencodeHost.cjs`、`src/stores/chatStore.ts`、`src/lib/engine/opencodev2.ts`、`src/views/ChatView/ConversationList.tsx`、`src/components/Layout/CommandPalette.tsx`、`CLAUDE.md`、`AGENTS.md`、`PROJECT.md`；新增 `src/stores/chatStore.createSession.test.ts`。



---

## 功能冒烟验收（2026-12-11，v1.8.1）

**范围**：对「性能优化三线」与「新建对话」两个 bug 修复之外的功能做一轮更广的真机冒烟，确认可提交。方法同上一节：Electron dev + CDP 驱动渲染层（真实点击图标轨与设置页 tab，不走 store 捷径），全程监听 `Runtime.exceptionThrown` / `console.error` / `Log.entryAdded`。

**覆盖与结果**：

| 项目 | 结果 |
| --- | --- |
| 6 个视图切换（聊天 / 定时任务 / 记忆 / 技能 / MCP / 设置） | 真实点击图标轨按钮，`currentView` 与点击项一致，每个视图都渲染出真实内容（技能 28 个、MCP 5 个服务器、定时任务 1 个、记忆 USER.md / MEMORY.md） |
| 设置页 7 个 tab（外观 / Provider / 内核 / 插件 / 权限 / 用量 / 关于） | 逐个点击均渲染出内容；用量页拿到内核真实数据（Token 合计 1.3M、工具调用 28 次全成功、4 个模型分布） |
| 会话生命周期 | 新建 / 重命名 / 置顶 / 取消置顶 / 移到项目 / 归档 / 取消归档 / 读取历史消息，逐项成功 |
| 移到项目（真实换目录） | 会话 `directory` 从 D:\Projects\xiake 切到临时目录、再切回，两次都 `ok: true` |
| 目录存在性批量检查（`native:pathExistsMany`） | 1 个项目目录返回 `[true]` |
| 命令面板 Ctrl+K | 面板打开（列出模型 63 个 / Agent 2 个 / 内核命令 6 个）、Esc 关闭 |
| 消息路由（真实发一条） | 新会话里收到用户消息 + 助手回复「验收」，`sessionStatus` 回到 idle，其它会话 0 污染 |
| 控制台错误 | 渲染层 0 error / 0 warning；主进程与引擎日志在 14:04 之后无新增 ERROR（引擎仅退出时两条既有记录） |

**未覆盖**（本轮未做）：右键菜单与 `ProjectPicker` 键盘操作、已归档会话弹层、模型选择器、定时任务的「立即运行 / 恢复 / 编辑」、技能下载与新建；消息是程序化发送，未走输入框手动输入路径。

**发现的一处副作用（当时判为产品既有行为；2026-12-11 后续认定为缺陷并已修，见下一节）**：把会话移到某个目录后，`loadProjects` 会把「有会话的目录」自动并入本地 `project-paths`（代码注释写明：会话删光后项目也留在侧栏，可作为「移到项目」目标）。因此测试目录进了 `project-paths`，侧栏多出一条 —— 已把 `project-paths` / `hidden-projects` / `last-project-directory` 还原为原值，侧栏恢复为只剩 `xiake` 一个项目；内核项目表里留一行空项目记录（该表本就有若干用户没用的目录，如 D:\Xiake、D:\Projects），不影响侧栏。

**验证**：`npm run typecheck` 0 错 / `npm run lint` 0 error、136 warnings / `npm run test` 23 文件 287 passed / 2 skipped。冒烟结束后退出应用：electron 进程 0、5173/9222/9229 全释放、残留 vite/node 0、临时脚本与临时项目目录已清理。


---

## 项目自动路径不再落盘（2026-12-11，v1.8.1）

**问题**：`loadProjects` 会把「有会话的目录」自动并进本地 `project-paths` 并**写盘** —— 而 `project-paths` 的语义是「用户显式添加过的目录」（见 `CLAUDE.md`）。代价有三：读路径（`loadProjects` 被 `loadSessions` 调用）偷偷改用户设置；用户分不清哪些是自己加的、哪些是它自作主张加的；想撤销只能走 `removeProject`，而那条路是塞进 `hidden-projects`（隐藏 ≠ 取消添加）。

**真机复现（冒烟时撞到）**：把会话「移到项目」到一个临时目录，那个目录立刻成了永久项目，侧栏多出一条，得手工还原 `project-paths` / `hidden-projects` / `last-project-directory` 三个设置键才抹掉。

**改法**：删掉 `loadProjects` 里的合并写盘块。自动项**只在内存里当项目**：会话还在就显示在侧栏，会话删光就消失；想长期保留的目录，用户自己添加一次（`addProject` 仍照旧写 `project-paths`）。`removeProject` 仍从 `project-paths` 删除并记进 `hidden-projects`。

**回归测试**：`src/stores/chatStore.projects.test.ts` 增 6 例（有会话的目录进内存项目但不落盘 / 会话删光后项目消失且 `project-paths` 全程没被动过 / 内核没登记该目录时同样不落盘 / 显式添加仍写入 / 移除仍删+隐藏 / 移除后不会被 `loadProjects` 写回）。**把修复回退后这批测试红 3 例**，确认能抓住旧行为。

**真机验收**（Electron dev + CDP，两轮）：① 建临时目录会话 → 侧栏出现该项目，而 `project-paths` 仍是 `["D:/Projects/xiake"]` → 删会话 → 项目从侧栏消失、`project-paths` 依旧没动。② **「移到项目」这条真正触发过问题的路径**：把会话移到临时目录 → 会话 `directory` 真的切过去、`project-paths` **仍没被写入**（修复前这里会被写进去）→ 移回原目录 → 临时目录自动从侧栏消失。收尾：还原 `last-project-directory`（`createSession` / `moveSessionToProject` 会顺带改它）、会话数回 20、侧栏回只剩 `xiake`、临时目录已删、electron 进程 0、5173/9222/9229 全释放、渲染层 0 error。

**验证**：`npm run typecheck` 0 错 / `npm run lint` 0 error、136 warnings（与改动前持平）/ `npm run test` 23 文件 293 passed / 2 skipped。


---

## v1.8.1 发版（2026-12-12）

**内容**：性能优化三线 + 新建对话静默失败修复 + 项目自动路径不再落盘 + 全量功能冒烟验收。

**发版动作**：

| 步骤 | 结果 |
| --- | --- |
| 版本号 1.8.0 → 1.8.1 | `package.json` / `package-lock.json`（只动根版本两处，依赖里同名的 1.8.0 不动）；`__APP_VERSION__` 由 vite 从 package.json 注入，产物名 `Xiake-Setup-${version}-…` 自动跟随 |
| README | 徽章 → v1.8.1；新增「V1.8.1」版本历史；下载表 5 行链接改指 v1.8.1；码云说明改为指向 GitHub Release |
| PROJECT.md | 本轮四节（性能优化三线 / 新建对话修复 / 功能冒烟验收 / 项目自动路径不再落盘）打上 v1.8.1 标记 |
| 质量门（本地 + CI） | typecheck 0 错 / lint 0 error、136 warnings / test 23 文件 293 passed、2 skipped / build 通过（主 chunk 427.01 kB、gzip 128.98 kB） |
| 推 tag | `git tag -a v1.8.1` + `git push github v1.8.1` → 同时触发 `release.yml`（质量门 + 三平台构建 + GitHub Release）与 `gitee-release.yml`（码云发布页 + 源码归档） |

**踩坑：码云建标签接口只认完整 ref** —— 首次触发时 `gitee-release.yml` 在第一步就挂了：Gitee 的 `POST /repos/{owner}/{repo}/tags` 的 `ref` 字段传短分支名 `main` 会被拒（`{"messages":["refs is missing"]}`），标签没建出来，码云发布页没同步。修法：`ref` 改成 `refs/heads/main`（`.github/workflows/gitee-release.yml`），并手动 `git push origin v1.8.1` 把标签补上码云，再 `gh workflow run gitee-release.yml -f tag=v1.8.1` 补跑 —— 已存在的标签会走「已存在」分支跳过创建。

**发布结果核对**（远端实测，不是看 CI 自说自话）：

- GitHub Release v1.8.1：`draft=false` / `prerelease=false`，9 个资产全部 `state=uploaded`；逐个做 Range 下载探测，返回的 `content-range` 与 API 报告的大小一致（安装包 `bytes 0-0/108909875`）
- 安装包头部字节实拉为 `MZ`（合法 PE 头，不是错误页）；`latest.yml` 内容 `version: 1.8.1` / `size: 108909875` 与 API 资产大小一致，自动更新链路（`build.publish` → `github/shdowzh888/xiake` → `latest.yml`）对得上
- 码云：标签 `v1.8.1` → `0e518d0`；发布页「暇客 1.8.1」已建，正文含 GitHub Release 链接，资产只有两个 0KB 源码归档，没有二进制混进去

**未验证**：Windows 安装包没在本机安装启动过；整包 sha512 没独立复算（下载速率约 28KB/s，改用头尾字节 + Range 范围 + GitHub 侧 sha256 摘要代替）。

---

## 项目归属规则漂移修正（2026-12-12，v1.8.2）

**问题**：v1.8.1 性能优化新增的 `src/stores/projectIndex.ts`，`findProjectByLookup` 写成「projectID 命中不了就继续走路径兜底」；而**原实现**（`git show 561f71e:src/stores/chatStore.ts`）是 `projects.find(p => p.id && p.id === session.projectID)` —— `find` 命中不了返回 `undefined`，原规则是「有 projectID 就只认 projectID，命中不了**不猜**」。

**判定：漂移，不是有意的规则变更。** 依据五条：

1. 旧实现（`561f71e`）命中不了即 `undefined`，代码与注释一致；
2. `projectIndex.ts` 自己的注释写「规则与原先一致：1. projectID 精确命中优先；2. 没有 projectID 的旧会话按目录路径兜底」—— 注释描述原规则，代码是另一套，两者打架；
3. `chatStore.ts` 当时保留的 `findProjectForSession` 注释明写「内核已经给出 projectID 但不在可见项目里 → 不猜，交给『未归入项目』」；
4. `CLAUDE.md` / `AGENTS.md` 的「会话归属」条目与本文「项目 = 工作目录」节第 5 条写的是同一条规则，都要求命中不了时不猜；
5. 本文「性能优化三线」节里那句「**匹配规则一字未改**」是假描述，已一并改掉。

**影响链**：侧栏 `ConversationList.projectOfSession` 用 `findProjectByLookup` → 被移除的子项目会话被父目录项目按路径吸收 → 会话从「对话」区消失、「N 条来自已移除的项目」提示也没了；`chatStore.loadProjects` 的会话兜底循环是同一支；输入框项目 chip 走的是另一份实现（`chatStore.findProjectForSession`），两边口径不一致时同一会话在侧栏和输入框会显示成不同项目。

**改法**（只动这条规则相关的一支）：

- `findProjectByLookup`：`if (session.projectID) { return lookup.byID.get(session.projectID) }` —— 有 projectID 就只认 projectID，命中不了返回 undefined，不按路径猜；
- `buildProjectLookup` 的 `byID` 改成「同 id 取先出现的那个」：旧实现是 `projects.find`（首个命中），索引原本是后者覆盖前者，委托过去后会漂 —— 一并对齐；
- `chatStore.findProjectForSession` 不再自己抄一份规则，改为委托 `findProjectByLookup`（只把项目数组包成索引）。**这是「规则只实现一份」的必要改动，不是无关重构** —— 两份实现正是这次漂移的成因；
- 索引化的性能目标保留，不退回两重循环：`loadProjects` 与 `ConversationList` 本来就是建一次索引、循环里查表；`findProjectForSession` 只有输入框一处按单会话调用。

**回归测试**（`src/stores/projectIndex.test.ts`，15 例）：

- 「projectID 没有对应项目时退回路径匹配」→ 改成「projectID 命中不了时返回 undefined，不按路径兜底」（这条用例原来锁的就是错行为）；
- 新增「被移除的子项目会话不会被父目录项目吸收」；
- 新增「同 id 出现多次时取先出现的那个」；
- **把 `projectIndex.ts` 回退到修复前，3 例变红**（上面前三条），恢复后 15 例全绿。

**真机验收**（Electron dev + CDP，造父子目录 `%TEMP%\xiake-smoke-parent` + `...\sub`，把子项目移除后观察侧栏）：

- **漂移版**：侧栏「对话」区没有来源提示（`orphanHint: null`），父项目行显示 `xiake-smoke-parent | 2 | 冒烟-子项目 | …` —— 子会话被父项目吸收；
- **修复版**：侧栏「对话」区出现 `1 条来自已移除的项目；右键…`，父项目行仍是 `xiake-smoke-parent | 1` —— 子会话留在「对话」区并带来源提示，父项目计数没被撑大；
- 模块级对照（同一批活数据上量两条分支）：`findProjectByLookup` 返回 `undefined`，旧漂移逻辑的路径兜底会返回父项目 `7e734335…`（`xiake-smoke-parent`）—— 差的就是被吃掉的那个会话；
- 收尾：还原 `project-paths` / `hidden-projects` / `last-project-directory`，删两个冒烟会话，会话数回 20，侧栏回只剩 `xiake`，渲染层 0 error。

**验证**：`npm run typecheck` 0 错 / `npm run lint` 0 error、136 warnings（与改动前持平）/ `npm run test` 23 文件 295 passed、2 skipped。

---

## 列表刷新不阻塞宿主启动 + 项目刷新降级（2026-12-12，v1.8.2）

**背景**：外部评审的「事项 2」与「事项 3」，与上一节的「事项 1」同属 ffb226d 引入的改动。核查后两条都成立，已修。

**事项 2 的事实核对（逐条对上号）**

| 指控 | 核实结果 |
| --- | --- |
| `engine:session:list` / `engine:project:list` 走 `requireHost()`，上限 30s | ✅ `opencodeHost.cjs:401` / `:500` → `requireHost()`，`REQUIRE_HOST_TIMEOUT_MS = 30000`（:311） |
| 改动前不阻塞 | ✅ `git show 561f71e`：`session:list` 是 `if (!host) throw new Error('host not running')`，`project:list` 是 `if (!host) return { ok:false, data:[], error:'host not running' }` —— **都不等** |
| `listProjects` 一抛 → `Promise.all` 整段 reject → `set({projects})` 不执行 | ✅ `loadProjects` 用 `Promise.all` 收 `getEngine().listProjects()`；`opencodev2.ts:269` 直接 `await this.api().projectList()`，IPC 拒绝就往上抛 |
| `loadSessions` 有 try/catch、保留旧列表 | ✅ 但会等满 `requireHost` 的 30s 才失败 |
| 「冷启动不存在 30 秒阻塞」 | ✅ `loadSessions` 开头 `if (!getEngine().isConnected) return`；启动路径是 `connectToServer()` → `connect()` → `engine:ensureHost`，宿主就绪后才 `loadSessions()` |

**判定：确认是缺陷。** 两个具体后果：① 一次列表刷新失败会把界面钉住最多 30 秒，而它要的只是「刷新一下」；② 宿主不可用时 `loadProjects` 整段放弃 → 本地 `project-paths` / `hidden-projects` 的变更不生效（例：宿主挂掉期间「移除项目」→ 隐藏已写、侧栏没移除）。

**改法**

- **主进程**：新增 `requireHostForList()` —— 列表刷新类**不主动启动宿主**（启动由 `engine:ensureHost` 负责，渲染层 `connect()` 走那条路）；宿主已在就查，正在启动 / 自愈重建就短等 ≤5s，没有就立刻抛错。`engine:session:list` / `engine:project:list` 改用它。
- **渲染层**：`loadProjects` 单独 catch `listProjects`，视作 `kernel.ok=false` 走已有的降级分支（本地清单生效、上一次的 id 沿用），不再整段放弃。
- **规则**：CLAUDE.md / AGENTS.md 规则 22 改成三档清单（用户动作类等 / 列表刷新类不等 / 轮询类绝不），把「哪些 handler 允许阻塞在宿主启动上」写死。

**回归测试**（`src/stores/chatStore.projects.test.ts`，18 例）

- 「listProjects 抛异常 → 本地 project-paths 里的项目仍在列表里」
- 「降级时刷新照常进行：列表重新算过，上一次的 id 沿用」（用一条已不该在的旧目录区分「重新算过」和「原地不动」）
- 「降级期间不写 project-paths」
- **把降级逻辑回退后 2 例变红**，恢复后全绿。

**事项 3：补上「项目被移除 + 父目录可见」这一支**

- 场景：可见项目 `D:/Projects`（父）+ 会话 projectID 指向已移除的 `D:/Projects/xiake`。
- 断言：已移除的子项目不会被加回项目列表；会话**不归到父项目**（归属为空即留在「对话」区）；来源提示的两个前提都成立（归属为空 + 目录在 `hidden-projects` 之下）；这一支没被写进 `project-paths`。
- 另加一条：`chatStore.ts` 与 `projectIndex.ts` 两份 `normalizeDir` 的归一化口径完全一致（归属实现合并成一份后钉死它）。
- **把 `projectIndex.ts` 回退到漂移版 → 5 例红**（3 条在 `projectIndex.test.ts` + 2 条在这里），恢复后 33/33 绿。

**验证**：`npm run typecheck` 0 错 / `npm run lint` 0 error、136 warnings（与改动前持平）/ `npm run test` 23 文件 303 passed、2 skipped。

---

## 复核轮：三项修复的独立验证 + 两个尾巴（2026-12-12，v1.8.2）

**背景**：外部评审第二轮 —— A 独立复核上一轮修的三项（不只读自己的提交说明），B 剩两个尾巴，C 收尾。

### A1 归属规则：通过

| 复核点 | 结论 |
| --- | --- |
| ① 规则与原始口径逐条对齐 | ✅ `findProjectByLookup` 有 projectID → `return lookup.byID.get(session.projectID)`，命中不了返回 undefined，**不再往下走路径兜底**；无 projectID 才按路径取最深根 |
| ② byID 首个命中 | ✅ `if (p.id && !byID.has(p.id)) byID.set(p.id, p)` |
| ③ 规则只实现一份 | ✅ `chatStore.findProjectForSession` 只把项目数组包成索引后委托 `findProjectByLookup` |
| ④ 两个调用点口径一致 | ✅ `ConversationList.tsx:87` 与 `MessageInput.tsx:289` 最终都落到 `findProjectByLookup` |
| ⑤ 最小对照实跑 | ✅ 临时单测：`{ projectID: 'p-unknown', directory: 'D:/Projects/alpha/src' }` + 可见父项目 `D:/Projects` → 两个函数都返回 undefined（另加一条：无 projectID 时仍取最深根，规则另一半没丢）。临时文件跑完即删，`git status` 干净 |
| ⑥ 场景覆盖 | ✅ 真机：被移除的子项目会话留在「对话」区并显示「1 条来自已移除的项目；右键…」，父项目行仍是 `xiake-live-parent | 1`（没被撑大） |

### A2 列表刷新：通过

| 复核点 | 结论 |
| --- | --- |
| ① 列表类不主动启动 / 启动中短等 ≤5s / 否则立刻抛 | ✅ `requireHostForList()`；用户动作类 `engine:session:create` 仍是 `requireHost()`（≤30s，抛真实原因） |
| ② hostStarting 语义 | ✅ `ensureHost()` 里 `hostStarting = createHost()…` 在 await 之前就赋值，`.finally` 置空发生在宿主已就绪之后；列表档**同步取一份引用**（`const starting = hostStarting`），不会误判「没有在启动」 |
| ③ 轮询类不阻塞 | ✅ `engine:session:messages` 是 `if (!host) return []` |
| ④ 规则 22 三档表与代码一致 | ✅ `requireHost()` 只剩 `engine:session:create` 在用；两个列表 handler 用 `requireHostForList()` |
| ⑤ 冷启动不退化 | ✅ 真机启动后 `sessions: 20`（宿主就绪后列表正常加载，不是「永远不加载」）；启动路径是 `connectToServer()` → `connect()` → `engine:ensureHost`，与列表 handler 无关 |
| ⑥ 宿主停掉后的表现 | ✅ 真机：`stopHost` 后 `loadProjects` **6ms** 返回（不是 30s）；期间「加项目 → 移项目」本地变更照样生效；`ensureHost` 返回 `{ok:true, reused:false}` —— 证明列表刷新没有偷偷把宿主拉起来 |

### A3 回归用例有效性：通过（顺带修正了一处回退基线）

自己实测两处回退，记录**具体**变红的用例：

- 回退 `loadProjects` 的降级 catch → 2 例红：「listProjects 抛异常 → 本地 project-paths 里的项目仍在列表里」「降级时刷新照常进行：列表重新算过，上一次的 id 沿用」。
- 回退 `projectIndex.ts` 到漂移版 → 5 例红：索引 3 条（命中不了不兜底 / 不被父项目吸收 / 同 id 首个命中）+ 归属 2 条（不归到父项目 / 来源提示前提）。全部是预期的用例，没有「别的用例碰巧变红」。
- **回退基线的坑**：修复提交之后 `git checkout -- <file>` 恢复的是 **HEAD 的修复版**，不是漂移版 —— 要退到漂移版必须显式给提交号（`git checkout 873eec2 -- src/stores/projectIndex.ts`）。第一遍用 `git checkout --` 时「回退后全绿」，差点误判成用例无效。

### B1 createSession 成功时不清 lastError → 确认缺陷，已修

**现象**：失败分支写 `lastError`，成功分支不清 → 用户失败一次、重试成功，`ChatStatusBar` 仍优先显示那条已经过期的错误（`lastError` 在状态栏优先级最高，只能手动关掉）。

**取舍**：没有在成功分支无条件清空，而是**只清「新建对话失败」这一条**：

- 发送失败等其它错误条**不会被新建成功顺手抹掉**；
- 发送路径不经过这个 action —— `chatFlow.sendMessage` 自己 `getEngine().createSession()` 建会话，不走 store 的 `createSession`；而且每轮发消息前本来就会清一次 `lastError`（`chatFlow.ts`），所以「发送失败」的提示不会被提前清掉；
- 判断口径抽成常量 `CREATE_FAILED_PREFIX`（`src/stores/chatStore.ts`），失败分支与成功分支用同一个前缀，不会各写各的。

**回归测试**（`src/stores/chatStore.createSession.test.ts`，8 例）：「新建成功：清掉上次「新建对话失败」的残留错误条」「新建成功：不抹掉发送失败等其他错误条」「等待期间冒出的发送失败错误不被新建成功清掉」。回退清错逻辑 → 精确 1 例红。

**后续修正（评审 nit）**：判定「这条错误是不是新建对话留下的」原先在 await **之前**取值、await **之后**使用 —— 等待期间恰好又冒出一条发送失败时，那条新错误会被一起清掉（错误条凭空消失）。改成在 `set` 回调里按**写回那一刻**的 `state.lastError` 现算，窄条件消除（回退该写法 → 精确 1 例红）。

### B2 .gitignore 没挡 opencode.jsonc / opencode.json → 确认，已加

仓库根目前没有这两个文件（glob 与 `git ls-files` 都为空），应用写的是 home 下那份、不在仓库里 —— 现在无害；但哪天有人在仓库根建一个填了 key 的就会直接进库并推到两个公开平台。已加两行，**根锚定**（`/opencode.jsonc`、`/opencode.json`），只挡仓库根，不误伤 home 那份。

**验证**：`npm run typecheck` 0 错 / `npm run lint` 0 error、136 warnings（与改动前持平）/ `npm run test` 23 文件 305 passed、2 skipped。

---

## v1.8.2 发版（2026-12-12）

**内容**：项目归属规则漂移修正 + 列表刷新不阻塞宿主启动 + 项目刷新降级 + 新建对话残留错误条清理 + `.gitignore` 补 opencode 配置。

**为什么单独发一版**：v1.8.1 标签指向 `0e518d0`，本轮三处修复（归属规则、列表刷新、降级）都在标签之后 —— v1.8.1 的安装包仍带归属漂移与 30 秒阻塞，要拿到修复必须发新版。

**发版动作**：

| 步骤 | 结果 |
| --- | --- |
| 版本号 1.8.1 → 1.8.2 | `package.json` / `package-lock.json`（只动根版本两处，依赖里同名的 1.8.0 / 1.8.4 不动） |
| README | 徽章 → v1.8.2；新增「V1.8.2」版本历史；下载表 5 行链接改指 v1.8.2；GitHub Release 提示链接改指 v1.8.2 |
| PROJECT.md | 归属规则漂移修正 / 列表刷新不阻塞 / 复核轮三节的版本标记由 v1.8.1 改为 v1.8.2 —— 这三节描述的是标签之后的改动，原标记不准 |
| 质量门（本地 + CI） | typecheck 0 错 / lint 0 error、136 warnings / test 23 文件 306 passed、2 skipped |
| 推 tag | `git tag -a v1.8.2` + `git push origin v1.8.2`（先把标签补到码云，workflow 走「已存在」分支跳过创建）+ `git push github v1.8.2` → 触发 `release.yml`（质量门 + 三平台构建 + GitHub Release）与 `gitee-release.yml`（码云发布页 + 源码归档） |

**发布结果核对**（2026-12-13 00:00 起，远端实测，不是看 CI 自说自话）：

- **CI 全绿**：`Build & Release` 六个 job 全部 success（quality / windows / macos(x64) / macos(arm64) / linux / github-release）；`Gitee Release` success
- **GitHub Release v1.8.2**：`draft=false` / `prerelease=false`，`publishedAt 2026-12-12T16:00:23Z`，9 个资产全部 `state=uploaded`：

| 资产 | 字节 | ≈ |
| --- | --- | --- |
| Xiake-Setup-1.8.2-win-x64.exe | 108910234 | 104MB |
| Xiake-1.8.2-linux-amd64.deb | 105408488 | 101MB |
| Xiake-1.8.2-linux-x64.tar.xz | 92044708 | 88MB |
| Xiake-1.8.2-linux-x86_64.AppImage | 129975603 | 124MB |
| Xiake-1.8.2-mac-arm64.dmg | 123990887 | 118MB |
| Xiake-1.8.2-mac-arm64.tar.xz | 83833412 | 80MB |
| Xiake-1.8.2-mac-x64.dmg | 128199644 | 122MB |
| Xiake-1.8.2-mac-x64.tar.xz | 91212724 | 87MB |
| latest.yml | 355 | — |

- **自动更新链路对得上**：`latest.yml` 的 `version: 1.8.2` / `size: 108910234` 与 API 报告的安装包大小**完全一致**，`path` / `url` 也指向 `Xiake-Setup-1.8.2-win-x64.exe`
- **安装包确实是二进制**：经 API Range 探测得 `206 Partial Content`、`Content-Range: bytes 0-1/108910234`、`Content-Disposition` 文件名正确，首 2 字节为 `4D 5A`（`MZ`，合法 PE 头，不是错误页）；GitHub 侧摘要 `sha256:d0c78f70470934bb39cf29315dd61a81c6e39d8a4cd99def8722bc9082db2ce1`
- **README 下载表与资产一一对应**：5 行链接里的 8 个文件名与实际资产名全部相同，标注体积（104 / 101 / 88 / 124 / 118 / 80 / 122 / 87 MB）与实测一致
- **码云**：标签 `v1.8.2` → `53bcabc`（与 GitHub 同一个 commit）；发布页 id `1443602`「暇客 1.8.2」已建，正文含 GitHub Release 链接，附件只有 `v1.8.2.zip` / `v1.8.2.tar.gz` 两个源码归档，**没有二进制混进去**

**本机安装与启动验证**（2026-12-13 00:27–00:34，Windows 真机；线上发布包 + 本地编译包各一轮）：

| 环节 | 结果 |
| --- | --- |
| 本地编译 | `npm run electron:build:win` → exit 0；产出 `Xiake-Setup-1.8.2-win-x64.exe`（108922664 字节）+ blockmap + `latest.yml`（`version: 1.8.2`，size 与包一致） |
| 线上包取回 | GitHub Release 资产经 API 分段下载（52 × 2MB；本机到 GitHub 单连接只有 ~25KB/s，走了并发分块）—— 拼完校验：size 108910234 一致、sha256 `d0c78f70470934bb39cf29315dd61a81c6e39d8a4cd99def8722bc9082db2ce1` 与 GitHub 侧摘要**完全相同**、首 2 字节 `MZ` |
| 静默安装 | `/S /D=D:\Xiake`（NSIS assisted 模式支持静默），安装器 exit 0；**原地覆盖 1.8.0** → 注册表 `暇客 1.8.2` / `DisplayVersion 1.8.2`；`xiake.exe` ProductVersion **1.8.2.0**、FileVersion 1.8.2、ProductName 暇客；安装目录文件时间戳全部刷新；卸载器路径不变（`D:\Xiake\Uninstall xiake.exe`） |
| 启动 | 4 个进程起来；日志 `packaged: true, electron 45.5.0, node 24.22.3`；`page did-finish-load` + `window ready-to-show`（**无白屏**）；托盘图标从 `resources/icon.ico` 取到；**marked / purify 动态 chunk 打包后按需加载正常**；内核宿主 **453ms** 起来，复用 `~/.xiake/opencode/opencode.db`（会话库原样延续）；官方目录 118 个模型、11 个零价 |
| 界面 | AX 树读出完整 UI：图标轨（聊天/定时任务/记忆/技能/MCP/设置）、对话栏、**1 个项目（D:\Projects\xiake，该组 20 条会话）**、输入框项目 chip、模型默认落在 `DeepSeek V4.1 Flash Free` |
| 退出 | 关闭 → 三选一确认框（退出应用 / 最小化到托盘 / 取消）→ 选「退出应用」→ `cleanupAll 完成，总耗时 208ms` → 全部进程退干净 |
| 强杀后恢复 | 强杀进程后再启动，仍是干净的启动日志、宿主 443ms 起来、同一份 DB —— SQLite WAL 崩溃安全生效 |

**这轮在真机上直接撞见了本轮改的降级路径**（启动日志原文）：

```
[renderer] loadProjects: 内核项目表不可用: Error: Error invoking remote method 'engine:project:list': Error: 内核宿主未就绪
```

启动瞬间宿主还没起来，列表类 IPC 立刻抛错、渲染层降级用本地清单继续 —— 改动前这里会把整段刷新丢掉、侧栏项目全没；现在侧栏照常显示项目（AX 树读到 1 个项目）。这段日志是「列表刷新不阻塞 + 降级不丢本地变更」的真机证据。

**未验证**：线上发布包在本机验到「安装 + 启动 + 强杀后恢复」，**退出确认框与优雅退出是在同一代码的本地编译包上验的**（线上包那轮收尾是强杀进程）；整包 sha512 没独立复算（改用 GitHub 侧 sha256 摘要 + `latest.yml` / API 大小三方一致 + Range 首字节探测代替）；macOS 包未签名，没在 macOS 上装过。

---

## v1.8.3 发版（2026-12-13）

**内容**：整轮活动行按「轮」折叠 + 免费模型「额度用完」只记 1 小时 + 失败引导卡按时间归到出错的那一轮 + 内核离线时本地变更照样生效 + 新建对话失败时错误分类跟着本次错误走。

**为什么单独发一版**：v1.8.2 的标签（`53bcabc`）之后又落了 7 个提交 —— 三条 BUG 修复（`8e65455`）、整轮活动行（`5480709`）、额度 TTL 与失败卡片归位（`dec0bc1`）—— 这些都不在 v1.8.2 的安装包里，要拿到这些修复必须发新版。

**发版动作**：

| 步骤 | 结果 |
| --- | --- |
| 版本号 1.8.2 → 1.8.3 | `package.json` / `package-lock.json`（只动根版本两处，依赖里同名的 1.8.0 / 1.8.4 不动） |
| README | 徽章 → v1.8.3；新增「V1.8.3」版本历史；下载表 5 行链接改指 v1.8.3；GitHub Release 提示链接改指 v1.8.3 |
| 打包 | `npm run electron:build:win` → exit 0；产出 `release\Xiake-Setup-1.8.3-win-x64.exe`（108,923,643 字节）+ blockmap + `latest.yml` |
| 本机安装 | 静默安装 `/S /D=D:\Xiake` → 安装器 **exit 0**；`xiake.exe` ProductVersion **1.8.3.0**；注册表「暇客 1.8.3」；`resources\app.asar` 哈希与 `release\win-unpacked` 产物**完全一致**（D03C4997…） |
| 真机验证 | 启动 4 进程、`page did-finish-load` + `window ready-to-show`（无白屏）、内核宿主 387ms 起来、官方目录 118 个模型；CDP 断言侧栏版本标记 `v1.8.3`、整轮活动行 `["已完成 · 19 个工具"]`（一轮 19 个工具折成一行，不是 19 行） |
| 质量门（本地 + CI） | typecheck 0 错 / lint 0 error、135 warnings / test 23 文件 334 passed、2 skipped |
| 推 tag | `git tag -a v1.8.3` + `git push origin v1.8.3`（先把标签补到码云，workflow 走「已存在」分支跳过创建）+ `git push github v1.8.3` → 触发 `release.yml`（质量门 + 三平台构建 + GitHub Release）与 `gitee-release.yml`（码云发布页 + 源码归档） |

**升级安装卡了两轮才通 —— 真因与陷阱 31 的更正**：

第一次静默安装退出码 2（"Failed to uninstall old application files"）。按原陷阱 31 的说法「先把应用跑起来再装」**仍然失败** —— 跑着失败、不跑也失败。查清后是 electron-builder 卸载器的 `atomicRMDir`：`--updated` 路径下它要把安装目录里的文件逐个改名到 `$PLUGINSDIR\old-install`，**被占用的文件改不动就 Abort**（退出码非 0）→ 安装器重试 5 次后报「Failed to uninstall old application files」并以退出码 2 结束。占用者用 Restart Manager API（`RmGetList`）查出是 `D:\Xiake\resources\app.asar`，持有进程是 **MiniMax Code 自己**（PID 17012）—— 应用开不开都不影响。

解法是绕开卸载步骤：旧版卸载器**不带 `--updated`** 跑一遍（走 `RMDir /r` 而不是 `atomicRMDir`，能清掉目录与注册表项，被占用的 asar 留着不碍事），随后安装器读不到 `UninstallString`、跳过卸载直接覆盖安装，exit 0；`CopyFiles` 能**原位覆盖**被占用的文件，装完的 asar 哈希与构建产物完全一致。陷阱 31 已按此更正（两种文件同时改，仍是同一 blob）。

**发布结果核对**（2026-12-13 13:53–14:01，远端实测，不看 CI 自说自话）：

- **CI 全绿**：`Build & Release` 六个 job 全部 success（quality / windows / macos(x64) / macos(arm64) / linux / github-release）；`Gitee Release` success；main 上的 `CI` success
- **GitHub Release v1.8.3**：`draft=false` / `prerelease=false`，`publishedAt 2026-12-13T06:00:32Z`，9 个资产全部 `state=uploaded`：

| 资产 | 字节 | ≈ |
| --- | --- | --- |
| Xiake-Setup-1.8.3-win-x64.exe | 108911044 | 104MB |
| Xiake-1.8.3-linux-amd64.deb | 105409044 | 101MB |
| Xiake-1.8.3-linux-x64.tar.xz | 92027208 | 88MB |
| Xiake-1.8.3-linux-x86_64.AppImage | 129975604 | 124MB |
| Xiake-1.8.3-mac-arm64.dmg | 123991975 | 118MB |
| Xiake-1.8.3-mac-arm64.tar.xz | 83838292 | 80MB |
| Xiake-1.8.3-mac-x64.dmg | 128200898 | 122MB |
| Xiake-1.8.3-mac-x64.tar.xz | 91365172 | 87MB |
| latest.yml | 355 | — |

- **自动更新链路对得上**：GitHub 上的 `latest.yml` 是 `version: 1.8.3` / `size: 108911044`，与 API 报告的安装包大小**完全一致**，`path` / `url` 都指向 `Xiake-Setup-1.8.3-win-x64.exe`（本地编译包大小 108,923,643 与线上不同属正常 —— 签名与时间戳会变，线上以 GitHub 资产为准）
- **码云**：标签 `v1.8.3` → `5b3f93e`（与 GitHub 同一个 commit）；发布页 id `1445685`「暇客 1.8.3」已建，正文含 GitHub Release 链接，附件只有 `v1.8.3.zip` / `v1.8.3.tar.gz` 两个源码归档，**没有二进制混进去**
- **README 下载表与资产一一对应**：5 行链接里的 8 个文件名与实际资产名全部相同
- **本机安装版**：装在 `D:\Xiake`（注册表「暇客 1.8.3」），启动正常、无白屏；跑完后已关掉测试实例

---

## 免费额度误判：排查与修复（2026-12-13 14:15 起）

**现象**：用户反馈「我用 opencode 客户端同一个免费模型一直有额度，暇客却说额度用完了」。

**证据链**（全部来自本机数据，不是推测）：

| 证据 | 内容 |
| --- | --- |
| 闲客内核库 | 2026-12-13T06:12:59Z 那轮实际模型是 `opencode/mimo-v2.6-flash-free`，`finish: error`，`error.type=provider.free-limit`、`status=429`、**`retryAfterMs=64020000`**（≈17.8 小时） |
| opencode 客户端库 | 06:14:22Z 用**同一个** mimo 成功、06:14:56Z 用 `deepseek-v4.1-flash-free` 成功；两次之间那条 `model-switched` 是**用户手动切**的（发生在上一轮 idle 之后、下一条用户消息之前），客户端今天 0 条错误、没触发过任何自动重试 |
| 闲客落盘记录 | 明明失败的是 mimo，却记到了 `deepseek/deepseek-flash`（用户自己的 DeepSeek Key 模型）名下 |
| opencode CLI 日志 | 12-05 同类错误的 `retryAfterMs` 在 27–30M ms（7.5–8.5 小时）之间，两档都是免费额度重置窗口 |

**三个 bug**：

1. **归属错** —— 记账用界面当前选中的模型（`state.currentProvider/currentModel`），不是内核实际失败的模型 → 用户的付费模型被「免费额度用完」误伤
2. **闸门过重** —— 任何额度类错误都调 `markFreeModelsUnavailable()` 把**所有**免费模型全局拉黑 1 小时；TTL 自己拍 1 小时，**没用内核给的 `retryAfterMs`**
3. **文案误导** —— 提示「免费额度已用完 / 额度每日重置」，把人引去充值

**修复**：

- `mapV2Message` 把内核失败消息的 `error`（type / message / status / retryAfterMs）映射进 `info`
- 记账挪到 `handleMessageUpdated`：用**消息自带的 model** + `error`，只认 5 分钟内的新失败（回填历史不重新拉黑）；provider 不是 `opencode` 的额度类错误不记模型黑名单
- `freeModelState.quotaFailureTtl()`：额度类固定 **2 分钟**冷却、不看 `retryAfterMs`（它是账号日额度的重置点，见下方复核）；全局闸门 `markFreeModelsUnavailable()` 缩到 1 分钟短冷却
- `errorTranslate` 的 quota 文案改成「免费额度暂时用完 / 稍后重试」

**验证**：typecheck 0 错 / lint 0 error、135 warnings（与改动前持平）/ test 23 文件 342 passed、2 skipped（新增 8 例）。真机（dev 源码模式）发一条消息真撞 429 → 记账落到 `opencode/mimo-v2.6-flash-free`、全局闸门 1 分钟、**用户自己的 deepseek 模型没有被拉黑**，界面文案与引导按钮同步更新。

### 复核（同日第二轮）：两条旧结论被推翻

用户质疑「一成一败你测错了吧，两个模型都不一样，触发了自动兜底吧」。把两个库的完整消息序列逐条核对后：

| 质疑 | 核对结果 |
| --- | --- |
| 两个模型不一样 | **半对**：客户端**第一次成功用的就是 mimo**（06:14:22Z，与闲客失败的是同一个模型，83 秒后）；第二次才是 V4.1。闲客这边在失败前确实换过一次模型：06:11:58Z `deepseek-v4.1-flash-free` 先撞 429（落盘记录），06:12:58Z 会话切到 mimo，06:12:59Z 用户消息 → mimo 又 429 |
| 触发了自动兜底 | **客户端没有**：客户端今天 0 条错误记录；12-05 的 7 条 `model-switched` 都发生在「上一轮已 idle」与「下一条用户消息」之间，且 12-05 两次错误（16:26:55、16:30:52）之间内核也没换模型重试 → 是手动切。闲客 06:12:58 那条 `model-switched` **没有 `previous` 字段**（= 模型赋值）；当时旧的全局闸门还开着 1 小时，那条自动路径只会退到 Go 套餐 / 有 Key 的 Provider，不会选免费模型 → 那次「换成 mimo」更像手动选 |
| 换免费模型能不能绕开 | **绕不开**（推翻旧结论）：12-05 客户端记录里，用户 16:39:03Z 从 `deepseek-v4.1-flash-free` 切到 `hy4-flash-free`，**照样 429** |
| `retryAfterMs` 是不是权威恢复时间 | **不是**（推翻旧结论）：12-05 全部 7 条报错（6 条 V4.1 + 1 条 hy4）挤在 16:12–16:43 的忙碌窗口内，中间**同一个模型反复成功**（16:13:17Z 报错后 18 秒就成功）；12-13 直连 Zen 实测 `retry-after` ≈ 47523 秒 = 次日 00:00 UTC（北京 08:00）= **账号日额度的重置点** |

结论：额度是**账号级共享的日额度**（次日 00:00 UTC = 北京 08:00 重置），`retryAfterMs` 就是这个重置点、不是模型恢复时间；额度类失败只做 **2 分钟冷却**（原实现照抄 → 把 mimo 拉黑 17.8 小时，而实测 83 秒后就能用）。文案也不再引导「换个免费模型通常就能继续」—— 换免费模型绕不开。

### 直连 Zen 实测（2026-12-13 18:47，各一条 `max_tokens=1` 的最小请求）

| 凭据 | 结果 |
| --- | --- |
| 客户端 `auth.json` 的 `sk-` key | **401 `api_key_expired`**（"Signing in again will not renew this key"） |
| 闲客内核 OAuth | **429 FreeUsageLimitError**，`retry-after: 47523` 秒 |
| 客户端库 OAuth | **429 FreeUsageLimitError**，`retry-after: 47514` 秒 |

→ 同一账号的两份 OAuth 凭据同时被拒 = **额度是账号级共享的**（不是「按凭据分」，那条假设已撤回）；47523 秒后正好是次日 00:00 UTC（北京 08:00），即**日额度重置点**。三次请求两次 429、一次 401，**没消耗任何额度**。顺带确认：客户端那把 `sk-` key 已过期，客户端实际走的是 OAuth。

**还没钉死的一条**：06:12:59 闲客被拒、06:14:22 客户端成功（83 秒），最合理的解释是**网关放行有抖动 / 账号池小幅回补**（12-05 同模型报错 18 秒后也成功过），但为什么那一次放行给了客户端、没给闲客，抓不到服务端依据；`retry-after` 47523 秒与「83 秒后就能用」并存，说明限流检查不是严格串行的。

---

## v1.8.4 本机打包与安装（2026-12-13）

**内容**：相对 v1.8.3 的 4 个提交 —— `5110f3b`（免费额度失败记在实际失败的那个模型上）、`629a0f6`（额度冷却固定 2 分钟、不再照 `retryAfterMs` 拉黑到第二天）、`012766a` / `0cff991`（文档：陷阱清单与本章实测记录）。

**发版**：本机装完之后用户确认「提交并打 tag 发版」→ 两个 commit（`8ec218e` chore 版本号 / `29e17be` docs 版本历史与本记录）推双远端 main；`git tag -a v1.8.4` 先推码云、再推 GitHub（码云 workflow 走「已存在」分支跳过创建，与 v1.8.3 同序）。

| 步骤 | 结果 |
| --- | --- |
| 版本号 1.8.3 → 1.8.4 | `package.json` / `package-lock.json` 根版本两处（依赖里的同名版本不动） |
| 打包 | `npm run electron:build:win` → **exit 0**；产出 `release\Xiake-Setup-1.8.4-win-x64.exe`（108,923,518 字节）+ blockmap（116,409）；`release\win-unpacked\xiake.exe` ProductVersion **1.8.4.0** |
| 卸载旧版 | 按陷阱 31 的做法先跑**旧卸载器**（`Uninstall xiake.exe /S`，**不带 `--updated`**）→ exit 0，注册表项移除，目录只剩被占用的 `resources` |
| 本机安装 | 安装器 `/S /D=D:\Xiake` → **exit 0**，耗时 4.9s；`xiake.exe` ProductVersion **1.8.4.0**；注册表「暇客 1.8.4」；`resources\app.asar` SHA256 = 构建产物（`FF4643658FA1…`）**完全一致** |
| 真机验证 | 启动 4 进程、窗口标题「暇客」、`page did-finish-load` + `window ready-to-show`（无白屏）、内核宿主 437ms 起来、官方目录 119 个模型（零价 11 个）；截图人工确认侧栏 / 欢迎页 / 项目列表渲染正常 |

**质量门沿用上一轮**：本次只改版本号与 README，源码零改动，沿用 `629a0f6` 的 typecheck 0 错 / lint 0 error（135 warnings）/ test 23 文件 340 passed、2 skipped；这一轮**没有重跑**。

**发布结果核对**（2026-12-13 11:25Z，远端实测）：

- **CI 全绿**：`Build & Release` 六个 job 全部 success（quality / windows / linux / macos(x64) / macos(arm64) / github-release）；`Gitee Release` success（16s）；main 的 `CI` success（1m36s）
- **GitHub Release v1.8.4**：`draft=false` / `prerelease=false`，`publishedAt 2026-12-13T11:25:23Z`，9 个资产全部 `state=uploaded`：

| 资产 | 字节 | ≈ |
| --- | --- | --- |
| Xiake-Setup-1.8.4-win-x64.exe | 108910854 | 104MB |
| Xiake-1.8.4-linux-amd64.deb | 105408884 | 101MB |
| Xiake-1.8.4-linux-x64.tar.xz | 92025316 | 88MB |
| Xiake-1.8.4-linux-x86_64.AppImage | 129975629 | 124MB |
| Xiake-1.8.4-mac-arm64.dmg | 123985194 | 118MB |
| Xiake-1.8.4-mac-arm64.tar.xz | 83830724 | 80MB |
| Xiake-1.8.4-mac-x64.dmg | 128198359 | 122MB |
| Xiake-1.8.4-mac-x64.tar.xz | 91213372 | 87MB |
| latest.yml | 355 | — |

- **自动更新链路对得上**：`latest.yml` 是 `version: 1.8.4` / `size: 108910854`，与安装包资产大小**完全一致**，`path` / `url` 都指向 `Xiake-Setup-1.8.4-win-x64.exe`
- **码云**：发布页 id `1447141`「v1.8.4」已建，正文指向 GitHub Release，附件只有 `v1.8.4.zip` / `v1.8.4.tar.gz` 两个源码归档，**没有二进制混入**
- **README 下载表**：徽章与 5 行下载链接在发布后补的 docs 提交里改指 v1.8.4，文件名与实际资产一一对应

**没验的**：macOS / Linux 制品没在本机装过（沿用历史口径）；线上 Windows 包没在本机重装一遍 —— 本机装的是同一 commit 的**本地编译包**，`app.asar` 哈希与 `release\win-unpacked` 一致；线上包 108,910,854 与本地 108,923,518 不同属正常（签名与时间戳会变）。

**顺带查清（用户问「装完为什么开始菜单里没有」）**：开始菜单与桌面快捷方式其实都建了 —— `%APPDATA%\Microsoft\Windows\Start Menu\Programs\暇客.lnk` 与 `C:\Users\ascoo\Desktop\暇客.lnk`，目标都是 `D:\Xiake\xiake.exe`。`build.nsis` 没显式写 `createStartMenuShortcut` / `createDesktopShortcut`，electron-builder 默认都为 `true`；`perMachine: false` 所以写的是**用户级**开始菜单，不在 `%ProgramData%` 那份。Win11 不会把新装程序自动固定到首屏，且显示名是中文「暇客」（「所有应用」里按拼音 xia 排），搜英文 `xiake` 未必命中 —— 这才是「找不到」的原因，不是没建。

---

## 消息排队：忙碌时发送走内核 session.inbox（2026-12-13，随 v1.9.0 发布）

**背景**：内核 v2 早就带了 `session.inbox`（`prompt` 的 `delivery`、`inbox.list/cancel`、`session.inbox.*` 事件），界面这边一直没接：忙碌时 `MessageInput` 的提交守卫直接 `return`、textarea 还带 `disabled`，用户要么干等、要么按停止 —— 消息就丢了。本轮按「内核已有、界面缺」的薄接入原则补上。

**行为**：忙碌时发送不再被丢，带 `delivery:'queue'` 进内核队列；当前这一轮跑完，内核自动把排队消息作为新一轮发出；输入框上方显示「排队中 N 条 · 当前回答结束后自动发送」，每条可单独取消。

**改动**：

- 主进程：`engine:session:prompt` 透传 `delivery`（只放行 `queue` / `steer`）；新增 `engine:session:inbox:list`（列表档 `requireHostForList`：不主动起宿主、失败抛错让渲染层保留旧值，沿用 17 / 22 口径）与 `engine:session:inbox:cancel`（宿主不在回 `{ok:false}`）
- 引擎：排队发送不推进 `turnSentAt`、不起轮询，`catch` 也不回滚轮次状态；`dispatch` 收到 `session.status busy` 且当前不在轮询就重新起拍 —— 排队消息送达、定时任务、别的客户端发起的轮次都能回放内容
- 归一化 `src/lib/engine/inbox.ts`：`{type, payload}` → `InboxItem`（合成类给固定文案、无 id 丢弃），列表与事件共用
- store：`sessionInbox` + `refreshInbox`（宿主没就绪保留旧值、非 Agent 模式清残留）+ `cancelInboxItem`（失败写 `lastError`）；`sseHandlers` 接 `enqueued` / `delivered` / `cancelled` / `delivery.changed`
- 界面：忙碌时不再 disable textarea、停止键与发送键并列、提示改「Enter 排队发送」、新增 `QueuedMessages` 排队条

**真机验证**（dev 实例 + `deepseek/deepseek-flash` 制造 40 秒忙碌轮）：

| 路径 | 结果 |
| --- | --- |
| 忙碌发送 | `delivery=queue`、`inbox list raw=1`，排队条出现 |
| 自动投递 | 这一轮工具跑完后排队消息作为新一轮自动发出，条自行消失 |
| 单条取消 | 点 × 后条消失，且这轮结束后该消息没有被投递 |

移除探针后的最终构建又跑了一轮「入队 + 取消」，结果一致。typecheck 0 错、lint 0 error / 142 warnings、vitest 363 passed / 2 skipped（较改动前 +23 例）。

**两个真机才暴露的点**：① textarea 带 `disabled={isBusy}`，忙时打不了字 —— 排队入口等于不存在（已删掉该属性）；② 排队条约 3 秒才出现，探针实测内核 `prompt` 收下排队消息就要 2.4–3.3 秒（`session.inbox.enqueued` 与 prompt 返回同一毫秒），普通发送同样 2.4–2.9 秒，属内核 admission 延迟，不在本轮范围。

**下一项**：检查点回滚（`session.revert.stage/commit/clear`）见下一节。

## 检查点回滚 + 停止后排队文案（2026-12-13，随 v1.9.0 发布）

**背景**：内核 v2 有 `session.revert.stage/clear/commit`（回滚到某条用户消息之前：先标记回滚点，确认后删掉这条及之后的对话，可选连带恢复文件），界面完全没有入口。另一处是上一轮遗留的文案 bug —— 排队消息在用户点「停止」后不会立刻发（内核只在正常收尾时排空 inbox），排队条却仍写「当前回答结束后自动发送」。

**行为**：悬停用户消息出现「回滚」→ 内核标记回滚点 → 消息列表立刻截断到这条之前，输入框上方出现回滚条（撤销 / 确认删除；确认要两步，因为 commit 会连边界那条一起删）。点「停止」后排队条改成「本轮已停止，下一次回答结束后发送」，下次正常发送时复位。

**改动**：

- 主进程：`engine:session:revert:stage|clear|commit` 三个 handler，走用户动作档 `requireHost()`（点一下就要结果）；`electron/preload.cjs` 与 `src/lib/ipc.ts` 各补三个桥 / 类型
- 引擎：`stageRevert` / `clearRevert` / `commitRevert`；归一化 `src/lib/engine/revert.ts` 把 `SessionRevert` 收敛成 `{ messageID, fileCount }`（没有 messageID 的载荷直接丢弃）
- 类型：`xiakeTypes.ts` 的 `SessionInfo.revert` 扩展 + 新 `RevertState`
- store：`sessionRevert` + 三个 action（失败写 `lastError`；commit 成功后 `loadMessages`）；`loadSessions` 从 `s.revert` 派生（重启 / 切会话恢复）；`initSSE` 在 `session.revert.committed` 后按需重载消息；`sseHandlers` 接 `staged / cleared / committed`（后两条复用同一归约），删会话时清 `sessionRevert` 与 `inboxPaused`
- 界面：新增 `RevertBar.tsx`；`MessageInput` 挂载（排在排队条之上）；`MessageBubble` 用户消息时间戳旁的悬停按钮（懒读 store 保住 memo、忙时禁用）；`MessageList` 按边界截断（在 `groupTurns` 之前）
- 停止态：`chatStore.inboxPaused` + `QueuedMessages` 文案切换（见陷阱 35）

**真机验证**（dev 实例，`deepseek/deepseek-flash` 制造忙碌轮）：

| 路径 | 结果 |
| --- | --- |
| 回滚标记 | 列表截断到该条之前，回滚条出现（文件数 0 时不提「连带恢复」） |
| 撤销 | 回滚条消失，消息全部回来 |
| 确认删除 | 按钮先变「再点一次确认」，再点后消息从内核删除（切走再切回只剩边界前的内容） |
| 发送自动 commit | 标记后直接发新消息：旧消息消失、回滚条自动收起、新一轮开跑 |
| 停止后文案 | 队列非空时显示「本轮已停止，下一次回答结束后发送」；再发新消息后复位成「当前回答结束后自动发送」 |

自检：typecheck 0 错、lint 0 error / 151 warnings、vitest 380 passed / 2 skipped（25 文件，较改动前 +17 例）、`npm run build` 通过。

**验证方法上的两个坑（下次别重复）**：① 这台机器上真实光标到不了窗口右侧 / 底部（窗口 1602×1202、屏幕 1920×1080），`SetCursorPos` 会被裁进屏幕内；点不到的元素改用无障碍树拿 `element_token` 直接点 —— 合成点击下 CSS `group-hover` 不会亮，靠 hover 找按钮会一直「看不见」。② 窗口比屏幕高时，底部那排（停止键）在屏幕外，先把窗口上移再点。

---

## v1.9.0 发布（2026-12-13）

**内容**：相对 v1.8.4 的 5 个提交 —— `9bb5bff` / `5947d59`（消息排队走内核 `session.inbox`）、`476f597` / `855d5bd`（检查点回滚 + 停止后排队文案）、`3662371`（表单方案 `FORM-PLAN.md`）。

**发版方式与 v1.8.4 不同**：v1.8.4 是本机打包 + 安装 + 事后核对；这次直接走 CI 构建发版，本机没有重装线上包。`chore: 发布 v1.9.0`（`7d8d689`）只动 `package.json` / `package-lock.json` 根版本两处（`npm version 1.9.0 --no-git-tag-version`），tag 注解写明三块功能，先推码云再推 GitHub。

| 步骤 | 结果 |
| --- | --- |
| 版本号 1.8.4 → 1.9.0 | 只改两个版本文件的根版本两处（依赖里的同名版本不动） |
| 推 main | 码云一次成功；GitHub 前两次 `Recv failure: Connection was reset`，第三次带 `-c http.postBuffer=524288000` 成功（本机网络抖动，不是仓库问题） |
| CI 质量门 | `CI` / `49118314291`（main）✅ |
| 三平台构建 | `Build & Release` / `49118322223`（tag）✅：quality / windows / macos(arm64) / macos(x64) / linux 五个作业全绿，`publishedAt 2026-12-13T14:06:01Z` |
| 码云发布页 | `Gitee Release` / `49118322112` ✅（沿用「只同步发布页与源码归档」口径，不含二进制） |

**GitHub Release v1.9.0**：`draft=false` / `prerelease=false`，9 个资产全部 `state=uploaded`：

| 资产 | 字节 | 约 |
| --- | --- | --- |
| Xiake-Setup-1.9.0-win-x64.exe | 108913856 | 104MB |
| Xiake-1.9.0-linux-amd64.deb | 105416928 | 101MB |
| Xiake-1.9.0-linux-x64.tar.xz | 92029608 | 88MB |
| Xiake-1.9.0-linux-x86_64.AppImage | 129979612 | 124MB |
| Xiake-1.9.0-mac-arm64.dmg | 123998345 | 118MB |
| Xiake-1.9.0-mac-arm64.tar.xz | 83837400 | 80MB |
| Xiake-1.9.0-mac-x64.dmg | 128203540 | 122MB |
| Xiake-1.9.0-mac-x64.tar.xz | 91213332 | 87MB |
| latest.yml | 355 | 自动更新清单 |

- **自动更新链路对得上**：`latest.yml` 是 `version: 1.9.0` / `size: 108913856`，与安装包资产**完全一致**，`path` / `url` 都指向 `Xiake-Setup-1.9.0-win-x64.exe`
- **体积与 v1.8.4 持平**：各平台差在 ±0.1MB 内，依赖分区没动
- **README 下载表**：徽章、版本历史、制品表 4 行、码云说明共 6 处 `1.8.4` 在发布后补的 docs 提交里改指 v1.9.0，文件名与实际资产一一对应

**没验的**：macOS / Linux 制品没在本机装过（沿用历史口径）；线上 Windows 包也没在本机重装 —— 本轮只核到「构建绿 + 资产齐全 + `latest.yml` 对得上」，真机验收用的是 dev 实例（见上一节两张表）。

---

## 审计缺陷修复（2026-12-14，随 v1.9.1 发布）

**背景**：一轮代码审计发现 17 个文件里的存量缺陷，提交 `43081be`（`fix: 修一批审计发现的缺陷（设置页 Key / 参数面板 / 技能路径穿越等）`），无新功能面。

**改动**：

- **设置页 Provider**（`src/views/SettingsView/index.tsx`）：`ProviderCard` 的 API Key 改本地 `draft`，只在失焦 / 回车提交（原来 `onChange` 每敲一字符就写 `opencode.jsonc` + 重启宿主 + 拉模型列表）；`ProvidersTab` 等 Key 与参数都读回（`loaded`）后才渲染卡片；自定义 Provider 新增模型 ID 输入并把 baseURL / 模型条目经 `syncConfig` 同步进 `opencode.jsonc`（原来只写 apiKey）
- **配置同步**（`electron/services/opencodeConfig.cjs`）：清空 `baseURL` / `limit` 时面板传 `undefined`，`planConfig` 改用 `hasOwnProperty` 按键存在判定摘除（原 `!== undefined` 永远不成立）
- **技能路径穿越**（`electron/services/files.cjs`、`src/views/SkillsView/index.tsx`）：`skillDirFor` 拒绝分隔符 / `..` / Windows 非法字符，`path.resolve` 后必须仍在 skills 目录内；非法名称抛错由视图 catch 弹 toast
- **会话状态与队列**（`src/stores/chatStore.ts`、`src/stores/chatFlow.ts`、`src/stores/sseHandlers.ts`、`ChatToolsMenu.tsx`、`CommandPalette.tsx`、`MessageBubble.tsx`）：压缩上下文 / 内核命令失败恢复 idle；排队消息 admission 窗口内按停止仍标「已停止」（`pendingQueuedSends` 在途计数）；队列被事件清空时同步清 `inboxPaused`；空列表 `refreshInbox` 先清标记再走 `same` 短路；`session.revert.committed` 的消息重载移出 `if(update)`；`deleteSession` 清 `inboxPaused` / `sessionRevert` / `sessionErrors`；失败引导卡在下一轮 busy 时不再隐藏；多处 `lastError` 同步清 `lastErrorInfo`
- **定时任务**（`src/views/AutomationsView/index.tsx`）：编辑任务沿用原落点会话 `targetSession`
- **安全**（`electron/main.cjs`）：协议前缀校验带 `path.sep`（挡住 `xiake-evil` 这类兄弟目录）；`will-navigate` 仅开发态放行 `localhost:5173`
- **单测**（+8 例）：`electron/services/files.test.cjs`、`electron/services/opencodeConfig.test.cjs`、`src/stores/chatStore.test.ts`、`src/stores/sseHandlers.test.ts`

**验证**：typecheck 0 错 / lint 0 error（155 warnings）/ vitest 26 文件 388 passed、2 skipped。把 5 个生产文件回退到 `43081be^` 后跑目标单测：6 个新增用例变红（files 2 / opencodeConfig 1 / chatStore 3），符合预期；**`sseHandlers.test.ts` 的新增用例回退后仍绿** —— 断言只检查 handler 返回的 partial 里无 `inboxPaused`（回退版本就不返回该字段），未锁住行为，待补强为合并 state 后再断言。

**真机验证**（`VITE_DEV_SERVER_URL=http://localhost:5173 npm run electron:dev`；写操作在隔离的临时 `HOME/USERPROFILE` 下，未动真实 `~/.xiake` 与 `~/.config/opencode`）：

| 路径 | 结果 |
| --- | --- |
| Provider 卡片加载 | 加载完成后正常渲染，无空初值闪烁 |
| Key 失焦 / 回车提交 | 键入 12 字符期间无配置写入、无宿主重启；回车后写入 `provider.openai.options.apiKey` 并重启 1 次 |
| Endpoint 清空 | 写入 `https://example.test/v1` 生效；清空失焦后配置 `baseURL` 被摘除（验证 `undefined` 按键存在判定跨 IPC 生效） |
| 参数重挂载回填 | 保存 `https://readback.test/v1` 后切走再切回 Provider 页，Endpoint 输入框正确显示已保存值 |
| 自定义 Provider | 填名称 / Endpoint / 模型 ID `model-a, model-b` 添加后，`opencode.jsonc` 生成 `custom_e2e_local`（npm / baseURL / apiKey / 两个模型条目） |
| 技能路径穿越 | frontmatter `name: ../xiake-evil-test` 保存报「技能名称非法」toast，编辑器保持打开，目录外与 skills 下均未落盘 |
| 定时任务编辑 | 打开现有任务编辑框显示「发到原会话 ses_db7e」，未保存即取消 |

**顺带观察**：`npm run electron:dev` 脚本未设置 `NODE_ENV=development` / `VITE_DEV_SERVER_URL`，直接跑会加载 `dist/` 而非 Vite dev server；测试时手动加 `VITE_DEV_SERVER_URL` 才加载当前源码，属既有脚本问题（本次未改）。

---

## v1.9.1 发布（2026-12-14）

**内容**：相对 v1.9.0 的 3 个提交 —— `43081be`（审计缺陷修复）、`9ae8125`（文档：版本历史 / 修复记录 / 陷阱 35 补强 + 新增陷阱 36）、`a1ad586`（`chore: 发布 v1.9.1`，仅改 `package.json` / `package-lock.json` 根版本两处）。tag `v1.9.1` 指向 `a1ad586`。

**本机打包与安装（D:\Xiake）**：

| 步骤 | 结果 |
| --- | --- |
| 质量门 | typecheck 0 错 / lint 0 error（155 warnings）/ vitest 26 文件 388 passed、2 skipped；`npm run electron:build:win` exit 0 |
| 本地安装包 | `release\Xiake-Setup-1.9.1-win-x64.exe`（108,927,356 字节，SHA256 `40a5c52d…`）+ blockmap；`win-unpacked\xiake.exe` ProductVersion 1.9.1.0；`latest.yml` version 1.9.1 / size 108927356 |
| 升级安装 | 旧卸载器 `/S` exit 0 → 新安装器 `/S /D=D:\Xiake` exit 0；`D:\Xiake\xiake.exe` ProductVersion 1.9.1.0；注册表「暇客 1.9.1」；`resources\app.asar` SHA256 `a928ff2c…` 与 `release\win-unpacked` 一致 |
| 启动冒烟 | 4 个 xiake.exe 进程；日志 `loading production URL: xiake-app://app/dist/index.html`、`page did-finish-load`、`window ready-to-show`、`OpenCode host created in 400ms`，无白屏 |

**发版推送与码云 workflow 修复**：

- `main` 先推码云一次成功；GitHub 网络抖动（连接重置 / 超时），改用 `-c http.version=HTTP/1.1 -c http.postBuffer=524288000` 后成功。`v1.9.1` tag 推 GitHub 触发 `Build & Release`（`49321348828`）与 `Gitee Release`（首次 `49321349400` 失败）。
- **码云建标签 workflow 连续踩两个坑（已修）**：① `POST /repos/{owner}/{repo}/tags` 请求体字段是 `refs`（复数）与 `tag_message`，原 workflow 写 `ref` / `message` → 一直报 `{"messages":["refs is missing"]}`；v1.8.1 时误判成「ref 要完整路径」，但因当时手动推 tag 绕过后重跑走的是「标签已存在」分支，创建分支从未实测。② 修正请求字段后标签实际创建成功，但响应是 `{"name":"v1.9.1","commit":{"sha":...}}`、没有 `tag_name`，workflow 用 `.tag_name` 校验又报失败，且多余的 branches/main SHA 查询遇到 DNS 抖动。改为校验 `.name` 并去掉多余查询（`8f9431d` / `531b612`）。重跑 `Gitee Release` run `49322676459` success，码云发布页 id `1453508` 已同步（只有源码归档，无二进制）。
- Gitee 侧 tag 由前一次失败 run 创建于码云 main `8f9431d`（比 release commit `a1ad586` 多一个 workflow 修正提交）；GitHub 侧 tag 指向 `a1ad586`。

**发布结果核对（2026-12-14 16:27Z 北京时间 12-15 00:27）**：

- **Build & Release**：`49321348828`（attempt 4）success —— quality / linux / windows / macos(arm64) / macos(x64) / github-release 全绿。macOS runner 排队紧张，x64 job 前两次排队在 15 分钟队列上限时被取消（attempt 1 两个 macOS job 都取消；attempt 2 arm64 成功、x64 取消；attempt 3 x64 仍排队取消；attempt 4 x64 在 16:21 被分配 runner 后成功）
- **GitHub Release v1.9.1**：`draft=false` / `prerelease=false`，`published_at 2026-12-14T16:27:50Z`，9 个资产全部 `state=uploaded`：

| 资产 | 字节 | 约 |
| --- | --- | --- |
| Xiake-Setup-1.9.1-win-x64.exe | 108914712 | 104MB |
| Xiake-1.9.1-linux-amd64.deb | 105420052 | 101MB |
| Xiake-1.9.1-linux-x64.tar.xz | 92037256 | 88MB |
| Xiake-1.9.1-linux-x86_64.AppImage | 129979648 | 124MB |
| Xiake-1.9.1-mac-arm64.dmg | 123997846 | 118MB |
| Xiake-1.9.1-mac-arm64.tar.xz | 83840984 | 80MB |
| Xiake-1.9.1-mac-x64.dmg | 128203917 | 122MB |
| Xiake-1.9.1-mac-x64.tar.xz | 91210332 | 87MB |
| latest.yml | 355 | 自动更新清单 |

- **自动更新链路对得上**：`latest.yml` 是 `version: 1.9.1` / `size: 108914712`，与线上 Windows 资产大小**完全一致**，`path` / `url` 都指向 `Xiake-Setup-1.9.1-win-x64.exe`
- **CI（main）**：`49321332423` / `49321595858` / `49322669304` 全 success（对应 a1ad586 / 8f9431d / 531b612）
- **码云发布页**：`Gitee Release` run `49322676459` success，release id `1453508`，正文指向 GitHub Release v1.9.1，只有源码归档无二进制
- 本地编译包（108,927,356 字节）与线上 Windows 资产（108,914,712 字节）差 12.6KB，属时间戳 / 签名差异，同一提交 `a1ad586`；本机安装的是本地编译包，SHA256 与 `release\win-unpacked` 一致







---

## 提问表单（session.form / question 工具）+ 三处收尾修复（2026-12-20，未发版）

**背景**：逐项复核 v1.9.1 之后遗留的几条问题，确认三条真问题并全部修掉：① 内核 `question` 工具没接入界面（见 `FORM-PLAN.md` 方案与陷阱 37）；② v1.9.1 新增的 `sseHandlers` 回归用例锁不住行为；③ `npm run electron:dev` 不加载 Vite dev server。另清了几处文档漂移。

**改动**：

- **提问表单**（`src/lib/engine/form.ts`、`electron/services/opencodeHost.cjs`、`electron/preload.cjs`、`src/lib/ipc.ts`、`src/lib/engine/{types,opencodev2}.ts`、`src/stores/{chatStore,sseHandlers}.ts`、新增 `src/views/ChatView/FormPanel.tsx`、`MessageInput.tsx`、`PermissionDialog.tsx`）：按 `FORM-PLAN.md` 方案 A 落地 —— 四个 IPC（list 走列表刷新档，get / reply / cancel 走用户动作档）、`sessionForms` 状态与 `refreshForms / replyForm / cancelForm`、`form.created / replied / cancelled` 事件归约、输入框上方表单卡（单选 / 多选 / 自由输入 / boolean / 数字 / external 链接，`when` 联动与客户端校验）。细节与口径见 `FORM-PLAN.md` §9 与 CLAUDE.md 陷阱 37。
- **回归用例补强**（`src/stores/sseHandlers.test.ts`）：`队列最后一条被事件移除时顺带清掉「已停止」标记` 原先断言 `r?.inboxPaused?.[SID]` —— 旧实现根本不返回该字段，可选链恒得 undefined，回退到 `43081be^` 仍绿。改为合并 state 后再断言；临时拿掉 `handleInboxRemoved` 的清标记分支验证变红（收到 `true`、期望 `undefined`），恢复后绿。
- **`electron:dev` 修复**（`scripts/electron-dev.cjs`、`package.json`）：原来 `concurrently "vite" "wait-on ... && electron ."` 没设 `NODE_ENV` / `VITE_DEV_SERVER_URL`，main.cjs 的 dev 判定永远为假 → 加载旧的 `xiake-app://app/dist/index.html`（Vite 热更新不生效）。新增 `scripts/electron-dev.cjs`（spawn electron 前设 `NODE_ENV=development` / `VITE_DEV_SERVER_URL=http://localhost:5173`，避免新增 cross-env 依赖）。注：若 5173 已被别的进程占用，`wait-on` 会误判就绪、vite 退到 5174 —— 属环境冲突，不是脚本问题。
- **文档**：`CLAUDE.md` / `AGENTS.md`（两份保持字节一致）的 `PROJECT.md` 大小（92KB → 约 220KB）与陷阱 37；`FORM-PLAN.md` 状态改「已实现」并补 §9 落地记录；`FEATURE-GAP-PLAN.md` 状态行按已落地项更新。

**验证**：typecheck 0 错；lint 0 error / 163 warnings；vitest 27 文件 436 passed / 2 skipped（较改动前 +48 例）；`npm run build` 通过；`scripts/electron-dev.cjs` 经 spawn 探针确认向子进程传入 `NODE_ENV=development` / `VITE_DEV_SERVER_URL=http://localhost:5173`。

**未做**：`question` 工具的真机验证（需要模型实际调用才会触发；本次未起模型会话）；`question` 是否真的会弹权限卡待真机复核（`PermissionDialog` 已补中文标签与图标）。

---

## 全量代码审计修复与二次复审补强（2026-12-23，未发版）

**背景**：对 v1.9.1 + `e85bd8d` 做全量代码审计（主进程 / 引擎状态机 / 视图交互三条线并行排查）并在首轮提交（`9431f8d`）后做红队二次复审，集中清理安全漏洞、配置写入锁死、长会话截断、异步竞态与交互失效等缺陷。

**第一轮修复（提交 `9431f8d`，60 文件）**：

- **主进程安全与配置**（`electron/main.cjs`、`electron/services/{opencodeHost,opencodeConfig,mcpConfig,secret,files,database}.cjs`、`package.json`）：
  - `setWindowOpenHandler` 加 `http:`/`https:`/`mailto:` 协议白名单；`xiake-app://` 收窄至 `dist/` 并先 `decodeURIComponent`；`VITE_DEV_SERVER_URL` 与 `will-navigate` 按 `origin` 严格比对；
  - `initLogFile()` 为 `createWriteStream` 绑 `.on('error')` 并在只读安装目录回退 `userData/logs`，安全序列化防循环引用；`updater:check` 改判 `result?.isUpdateAvailable`；`extraResources` 补 `icon.png` 且非 Windows 优先 `.png`；`electron:build` 补 `build-sdk-bundle.cjs`；
  - `mcpConfig` 空/不存在配置归一化为 `'{}'`、改进程+随机临时文件原子写、支持混合形态删扁平项；`opencodeConfig` 用键序无关 `deepEqual` 替代 `JSON.stringify` 复核、记账延至 `atomicWrite` 成功后提交、自定义模型 ID 补 `.trim()`；`secret` 新增 `getAllApiKeysWithStatus()` 防解密失败误删磁盘托管 Key；
  - `opencodeHost` 长会话全量 `engine:session:messages` 按 `cursor.next` 翻页（`limit: 200` + 去重）；修复 `hostStarting`/`stopHost`/事件泵自愈竞态与停机空转 60s；`files.cjs` 兼容 Windows CRLF 与默认技能名删除并加 `readAsDataUrl` 20MB 校验；`database.cjs` 复制迁移改走临时目录原子改名、DB+WAL 改名失败回滚。
- **引擎、表单与状态机**（`src/lib/{markdown,directChat,freeModelState,errorTranslate,modelParams,fileUrl,attachments,api}.ts`、`src/lib/engine/{form,opencodev2,v2message}.ts`、`src/stores/*.ts`）：
  - `markdown.ts` 给安全协议链接补 `target="_blank" rel="noopener noreferrer"`（修复 Electron 下所有 Markdown 外链点不动）；`form.ts` 补齐 `external` 协议白名单、多级 `when` 级联、空串/空数组视作未填、非必填空 `multiselect` 跳过 `minItems`、`external` 强制 `true` 与 IPC 错误归类；
  - `opencodev2` 用 `inFlightTurns` 防止 `busy` 覆写 `turnSentAt`/擦除 `turnDone`、轮询超时补 `emitIdle`、删会话/断连中止轮询、`compactSession` 补轮询、`fingerprint` 补 `metadata`/`time`、`v2message` 缺省时间改 `0`；
  - `chatStore` / `chatFlow` / `sseHandlers`：`loadMessages` 跳过 `ephemeral-` 与断连态并补 `seq`；`AbortController` 按会话隔离；`loadSessions` / `loadProjects` / `refreshInbox` / `refreshForms` 与各业务 store 补 `seq` / 并发锁；`connectToServer` 单飞复用；`deleteSession` 先删内核再改本地并清附件/diff；`directChat` 补 `PROVIDER_TEMPLATES` 与 SSE 尾块 flush；`errorTranslate` 补 `/free-limit/i`；`fileUrl` 修 Windows UNC 编码；`attachments` 收紧图片 MIME 白名单。
- **视图与交互**（`src/App.tsx`、`src/views/**`、`src/components/**`）：
  - 新增全局/视图级 `ViewErrorBoundary`；`ConversationList` 用自定义 `Modal` 替换 Electron 不支持的 `window.prompt()`；
  - 修复 `MemoryView` 点击当前 Tab 永久转圈与加载中 `Ctrl+S` 串写、`KernelTab` 保存失败清空草稿、全站 `Enter` 缺 IME 组字拦截、`MessageBubble` 漏订阅外观开关、`ModelPicker` 过期闭包与 StrictMode 重试失效、`SettingsView` 自定义模型漏参数/中文 Provider ID 碰撞/空行误删、`CommandPalette` 离线锁死空缓存与 `Esc` 行为、`Sidebar` 跨视图新建对话丢事件、`ContextMenu` 视口裁剪、各弹窗缺 `try/finally` 等。

**第二轮红队复审补强（29 文件）**：

- **主进程补强**：`exitApp()` 已下载更新安装加 1500ms 硬退兜底与 `error` 退出（跳过 macOS 冲突路径），`updater:install` 改为先 `await cleanupAll()` 再装包；修正 `opencodeHost.cjs` 开发态日志路径误落 `electron/` 的回归并补打包态只读回退，`package.json` 排除 `!electron/**/*.log`；`ensureHost()` 自动重跑被作废的 `superseded` 启动，事件泵自愈接入 `restartHostSerialized()` 并用 `restartingCount` 覆盖停机窗口；`readKeysWithStatus()` 读库异常中止同步绝不删盘 Key；`engine:session:messages` 全量读取改走 `requireHostForList()` 防重启期返空清空当前聊天；`mcpConfig` 混合形态补 `saveServer` 就地更新扁平项与同名并存一并删除；`files.cjs` 剥离 frontmatter `name` 外层引号并允许删除含引号/冒号的有效技能名；`opencodeConfig` 补 `Number.isFinite` 校验与 `writeText` 键序无关 `deepEqual`；`zenCatalog` `fetch` 加 10s 超时，`mainWindow` 补 `closed` 置空与 `!isDestroyed()` 守卫。
- **渲染层补强**：修复 4 个 Store（`pluginsStore` / `automationsStore` / `jobsStore` / `usageStore`）因 `!silent` 与 `seq` 耦合导致的 `loading` 卡死；`FormPanel` `MultiSelect` 改为正交独立 state 修复吞勾选；`ConversationList` 将 `ProjectPicker` / 重命名 `Modal` 提到早退前渲染，修复折叠态跨视图新建对话被吞；`markdown.ts` 移除 `ADD_ATTR: ['target']` 并在 hook 中先剥离所有原始 `target`；`opencodev2` 新非排队轮次强制重启轮询清掉上一轮 4.5s `graceDeadline`；`chatFlow`/`chatStore` 支持内核恢复后在 `ephemeral-` 会话自动建真实会话、删除 `ephemeral-` 跳过内核、迁移 `'__pending__'` `AbortController`、`cancelForm` 补 `refreshFormsSeq`、`renameSession` 失败 rethrow；`CustomProviderCard` 补 `enabled: true` 且 `directChat` 判 `enabled !== false`；`UsageTab` 改为 `raw / 100`（内核 schema 恒为 0–100）；`KernelTab` 用 `rawDirtyRef` 覆盖全部 4 处回读；`MemoryView` 切 Tab 同步置 `loading` 且读错禁保存防覆写；`SkillsView` 兼容内核 `path` 与首个 frontmatter 块；`CommandPalette` `Esc` 补 IME 拦截与子页实时派生；`ModelPicker` 补判 `modelPickedByUser` 变更；`App` 错误边界补写日志、重连补拉当前会话数据。
- **文档同步**：`AGENTS.md` / `CLAUDE.md`（保持字节一致）更新陷阱 1 / 3 / 6 / 9 / 19 / 22 / 37 并新增陷阱 38；`FORM-PLAN.md` §9 补记审计补强；`PROJECT.md` 补记本轮完整改动与验证。

**验证**：`npm run typecheck` 0 错；`npm run lint` 0 error；`npm run test` 27/27 文件 **451 passed | 2 skipped**（较 `e85bd8d` 新增 15 条回归单测）；`npm run build`（Vite 生产构建）通过。

**未做**：全量 GUI 真机回归（待启动 `npm run electron:dev` 或打包后手工抽测重点路径：重命名弹窗、Markdown 外链、MCP 首次添加、长会话历史加载、提问表单多选）。


---

## 第三轮全量体检与修复（2026-12-23）

在 `9431f8d`（全量审计）与 `0089e1d`（二次红队复审）基础上，逐行复核工程基线、主进程、引擎状态机、全视图与 CI 配置，修掉以下经源码与 SDK 核实的存量缺陷：

- **启动期错误捕获与主进程安全**（`public/error-catcher.js`、`src/main.tsx`、`electron/main.cjs`、`electron/preload.cjs`、`src/lib/ipc.ts`、`electron/services/secret.cjs`、`electron/services/opencodeHost.cjs`）：
  - `error-catcher.js` 改为仅限启动期生效且只拦截 `SCRIPT`/`LINK` 加载失败，React 挂载后由 `main.tsx` 调用 `__XIAKE_DISARM_ERROR_CATCHER__()` 撤除全局捕获监听与定时器（修复生产环境 CSP `img-src` 拦截聊天 Markdown 外链图片时全屏血红报错锁死应用的严重隐患）；
  - `main.cjs` 新增 `updater:status` IPC（`preload.cjs` / `ipc.ts` 同步暴露）供懒挂载的关于页同步后台自动更新进度/已下载状态；`cleanupAll()` 末尾刷出并关闭 `logStream`（150ms 上限兜底）；`dialog.showOpenDialog` 在无窗口态走单参重载；更新退出提示文案移除已下线的「终端」；
  - `secret.cjs` 的 `getAllApiKeysWithStatus()` 改为严格读取（`apiKeys.encrypted` JSON 损坏时抛错中止配置同步，绝不清空磁盘托管 Key）；
  - `opencodeHost.cjs` 的 `requireHostForList()` 同步覆盖 `restartingCount > 0`（`stopHost()` 2s 停机窗口）与 `superseded` 启动重试（总预算 5s，仍不主动拉起宿主），`restartHostSerialized()` 返回真实的 `ensureHost().ok`。
- **引擎、直连与状态机**（`src/lib/engine/opencodev2.ts`、`src/lib/api.ts`、`src/lib/errorTranslate.ts`、`src/lib/directChat.ts`、`src/stores/chatStore.ts`、`src/stores/automationsStore.ts`）：
  - `opencodev2` 追踪 `pollInGrace`，排队消息在上一轮刚进入收尾/宽限期时紧接送达（`session.status: busy`）强制重启新一代轮询并推进 `turnSentAt`，不再被旧 `idleRow` / 旧宽限期提前置空闲吞掉整轮回复；
  - `api.ts` 的 `connectToServer` 改为订阅连接结果，宿主明确启动失败立即返回而非盲等 20s；
  - `errorTranslate.ts` 收窄 `QUOTA_EXHAUSTED_PATTERNS`，避免带 `resets in ...` 的付费限流误判为「免费额度暂时用完」；
  - `directChat.ts` 默认模型改从 `PROVIDER_TEMPLATES` 单一事实源派生（去除过期的 `gpt-4o` / `claude-sonnet-4-6`），并支持读取 `modelParams` 中用户自定义的 `baseURL`；
  - `chatStore.ts`：`createSession` 按 `id` 去重、`deleteSession` 失败写 `lastError`、`stageRevert`/`clearRevert`/`commitRevert`/`setSessionArchived`/`moveSessionToProject` 拦截 `ephemeral-` 会话；
  - `automationsStore.ts` / `AutomationsView`：创建定时任务彻底剥离 `ephemeral-` 假会话 ID 并保留原任务 `sessionID`。
- **视图、交互与 CI**（`src/views/**`、`src/components/**`、`.github/workflows/**`）：
  - `SkillsView`：下载链接强制校验 `http:`/`https:` 协议白名单与 1MB 体积上限；内置技能分类与详情路径兼容内核 `SkillInfo.path`；补 `loadSeqRef` 并发守卫；
  - `ContextUsageBar` + `toolMeta.sumTokenInfo()`：兼容 v2 `TokenUsageInfo`（无 `total`，分项求和）并按 `sessionRevert` 截断；
  - `TodoPanel`：按 `sessionRevert` 截断并兼容 `todo_write` 工具名；
  - `MessageInput` / `MessageBubble` / `ChatToolsMenu` / `CommandPalette` / `SessionDiffModal` / `PermissionsModal`：全入口拦截 `ephemeral-` 离线会话；修复 `MessageInput` 忙碌切换时拖放遮罩卡死与 `@` 技能词边界匹配；`CommandPalette` 清理 4 条冗余 `eslint-disable` 并允许空子页钻取；
  - `SettingsView`：新增已保存自定义 Provider 卡片列表（查看 / 改 Key / 删除），清理未使用常量与 hooks 顺序警告；`AboutTab` 挂载同步 `updater.status()`；`PermissionsTab` 补 `seq` 守卫与 `finally` 无条件回读；`FormPanel` 数字输入改用字符串草稿防吞尾零；`McpView` 全局 `busyName` 防并发串写；`UsageTab` / `ModelPicker` / `AppearanceTab` / `MemoryView` / `ImageGenDialog` 补齐文案一致性、跳转行偏移、读错重试与生成中关闭保护；
  - `.github/workflows/release.yml` 补传 `**/*.blockmap` 恢复 Windows 差分更新；`gitee-release.yml` 改 `jq -nc` 构体并补翻页查询。

---

## v1.10.0 发布（2026-12-23）

**内容**：合并自 v1.9.1 以来的全部功能与三轮全量审计修复 —— 提问表单（`session.form` / `question` 工具）、自定义 Provider 完整管理、三轮安全与状态机全面加固及 CI 差分更新修复。

**验证**：`npm run typecheck` 0 错；`npm run lint` 0 error；`npm run test` 27/27 文件 **455 passed | 2 skipped**；`npm run build` 通过；`AGENTS.md` 与 `CLAUDE.md` 字节一致。

---

## v1.11.0 发布（2026-12-30）

**内容**：
- **SDK 升级与 bundle 压缩**（`c560e3e`）：`@opencode/sdk` 2.4.5 → `2.7.0`；`scripts/build-sdk-bundle.cjs` 升 `target: 'node24'` 并开启 `minifyWhitespace + minifySyntax`（保留标识符维持堆栈可读），`opencode-dist/sdk.mjs` 从 2.7.0 未压缩 24.62 MB 降到 17.71 MB，Node 24 与真机 Electron 45 启动实测 ~400ms。
- **主进程按域拆分 + MCP 运行时管理 + 原生剪贴板**（`7e4ccf8`）：1,529 行 `electron/services/opencodeHost.cjs` 拆出 `electron/services/host/{sessionIpc,configIpc,extensionsIpc}.cjs`；接入 SDK 2.7.0 `mcp.list` / `mcp.resource.catalog` / `experimental.mcp.connect|disconnect`，`McpView` 支持实时状态灯、报错详情、单服重连/断开、资源与模板展开查看以及 `mcp.status.changed` / `mcp.resources.changed` 事件自动刷新；新增 `native:writeClipboard` IPC 规避 Electron 失焦时 `navigator.clipboard` 的 `NotAllowedError`。
- **聊天渲染与交互提速 + React 19 Lint 清理**（`74902c7`）：`Disclosure` 新增 `unmountOnClose`，`ToolCallCard` / `TurnActivity` / `ReasoningBlock` 折叠态懒挂载且收起卸载；`markdown.ts` 懒加载 chunk 接入轻量 `highlight.js/lib/core`（20 种常用语言）与代码块语言头 + 一键复制按钮（事件委托严格兼容 CSP）；`MessageList` 历史轮次加 `content-visibility: auto`；`opencodev2.ts` 的 `fingerprint()` 改用无分配递归哈希 `hashValue`；清零全部 29 条非 `any` 的 React 19 / Hooks / Fast Refresh lint 警告。

**验证**：`npm run typecheck` 0 错；`npm run lint` 0 error（137 warnings 全部为 `no-explicit-any`，非 `any` 警告 0）；`npm run test` 27/27 文件 **459 passed | 2 skipped**；`npm run build` 与真机 Electron 45 CDP 端到端全视图巡检通过；`AGENTS.md` 与 `CLAUDE.md` 字节一致。
