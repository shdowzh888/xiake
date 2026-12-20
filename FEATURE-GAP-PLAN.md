# 暇客（Xiake）功能入口补齐方案

> 制定日期：2026-12-06 ｜ 依据：本仓库代码实读 + `@opencode/sdk` 2.4.5 类型定义 + 外部双源调研
> 状态：**方案已定稿**（4 项决策见下）。落地进度以 README / PROJECT.md 为准：Phase 0 基建与 Phase 1 的定时任务、插件、后台任务、用量、权限，以及 Phase 2 的回滚、消息排队已上线（v1.8.0 / v1.9.0）；提问表单已在 main 接入（未发版，见 `FORM-PLAN.md` §9 与 PROJECT.md）；终端、worktree 等其余项未做。

## 决策定稿（2026-12-06，用户拍板）

| # | 议题 | 决定 | 对方案的直接影响 |
| --- | --- | --- | --- |
| 1 | 后台运行 | 退出确认框改三选一（退出 / 最小化到托盘 / 取消）+「后台运行」设置开关 | Phase 0 增 P0-5 托盘与保活；定时任务 / 终端 / MCP 依赖它 |
| 2 | SDK 版本 | 升到 2.4.5+，且**作为独立第一步先做全量回归** | 新增 P0-0；回归不过不进入 Phase 1 |
| 3 | 终端 | **完整交互终端**（不做只读 shell 输出的轻量版） | 终端提到 Phase 1 末位；新增 node-pty 打包前提（附录 E） |
| 4 | Phase 1 顺序 | **定时任务 + 插件并行** | Phase 1 拆两条并行线，集成与回归窗口单独排 |

---

## 0. 结论先行

1. **内核能力远大于应用暴露面。** `@opencode/sdk` 2.4.5 客户端有 30+ 个 API 分组，宿主（`electron/services/opencodeHost.cjs`）只调用了其中 13 个左右；用户点名的**定时任务**和**插件**在内核里都是一等公民，缺的纯粹是入口。
2. **"hook" 在 OpenCode 内核里没有独立概念。** 对 `node_modules/@opencode/schema/dist` 全量 grep `hook` = 0 命中。等价能力是两条：**插件的 server 部分**（`tool.execute.before/after`、`chat.params`、事件总线）+ **自动化的 event 触发器**。所以"hook 入口"应当做成插件管理，**不要自建 hook 引擎**（会与内核双轨、长期维护两份语义）。
3. **上游桌面端已经把这两块做成一级入口。** OpenCode 官方 Desktop 在 v2.4.3（2026-11-29）上线 Automations 视图（侧边栏 / 标题栏 / Home），插件在 Settings > Extensions > Plugins。我们不做，就是落后于自己的内核。
4. **定稿路线**：P0-0 SDK 升级（独立第一步）→ Phase 0 基建（事件层 + IPC 约定 + 托盘后台）→ Phase 1（定时任务 / 插件并行，后台任务 / 用量，末位做完整终端）→ Phase 2（worktree / 回滚 / 消息排队 / 提问表单 / Artifacts）→ Phase 3（插件 GUI 沙箱 / 导入导出 / 文件树 / 语音）。
5. **两个前置硬约束**：① 事件层现在只转发 11 类事件，任何新功能都要先扩它；② 应用退出即停内核宿主，定时任务 / 终端 / MCP 要真正可用，必须先有"后台运行"策略（已定为 Phase 0 的 P0-5）。

---

## 1. 现状盘点

### 1.1 应用已有入口（数据源 → 覆盖的内核能力）

| 入口 | 数据源 | 覆盖的内核 API |
| --- | --- | --- |
| 聊天 | `engine:session:*` + 轮询 `message.list` | session.list/create/get/update/remove/prompt/interrupt/compact/fork/switchAgent/switchModel/command/diff |
| 记忆 | `files:readMemory/writeMemory` | 无（应用自建 `MEMORY.md` / user 文件，与内核 `instructions` / AGENTS.md 无关） |
| 技能 | `engine:skills`（`skill.list`）+ 本地文件兜底 | skill.list |
| MCP | `engine:mcp:list/save/remove` | 无（直接改 `opencode.jsonc`，未用 `mcp.*` API） |
| 设置 · 内核 | `engine:config:read/write`、`agent:save/remove`、`command:save/remove` | config.get、agent.list、command.list |
| 设置 · Provider | `engine:providers/models/modelDefault`、`secret:*`、`engine:setAuth` | provider.list、model.list/default、credential.* |
| 命令面板 | 上述 + 会话/技能搜索 | 同上 |
| 权限弹窗 | `permission.asked/replied` 事件 + `permission.reply` + `permission.saved.*` | permission.reply、permission.saved.list/remove |
| 账号登录 | `engine:account:*` | credential.create/activate、integration.list |

### 1.2 内核已有、应用零入口（本次方案的主战场）

| 能力 | SDK 2.4.2 方法 | 应用现状 |
| --- | --- | --- |
| 定时任务 | `experimental.automation.create/list/get/pause/resume/delete` | 无任何代码（主进程 grep `automation` = 0） |
| 插件 | `plugin.list/gui/check/update` + `opencode.jsonc` 的 `plugins` 数组 | 无任何代码（grep `plugin` = 0） |
| 后台任务 | `experimental.job.list`、`session.background` | 无 |
| Artifacts | `experimental.artifacts.providers/list/create/get/update/delete/view` | 无 |
| 终端 | `pty.list/create/get/update/remove`、`pty.token`、`shell.*`、`experimental.persistentPty.*` | 曾在 v1.7 随旧内核删除，v2 内核其实支持 |
| Worktree | `worktree.list/create/remove/refresh` | 无 |
| 回滚 / 检查点 | `session.revert.stage/clear/commit` | 只有 `SessionDiffModal` 看差异，不能回退 |
| 消息排队 | `session.inbox.list/cancel/update` | 无（忙碌时的行为需另查 chatFlow） |
| 提问 / 表单 | `form.list`、`generate.decisions`、schema `Question` | 无 |
| 用量 / 成本 | `session.stats`、`usage.limits` | 只有 `ContextUsageBar` |
| 导入导出 / 分享 | `session.import/export`、config `share` | 无 |
| 文件 / 版本控制 | `file.read/list/find/write/watch/unwatch`、`vcs.init/get/base/status/diff` | 无 |
| 项目 / 引用 / 规则 | `project.list/update`、`reference.list`、config `instructions`/`references` | 无 |
| 联网搜索 | `websearch.providers/query`、config `websearch` | 无 |
| 语音 / 生成 | `voice.models/session`、`generate.text/image/decisions` | 无 |
| MCP 运行时 | `mcp.list/add/remove/connect/disconnect` + 状态/资源事件 | 只改配置文件，无状态灯、无资源浏览 |
| 诊断 / 自更新 | `debug.heapDump`、`server.info`、`location.get/reload`、`installation.update-available` | 无 |

