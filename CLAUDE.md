# CLAUDE.md

本文件给 AI 编码助手提供本仓库的工作指引。先读这里，再动手。

## 项目是什么

**暇客（Xiake）** —— AI 编码 Agent 的跨平台 Electron 桌面工作站，**单内核 opencode-v2**：上游 [OpenCode](https://github.com/anomalyco/opencode) v2，`@opencode/sdk` 进程内宿主（主进程持 SDK，IPC 桥接渲染层），免 CLI 免下载开箱即用。

- 2026-11-29 起产品只走 opencode 内核（用户决策：旧 fork 内核已过时）。旧 fork 引擎已从产品面移除（PTY 终端随之下线），凭据与模型参数统一写 `~/.config/opencode/opencode.jsonc`
- 产品名自 v1.7.0 起改为暇客（2026-11-29，提交 `09e0b1c`）。2026-12-06 起项目标识（npm 包名 / 仓库名 / 本地目录 / 自定义协议 / 用户数据目录 / 文件日志 / 类型文件）统一为 `xiake`，旧标识已全部清除；旧数据目录在启动时自动迁移到 `~/.xiake`

- 代码主仓库在 **Gitee**（`https://gitee.com/shdowzh/xiake`，代码 + 国内下载源）；**唯一发布仓在 GitHub `shdowzh888/xiake`**（CI 构建 + Release + 自动更新 feed）。旧镜像 `shdowzh/xiake` 已于 2026-12-06 弃用，本地 `github-mirror` remote 同步移除。
- 当前版本见 `package.json`；详细历史与架构决策见 `PROJECT.md`（约 220KB，很全）和 `UI-REDESIGN-PLAN.md`。

## 常用命令

```bash
npm install
npm run electron:dev          # 开发：Vite (5173) + Electron 热重载
npm run dev                   # 仅前端（浏览器，无 Electron API —— 大部分功能不可用）

npm run typecheck             # tsc --noEmit  ← 改完代码先跑这个
npm run lint                  # eslint src/
npm run lint:fix
npm run format                # prettier --write
npm run test                  # vitest run

npm run electron:build:win    # 构建对应平台安装包（:mac / :linux / :all）
```

**构建下载超时**：electron-builder 拉 electron/NSIS 资源偶发 ETIMEDOUT（GitHub 边缘节点抖动），重试通常自愈；连续失败时切国内镜像：

```bash
ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" \
ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/" \
npm run electron:build:win
```

**改完代码的最低自检**：`npm run typecheck && npm run lint && npm run test`。这三个都不 block 构建（lint 多为 warn），但别让它们退化。

## 架构（必读）

两层进程，v2 内核跑在**主进程内**（SDK 宿主），渲染层经 IPC 桥接：

```
渲染进程 (React, src/)
  ├─ views/        Chat / Skills / Memory / MCP / Settings（非默认视图懒加载）
  ├─ stores/       Zustand：chatStore(状态) + chatFlow(业务编排) + sseHandlers(SSE 分发)
  ├─ lib/engine/   内核抽象：EngineClient 接口 + opencode-v2 实现（IPC 桥）
  ├─ lib/directChat.ts   ← 内核离线时的纯文本降级
  └─ lib/ipc.ts          ← 原生能力（文件/设置/窗口/secret/引擎桥）
        │  IPC
主进程 (electron/, CommonJS .cjs)
  ├─ main.cjs                 窗口 / 自定义协议 / 原生 IPC（含剪贴板与缩放）/ 自动更新
  ├─ services/opencodeHost.cjs  SDK 宿主生命周期 + 事件泵 + 重启锁
  ├─ services/host/           按域 IPC：sessionIpc / configIpc（含 MCP 运行时）/ extensionsIpc
  └─ services/                database / files / secret / mcpConfig / opencodeConfig / opencodeEvents
```

### 界面结构（v1.8.0）

```
AppHeader（44px，拖拽区 + 全局搜索 + 主题 + 窗口控件）
└─ 主体
   ├─ Sidebar          52px 图标轨：聊天 / 定时任务 / 记忆 / 技能 / MCP / 设置
   ├─ ConversationList 268px 对话栏：项目（可折叠）→ 置顶 → 对话
   │                  新建对话 = 先选项目（ProjectPicker）或项目行内 +
   └─ ChatView 内容面
      ├─ 顶部：聊天 > 会话标题 + 状态徽标
      ├─ 输入框卡片：顶部项目 chip（显示本条消息落哪个目录，可切换）
      └─ 消息区
```

- 会话行统一单行 32px（标题省略 + 时间靠右），列表独立滚动；`ConversationList` 里的项目子行复用同一个 `SessionItem`，右键菜单 / 悬停删除对项目和置顶区一致。
- 项目 / 新建 / 移动三处选择统一走 `src/components/ui/ProjectPicker.tsx`（可搜索、↑↓ 选择、Enter 确认、Esc 关闭），项目多了不再平铺成菜单。
- 助手消息不套气泡：最终回答直接落在纸上；带工具的一轮把「中间工作」（工具 / 思考 / 中间文本）折成一行活动行（`TurnActivity`，可展开看时间线，失败数在折叠态也标红），纯文本回答不折叠。
- 外观设置（设置 → 外观）：主题、界面字号、整页缩放（`native:setZoomFactor`，走 `webContents.setZoomFactor` 而不是 CSS zoom）、图标轨 / 对话栏开关与宽度、活动行 / 工具调用 / 思考过程显示开关。状态统一在 `src/stores/appearanceStore.ts`（落本地 settings，启动时 `load()` 应用）。**字号以前只在设置页拖动时写 `<html>`，重启就丢** —— 现在由 store 统一应用，别再在组件里直接改 `documentElement.style.fontSize`。

### 项目 = 工作目录（v1.8.1）

- 项目不是本地假分组：数据来自内核 `project` 表，每个会话带 `projectID` 与 `location.directory`。
- 新建会话带 `location.directory`（`engine:session:create` 的 `directory`），从出生就绑定项目目录。
- 「移到项目」调内核 `session.move`，会真正切换会话 cwd 并落一条 location-switched；不是本地记归属。
- 项目移除是**隐藏**（settings `hidden-projects`）：内核没有 `project.delete`，会话不删，落到侧栏「对话」区（有来源提示）。
- 本地 settings 只存三样：`project-paths`（显式添加过的目录）、`project-names`（本地显示名）、`last-project-directory`（新会话默认目录）；`hidden-projects` 记录被移除的目录。
- 会话归属：**projectID 精确匹配优先**；内核给了 projectID 但命中不了（那个项目已被移除）→ **不按路径猜**，落回「对话」区并提示来源；只有没有 projectID 的旧会话才按路径兜底取最深的根。别改成按路径优先 —— `D:/Projects` 这类父目录会把 `D:/Projects/xxx` 的会话全部吞掉。规则只实现一份在 `src/stores/projectIndex.ts` 的 `findProjectByLookup` —— 别在别处再抄一份（抄歪过一次：`chatStore.findProjectForSession` 与它曾各写一份、行为不一致，v1.8.1 已合并）。

### 两条发送路径（`src/stores/chatFlow.ts`）

`sendMessage` 按服务端状态分流：
1. **Agent 模式** — v2 宿主在线，走 `getEngine()`，完整工具调用能力
2. **Fallback** — 宿主不可用时走 `directChat`，会话 ID 带 `ephemeral-` 前缀（刷新即丢，不入 DB）
3. 错误消费后**不要**自动降级，避免重复副作用

### 状态机（`src/stores/chatStore.ts`）

`ServerState` 是 discriminated union：`disconnected | connecting | initializing | ready | error`。
- 改状态时用 `selectors.serverReady(s)` / `selectors.isAgentMode(s)` 派生，**不要**直接记 `status === 'ready'` 字符串到处写。
- 业务逻辑放 `chatFlow.ts` / `sseHandlers.ts`，`chatStore.ts` 只管纯状态 + 薄 action —— 保持这个分层。

### IPC 边界

- 渲染端调原生能力统一走 `getAPI()`（`src/lib/ipc.ts`），**别直接用 `window.electronAPI`**。
- 新增 IPC：在 `electron/preload.cjs` 暴露 + `electron/main.cjs` 的 `setupIPC()` 注册 + `src/lib/ipc.ts` 的 `ElectronAPI` 接口补类型，三处缺一不可。
- 项目相关 IPC：`engine:session:move`、`engine:project:list`、`engine:project:update`（在 `opencodeHost.cjs` 注册），以及 `native:pathExistsMany`（`main.cjs`，批量判断项目目录是否还在）。
- 主进程是 **CommonJS**（`.cjs`），渲染端是 **ESM + TS**。eslint 故意忽略 `*.cjs`（见 `eslint.config.js`），主进程不跑 TS lint。

## 编码约定

- **路径别名** `@/*` → `src/*`（tsconfig + vite 都配了）。
- **Prettier**：无分号、单引号、尾逗号、`printWidth: 120`、`arrowParens: always`、`endOfLine: lf`。写代码就按这个来，别引 eslint-disable 绕风格。
- **TypeScript strict 开启**，但 `noUnusedLocals/Parameters` 关掉。允许 `any`（warn 级），新代码尽量收紧但别为了消 warn 搞大重构。
- **catch 空块允许**（`no-empty: ['error', { allowEmptyCatch: true }]`）—— 主进程清理逻辑常用，别自作主张往里塞 console。
- **类型定义放 `src/lib/xiakeTypes.ts`**（基于上游 OpenCode 的 Zod schema），`types.ts` 只是重导出 + 少量本地类型。新类型优先进 `xiakeTypes.ts`。
- 注释用中文（与现有代码一致），密度跟周围代码匹配。
- **验证回归用例有效性时，回退要显式给提交号** —— `git checkout -- <file>` 恢复的是 **HEAD**，不是修复前的版本：修复已经提交之后这么退，拿到的是修复版 → 跑出来「回退后全绿」，会误判成用例没锁住行为。要退到修复前必须写 `git checkout <修复前提交> -- <file>`（如 `git checkout 873eec2 -- src/stores/projectIndex.ts`）。**改前先备份文件**（`git checkout` 会丢未提交改动），改完还原并复跑。
- **工作区外的临时目录删不掉** —— 回收站启动器只放行工作区内的目标（`rm -- "<工作区外目录>"` 报 `Windows trash execution rejected a target outside the workspace`），`Remove-Item` 被本机硬安全策略直接拦（PowerShell 永久删除不走回收站，且策略明令禁止用脚本 / 文件系统 API 绕过）。能做的只有把目录里的**文件**删掉（走回收站、可恢复），剩下的空目录壳子得让用户自己 `Remove-Item -Recurse -Force` 清 —— 收尾汇报里写清楚，别让用户以为已经清干净。

## 关键陷阱（踩过的坑，别再踩）

1. **打包后白屏/黑屏** — Electron 用 `file://` 加载时 ES module 的 `crossorigin` 会被 CORS 拦截。两个兜底都别动：
   - `vite.config.ts` 的 `removeCrossorigin()` 插件（构建后移除 crossorigin 属性）
   - `electron/main.cjs` 的 `xiake-app://` 自定义协议（带 `Access-Control-Allow-Origin` 头）
   - 协议 handler 里的**路径穿越防护**（先 `decodeURIComponent` 再校验 `resolved` 落在 `dist/` 目录内，既防穿越也阻止暴露 `electron/`、`opencode-dist/` 与日志）必须保留。

2. **API Key 存储迁移** — 老版本明文存 `settings.apiKeys`，现在走 `safeStorage` 加密（`electron/services/secret.cjs`），落在另一个键上。**渲染端别再读 `settings:get('apiKeys')`**，会拿到空。`secret.migrateLegacyIfNeeded()` 在 app ready 后调用，别删。

3. **窗口生命周期** — `mainWindow.on('close')` 拦截关闭、弹**三选一**确认框（退出应用 / 最小化到托盘 / 取消）、调 `cleanupAll()`（停 OpenCode 宿主 + 关 DB + 刷出文件日志流 `logStream` 带 150ms 上限兜底；托盘随退一并销毁；终端与旧 fork 内核 serve 已下线）。任何新增的子进程/连接都要在 `cleanupAll()` 里加清理，否则退出后留僵尸进程。`cleanupAll()` 是**异步单例**：必须等宿主停下再关库 —— 现在走 `opencodeHost.shutdown()`（停宿主 + 封死后续重建）并带 **3 秒超时兜底**，超时也照常退出，绝不让内核 dispose 挡住退出。**内核 `dispose`（= `host.close`）实测稳定不返回**（2026-12-06 两次真机退出都超时，卡在释放 fiber / 插件 / MCP 连接），所以 `stopHost()` 与退出收尾统一走 `disposeHost()`，带超时上限：重启宿主用 `HOST_DISPOSE_TIMEOUT_MS = 2000`（MCP 保存 / 插件启用 / 模型切换不会让 IPC 永久挂住）；**退出路径只给 `HOST_DISPOSE_TIMEOUT_ON_QUIT_MS = 200`** —— 等满 2 秒就是用户感知的「退出卡一会」。收尾后普通退出走 `exitApp()` → `app.exit(0)` 硬退（SQLite WAL 崩溃安全，未提交事务回滚）；若 Windows/Linux 后台已下载更新包（`hasDownloadedUpdate`），`exitApp()` 调 `autoUpdater.quitAndInstall(true, false)` 并挂 1500ms 硬退兜底 + `error` 退出（`electron-updater` 安装失败时内部吞错不退进程，无兜底会成死锁僵尸态）；主动点「重启安装」（`updater:install`）先 `await cleanupAll()` 再装包（同样带兜底）；`updater:status` 供懒挂载的关于页同步后台下载状态。代价是极端情况下旧宿主未完全释放、重启时可能与新宿主短暂共存 —— 根因在内核侧，别把上限去掉。`window-all-closed` 除「macOS 且不在退出流程」外**一律真退出**，否则会留下「窗口没了、托盘已销毁、进程还在」的僵尸态。

4. **退出行为**是产品决策，别改成静默退出：窗口关闭弹三选一（退出 / 最小化到托盘 / 取消），程序化退出（Cmd+Q、自动更新）静默但**同样先等 `cleanupAll()` 完成再退**（`before-quit` 统一 `preventDefault` + 清理 + `app.quit()`；自动更新装包时安装器会等我们退出，清理最多拖 3 秒）。设置「后台运行」（`keep-running-in-background`）为 `true` 时关闭按钮直接缩到托盘不弹框；托盘**常驻**，隐藏后靠托盘右键「退出应用」收尾。

5. **旧版内置 CLI 已彻底退出** — v1.7 起单内核 opencode-v2。旧 CLI 安装器 / serve 启停模块 / HTTP-SSE 客户端 / `TerminalView` 以及旧内核与 `terminal:*` IPC 已全部删除，启动不再检测/下载任何 CLI。别恢复自动安装，也别把 CLI 二进制 commit 进仓库。旧链路脚本 `scripts/build-opencode.cjs` 与 `npm run opencode:build` 已删除（它会清空 `opencode-dist/`、连带删掉宿主需要的 `sdk.mjs`）；内核 bundle 只由 `scripts/build-sdk-bundle.cjs` 生成。

6. **文件日志 `xiake-debug.log`** 优先写在 exe 同目录（打包态遇到只读安装目录如 macOS `.app` / Linux AppImage / Windows `Program Files` 时自动回退到 `userData/logs`，且 `createWriteStream` 必须绑 `.on('error')` 防启动崩溃；开发态 `main.cjs` 与 `opencodeHost.cjs` 统一落项目根目录，`package.json` 打包配置排除 `!electron/**/*.log`）。主进程关键路径用 `debugLog`/`debugError`，别用裸 `console.log`。

7. **新增 Provider 模板**进 `src/config/providerTemplates.ts`，填模板即可在设置页出现，无需改别处。

8. **MCP 配置读写** — MCP 视图走 `engine:mcp:list/save/remove` → `electron/services/mcpConfig.cjs`，读写 `~/.config/opencode/opencode.jsonc` 的 `mcp` 字段（jsonc-parser 保留注释、原子写、语义无变化不落盘）。`headers` / `environment` 的值只在主进程，渲染层只拿 `hasHeaders` / `hasEnvironment` 布尔位。保存 / 删除会重启内核宿主、IPC 可能 reject —— handler 必须 `catch` 出提示并在 `finally` 里无条件回读配置，否则列表停在旧状态。

9. **`opencode.jsonc` 只能增量改** — 凭据 / 模型参数走 `electron/services/opencodeConfig.cjs`，MCP 走 `mcpConfig.cjs`，都基于 jsonc-parser 只改发生变化的节点（保留用户手写注释）、空/不存在文件按 `'{}'` 起步、使用**键序无关的 `deepEqual`** 复核（不要用 `JSON.stringify` 比对象，否则原文件嵌套对象键序不同会永久锁死配置保存）、无语义变化不落盘、不是合法 JSONC 时拒绝写入并把错误回传渲染层；`opencodeConfig` 的 SQLite 记账推迟到 `atomicWrite` 成功后提交，且 `secret.getAllApiKeysWithStatus()` 解密失败或读库异常时绝不清理磁盘上的现有托管 Key。别再用 `JSON.parse` + `JSON.stringify` 整文件写回（会抹掉注释，历史踩过）。两个模块都是纯逻辑，改动必须带单测。

10. **依赖分区决定安装包体积** — `dependencies` 只放主进程运行时 `require` 的包（目前只有 `electron-updater`、`jsonc-parser`）。`@opencode/sdk` 只在构建期被打成 `opencode-dist/sdk.mjs`，渲染层库由 Vite 打进 `dist/`，所以都放 `devDependencies`；放进 `dependencies` 会让 electron-builder 把整棵依赖树（约 280MB）打进安装包。`electronLanguages` 只保留中英文语言包（全量 55 个语言包约 49MB），新增语言需求时在这里加。

11. **内容走轮询，事件只当信号** — v2 事件信封的载荷在 `ev.data`（不是 v1 的 `properties`）。旧版 `translateEvent` 按 `properties` 取，取不到就静默丢弃，除 `server.connected` 外全部丢失 —— 权限弹窗、错误提示、收尾信号都到不了渲染层（v1.7.0–v1.7.1 的存量缺陷，真机回归才暴露）。现在 `electron/services/opencodeEvents.cjs` 只转发信号：收尾（`session.turn.done`）、失败（`session.error`）、权限问答、重命名、删除；文本 / 推理 / 工具条目一律由 `src/lib/engine/opencodev2.ts` 轮询 `message.list` 回放（映射在 `v2message.ts`，工具条目的 id 从 running 到 completed 不变）。两条路别走同一种内容，否则重复出文出卡。轮询要点：内核每轮结束追加一条 `idle` 行且不清理旧行，判定必须带「创建时间 ≥ 本次发送时刻」（`findTurnIdle`）；权限被拒后内核只发 `session.execution.interrupted`、不落 idle 行，只能靠收尾信号结束。**轮询本身另有三条硬规矩（2026-12-06 改）**：① 首拍立即（不再先睡 1.5s），之后按 300/600/1000/1500ms 退避、有变化回最快档、收尾信号会叫醒正在睡的那一拍；② 每拍只取尾部 30 条（`engine:session:messages` 的 `tail` 参数，内核 `message.list` 按 seq 排序 + SQL LIMIT；打开会话 / 回填历史仍走全量）；③ 派发前按 part id 比指纹，**内容没变就不派发** —— 否则每拍都会重建 store、打掉 `MessageBubble` 的 memo、重解析 markdown。`sseHandlers` 里还有第二道等价判定兜底。改事件翻译必须带单测（`opencodeEvents.test.cjs` 的样本取自真机抓包）。

12. **接入 v2 SDK 方法先看它的 Input / Output 类型** — 部分方法没有返回值（`session.update`、`permission.reply`、`session.remove` 等），对 `undefined` 取 `.data` 会直接抛错（重命名曾因此必败，现在是写完回读）；`permission.reply` 的答复字段叫 `decision` 而不是 `reply`。类型在 `@opencode/client/dist/promise/generated/types.d.ts`，内核事件与权限请求的字段定义在 `@opencode/schema/dist/*.d.ts`。

13. **v2 会话目录在 `location.directory`** — `SessionInfo` 没有顶层 `directory`。`mapSession` 必须读 `s.location?.directory ?? s.directory`，否则所有会话目录为空：项目分组全错、项目也建不出来（v1.8.0 修过一次）。

14. **会话列表不要按 `mySessionIds` 过滤** — 这份 id 名单存在 settings 里，多实例并发会互相覆盖，覆盖后真实会话会在界面上「凭空消失」（用户遇到过）。内核库是应用私有的（`~/.xiake/opencode/opencode.db`），直接展示内核真实列表，只排除子代理会话（有 `parentID`）。

15. **ContextMenu 的全局关闭监听要延迟挂载** — 右键触发菜单时，触发它的那次 `contextmenu` 事件可能还在派发；`useEffect` 里同步 `document.addEventListener('contextmenu', close)` 会立刻把刚打开的菜单关掉，表现为「右键没反应」。现在 `ContextMenu.tsx` 用 `setTimeout(0)` 延迟挂监听，触发点也加了 `stopPropagation`。改菜单行为时别把这两道去掉。

16. **项目多时不要平铺菜单** — 项目数量无上限且可能同名。选择项目统一用 `ProjectPicker`（搜索 + 键盘），标签用 `projectUniqueLabel`（同名补父目录）；右键菜单只保留一条「移到项目…」。

17. **内核离线/重启时不要清空列表** — `loadSessions` 在 `getEngine().isConnected` 为 false 时直接返回；`loadProjects` 在内核失败且本地无清单时保留上一次结果。否则切视图或宿主自愈的那几秒，侧栏会变成「暂无对话」、项目全没。配套两条：① `engine:session:list` 在宿主没起来或查询出错时**必须抛错**，不能 `return []` —— 渲染层把空数组当成「真的没有会话」，会把侧栏清空；② 内核不可用时重建项目条目要**沿用上一次的 `id`**，用空 id 会让所有带 `projectID` 的会话失配、整片掉进「对话」区。

18. **`session.list` 默认只返回最新 50 条** — 主进程必须按 `cursor.next` 翻页（`engine:session:list` **每页都要显式带** `limit: 200` + `parentID: 'null'`，最多 50 页 ≈ 1 万条）。**游标只携带上一页的过滤条件与顺序，不带 `limit`** —— 翻页漏传 limit 会让第 2 页起退回默认 50 条，上限悄悄掉到约 2500 条。否则新会话会把旧会话挤出列表：项目里的会话数忽多忽少，某个项目的会话全被挤出时项目会直接从侧栏消失（v1.8.0 修过）。项目行数字 = 该项目目录下的根会话数（不含归档、不含子代理会话；置顶会话同时计入项目与置顶区）。
19. **打包后窗口 / 托盘图标路径** — `build/` 不进 asar（`package.json` 的 `build.files` 只有 `dist/ electron/ opencode-dist/`），所以 `path.join(__dirname, '../build/icon.png')` 在打包后指向 `app.asar/build/icon.png` 这个不存在的文件 → 窗口没图标（实测 `WM_GETICON = 0`）、任务栏退化成空白、托盘也是空图标。图标统一走 `resolveAppIconPath()`：`extraResources` 同时拷出 `icon.ico` 与 `icon.png`，打包态 Windows 优先 `.ico`、Linux/macOS 优先 `.png`（Linux `nativeImage` 不认 `.ico`），开发态读仓库 `build/`。别再在代码里直接拼 `__dirname/../build/...`。

20. **宿主自愈不能重建「主动停止」的实例** — 事件泵在事件流结束时一律自愈重建，但重启宿主 / 退出应用时流同样会结束：重建出来的第二个内核会让退出流程卡住（`app.quit()` 被 `cleanupAll()` 挡着）、内核库被重复打开，表现为「点退出没反应，要再关一次」。现在 `stopHost()` 先把实例登记进 `stoppedHosts`（WeakSet）再 dispose，事件泵看到就 return；退出走 `opencodeHost.shutdown()`（置 `finalShutdown`，把 `ensureHost` 与自愈一起封死）。改事件泵或宿主生命周期时别把这两道去掉。`eventUnsub` 目前无人赋值（事件订阅走 `for await`），别指望它能主动断流。**已真机验证**（2026-12-06）：点关闭 → 确认框 → 「退出应用」→ 全部 electron 进程 2.76 秒退干净、无僵尸，日志确认「事件流因主动停止而结束，不重建宿主」。

21. **免费模型的挑选与失效兜底** — 缺省模型不再是「目录里第一个免费的」：`src/lib/freeModelState.ts` 的 `rankFreeModels` 先按能力过滤（**不支持工具调用的免费模型直接淘汰**，如 `jev-1.13-free`），再按偏好名单（DeepSeek V4.1 Flash → MiMo V2.6 Flash，家族正则不绑版本号）→ 能力分 → 上下文长度排序。失败记录**落盘**在 settings 键 `free-model-failures`（模型 / Provider 失败记 24 小时、额度类只做 2 分钟短冷却（`retryAfterMs` 是账号日额度的重置时间，不能当模型冷却），重启不再重试坏模型），设置 → Provider → 「免费模型」可查看与清除。内核 `model.list` **不带能力字段**，能力与「是否已下架」来自主进程 `native:zenCatalog`（抓 `https://opencode.ai/zen/v1/models`，缓存 10 分钟）—— 渲染层别自己 fetch 官方目录（打包后 CORS / 代理都不稳）。用户手动选过的模型被自动换掉时走 `setModel`（保持「用户显式选过」），否则走 `applyDefaultModel`（它在 `modelPickedByUser` 为真时是空操作）。**并发加载有守卫**：`loadModels` 会随 `serverStatus` / `lastError` 重跑，晚完成的旧请求会覆盖新结果（启动时第一轮走兜底目录慢、第二轮拿到内核目录并选好模型，第一轮的兜底结果后到会把选项盖回模板模型 → 界面显示「选择模型」、弹层只剩模板模型）。现在只有最后一次加载能写状态 / 挑缺省（`loadSeqRef`），且兜底目录不许盖掉已拿到的内核目录（`kernelOptionsRef` + `modelOptions.pickAppliedOptions`）。改这段时别把这两道去掉。

22. **界面能比内核先点：等不等宿主，按 handler 分三档** — 内核宿主是**异步**启动的（`initSSE` → `connect` → `ensureHost`），应用一启动界面就能点，这时 `host` 还是 null —— 直接用会抛 `host not running`。渲染层 `createSession` 原来只 `console.error` 吞掉，于是「新建对话」静默失败：侧栏不出现新会话，`currentSessionID` 还指着上一条对话，紧接着发的消息被送进上一条对话（真机 2026-12-11 复现）。现在渲染层 `createSession` 失败时清掉 `currentSessionID` 并把真实原因写进 `lastError`；引擎层 `createSession` 之前先 `ensureReady()`（顺带把 `isConnected` 置上，否则首条消息被判成「内核离线」走 directChat、不进内核库）。

**三档清单**（主进程 `electron/services/opencodeHost.cjs`）—— 「等不等宿主启动」按 handler 语义分档，别混用：

| 档 | 语义 | 等不等宿主启动 | 现在谁在用 |
| --- | --- | --- | --- |
| 用户动作类 | 用户点一下就要立刻看到结果 | **等** —— `requireHost()`：必要时启动宿主、等它就绪，上限 30s，失败抛真实原因 | `engine:session:create` |
| 列表刷新类 | 后台刷新，界面可以先用旧数据 | **不等** —— `requireHostForList()`：**不主动启动宿主**（启动由 `engine:ensureHost` 负责，渲染层 `connect()` 走那条路）；宿主已在就查，正在启动（`hostStarting`）或正在停启重启（`restartingCount > 0`，覆盖 `stopHost()` 2s 停机窗口及 `superseded` 重试）就短等 ≤5s，没有就立刻抛错 | `engine:session:list` / `engine:project:list` / `engine:session:messages`（无 `tail` 全量翻页） / `engine:session:form:list` |
| 轮询类 | 每拍都要回来的数据 | **绝不** —— 宿主没就绪就抛/返空，调用方自己降级 | `engine:session:messages`（带 `tail` 轮询）等 |

**别把这两道去掉**：用户动作类必须拿到真实原因；列表类不许把界面钉住 30 秒 —— 改动前 `engine:session:list` 是「host 不在就立刻抛」、`engine:project:list` 是「host 不在就返回 `{ok:false}`」，都不等；被换成 `requireHost()` 后一次刷新失败会把界面卡半分钟，而它要的只是「刷新一下」。

**列表类失败时渲染层必须能降级**：`loadProjects` 单独 catch `listProjects`，视作 `kernel.ok=false` 走已有的降级分支（本地 `project-paths` / `hidden-projects` 的变更照样生效，上一次的 id 沿用）—— 以前这里是裸调 `listProjects()`，它一抛整个 `Promise.all` 就 reject、`set({projects})` 不执行，宿主挂着时「移除项目」这类本地变更全都不生效；`loadSessions` 保留上一次的列表。

**其余用户动作类 handler 还没进第一档**：`engine:session:move` / `update` / `delete`、`engine:project:update`、`engine:permission:reply` 等目前是「host 不在就返回 `{ok:false, error:'host not running'}`」，**不**等宿主 —— 它们是否该等要逐个确认语义，不在这一轮改动范围。

23. **别把「有会话的目录」自动写回 `project-paths`** — `project-paths` 的语义是「**用户显式添加过的目录**」，不是「出现过会话的目录」。`loadProjects` 原来会把有会话的目录并进去并**落盘**，代价有三：读路径（它被 `loadSessions` 调用）偷偷改用户设置；用户再也分不清哪些是自己加的、哪些是它自作主张加的；想撤销只能走 `removeProject`，而那条路是塞进 `hidden-projects`（隐藏 ≠ 取消添加）。真机 2026-12-11 复现：把会话「移到项目」到一个临时目录，那个目录立刻成了永久项目，还得手工还原三个设置键才抹掉。现在自动项**只在内存里当项目**：会话还在就显示、会话删光就消失；要长期保留的目录让用户自己添加一次。回归测试在 `src/stores/chatStore.projects.test.ts`（把修复回退会红 3 例）。

24. **清 `lastError` 别拿 await 之前的旧值** — `createSession` 成功时只清「新建对话失败」那一条（前缀常量 `CREATE_FAILED_PREFIX = '新建对话失败：'`，`src/stores/chatStore.ts`），发送失败等其它错误条要留着（状态栏里 `lastError` 优先级最高，留着会一直挂在那儿）。判定必须在 `set` 回调里按**写回那一刻**的 `state.lastError` 现算 —— 拿 await 之前取的旧值判，等内核期间恰好冒出的那条新发送失败会被一起清掉（错误条凭空消失）。两条路径互不影响：发送路径不走这个 action（`chatFlow` 自己 `getEngine().createSession()`），且每轮发消息前本来就会清一次 `lastError`。用例在 `src/stores/chatStore.createSession.test.ts`（回退该判定 → 精确 1 例红）。

25. **内核不可用时，本地变更必须照样生效** — `loadProjects` 在 `!kernel.ok && paths.length === 0 && get().projects.length > 0` 时会**提前 return**（内核没就绪且本地没有显式项目清单，保留上一次的列表防闪没）。那一支原本整段跳过末尾的 `set({ projects, hiddenProjects, lastProjectDirectory })` —— 移除项目（写 `hidden-projects`）与改名（写 `project-names`）都写进了设置，store 却没更新，用户看到「点了没反应」，得等内核恢复才生效（2026-12-13 复核发现）。现在这一支自己写回：按 `hidden-projects` 把目录剔出列表、按 `project-names` 同步名字、`hiddenProjects` / `lastProjectDirectory` 一并写回；内核独有（本地没清单）的项目原样保留，防闪没。`pickDefaultDirectory` 本来就有兜底（last 目录不可见就退回第一个可见项目），被移除的目录不会被当成新会话默认目录。用例在 `src/stores/chatStore.projects.test.ts`（回退该修复 → 精确 1 例红）。

26. **旧 ID 沿用要放在「自动项目补建」之后** — 内核不可用时要沿用上一次的 id（`prevByDir`），否则会话带 `projectID` 会全部失配、整片掉进「对话」区。顺序错了照样失配：自动发现的项目（只有会话、不在 `project-paths` 里）是在「有会话但目录没登记」的补建循环里才进 `byDir` 的，沿用循环跑在它前面就够不着 —— id 留空 → `findProjectByLookup` 命中不了 `projectID` → 会话失去归属、项目计数偏小。`2edbee3` 取消自动目录写回 `project-paths` 之后这个场景更容易出现。现在沿用整块挪到补建之后（`src/stores/chatStore.ts`）。用例在 `src/stores/chatStore.projects.test.ts`（回退该修复 → 精确 1 例红）。

27. **错误分类要跟着本次错误走** — `lastError`（文本）与 `lastErrorInfo`（分类）是两套状态，状态栏的「去配置 / 登录」「换个模型」按钮**只看 `lastErrorInfo.category`**（`needsModelSetup`），跟错误文本无关。`createSession` 成功时清 `lastErrorInfo`，**失败分支原来只改 `lastError`** —— 上一条发送失败（额度用完）的分类还挂着，文本写「内核未运行」、按钮却催你去充额度，排查方向直接被带偏（2026-12-13 复核发现）。现在失败分支用 `toErrorInfo(translateModelError(reason))` 重建，分类不了就置 `null`，**绝不留着上一条的分类**；别的地方改 `lastError` 时同理想一遍 `lastErrorInfo`。用例在 `src/stores/chatStore.createSession.test.ts`（回退该修复 → 精确 1 例红）。

28. **一轮 = N 条助手消息，折叠要按轮不按消息** — v2 内核每跑一次工具就落一条助手消息（一轮十几条、二十来个工具是常见量级，真机实测一轮 19 个工具）。`splitTurnParts` / `TurnActivity` 原本按**单条消息**折叠，`MessageList` 也是逐条消息渲染 —— 一轮会摊成 N 个「模型头 + 活动行」，每行只写「2 个工具」，高度和阅读成本都失控（v1.8.0 的「整轮活动行」是照 v1 的 step 分块做的，v2 迁移后消息粒度变了，折叠的单位对不上）。现在 `toolMeta.ts` 的 `groupTurns()` 把连续（中间没有用户消息）的助手消息合成一轮，`MessageList` 按轮渲染 `MessageBubble`：整轮一个模型头 + 一行活动行（工具数整轮汇总）+ 最终回答。失败卡片挂在**末条空消息**上（`isEmptyTurnEnd`）：内核失败会留一条没有 part 的助手消息，不能按整轮判空 —— 前面几轮跑过工具时整轮并不空，按整轮判会把失败卡丢掉。另外 `ToolCallCard` 必须 memo：一轮二十来个工具卡，不 memo 每帧都要全量重渲染。**`MessageBubble` 的 memo 也要保住**：分组每次都造新的 `TurnGroup` 对象，直接拿它当 prop 会把 memo 全部打掉 —— 每拍全量重渲染 + 重解析 markdown（陷阱 11 说的就是这件事）；现在用自定义比较器按**消息对象**判重（`toolMeta.isSameTurn`），store 只重建真正变了的那条消息，比消息对象才准。用例在 `src/views/ChatView/toolMeta.test.ts`（回退该修复 → 精确 3 例红：关掉合并 3 例、把「轮末为空」退回「整轮为空」1 例；把 `isSameTurn` 改成恒真 → 精确 2 例红）。

29. **免费额度是账号级共享的日额度（北京早 8 点重置）；`retryAfterMs` 不是模型恢复时间，冷却只给 2 分钟** — 撞到 `[provider.free-limit]` 时模型本身没坏，换另一个免费模型也照样撞（2026-12-05 用户从 `deepseek-v4.1-flash-free` 切到 `hy4-flash-free` 同样 429）→ 别写「换个免费模型就能继续」这种引导。2026-12-13 直连 Zen 实测（各发一条 `max_tokens=1` 的最小请求）：**同一个账号的两份 OAuth 凭据都被拒**，`retry-after` ≈ 47523 秒 → 次日 00:00 UTC = **北京时间 08:00**，所以 `retryAfterMs` 是「整个账号的免费日额度何时重置」，不是「这个模型多久能再用」；同一天实测 12-05 报错后 18 秒、12-13 闲客被拒 83 秒后，同一个模型都成功过（账号级池子会小幅回补）。因此 `freeModelState.quotaFailureTtl()` **固定 2 分钟、不看 `retryAfterMs`**；**只拉黑实际失败的那一个模型**，全局闸门 `markFreeModelsUnavailable()` 保持 1 分钟短冷却（只防「内核还没回放出失败消息、缺省模型又立刻选中同一个」）。`freeModelState` 读回落盘记录时按报错把老版本记的 24 小时纠正成 2 分钟（已过期就丢弃）。文案也跟着改：`errorTranslate` 的 quota 类改成「免费额度暂时用完 / 稍后重试」，别引去充值、也别暗示换免费模型有用。其余失败（地区限制、凭据失效、上游不可用）仍记 24 小时。用例在 `src/lib/freeModelState.test.ts` 与 `src/stores/sseHandlers.test.ts`。

30. **失败引导卡要留在失败的那一轮上** — 内核失败会留下一条没有 part 的助手消息，那条消息所在的轮次就是失败现场。失败卡片原来只挂在「最后一条助手消息」上（`isLastAssistant`）：后面一发新消息，上一轮的失败提示就没了；会话级错误又是「只留最后一次」，第二次失败会把第一次的现场冲掉。现在 `sessionErrors` 存**历史**（`errorTranslate.appendSessionError`，上限 20），`toolMeta.assignTurnErrors()` 按时间把每条错误归到「它发生之前最近的那条空消息轮次」，`MessageList` 算一次传给气泡。被用户中断留下的空轮次不会错挂后来的错误 —— 别把归属改成「取最近一条空轮次」。另外：**新一轮开始不要再清会话错误历史**（`chatFlow` 里那行 `clearSessionError` 已删），只清状态栏的错误条。用例在 `src/views/ChatView/toolMeta.test.ts`（回退 → 精确 3 例红）。

31. **升级安装失败的真正原因是「安装目录里有文件被占用」，不是「应用没跑起来」** — electron-builder 的卸载器在 `--updated`（安装器必传）时走 `atomicRMDir`：把安装目录里的文件逐个改名到 `$PLUGINSDIR\old-install`，**任何一个文件被占用就 Abort**（退出码非 0）→ 安装器重试 5 次后报「Failed to uninstall old application files」并以**退出码 2** 结束。实测（本机 2026-12-13）：被占用的正是 `D:\Xiake\resources\app.asar`，持有者是 **MiniMax Code 自己**（Restart Manager API `RmGetList` 查出来 PID 17012）—— 与应用在不在运行**无关**（跑着失败、不跑也失败；卸载器单独跑、不带 `--updated` 时 2.3 秒退出码 2 且什么也没删）。另有一处观察（**不是本次失败的原因** —— 本次是在应用**没运行**的状态下复现的）：应用的关闭确认框让「优雅关闭」永远不生效（`taskkill` 不带 `/F` 只发 WM_CLOSE，应用弹框后仍活着）。处置：① 先用 Restart Manager 查占用者，是自己的进程就关掉它；② 绕开卸载步骤 —— 先让旧版卸载器**不带 `--updated`** 跑一遍（它走 `RMDir /r` 而不是 `atomicRMDir`，能清掉目录与注册表项；被占用的文件留着不碍事），安装器随后读不到 `UninstallString` 就会跳过卸载直接覆盖安装（`CopyFiles` 能**原位覆盖**被占用的文件，实测 asar 哈希与构建产物一致）；③ 兜底：平铺替换 `resources\app.asar` 与 `xiake.exe`（asar 完整性哈希写在 exe 里，两者必须同批替换，否则 electron 启动即中止）。

32. **失败要记在「实际失败的模型」上，不是界面当前选中的模型** — `session.error` 事件里**没有模型信息**（`SessionError.Error` 只有 type / message / status / response / retryAfterMs），原来 `sseHandlers.handleSessionError` 用 `state.currentProvider` / `state.currentModel` 记账：用户在失败后换了模型、或内核自己 fallback 过，就会把**无辜的模型**拉黑。2026-12-13 实测：真正失败的是 `opencode/mimo-v2.6-flash-free`，却被记到用户自己的 `deepseek/deepseek-flash` 名下 —— 付费模型被「免费额度用完」误伤。现在记账挪到 `handleMessageUpdated`：内核的失败消息自带 `model`（`mapV2Message` 把 `model` 与 `error` 一起映射进 `info`），用它才准；只认「5 分钟内发生」的失败，回填历史的旧失败不会重新拉黑模型；额度类错误再一道保险 —— provider 不是 `opencode`（用户自己的 Key）时不记模型黑名单。用例在 `src/stores/sseHandlers.test.ts`。

33. **忙碌时发送走内核队列（`session.inbox`），不要自己攒本地队列** — v2 的 `session.prompt` 有 `delivery: 'queue'`（当前这一轮跑完再发）/ `'steer'`（插话）；界面忙碌时在 `chatFlow` 置忙**之前**算出 `alreadyBusy`，带 `delivery:'queue'` 发出去，内核会在当前轮结束时自动发出并开启新的一轮，排队条读的就是同一个 `session.inbox`（首屏列表 + `session.inbox.*` 事件增量）。五条别踩：① **排队发送不推进 `turnSentAt`、不起轮询** —— 否则当前这轮的 idle 行会被当成排队消息那一轮的收尾；改由 `session.status busy` 事件重新起拍（顺带覆盖定时任务 / 别的客户端发起的轮次）；② **上一轮处于收尾 / 4.5s 宽限期（`turnDone` / `pollInGrace`）时紧接送达的排队 `busy` 必须强制重启新一代轮询**（`startPoll(sid, true)` 并推进 `turnSentAt`），绝不能被 `!this.polling.has(sid)` 吞掉，否则旧 `idleRow` 或旧宽限期会把新一轮提前置空闲、整轮回复失踪；③ **事件载荷是 `{ sessionID, inboxID, item }`，`item` 是 `{ type, payload: { text } }`、本身不带 id / sessionID** —— 两样都得从外层补齐再归一化，漏了事件归约静默失败，排队条只能等下一次列表刷新；④ **输入框忙碌时不能 `disabled`** —— 原来 textarea 带 `disabled={isBusy}`，忙时根本打不了字、排队入口等于不存在（单测覆盖不到，真机点出来才发现）；⑤ 内核 `prompt` 收下排队消息要 **2.4–3.3 秒**（2026-12-13 本机探针：`session.inbox.enqueued` 与 prompt 返回同一毫秒），所以排队条约 3 秒后才出现 —— 是内核 admission 延迟，不是刷新慢，别去优化渲染层。取消走 `session.inbox.cancel`；列表类 IPC 不主动起宿主、失败保留旧值（同 17 / 22）。用例在 `src/lib/engine/inbox.test.ts`、`src/lib/engine/opencodev2.test.ts`、`src/stores/chatStore.test.ts`、`src/stores/sseHandlers.test.ts`、`electron/services/opencodeEvents.test.cjs`。

34. **检查点回滚是「客户端截断 + 内核两步提交」，截断必须早于按轮分组** — 内核 `session.revert` 三个方法：`stage(sessionID,{messageID, files?})` 只写回滚点并发 `session.revert.staged`，**不删消息**；`commit(sessionID)` 才按 `seq >= 边界` 删消息（**连边界那条一起删**）并发 `committed {sessionID, to}`；`clear` 撤销。三条都要求会话 idle，忙时回 `BusyError`（统一转 `lastError`，别静默）。六条别踩：① 内核 `message.list` **不按 revert 过滤**（实测 `plan` / `commit2` 只做文件快照与删除），所以「确认后会剩什么」只能在渲染层截断 —— `MessageList` 用 `sessionRevert.messageID` 切 `visibleMessages`，**必须切在 `groupTurns` 之前**，否则一轮被切成半轮（模型头还在、回答被藏）；② `files` 默认不传（`files:false` 语义）—— 传了 stage 会写用户工作区文件，UI 不给勾选项，`fileCount>0` 才在回滚条提示「连带恢复 N 个文件」；③ **`prompt` / `compact` 之前存在回滚点会被自动 commit**，回滚条必须写明「发送新消息会自动确认这次回滚」，否则用户以为消息还在；④ commit 要两步确认 —— 它会连边界消息一起删；⑤ 状态首屏从 `SessionInfo.revert` 派生（重启 / 切会话恢复），之后由 `staged / cleared / committed` 三条事件维护（committed 复用 cleared 的归约），删会话时一并清；⑥ 主进程三个 handler 走**用户动作档** `requireHost()`（点一下就要结果，别落进列表档）。用例在 `src/lib/engine/revert.test.ts`、`src/lib/engine/opencodev2.test.ts`、`src/stores/chatStore.test.ts`、`src/stores/sseHandlers.test.ts`。

35. **「已停止」是显式标记，别从 idle + 队列非空派生** — 内核只在**正常收尾**时排空 inbox：用户点停止后排队项不会立刻发，要留到下一次正常结束（真机 2026-12-13 实测 21:11 停止、21:12 那轮跑完才发）。文案若继续写「当前回答结束后自动发送」就是直接说错。现在 `chatStore.inboxPaused[sessionID]` 在 `abortSession` 的两条退出路径上置位（仅当该会话队列非空）、新一轮发送时清位、队列被清空时清位，`QueuedMessages` 据此换成「本轮已停止，下一次回答结束后发送」。**不要用 `status === 'idle' && 队列非空` 派生** —— 「正常结束 → 内核投递」之间会闪一次错误文案。**admission 窗口也要能标上**：内核收下排队消息要 2.4–3.3 秒，入队事件还没到就按停止时 `sessionInbox` 为空，靠 `chatFlow` 的 `pendingQueuedSends` 在途计数（`pendingQueuedSendCount`）兜底；队列被事件清空（`delivered` / `cancelled`）时 `handleInboxRemoved` 同步清 `inboxPaused`，空列表的 `refreshInbox` 要先清标记再走 `same` 短路。用例在 `src/stores/chatStore.test.ts` 与 `src/stores/sseHandlers.test.ts`。

36. **技能目录名与设置页写入按不可信输入处理** — 技能名来自编辑器 frontmatter 与下载的 `SKILL.md`：`electron/services/files.cjs` 的 `skillDirFor` 必须拒绝路径分隔符、`..`、Windows 非法字符，`path.resolve` 后还要校验仍在 skills 目录内（否则 `writeSkill` 可以把文件写出目录、`deleteSkill` 可以递归删任意目录）；非法名称抛错，`SkillsView` 捕获后弹 toast。设置页 API Key 用 `ProviderCard` 本地 draft，只在失焦 / 回车提交（原来 `onChange` 每敲一个字符就写 `opencode.jsonc` 并重启宿主）；`ProvidersTab` 等 Key 与参数都读回（`loaded`）后才挂载卡片，否则 `ParamsEditor` 拿空初值渲染且「+ 添加模型」会覆盖已保存的自定义模型；清空 `baseURL` / `limit` 时面板传的是 `undefined`，`planConfig` 必须用 `Object.prototype.hasOwnProperty` 按键存在判定摘除（`!== undefined` 永远不成立）；自定义 Provider 添加要把 baseURL 与模型条目经 `syncConfig` 同步进 `opencode.jsonc`，只写 apiKey 在内核模式下等于不可用。

37. **提问表单（session.form / question 工具）没答完这一轮会一直挂住** — 内核内置 `question` 工具，默认 Build / Plan agent 都 `allow`（`opencode.agent` 预设）；工具体调 `forms.ask()`：`form.create` 后 `Deferred.await`，**没有超时**，只有 reply / cancel / interrupt 才放行 —— 界面侧此前把 `form.created/replied/cancelled` 当空信号丢掉，模型一提问就只剩一个 running 的工具卡、没有任何入口回答，只能点停止。现在 `src/lib/engine/form.ts` 归一化字段（未知 type 丢弃、`external.url` 仅放行 `http:`/`https:`）+ `when` / `hidden` 级联联动求值（`resolveVisibleFields`，空串/空数组视作未填，父字段隐藏时级联子字段同步隐藏且不提交）+ 校验（与内核 `validateAnswer` 同口径：required / 长度 / pattern / format / minimum / maximum / minItems / maxItems，非必填空 `multiselect` 跳过 `minItems`）+ 构建提交答案；`chatStore.sessionForms` 存待答表单（`form.*` 事件入列 / 出列，`setCurrentSession` 用 `form.list` 首屏补齐，宿主没就绪保留旧值，`refreshForms` / `replyForm` / `cancelForm` 均带序号守卫）；`FormPanel` 贴在输入框上方（**表单卡 > 回滚条 > 排队条**，`MultiSelect` 独立正交维护预设勾选与自定义文本）。四条别踩：① 内核 `validateAnswer` 要求 **所有 external 字段无条件带 `true`**（「已确认」），`buildFormAnswer` 自动补；② `hidden` 与 `when` 不满足的字段**不校验也不提交**；③ `AlreadySettled` / `NotFound`（别的窗口已答 / 已失效）→ 卡片收起 + 轻提示（toast），`InvalidAnswer` → 保留卡片红字提示，两者都**不写 `lastError`**；④ 内核 `session.form.list` 走列表刷新档（`requireHostForList`），get / reply / cancel 走用户动作档（`requireHost`）。用例在 `src/lib/engine/form.test.ts`、`src/stores/sseHandlers.test.ts`、`src/stores/chatStore.test.ts`、`src/lib/engine/opencodev2.test.ts`。

38. **外链协议白名单、Electron 弹窗限制与并发守卫细节（2026-12-23 全量审计补强）** — ① **外链安全与 Markdown 链接**：`main.cjs` 的 `setWindowOpenHandler` 强制校验协议仅放行 `http:`/`https:`/`mailto:`（防止提示注入借 `file://`/UNC 触发 `shell.openExternal`）；`src/lib/markdown.ts` 在 DOMPurify `afterSanitizeAttributes` hook 中先剥离所有原始 `target`，再只给安全协议 `<a>` 补 `target="_blank" rel="noopener noreferrer"`（否则 Electron `will-navigate` 拦截会让 Markdown 链接全部点不动）。② **不要在渲染层用 `window.prompt()`**：Electron 不支持 `window.prompt()`，重命名对话/项目走自定义 `Modal`；对话栏折叠/隐藏时弹层组件（`ProjectPicker` / 重命名 `Modal`）须留在 `return null` 之前渲染，避免跨视图点 `+` 被吞。③ **Zustand `seq` 守卫的 `finally` 不能把 `set({ loading: false })` 绑在 `!silent` 上**：否则并发的静默刷新抢占 `seq` 后会把非静默加载的 `loading` 永久锁死在 `true` —— 统一用 `if (seq === latestSeq && get().loading) set({ loading: false })`。④ **轮询新轮次强制重启**：上一轮报错/中断进入 4.5s `graceDeadline` 宽限期时，用户立刻重发不能复用旧轮询，必须 `startPoll(sid, true)` 递增 `pollGen` 终止旧轮询；长会话全量读取 `engine:session:messages` 无 `tail` 时必须按 `cursor.next` 翻页（内核默认截断 50 条）且走 `requireHostForList()`。⑤ **离线 `ephemeral-` 会话恢复**：内核恢复 `ready` 后 `sendViaAgent` 遇到 `ephemeral-` 会话须自动建真实内核会话，`loadMessages` 与 `deleteSession` 对 `ephemeral-` 跳过内核调用。⑥ **所有 `Enter`/`Escape` 交互统一拦截 IME 组字**（`isComposing || keyCode === 229`），避免中文输入法选词上屏误发消息或误关面板。

39. **启动期白屏诊断、SDK 字段差异与三轮体检边界（2026-12-23 v1.10.0）** — ① **`public/error-catcher.js` 必须仅限启动期且只拦 `SCRIPT`/`LINK`**：打包态 `xiake-app://` 下发了 `img-src 'self' data:`，若在捕获阶段永久监听所有元素 `error`，聊天 Markdown 里出现任意外链图片触发 CSP 拦截或 404 时会直接拉起 `z-index: 99999` 全屏红屏锁死应用；现在仅捕获 `SCRIPT`/`LINK` 及启动期 JS 错误，并在 `src/main.tsx` 挂载后调用 `__XIAKE_DISARM_ERROR_CATCHER__()` 立即撤除监听与定时器。② **SDK 字段差异两处坑**：内核 `SkillInfo` 的路径字段是 `path`（不是本地 `readSkills` 的 `location`），`SkillsView` 的分类判定、编辑保存、路径展示均须兼容 `location || path`；内核 `TokenUsageInfo` 没有 `total` 字段（只有 `input/output/reasoning/cache`），`ContextUsageBar` 走 `toolMeta.sumTokenInfo()` 兼容分项求和并按 `sessionRevert` 截断。③ **技能 URL 下载必须校验协议与体积**：`webSecurity: false` 下渲染层 `fetch` 可访问 `file://`，`SkillsView` 下载只放行 `http:`/`https:` 且上限 1MB。④ **`ephemeral-` 会话全入口防护**：不仅是发消息/加载/删除，定时任务（`AutomationsView`/`automationsStore`）、检查点回滚（`MessageBubble`/`chatStore`）、切项目（`MessageInput`）、压缩/分叉/归档/Diff/权限/命令面板均须拦截或跳过 `ephemeral-` 假会话 ID。⑤ **密库 JSON 损坏不默返空**：`secret.cjs` 的 `getAllApiKeysWithStatus()` 使用严格读取，DB 中 `apiKeys.encrypted` 损坏时抛错中止同步，绝不误删 `opencode.jsonc` 中的托管 Key。⑥ **发布资产必含 `**/*.blockmap`**：`release.yml` 的 `github-release` 上传清单必须包含 `**/*.blockmap`，否则 Windows 差分更新退化为每次全量下载。

## 发布（详见记忆 `release-workflow`）

- 推 `v*` tag 触发 CI：`git tag -a vX.X.X -m "..." && git push github vX.X.X`
- 发版 CI（`release.yml`）先过质量门（lint / typecheck / test），不过不建包、不发布。
- **码云不上传二进制制品**（v1.8.0 起）：码云 release 只同步「发布页 + 源码归档」，正文指向 GitHub Release。实测 GitHub runner → 码云上传 80–90MB 文件会挂满 job 超时（v1.7.2 / v1.8.0 两次发版都卡在第一个大文件，v1.8.0 挂 59 分钟后被取消、码云 release 零附件）；码云单文件另有 100MB 硬上限（Windows 包 ~104MB 本来就传不上去）。
- 码云发布页由独立工作流 `.github/workflows/gitee-release.yml` 负责（tag 推送自动触发；补跑 `gh workflow run gitee-release.yml -f tag=vX.X.X`）；`release.yml` 只管质量门 + 三平台构建 + GitHub Release。**不再删旧码云 release**（没有附件就没有 1GB 配额压力）。
- **码云建标签字段是 `refs`（复数）与 `tag_message`，响应校验 `name`** —— `POST /repos/{owner}/{repo}/tags` 请求体要写 `{"tag_name":"vX","tag_message":"Release vX","refs":"main"}`；写成 `ref` / `message` 会被拒 `{"messages":["refs is missing"]}`，成功响应是 `{"name":"vX","commit":{"sha":"..."}}`（没有 `tag_name`）。v1.8.1 曾误判为「`ref` 要完整路径 `refs/heads/main`」，但当时靠手动推 tag 绕过后重跑走的是「标签已存在」分支，创建分支一直没实测；v1.9.1 发版再失败才发现字段名与响应校验都错，已在 `8f9431d` / `531b612` 修正并实测建标签成功。标签已存在时 workflow 仍走「已存在」分支跳过创建；补跑用 `gh workflow run gitee-release.yml -f tag=vX.Y.Z`（或先 `git push origin vX.Y.Z` 补标签）。
- 所有 electron-builder 命令加 `--publish never`，发布走 CI 脚本而非自动 publish。
- 发版后更新 `README.md` 的下载链接和 badge 版本号。

**不要主动 commit/push，除非用户明确要求。**

## 其他文档

- `PROJECT.md` — 完整改动记录与设计决策（最权威）；第 1–9 章是旧 fork 内核时代的架构存档，当前架构看本文件
- `UI-REDESIGN-PLAN.md` — V9 OpenClaw 视觉重设计规范（`mc-*` 语义 token、珊瑚粉品牌色）
- `CONTRIBUTING.md` — 开发环境、提交规范、PR 流程
- `README.md` — 用户向说明 + 下载链接