### 1.3 结构性瓶颈（不只是"缺个视图"）

1. **事件层太窄。** `electron/services/opencodeEvents.cjs` 只转发 11 类事件：`server.connected`、`session.renamed`、`session.deleted`、`session.execution.started`、`session.execution.succeeded|interrupted|idle`、`session.execution.failed|session.error`、`permission.asked`、`permission.replied`。内核事件面有上百种，新增功能几乎都要先扩这里。
2. **双轨约定不能破**（CLAUDE.md 陷阱 11）：内容（文本/推理/工具条目）走 `message.list` 轮询，事件只当信号。新增事件一律按信号处理，否则重复出文出卡。
3. **IPC 三处约定**：`electron/preload.cjs` 暴露 + `main.cjs`/`opencodeHost.cjs` 注册 + `src/lib/ipc.ts` 补类型，缺一不可。
4. **视图注册点分散**：`ViewId`（`src/lib/xiakeTypes.ts:618`，现在只有 chat/memory/skills/mcp/settings）+ `App.tsx` 的 `viewMap`（懒加载）+ `Sidebar/index.tsx` 的 `MAIN_NAV` + `CommandPalette` + `uiStore`。
5. **宿主调用面**：宿主是进程内 SDK（`OpenCode.create({ database: { path } })`，无端口）。凡是需要**流式**的能力（终端输出）都要单独设计数据通道，不能套用现有轮询模型。

---

## 2. 主流 Agent 功能基线（外部调研）

### 2.1 Claude Code（事实基线）

- **扩展面**：CLAUDE.md、output styles、skills、code intelligence（LSP）、MCP、subagents、dynamic workflows、cross-session messaging、hooks、plugins + marketplaces、artifacts。出处：[Extend Claude Code](https://code.claude.com/docs/en/features-overview)
- **Hooks**：约 33 个生命周期事件（`SessionStart`、`Setup`、`InstructionsLoaded`、`UserPromptSubmit`、`UserPromptExpansion`、`MessageDisplay`、`PreToolUse`、`PermissionRequest`、`PermissionDenied`、`PostToolUse`、`PostToolUseFailure`、`PostToolBatch`、`Notification`、`SubagentStart/Stop`、`TaskCreated/Completed`、`Stop/StopFailure`、`TeammateIdle`、`ConfigChange`、`CwdChanged/DirectoryAdded`、`FileChanged`、`WorktreeCreate/Remove`、`PreCompact/PostCompact`、`PreModelSwitch/PostModelSwitch`、`Elicitation/ElicitationResult`、`SessionEnd`、`Interrupt`）；5 种处理器（`command` / `http` / `mcp_tool` / `prompt` / `agent`）；决策控制（退出码 2 阻断、JSON `decision`、`onFailure: block`、异步、`if` 匹配器）。出处：[Hooks 参考](https://code.claude.com/docs/zh-CN/hooks)、[2026-10 速查表](https://angelo-lima.fr/assets/data/claude-code-cheatsheet-october-2026-en.html)
- **插件**：一个插件可打包 skills / commands / agents / hooks / MCP servers / LSP servers / bin / 默认设置 / 主题 / output styles / channels / monitors / mods；`/plugin install <插件>@<市场>`；市场来源支持 GitHub、GitLab、URL、zip、npm、本地目录。
- **自动化与并行**：云端 scheduled tasks（原 routines）、桌面 scheduled tasks、`/loop`、后台 agent（`claude --bg`、`claude agents` 监控面板）、worktree（`claude -w`）、`/goal`、会话级 `CronCreate/ScheduleWakeup`、Channels（MCP 推送）、Monitor。
- **检查点**：VS Code 扩展支持 checkpoints，消息悬停可回退到之前状态。
- **可用性**：subagents、hooks、commands、skills、CLAUDE.md 记忆、plugins、MCP、checkpoints、sandboxing、workflows 在所有 provider 上都可用。出处：[Feature availability](https://code.claude.com/docs/en/feature-availability)

### 2.2 OpenCode 上游（我们内核）已经怎么做

- **插件**：一个包四个部分——server（`:` 或 `./server`，加工具/钩子/集成/命令/agent）、TUI（`./tui`）、GUI（`./gui-experimental`，给 Desktop 加面板/命令/设置页/原生集成）、RPC（`./rpc`，类型化契约）。配置写在 `opencode.json(c)` 的 `plugins` 数组，支持 npm 名、版本、范围、git 规格、本地目录、`{ package, options }`；控制用 `-id` 禁用、`*` 全部、`.*` 前缀；自动发现 `.opencode/plugins/` 与 `~/.config/opencode/plugins/`；CLI 有 `plugin add/list/check/update/remove`；`name@latest` / 版本范围 / git 分支会在启动时和每 24 小时自动更新，失败则保留旧版本。Desktop 从全局 `opencode.json(c)` 加载 GUI 部分，Settings > Extensions > Plugins 列出，开关只关桌面 UI，失败后 Reload。出处：[Plugins](https://opencode.ai/docs/plugins/)、[Building plugins](https://opencode.ai/docs/build/plugins)、[GUI](https://opencode.ai/docs/build/plugins/gui/)
- **自动化**：v2.4.0（2026-11-23）新增——触发器 = 一次性（at）/ 间隔（every）/ cron / MCP 服务器事件；动作 = prompt / Code Mode 脚本 / shell 命令；`/automation` 命令与 `automation` 工具；shell 动作在创建时审批一次，并记录每次运行的退出码与输出；`"automations": false` 可整体关闭。v2.4.3（11-29）Desktop 上线 Automations 视图（侧边栏 / 标题栏 / Home），可看调度或事件触发器、目录、创建者、目标会话，并可暂停 / 恢复 / 删除；同版新增首次退出提示与 Settings > General 的"后台保持运行"开关。v2.4.5（12-04）Desktop 增加 "Run now"。出处：[changelog v2.4.0](https://opencode.ai/changelog/v2.4.0)、[v2.4.3](https://opencode.ai/changelog/v2.4.3)、[desktop](https://opencode.ai/desktop)

### 2.3 冲突标注

- 第三方文章（codeagentswarm，2026-10-31）称 "opencode has no built-in scheduler"。这与官方 changelog v2.4.0 以及本机 `@opencode/sdk` 2.4.2 的 `automation.*` 类型定义冲突。**以官方 + 本机类型为准**（该文未覆盖 v2.4）。
- 另有第三方教程称 "OpenCode 1.x 定义 21 个 hooks"（turboai，2026-11-25）。v2 插件 API 已改为 `Plugin.define({ id, setup(ctx) })` 的包结构，钩子清单以 `@opencode/plugin` 2.4.2 为准，不要照抄 1.x 清单。

### 2.4 对我们的启示

1. 定时任务、插件在上游是**一级入口**，我们至少要做到对等。
2. hook 的正确形态是"插件 + 自动化事件触发"，不是新造一套。
3. 终端当初是因旧 fork 内核删的，v2 内核已有 `pty` / `persistentPty`（含 handoff / connectToken / snapshot），可以回归。
4. 后台常驻是定时任务、终端、MCP 的共同前提，上游已经把它做成显式开关 + 首次退出提示。

---

## 3. 方案

### Phase 0 — 基建（必须先做）

目标：把后续每个入口的边际成本压到"加一个视图 + 一组 IPC"。

- **P0-0 SDK 升级（独立第一步，已完成）**：`@opencode/sdk` 2.4.2 → 2.4.5，`npm install` + 重建 `opencode-dist/sdk.mjs`。客户端 API 逐组比对：**无破坏性变更**；拿到 `automation.run`、`session.form.*`、`experimental.job.cancel` 等（见附录 A）。**回归不过不进入 Phase 1。**
- **P0-1 事件层扩容（已完成）**：`opencodeEvents.cjs` 增加白名单转发——`plugin.updated`、`experimental.job.updated`、`artifact.updated`、`form.created/replied/cancelled`、`worktree.updated/resolved`、`pty.created/updated/exited/deleted`、`persistent-pty.added/updated/removed`、`session.inbox.enqueued/delivered/cancelled/delivery.changed`、`session.revert.staged/cleared/committed`、`session.usage.updated`、`session.status`、`mcp.status.changed`、`mcp.resources.changed`、`installation.update-available`、`vcs.branch.updated`、`filesystem.changed`、`skill.updated`、`agent.updated`、`command.updated`、`config.updated`。**保持"只当信号"约定**，每条都带单测（`opencodeEvents.test.cjs` 用真机样本）。
- **P0-2 分发契约**：`sseHandlers.ts` 与 `src/lib/engine/opencodev2.ts` 的事件类型联合要扩容（现在 `SSEEventPayload` 是字面量联合）。
- **P0-3 视图注册收敛**：`ViewId` 扩枚举 + `App.tsx` `viewMap` 懒加载 + `Sidebar` 分组 + `CommandPalette` 入口 + `uiStore`。
- **P0-4 IPC 约定固化**：统一返回形状 `{ ok, data?, error? }`；写配置类操作沿用 MCP 视图的"finally 无条件回读"纪律（保存会重启宿主，IPC 可能 reject）。
- **P0-5 后台运行策略（已完成）**：退出确认框增加"最小化到托盘 / 后台运行"，托盘图标 + 保活；否则 Phase 1 的定时任务在关窗后不会跑。
- **验收**：新增一个空壳视图能跑通"事件 → store → 视图"全链路；`npm run typecheck && npm run lint && npm run test` 全绿。

### Phase 1 — 用户点名的入口 + 高频能力

#### Phase 1 并行执行方案（决策 4：定时任务 + 插件一起做）

两条线文件归属不重叠，可并行推进；共用同一条 IPC / 视图注册通道，**集成窗口单独排**。

**线 A · 定时任务（Automations）**

| 项 | 内容 |
| --- | --- |
| 视图 | `src/views/AutomationsView/index.tsx`（侧边栏一级入口，懒加载） |
| 后端 | `electron/services/opencodeHost.cjs` 新增 `engine:automation:*` 系列 IPC |
| 状态 | `src/stores/automationsStore.ts`（列表 + 5s 轮询 + 窗口聚焦刷新） |
| 触发器表单 | at（一次性 + tz）/ every（时长串）/ cron（表达式）/ event（MCP 服务器 + 事件名） |
| 动作表单 | prompt（目标：现有会话 or subagent）/ code / shell |
| 验收 | 建 every 5 minutes 的 prompt 自动化 → Run now 能触发 → pause 生效 → delete 清干净 |

**线 B · 插件（Plugins）**

| 项 | 内容 |
| --- | --- |
| 视图 | 设置 → 新增「插件」tab（`src/views/SettingsView/PluginsTab.tsx`） |
| 后端 | `engine:plugin:list/check/update/gui` + `opencodeConfig.cjs` 增量写 `plugins` 数组 |
| 安装 / 移除 | 改 `opencode.jsonc` 的 `plugins` 数组（`-id` 禁用、`{package, options}` 选项） |
| 状态 | `src/stores/pluginsStore.ts` |
| 安全 | 安装即信任确认 + 来源展示（package / local / builtin / sdk）+ 失败状态可见 |
| 验收 | 列出内置插件 → 禁用后宿主重启生效 → check 报 outdated → update 升版本 |

**集成与回归**

- 两条线各自过 `typecheck && lint && test`；合并窗口统一跑一次**双功能真机回归**（定时任务触发 + 插件启停同时生效）。
- 共用改动收敛到三处：`src/lib/xiakeTypes.ts`（类型）、`src/lib/ipc.ts`（ElectronAPI）、`electron/preload.cjs`（暴露）——**这三处由一条线改、另一条线只追加**，避免互相覆盖。
- 视图注册（`ViewId` / `App.tsx` / `Sidebar` / `CommandPalette`）在 Phase 1 开始时先合一次基线，两条线只加自己的项。

#### P1-1 定时任务（Automations）

- **内核 API**：`experimental.automation.create / list / get / pause / resume / run / delete`（`run` 是 2.4.5 新增）。触发器 = `at`（一次性，可带 `tz`）/ `every`（如 "5 minutes"）/ `cron` / `event`（MCP 服务器名 + 事件名 + args）；动作 = `prompt`（可指定目标 `session` 或 `subagent`）/ `code` / `shell`；可带 `expires`、`directory`。
- **形态**：侧边栏一级入口"定时任务"。列表显示名称、触发器、动作、目标会话 / 子代理、目录、状态、下次运行；新建 / 编辑向导（触发器类型切换 + 动作类型切换）；暂停 / 恢复 / 删除。
- **两个已知限制**：
  - 2.4.5 **已有 `automation.run`** → "Run now" 可做（与上游 Desktop v2.4.5 对齐）。
  - 客户端事件联合里**仍然没有 `automation.*` 事件** → 状态变化只能靠轮询 `list`（建议 5s 一拍 + 手动刷新 + 窗口聚焦时刷新）。
- **风险**：cron 表达式校验（内核只对 `every` / `at` 提供 `durationMillis` 解析）；时区 `tz` 缺省行为；shell 动作"创建时审批一次"的内核语义要在 UI 说清；全局开关 `"automations": false` 需在设置里暴露。
- **验收**：创建 every 5 minutes 的 prompt 自动化 → 列表显示下次运行时间 → 暂停后不再触发 → 删除后消失。

#### P1-2 插件（Plugins）

- **内核 API**：`plugin.list`（含 `source`：builtin / package / local / sdk，`features`：server / tui / rpc / gui，`state`：active / failed+error）、`plugin.check`、`plugin.update`、`plugin.gui`（返回 GUI bundle 的 CJS 代码 + revision + options）。
- **配置面**：`opencode.jsonc` 的 `plugins` 数组。**2.4.5 仍然没有 add/remove**（只有 list / gui / check / update），安装与移除要靠改配置（内核启动时安装缺失包、后台更新），必须复用 `opencodeConfig.cjs` 的 jsonc 增量写（保留注释、无变化不落盘、非法 JSONC 拒绝写入）。
- **形态**：建议先放"设置 → 插件"（与 MCP 一致），稳定后再提为侧边栏入口。能力：已装列表（来源 / 特性 / 状态 / 错误）、启用 / 禁用（写 `-id`）、检查更新、更新、添加（npm 名 / 版本 / git / 本地目录）、移除、失败后 Reload。
- **安全**：插件 server 部分在宿主进程内执行，等于任意代码执行。UI 必须有"安装即信任"确认 + 来源展示 + 本地目录路径可视化。
- **验收**：能列出内置插件；禁用某插件后宿主重启生效；`check` 能报 `outdated`；`update` 后版本变化。

#### P1-3 后台任务（Jobs）

- **内核 API**：`experimental.job.list` + `experimental.job.updated` 事件；五类 `shell / subagent / image / video / codemode`，状态 `running / completed / error / cancelled`，带耗时与子会话 ID。
- **形态**：聊天视图顶栏或右侧"后台任务"抽屉；点击跳到对应会话 / 子会话。
- **待实测**：`session.background` 与 `experimental.job` 的分工（前者可能是"把当前会话转后台"）。
- **验收**：跑一个后台 shell / subagent 任务，抽屉实时更新状态并可跳转。

#### P1-4 用量与成本

- **内核 API**：`session.stats`（时间范围、sessions / subagents / prompts / steps、tokens、cost、工具调用统计含 P50 耗时、按日活跃、按模型分布）、`usage.limits`（Go 的 rolling / weekly / monthly 百分比 + 是否限流 + 重置时间；预算 limit / spent / scope / per / coverage）。
- **形态**：设置 → "用量"页；聊天状态栏补成本 / token 小字（现在只有 `ContextUsageBar`）。
- **验收**：能看某范围 token / 成本 / 工具成功率 / 按模型分布；Go 额度能看百分比与重置时间。

### Phase 2 — 把"能用的能力"补成"好用的工作流"

- **P2-1 终端回归**（`pty.*` / `shell.*` / `experimental.persistentPty.*`）：按决策 3 走**完整交互终端**，已提前到 Phase 1 末位。形态：聊天内嵌终端面板（xterm）+ 会话级持久终端（绑定 `sessionID`，可 handoff / snapshot）。**前置条件见附录 E**：必须先把 node-pty 从 stub 变成真实依赖，否则 `pty.spawn` 不存在；流式输出需要新数据通道（`pty.token` / `connectToken` 暗示走 WS，而宿主是进程内无端口）。**被删能力的回归 + 原生依赖改造，风险最高，单独排期单独回归。**
- **P2-2 Worktree**（`worktree.list/create/remove/refresh` + 事件）：新建会话可选"在 worktree 中运行"；会话列表显示 worktree 标记；删除需处理 `forceRequired` 二次确认。
- **P2-3 检查点与回滚**（`session.revert.stage/clear/commit` + 事件）：消息悬停 → "回退到这里"，stage 预览 → commit 落盘 / clear 放弃，配合现有 `SessionDiffModal`。对标 Claude Code checkpoints。
- **P2-4 消息排队**（`session.inbox.list/cancel/update` + 事件）：忙碌时发送不报错，改为"排队 / 插队（steer）"，输入框上方显示待发队列，可取消、可改投递方式。需先确认 `chatFlow` 现在的忙碌行为。
- **P2-5 提问与表单**（`form.created/replied/cancelled` 事件 + `generate.decisions` + schema `Question`）：**已实现（2026-12-20，未发版）**——2.4.5 提供 `session.form.{list,create,get,reply,cancel}`（2.4.2 只有 `form.list`）；界面侧接入见 `FORM-PLAN.md` §9 与 `CLAUDE.md` 陷阱 37。形态：Agent 提问 → 输入框上方表单卡（单选 / 多选 / 自由输入 / boolean / 数字 / external 链接，含 `when` 联动与校验）。
- **P2-6 Artifacts 预览**（`experimental.artifacts.*` + `artifact.updated`）：右侧面板预览（iframe 或 WebContentsView）+ 列表；provider 能力 `static / server-code / sqlite / durable-objects`。风险：预览沙箱与 CSP，且当前 `webSecurity:false` 是已知取舍（见 PROJECT.md 11.5）。

### Phase 3 — 生态与长尾

- **P3-1 插件 GUI bundle 沙箱**：`plugin.gui` 返回预编译 CJS，上游 GUI 插件可在窗口 `setup` 里加面板 / 命令 / 设置页、在 `main` 里加 IPC / 菜单 / WebContentsView。**风险最高、建议最后做**：要在我们的渲染层安全执行第三方 bundle 并提供等价 API；上游自己也标 `gui-experimental`。先只做"展示插件信息"，执行能力等上游 API 稳定。
- **P3-2 会话导入导出 / 分享**：`session.import/export` + config `share`（manual / auto / disabled）+ SessionTransfer 数据（含 cost / tokens / outcome）。
- **P3-3 文件与版本控制面板**：`file.read/list/find/write/watch/unwatch`、`vcs.init/get/base/status/diff` + `filesystem.changed` / `vcs.branch.updated` 事件。
- **P3-4 项目 / 引用 / 规则**：`project.list/update`、`reference.list`、config `instructions` / `references`。**要讲清与现有"记忆"视图的关系**（现在记忆是应用自建文件，不是内核规则）。
- **P3-5 内核自更新与诊断**：`installation.update-available/updated`、`debug.heapDump`、`server.info`、`location.get/reload`、migration v1 status。
- **P3-6 语音与生成**：`voice.models/session`（语音输入）、`generate.text/image/decisions`。
- **P3-7 MCP 进阶**：改用 `mcp.list/add/remove/connect/disconnect` API（现在只改配置文件）+ `mcp.status.changed` / `mcp.resources.changed` / `experimental.mcp.event`（状态灯、资源浏览）。

### 明确不做 / 暂缓

- **自建 hook 引擎**：与内核插件双轨，两份语义长期维护不动。
- **插件市场**：上游没有市场，安装走 npm / git 标识符；做"市场"等于自建分发与审核。
- **移动端 push**（`experimental.push` 是 android / ios 设备注册）。
- **TUI 事件**（`tui.*`）与 codemode 细节：与桌面形态无关。

---

## 3.1 P0-0 升级回归清单（SDK 2.4.2 → 2.4.5）

决策 2 要求升级独立成步、**回归不过不进 Phase 1**。静态比对结论：无破坏性变更——`session` / `event` 两个属性在 2.4.5 被标记 deprecated 但**未移除**，宿主现用调用（`host.session.*`、`host.events.subscribe()`、`host.message.list`、`host.permission.saved.*`、`host.skill/agent/command/model/provider/config/credential/integration`）全部有效。真机回归按下面清单逐条过：

| # | 场景 | 判据 |
| --- | --- | --- |
| 1 | 单轮对话 | 回复正常出文，收尾信号到位（轮询 + 事件双轨不重复） |
| 2 | 多轮对话 | 第二轮能接上，idle 行判定正常 |
| 3 | 工具调用 | 工具卡片出参正确，无重复出卡 |
| 4 | 权限弹窗 | permission.asked 能弹、reply 生效、拒绝后能收尾 |
| 5 | 停止按钮 | execution.started → 忙态 → interrupt 生效 |
| 6 | 会话持久化 | 重启应用后会话仍在（`~/.xiake/opencode/opencode.db`） |
| 7 | 模型 / Provider | model.list/default、credential 读写正常 |
| 8 | MCP 保存回读 | 保存后 finally 回读拿到新配置，不停在旧状态 |
| 9 | 技能 / 命令 / Agent | engine:skills、commands、agents 正常 |
| 10 | 自动更新 | 更新器检查正常（内核变化不影响） |

回归脚本目前不入库（PROJECT.md 11.5 已记），跑完把结论贴进本方案的变更记录。

## 3.2 Phase 1 已落地的后端契约（2026-12-06）

**定时任务（automation）** —— 内核入参字段名是 `automationID`（不是 `id`），写错会静默失效。

| IPC | 内核调用 | 返回 |
| --- | --- | --- |
| `engine:automation:list` | `experimental.automation.list()` | `{ ok, data?: AutomationInfo[] }` |
| `engine:automation:create` | `experimental.automation.create(input)` | `{ ok, data?: AutomationInfo }` |
| `engine:automation:get` | `experimental.automation.get({ automationID })` | `{ ok, data?: AutomationInfo }` |
| `engine:automation:pause` | `experimental.automation.pause({ automationID })` | 同上 |
| `engine:automation:resume` | `experimental.automation.resume({ automationID })` | 同上 |
| `engine:automation:run` | `experimental.automation.run({ automationID })` | 同上（2.4.5 新增的「立即运行」） |
| `engine:automation:delete` | `experimental.automation.delete({ automationID })` | `{ ok }` |

**插件（plugin）** —— 内核只有 list / gui / check / update；安装、移除、启用必须改 `opencode.jsonc` 的 `plugins` 数组（内核启动时安装缺失包并加载），所以这三类操作要**重启宿主**。

| IPC | 落点 | 说明 |
| --- | --- | --- |
| `engine:plugin:list` | `plugin.list()` | 已装插件（含 source / features / state） |
| `engine:plugin:check` | `plugin.check()` | 查更新（返回带 `outdated` 的列表） |
| `engine:plugin:update` | `plugin.update({ targets })` | 按插件 id 更新 |
| `engine:plugin:gui` | `plugin.gui({ id })` | GUI bundle（本期不渲染） |
| `engine:plugin:config` | 读 `opencode.jsonc` | 当前 `plugins` 数组条目 |
| `engine:plugin:install` | 写 `plugins` 数组 | 同标识不重复加；对象条目保留 `options` |
| `engine:plugin:remove` | 写 `plugins` 数组 | 按归一化标识删，顺带清掉 `-id` 禁用条目 |
| `engine:plugin:setEnabled` | 写 `plugins` 数组 | 禁用加 `-<id>`；启用去掉它并保证有正向条目 |

插件数组的纯逻辑落在 `opencodeConfig.cjs`（`buildPluginsInstall / buildPluginsRemove / buildPluginsEnabled / normalizePluginTarget`），带单测 —— 按项目约定「纯逻辑模块改动必须带单测」。

### 3.3 真机测出来的内核约束（2026-12-06，SDK 2.4.5 实测）

这几条是直接调真实内核测出来的，**文档里没写**，但会直接决定 UI 能不能建出任务：

| 约束 | 内核原话 | 界面怎么兜 |
| --- | --- | --- |
| prompt 动作必须有落点 | `A prompt action needs \`to\` when there is no session` | 没有打开会话时，store 自动新建一个会话作为运行容器并补上 `to` |
| subagent 目标必须有父会话 | `A prompt to a subagent needs a session to be its parent` | 同上：`sessionID` 一并带上 |
| subagent 必须是真正的子代理 | `Agent build is primary-only` | 子代理从 `agent.list` 下拉选，并按 `mode` 过滤（只留 subagent / all / 未声明） |
| 改状态的单条操作入参 | `automationID`（不是 `id`） | IPC 统一用 `automationID` |
| 内核没有 update 方法 | —— | 「编辑」= 新建一条 + 删掉旧的（内核侧没有原子改名的语义） |
| event 触发不能立即运行 | `Event watches can't run now` | event 类型的「立即运行」按钮禁用并给原因 |
| 自动化状态没有事件 | 客户端事件面无 `automation.*` | 视图挂载期间 5s 轮询 + 窗口聚焦时补拉 |

实测可用的组合：`prompt + to.session`（需父会话）、`prompt + to.subagent`（需父会话 + 可作子代理的 agent）、`shell`、`code` 都能创建成功，`nextDueAt` 计算正确。

补充（点击验收时又撞到的）：

- **shell 动作也要会话**：`A shell action needs a session` —— 不只是 prompt，shell / code 动作同样要带 `sessionID`。
- **插件的两个键是并集**：v2 用 `plugins`，v1 配置用 `plugin`（用户机器上就是 v1 写法），内核两个都认、v2 优先。插件管理必须同时维护两个键，否则「移除」会被 v1 那条重新加载回来。
- **被禁用的插件内核不加载**：`plugin.list` 里没有它 → 界面要用配置里的 `-id` 补占位行，否则用户禁用后就没有「启用」的入口了。
- **shell 动作要过权限**：`Permission denied: shell` —— 定时任务跑 shell 会走权限弹窗。
- **code 动作的 code 是函数体**：要 `return` 结果，不能 `export default`。
- **暂停真的拦得住调度**：实测暂停后 75 秒（超过一个周期）`runCount` 仍为 0。

### 3.4 剩余缺口清单（2026-12-06 盘点）

**A 档 · 内核已就绪，只差一层入口**（低风险高价值，不需要新造语义）

| 能力 | 内核接口 | 价值 / 备注 |
| --- | --- | --- |
| 后台任务看板 | `experimental.job.list` + `job.updated` 事件 | shell / subagent / image / video / codemode 五类后台任务的可见性 |
| 桌面通知 | 应用层（Electron `Notification`） | 后台跑完、要授权时提示。**托盘做完后最大的闭环缺口**：后台在跑但用户不知道 |
| 权限规则编辑器 | `permission.saved.*` + `config.permission` | 按工具加规则、always allow、权限模式。主流 agent 标配（Claude Code 的 /permissions） |
| 用量与上下文可视化 | `session.stats` + `usage.limits` + `session.context` | 成本 / 工具成功率 / 按模型分布 / Go 额度 / 上下文里装了什么。现在只有累计 token 数 |
| MCP 运行状态与资源 | `mcp.status.changed` / `mcp.resources.changed` / `experimental.mcp.event` | 哪个 server 活着、有哪些资源。MCP 页现在只能改配置 |
| 检查点回滚 | `session.revert.stage/clear/commit` | 消息级回退 + 文件快照。对标 Claude Code checkpoints |
| 消息排队 | `session.inbox.list/cancel/update` | 忙碌时排队 / 插队 |
| 提问与表单 | `session.form.*` + `form.*` 事件 | Agent 反问的结构化入口（2.4.5 已有 reply 通道） |
| Artifacts 预览 | `experimental.artifacts.*` | 生成物内嵌预览 |
| Worktree | `worktree.*` | 并行分支开发 |
| todo 清单 | 内核 `experimental.todo`（用户配置里已开启） | 长任务进度 |
| 图片生成 / 语音输入 | `generate.image` / `voice.*` | 多模态入口 |
| 内置浏览器 | `experimental.browser.tunnel` | 给 Agent 一个受控浏览环境 |
| 会话导入导出 / 分享 | `session.import/export` + `config.share` | 迁移与协作 |

**B 档 · 需要自己造**（内核没有对应概念）

| 能力 | 说明 |
| --- | --- |
| 并行任务编排 / 多 Agent 团队 | 现在只能「切换 Agent」，不能派发多个子代理并行跑 |
| 计划模式 | 只读探索 → 计划提案 → 批准后执行（Claude Code 的 Plan mode） |
| 工作区文件树 | 内核有 `file.*` / `vcs.*`，我们只有「附件上传」模型，没有浏览项目文件与看 diff 的视图 |
| 桌面通知中心 / 任务收件箱 | 与 A 档的通知配套 |
| PR / 代码审查流 | 有 `vcs.diff`，缺「整理改动 → 生成 PR 描述」 |

**C 档 · 明确远期**：插件 GUI 沙箱（上游自己标 experimental）、云端会话同步、移动端 push。

### 3.5 主流 harness 的摆放依据（2026-12-06 调研，用于定入口位置）

调研了 Claude Code / Cursor / Codex / Kilo Code / DeepAgents / Controller / Del / GatedSpace / PandaCode / Poracode / Rogue 等的界面做法，结论：

| 能力 | 其它 harness 怎么放 | 我们的落点 |
| --- | --- | --- |
| **todo 清单** | Kilo / DeepAgents / Claude Code(1.0.98 起)：**输入框正上方停靠一个紧凑面板**，显示完成数 + 当前项，点击展开全表；清单本体来自 Agent 写的工具调用 | 聊天输入框正上方停靠面板（工具名 `todowrite`） |
| **语音输入** | Cursor / Del / PandaCode：**输入框里的麦克风** → 停止 → **文字进草稿由人确认再发**；优先本地识别 | 输入框麦克风 → 草稿 → 人工确认 |
| **内置浏览器** | Del / GatedSpace / PandaCode / Rogue：**右侧面板**（地址栏 + 标签页 + favicon），Agent 驱动的是**同一个可见浏览器**，Agent 打开不可见页面时弹可拖拽缩略图 | 右侧面板 + Agent 可控同一浏览器 |
| **图片生成** | 主流 harness 多数靠 MCP 接第三方模型；内核自带 `image-generate` 工具 + `generate.image` API | 聊天工具条入口 → 生成结果作为附件插入输入框 |
| **后台任务** | Claude Code 的 background agents 有专门监控视图 | 聊天区抽屉 + 完成时桌面通知 |
| **权限规则** | Claude Code 的 `/permissions`：按工具加规则、always allow、模式切换 | 设置里独立 tab + 聊天工具条跳转 |

**「放上去」的代价差异（实测后修正预期）**：

- todo / 图片生成 / 后台任务 / 权限 / 用量：**薄接入**，内核有 API 或消息流里有数据，代价低。
- 语音输入：内核有 `voice.models` / `voice.session`，但 session 返回的是 **transport**，还要自己做麦克风采集 + STT（本地 Whisper 或云端服务）→ **不是零代价**，需要单独一轮。
- 内置浏览器：内核只有 `experimental.browser.tunnel`（布尔开关），**没有现成的浏览器视图或导航工具** → 真做要自己嵌浏览器（WebContentsView）+ 实现 Agent 侧导航/截图/点击 → **工作量大**，应单独排期。

### 3.6 Batch A 落地状态（2026-12-06）

| 项 | 状态 |
| --- | --- |
| todo 清单面板（输入框上方停靠） | 已落地（端到端验证待模型额度恢复） |
| 后台任务抽屉 + 桌面通知 | 已落地 |
| 图片生成入口（结果进输入框附件，不自动发送） | 已落地 |
| 权限规则页（v2 permissions 策略 + 已保存授权只读） | 已落地 |
| 用量与额度页（session.stats + usage.limits） | 已落地（**仅全局口径**：内核 stats 没有 `sessionID` 入参，「按会话统计」入口已移除） |
| 语音输入 | **未做**：内核 `voice.session` 返回的是 transport，还要自己做麦克风采集 + STT |
| 内置浏览器 | **未做**：内核只有 tunnel 开关，浏览器视图与导航工具要自建（WebContentsView） |

## 4. 工程量与风险总表

| Phase | 任务 | 主要改动面 | 依赖 | 风险 | 规模 |
| --- | --- | --- | --- | --- | --- |
| 0 | 事件层扩容 | opencodeEvents.cjs + 单测、sseHandlers、engine 适配 | — | 中（双轨约定易破） | 中 |
| 0 | 视图注册收敛 | xiakeTypes / App / Sidebar / Palette / uiStore | — | 低 | 小 |
| 0 | 后台运行 | main.cjs 生命周期 + 托盘 + 退出确认框 | 产品决策 | 中（退出确认框是既有产品决策） | 中 |
| 1 | 定时任务 | host + preload + ipc.ts + 新视图 | P0-1/P0-5 | 中（无事件、靠轮询；cron 校验） | 中 |
| 1 | 插件 | host + opencodeConfig.cjs + 设置页 | P0-1 | 中高（任意代码执行、配置写入纪律） | 中 |
| 1 | 后台任务 | host + 抽屉组件 | P0-1 | 低 | 小 |
| 1 | 用量 | host + 设置页 + 状态栏 | — | 低 | 小 |
| 2 | 终端 | host + 流式通道 + xterm + cleanup | P0-5、产品决策 | 高（流式通道、清理、打包体积） | 大 |
| 2 | Worktree | host + 会话创建流程 | — | 中（git 状态、force 删除） | 中 |
| 2 | 回滚 | host + 消息操作菜单 | P0-1 | 中（快照与文件补丁） | 中 |
| 2 | 消息排队 | host + 输入框队列 | P0-1 | 中（与现有忙碌态耦合） | 中 |
| 2 | 提问表单 | host + 弹窗 | 需实测回复通道 | 中高（可能必须升 SDK） | 中 |
| 2 | Artifacts | host + 预览面板 | — | 中高（沙箱 / CSP） | 中 |
| 3 | 插件 GUI 沙箱 | 渲染层沙箱 + 插件 API 适配 | P1-2 | 高（第三方代码执行） | 大 |
| 3 | 导入导出 / 文件树 / 规则 / 诊断 / 语音 / MCP 进阶 | 多处 | — | 低到中 | 分散 |

---

## 5. 需要你决策的 4 件事

1. **后台运行 / 托盘**：不加这层，定时任务、终端、MCP 在关窗后都不工作。是否接受把"退出确认框"扩展为"退出 / 最小化到托盘 / 取消"？
2. **是否先升 `@opencode/sdk` 到 2.4.5+**：能拿到 Automations 的 "Run now"；同时可能补齐 form 回复通道与自动化事件。代价是内核 bundle 重建 + 全量回归（v1.7.2 刚做过一轮事件链路修复）。
3. **终端是否回归**：v1.7 因旧内核删除，现在 v2 支持。要不要把它排进 Phase 2，还是继续维持"无终端"的产品形态？
4. **Phase 1 的顺序**：定时任务优先（用户点名 + 上游已对等）还是插件优先（生态价值更大但安全面更重）？

---

## 附录 A — 内核 API 分组 vs 应用现状（SDK 2.4.5）

客户端分组（`node_modules/@opencode/client/dist/promise/client.d.ts`）：

```text
server(info/pair/connect)          location(get/reload)        agent(list/get)
plugin(list/gui/check/update)      message(list)                model(list/default)
provider(list/get)                 credential(list/create/update/activate/remove)
project(list/update)               form(list)                   permission(create/list/get/reply)
command(list)                      skill(list)                  pty(list/create/get/update/remove)
shell(list/create/get/output/remove) reference(list)            worktree(list/create/remove/refresh)
vcs(init/get/base/status/diff)     debug(heapDump)              websearch(providers/query)
generate(text/image/decisions)     voice(models/session)        integration(list/get)
mcp(list/add/remove/connect/disconnect) file(read/list/find/write/watch/unwatch)
usage(limits)                      config(get/shells/update/call) event(subscribe)
session(list/create/active/get/remove/fork/switchAgent/switchModel/update/move/
        prompt/command/synthetic/shell/compact/context/diff/generate/interrupt/
        background/environment/view/stats/import/export/skill/wait/log
        + revert(stage/clear/commit) + inbox(list/cancel/update)
        + form(list/create/get/reply/cancel) + message.get + instructions.entry.*)
experimental(session / generate / voice / integration / mcp / file / skill /
            persistentPty / media / blob / browser / automation / artifacts /
            job / machine / push / space / usage / flag / config / migration)
```

**2.4.2 → 2.4.5 的关键增量**（本次升级拿到手的）：

| 能力 | 变化 |
| --- | --- |
| 定时任务 | 新增 `experimental.automation.run` → "Run now" 可做 |
| 后台任务 | 新增 `experimental.job.cancel` |
| 表单 | 新增 `session.form.{create,get,reply,cancel}` → 提问/表单回复通道打通（2.4.2 只有 `form.list`） |
| 持久终端 | 新增 `experimental.persistentPty.shutdown` |
| MCP 运行时 | `experimental.mcp.{add,remove,connect,disconnect}` + `client.token` |
| 文件 / 技能 | `experimental.file.{write,watch,unwatch}`、`experimental.skill.file` |
| 媒体 / 二进制 | `experimental.media.get`、`experimental.blob.{list,create,get,content,update,remove}` |
| 内置浏览器 | `experimental.browser.tunnel` |
| 机器 / 协作空间 | `experimental.machine.*`、`experimental.space.*`（含 space 事件） |
| 内核规则 | `experimental.session.instructions.entry.{list,put,remove}` |
| 流式日志 | `experimental.session.log` 返回 AsyncIterable |

**没有变化的**：`plugin` 仍只有 list / gui / check / update —— **插件安装与移除依然只能改 `opencode.jsonc` 的 `plugins` 数组**。

宿主当前实际调用：`session.*`（部分）、`message.list`、`skill.list`、`agent.list`、`command.list`、`model.list/default`、`provider.list`、`credential.*`、`integration.list`、`permission.reply`、`permission.saved.*`、`config.get`、`events.subscribe`。

## 附录 B — 事件面

- **已转发（11 类）**：`server.connected`、`session.renamed`、`session.deleted`、`session.execution.started`、`session.execution.succeeded`、`session.execution.interrupted`、`session.idle`、`session.execution.failed`、`session.error`、`permission.asked`、`permission.replied`。
- **Phase 0 已实现的白名单（38 类）**：插件（`plugin.updated`）、后台任务（`experimental.job.updated` → `job.updated`）、产物（`artifact.updated`）、表单（`form.created/replied/cancelled`）、worktree（`worktree.updated/resolved`）、终端（`pty.created/updated/exited/deleted`、`persistent-pty.added/updated/removed`）、消息排队（`session.inbox.enqueued/delivered/cancelled/delivery.changed`）、回滚（`session.revert.staged/cleared/committed`）、用量（`session.usage.updated`）、MCP（`mcp.status.changed`、`mcp.resources.changed`、`experimental.mcp.event` → `mcp.event`）、安装（`installation.update-available/updated`）、版本控制（`vcs.branch.updated`）、文件（`filesystem.changed`）、配置面（`skill.updated`、`agent.updated`、`command.updated`、`config.updated`）、工具持久标记（`session.tool.durable`）、协作空间（`experimental.space.*` → `space.*`）。内核自己的 `session.status` 单独归一化成 `{ sessionID, status }`。渲染层 38 个信号入口当前统一安全忽略，等 Phase 1 视图上线再分流。
- **2.4.5 新增事件**：`experimental.space.updated/deleted/resync`、`session.tool.durable`、`session.instructions.updated`。
- **注意**：客户端事件联合里**仍然没有 `automation.*`**，自动化状态只能轮询。

## 附录 C — 调研出处

- Claude Code：[Extend Claude Code](https://code.claude.com/docs/en/features-overview)、[Hooks 参考](https://code.claude.com/docs/zh-CN/hooks)、[Feature availability](https://code.claude.com/docs/en/feature-availability)、[Claude Code changelog](https://code.claude.com/docs/en/changelog)、[2026-10 速查表](https://angelo-lima.fr/assets/data/claude-code-cheatsheet-october-2026-en.html)
- OpenCode：[Plugins](https://opencode.ai/docs/plugins/)、[Building plugins](https://opencode.ai/docs/build/plugins)、[GUI plugins](https://opencode.ai/docs/build/plugins/gui/)、[changelog v2.4.0](https://opencode.ai/changelog/v2.4.0)、[v2.4.3](https://opencode.ai/changelog/v2.4.3)、[Desktop](https://opencode.ai/desktop)
- 冲突项：[codeagentswarm（2026-10-31）](https://www.codeagentswarm.com/en/guides/schedule-opencode)称 opencode 无内置调度器 —— 与官方 changelog 及本机 SDK 类型冲突，以官方为准。

## 附录 D — 顺手发现的文档债务（两条均已处理，仅留记录）

- ~~`PROJECT.md` 11.5 写着"会话不跨重启保留（内存库）"~~ —— **已处理**：`PROJECT.md` 11.5 该条已改写为「会话持久化已修、兜底未做」，明确库落 `~/.xiake/opencode/opencode.db`，仍缺的只有「打开失败回退内存库」的兜底。
- ~~`src/components/Sidebar/index.tsx` 注释仍写着"terminal 视图依赖 fork 内核 PTY"~~ —— **已处理**（2026-12-06）：注释改为「终端视图未上线：内核有 `pty` / `persistentPty`，但打包脚本 stub 掉了 `@lydell/node-pty`，见附录 E」。

## 附录 E — 完整交互终端的硬前提：node-pty

**结论**：内核的 PTY 实现在 `@opencode/core/dist/pty/pty.node.js`，它用
`createRequire(import.meta.url)(process.env.OPENCODE_NODE_PTY_PATH ?? "@lydell/node-pty")` 加载 node-pty。
而 `scripts/build-sdk-bundle.cjs` 的 `STUBBED` 列表里**正好 stub 掉了 `@lydell/node-pty`**（stub 无任何具名导出）。

- 现状：进程内宿主调用 `pty.*` / `persistentPty.*` 必然失败（`pty.spawn` 不存在）。
- 逃生口：内核读 `OPENCODE_NODE_PTY_PATH` 环境变量，指向真实 node-pty 即可，**不必把它塞进 sdk.mjs**。

**终端功能的前置任务**（属 Phase 1 末位的终端线）：

1. 把 `@lydell/node-pty` 作为**真实依赖**装进应用（不是 stub），宿主在 `OpenCode.create()` 之前设 `process.env.OPENCODE_NODE_PTY_PATH` 指向它的入口。
2. node-pty 是原生模块，走 N-API（node-addon-api），通常不必为 Electron 单独 rebuild，但**必须在打包机上实测 Electron 45 / Node 24 下能加载**；失败则退回 `electron-rebuild`。
3. 打包侧：`asarUnpack` 要放行 node-pty 的 `.node` 文件；新增 `dependencies` 会进安装包（**体积增量要算进现有账**：v1.7.2 已超码云单文件上限 3.9MB）。
4. 流式通道：`pty.token` / `persistentPty.connectToken` 产出连接票据，而宿主是**进程内 SDK、没有端口**。渲染层要拿实时输出，要么给宿主开一个只绑 127.0.0.1 的本地 WS 端口，要么用 `persistentPty.snapshot` 轮询增量。**建议先做轮询版交互**（输入走 API、输出用 snapshot 拉），跑通后再上 WS。
5. 清理：`cleanupAll()` 必须关掉所有 pty（`pty.remove` / `persistentPty.remove` / `persistentPty.shutdown`），否则退出后留僵尸进程。

> 风险等级 **高**：这是本次方案里唯一需要动打包与原生依赖的功能，单独排期、单独回归。
