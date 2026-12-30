<p align="center">
  <img src="build/icon.png" width="128" alt="暇客 Xiake" />
</p>

<h1 align="center">暇客</h1>

<p align="center">
  <strong>AI Agent 桌面工作站 · 单内核 OpenCode v2</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" /></a>
  <a href="https://gitee.com/shdowzh/xiake/releases"><img src="https://img.shields.io/badge/release-v1.11.0-green.svg" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg" />
</p>

---

**暇客（Xiake）** 是 AI 编码 Agent 的跨平台桌面工作站：内置 **OpenCode v2** 单内核（`@opencode/sdk` 进程内宿主，免 CLI、免下载、开箱即用），具备工具调用、文件操作等完整 Agent 能力，珊瑚粉视觉 + 中文友好交互——让 Agent 干活，你摸鱼。

<p align="center">
  <img src="screenshots/chat-main.png" width="720" alt="暇客 聊天界面" />
</p>

## 特性

- **完整 Agent 能力** — 工具调用可视化（实时展示 + 历史回填）、权限请求确认
- **项目 = 工作目录** — 项目直接绑定本机目录，会话从创建起就有正确 cwd；右键「移到项目」走内核 `session.move` 真迁移，不是假分组
- **全模型统一路由** — 所有模型（OpenAI / Anthropic / DeepSeek 等）统一经 OpenCode 内核的 Provider 系统，享受完整 Agent 能力
- **8+ Provider 模板** — 预置 OpenAI、Anthropic、DeepSeek、Groq、阿里百炼、智谱、硅基流动等，填入 Key 即用
- **自定义 Provider** — 支持 Ollama、vLLM、LocalAI 等任何 OpenAI 兼容 API
- **多模型切换** — 实时切换模型，API Key 自动同步到内核配置（`~/.config/opencode/opencode.jsonc`）
- **聊天附件** — 图片直接粘贴、任意文件拖入/点选，AI 按需读取
- **技能管理** — 可视化管理 AI 行为规则，支持从商店下载
- **MCP 管理** — 直接读写内核真正加载的 `~/.config/opencode/opencode.jsonc`，保存或删除后自动重启内核生效；密钥字段只留在主进程，界面不显示其内容
- **记忆编辑** — 用户画像 + 项目记忆，Markdown 实时编辑
- **本地优先** — API Key 经系统加密存于本地 SQLite，并同步到本机内核配置供内核读取；不上传任何第三方
- **免 CLI 开箱即用** — 内核是进程内 SDK 宿主，不需要下载或安装任何 CLI 二进制

## 版本历史

### V1.11.0 — SDK 2.7.0 + MCP 运行时管理 + 代码块高亮复制与渲染提速

- **内核升级与体积瘦身**：`@opencode/sdk` 升级至 `2.7.0`；`build-sdk-bundle.cjs` 升级 target 至 `node24` 并开启空白/语法压缩（保留标识符确保堆栈可读），`opencode-dist/sdk.mjs` 从 2.7.0 未压缩 24.62 MB 瘦身至 17.71 MB（较旧版 2.4.5 未压缩 21.58 MB 更轻，实测宿主冷启 ~400ms）
- **MCP 运行时状态与资源目录**：MCP 页面接入内核 `mcp.list` / `mcp.resource.catalog` / `experimental.mcp.connect|disconnect`，实时显示各服务器连接状态（已连接 / 连接中 / 已停用 / 失败原因 / 需授权）、支持单服重连与断开（无需重启宿主）、展开查看暴露的资源与资源模板，并订阅 `mcp.status.changed` / `mcp.resources.changed` 事件自动刷新
- **代码块语法高亮 + 一键复制**：Markdown 懒加载 chunk 接入轻量 `highlight.js/lib/core`（按需注册 20 种常用开发语言，零首屏开销），代码块新增语言头与一键复制按钮（事件委托严格兼容 CSP）；新增原生剪贴板 IPC（`native:writeClipboard`），解决 Electron 窗口失焦时浏览器 Clipboard API 报 `NotAllowedError` 的问题
- **聊天渲染与轮询提速**：`Disclosure` 支持 `unmountOnClose`，`ToolCallCard` / `TurnActivity` / `ReasoningBlock` 折叠态不再挂载详情 DOM 或对大工具输出做 `JSON.stringify`；`MessageList` 为历史轮次加上 `content-visibility: auto` 跳过屏外排版；轮询 `fingerprint()` 改用无分配递归哈希替代工具条目每拍三次 `JSON.stringify`
- **架构与代码健康**：1,529 行 `opencodeHost.cjs` 按域拆分为宿主生命周期 + `host/{sessionIpc,configIpc,extensionsIpc}.cjs`；清零全部 29 条非 `any` 的 React 19 / Hooks / Fast Refresh lint 警告

### V1.10.0 — 提问表单 + 自定义 Provider 管理 + 全量安全与稳定性加固

- **提问表单（`question` 工具）**：完整接入内核 `session.form`，支持单选 / 多选（含自由输入）、布尔、数字、字符串格式校验、多级 `when` 级联联动与外链确认；表单卡片停靠在输入框上方（表单卡 > 回滚条 > 排队条），支持提交或跳过，模型提问不再挂死
- **自定义 Provider 可查可删**：设置 → Provider 页新增已添加自定义 Provider 列表，支持查看模型、修改 API Key 与一键删除；离线直连 `directChat` 同步跟进最新模板默认模型并尊重自定义 `baseURL`
- **生产环境白屏与安全加固**：启动期白屏诊断脚本（`error-catcher.js`）仅在挂载前监控脚本/样式错误并在启动后自动撤除，彻底修复聊天 Markdown 出现外链图片时被 CSP 拦截触发全屏报错锁死的问题；外链与技能下载强制 `http:`/`https:` 协议白名单与体积校验；自定义协议严格收敛至 `dist/`
- **引擎与状态机更稳**：修复排队消息紧接上一轮收尾/宽限期送达时被轮询吞掉的问题；长会话全量翻页不再截断 50 条；列表刷新短等覆盖宿主重启停机窗口；上下文 token 用量条兼容 v2 分项求和并随回滚截断；离线 `ephemeral-` 会话全入口防护与重连自动建真会话
- **设置、视图与更新体验修复**：用自定义 `Modal` 替换 Electron 不支持的 `window.prompt()`；修复在线模式下内置技能分类与路径显示、拖放遮罩卡死、表单数字框吃尾零、`TodoPanel` 回滚同步与 `todo_write` 识别、MCP/权限并发锁与回读、`AboutTab` 同步后台更新状态；补齐 Windows 发布包 `.blockmap` 恢复差分更新

### V1.9.1 — 设置页与稳定性审计修复

- **API Key 不再敲一个字就重启内核**：设置页 Key 改为失焦 / 回车提交；Provider 卡片等 Key 与参数读回后再渲染，已保存的 Endpoint、参数与自定义模型不会显示为空，也不会被误删
- **Endpoint / limit 清空真正生效**：面板传 `undefined` 时按「键存在」判定摘除，旧值不再残留
- **自定义 Provider 在 Agent 模式可用**：添加时把 baseURL 与模型条目（新增模型 ID 输入，逗号分隔）一并写进 `opencode.jsonc`
- **技能名防路径穿越**：保存 / 下载的技能目录名拒绝分隔符、`..` 与非法字符，解析后必须仍在 skills 目录内
- **状态收尾补齐**：压缩上下文 / 内核命令失败恢复空闲，不再永久卡「执行中」；排队消息在 admission 窗口内按停止仍标「已停止」；队列被事件清空时同步清暂停标记；编辑定时任务保留原落点会话；回滚事件在本地无记录时也重载消息
- **其它**：失败引导卡在下一轮忙碌时不再隐藏；错误分类随错误文本同步清理；删除会话一并清本地状态；协议前缀校验带路径分隔符；`will-navigate` 仅开发态放行 localhost

### V1.9.0 — 检查点回滚 + 忙碌时排队

- **检查点回滚**：悬停任意用户消息出现「回滚」，点一下就把对话退到这条之前 —— 先标记、随时可撤销，确认删除要两步（会连这条一起删），消息列表立刻截断，重启或切会话后仍认这个回滚点
- **忙碌时发送不再丢**：上一轮还在跑时发消息会进内核队列，当前这轮正常结束后自动发出；输入框上方显示「排队中 N 条」，每条都能单独取消
- **停止后的文案不再骗人**：点「停止」后排队条改说「本轮已停止，下一次回答结束后发送」，再发新消息自动复位

### V1.8.4 — 免费额度冷却按实测修正

- **额度冷却固定 2 分钟**：内核给的 `retryAfterMs` 其实是**账号日额度**的重置点（次日 00:00 UTC = 北京时间 08:00，实测约 13 小时），此前被当成「模型恢复时间」写进失败记录 —— 撞一次 429 该模型就被拉黑到第二天。现在额度类失败固定冷却 2 分钟（「免费模型整体不可用」的全局闸门也只 1 分钟），其它失败仍 24 小时
- **失败只记在实际报错的那个模型上**：归属改看内核失败消息自带的 model，不再用界面当前选中的模型记账 —— 免费模型 429 不会再误伤你自己配了 Key 的付费模型
- **文案改口**：不再写「换个免费模型通常就能继续」（12-05 实测换 `hy4-flash-free` 同样 429），改为「免费额度暂时用完，稍后重试；也可以在 设置 → Provider 配置 API Key」

### V1.8.3 — 一轮只占一行 + 额度记录 + 失败卡片归位

- **一轮只占一行**：v2 内核跑一轮会落下十几条助手消息（真机实测一轮 19 个工具），此前按「单条消息」折叠，一轮会摊成一堆「模型头 + 活动行」；现在按「轮」合并 —— 一个模型头 + 一行活动行（工具数整轮汇总），最终回答照旧落在纸上
- **额度用完只记 1 小时**：免费模型「额度用完」的失败记录原先按 24 小时记，额度早就恢复也整天不再重试；现在额度类失败只记 1 小时，其余失败仍 24 小时，落到磁盘的旧记录也会自动纠正
- **失败引导卡留在失败的那一轮**：某轮失败后的修复提示原先会漂移到后面某轮的末尾；现在按时间把错误归到「它发生前最近的那条空消息轮次」，第一轮的红色引导卡不会被后来的成功轮次挤走
- **离线时的本地变更照样生效**：内核没起来时，「移除项目」「改项目名」这类本地改动此前要等内核恢复才生效；现在离线分支也写回界面
- **新建对话失败不再串会话**：新建失败时清掉当前会话指针并写明真实原因，紧接着发的消息不会再被送进上一条对话；错误分类也跟着本次错误走，状态栏的提示不会张冠李戴

### V1.8.2 — 项目归属规则修正 + 列表刷新不再卡住

- **被移除的子项目会话不再被父项目吞掉**：项目匹配改索引查找时规则一度漂移成「projectID 命中不了就按路径兜底」——从侧栏移除的子项目，它的会话会被父目录项目吸收、从「对话」区凭空消失。现在恢复原口径：有 projectID 就只认 projectID，命中不了不猜，会话落回「对话」区并标注来源
- **列表刷新不再把界面钉住 30 秒**：会话 / 项目列表改用「不主动启动内核、启动中短等 5 秒、没有就立刻报错」那一档；内核不可用时项目刷新降级到本地清单，「移除项目」这类本地变更照样生效
- **新建对话的残留错误条会自动清掉**：失败一次后重试成功，状态栏不再挂着那条过期提示；发送失败等其它提示不会被顺手抹掉
- **仓库根的 opencode 配置不会被误提交**：`.gitignore` 根锚定挡住 `opencode.jsonc` / `opencode.json`
- **规则收口**：会话归属规则只实现一份，侧栏归属与输入框项目 chip 用同一套口径；回归用例覆盖「移除子项目 + 父项目可见」与「内核不可用降级」

### V1.8.1 — 渲染提速 + 新建对话修复 + 项目路径不再被自动改写

- **聊天更跟手**：消息列表按需比对（去掉整段 JSON 序列化、每拍不再重建 store），项目匹配改索引查找，工具 / 思考折叠块倒序扫描 —— 长会话滚动与逐字输出的重绘明显减少
- **首屏不再闪原文**：带 `**` / `##` 的消息首帧直接是排好版的 Markdown（此前会先闪一下带标记的原文约 60ms）
- **新建对话不再静默失败**：内核宿主尚未就绪时点「新建对话」，现在会等宿主就绪（上限 30 秒）而不是报 `host not running`；失败时三个入口都给出真实原因，不再只写控制台
- **消息不再串到别的对话**：发送时补建的会话走「显式切换」通道，挂起的创建不会把刚发过消息的会话顶掉
- **项目目录不再被自动改写**：把会话「移到项目」到一个目录，那个目录不会再被偷偷写进「我添加过的项目」清单（读路径改用户设置、想撤销只能隐藏）；目录在有会话时照常显示，会话删光就消失
- **真机回归**：6 个视图、7 个设置页、会话全生命周期、命令面板、消息路由逐项验收，渲染层 0 error

### V1.8.0 — 项目 = 工作目录 + 侧栏重构 + 免费模型兜底 + 外观设置

- **项目改为真绑定**：项目 = 本机工作目录，数据来自内核 `project` 表；新建对话直接落在项目目录，「移到项目」调 `session.move` 真正切换 cwd
- **侧栏收敛为两栏**：52px 图标轨 + 268px 对话栏（项目 / 置顶 / 对话），去掉重复的「聊天 / 项目」入口
- **项目选择器**：新建对话、移动会话、输入框切换项目统一走可搜索弹层，项目多也不会铺满右键菜单
- **输入框显示工作目录**：输入框顶部常驻项目 chip，发消息前就能看到本条消息会在哪个目录执行
- **修掉一批存量问题**：会话目录读错字段、会话列表被本地 id 名单过滤导致「凭空消失」、右键菜单开了立刻被关、项目删不掉、父目录项目吞子项目会话、离线时侧栏被清空、项目计数忽多忽少（内核默认只返回最新 50 条）
- **定时任务**：侧栏新增「定时任务」入口，触发器支持 at / every / cron / event，动作支持 prompt / code / shell；可暂停、恢复、立即运行、编辑、删除
- **插件管理**：设置新增「插件」页 —— 已装列表、启用 / 禁用、检查更新、更新、移除、批量安装；安装前强制「来源可信」确认（插件 server 段在宿主进程内执行任意代码）
- **用量与额度**：设置新增「用量」页 —— token / 成本 / 工具调用 / 按模型分布，以及 Go 额度三个计量与预算（内核 stats 只有全局口径，没有按会话）
- **权限规则**：设置新增「权限」页 —— 增删改 v2 `permissions` 策略（action / resource / effect），旁侧只读展示内核已保存授权
- **todo 清单 / 后台任务 / 桌面通知 / 图片生成**：todo 面板停靠在输入框上方；后台任务抽屉订阅 `job.updated` 实时刷新，完成 / 失败弹系统通知；图片生成结果作为附件插入输入框（不自动发送）
- **托盘与后台运行**：关闭窗口弹三选一（退出应用 / 最小化到托盘 / 取消），新增「后台运行」设置；托盘常驻
- **内核升级**：`@opencode/sdk` 2.4.2 → 2.4.5（无破坏性变更）
- **退出卡死修复**：点「退出应用」此前要再关一次才生效 —— 事件泵在主动停止后仍自愈重建内核、退出被清理流程挡住、窗口全关后不退出；现在主动停止不再重建、宿主停机有 3 秒超时兜底、窗口全关一律真退出
- **会话列表更稳**：列表查询出错不再返回空数组（会把侧栏清成「暂无对话」）；翻页每页都显式带 `limit: 200`（内核默认只给 50 条）；内核不可用时项目条目沿用原 id
- **打包后图标修复**：正式安装版启动后任务栏是空的（打包时 `build/` 不进 asar，图标路径落空）；现在窗口与托盘统一从 `resources/icon.ico` 取图标，开发态任务栏显示 Electron 默认图标属预期
- **截图更新**：README 四张界面截图按新布局重拍

- **整轮活动行**：一整轮的工具 / 思考 / 中间文本折成一行（可展开看时间线，失败数在折叠态也标红），纯文本回答不折叠；轮询改为首拍立即 + 300/600/1000/1500ms 退避 + 内容指纹去重（内容没变不重绘）
- **免费模型挑选与失效兜底**：缺省免费模型按「支持工具调用与推理 → DeepSeek V4.1 Flash → MiMo V2.6 Flash → 其它」挑；下架 / 上游不可用 / 额度用完时自动换下一个并弹提示，失败记录落盘（模型 24 小时、额度 1 小时），设置 → Provider 可查看与清除
- **外观设置**：设置 → 外观新增界面缩放（90%–125%，走 `webContents.setZoomFactor`）、图标轨 / 对话栏开关、对话栏宽度三档、活动行 / 工具调用 / 思考过程显示开关；界面字号改为启动时统一应用（此前重启就丢）
- **模型目录并发守卫**：启动时兜底目录的旧请求不再覆盖内核目录（此前模型已自动选好，界面却显示「选择模型」）；官方目录 IPC 并发去重（启动只拉一次）

### V1.7.2 — 内核事件链路修复 + 多轮对话收尾 + 安装包瘦身

- **多轮对话收尾修复**：内核每轮执行结束都会追加一条 idle 行且不清理旧行，此前「见到 idle 就收尾」让第二轮起的回复不再被轮询补发；现在只认本轮发送之后创建的那条
- **长任务不再断流**：回复轮询上限由 5 分钟提高到 2 小时；收到收尾事件后补拍 3 次即停
- **内核事件链路修复**：主进程按旧字段名读取内核事件，除「连接成功」外的事件全被丢弃（v1.7.0 起的存量问题）。现在按真机抓到的事件形状重写：生成期间有忙态与停止按钮、执行失败有提示、会话重命名可用
- **权限确认可用**：需要授权的操作会弹出确认卡片，可选仅本次 / 始终 / 拒绝（此前弹窗根本不出现，答复字段名也不对）
- **停止真正停止**：点「停止生成」后内核同步中断，不再出现界面已空闲、后台还在跑的情况
- **工具调用可见**：此前工具调用在界面上完全不显示；现在对话进行中就出现工具卡片（运行 → 完成），重开会话也能回填
- **安装包瘦身**：移除被打进安装包却用不到的整棵 SDK 依赖树（约 280MB），并只保留中英文语言包；Windows 安装包由 151MB 降到 约 104MB（仍略高于码云单文件 100MB 上限）
- **内核配置保留注释**：凭据与模型参数写入 `opencode.jsonc` 改为只改变化节点，不再抹掉手写注释；配置不是合法 JSONC 时拒绝写入并在界面提示
- **MCP 视图接入内核配置**：MCP 页面直接读写内核加载的 `~/.config/opencode/opencode.jsonc`（保留注释），保存 / 删除后自动重启内核生效，密钥字段只留在主进程；保存后无论成败都会重读列表
- **附件恢复可用**：图片 / 文本附件此前在 opencode-v2 下被静默丢弃，现经 SDK `prompt.files` 真正送达内核
- **发送失败不再自动降级**：内核在线但发送失败时直接报错，避免重复发送、偷换模型与丢附件
- **不再静默下载内置 CLI**：启动时的自动检测 / 安装已移除；退出时不再强杀同名进程（会误杀其它程序）
- **发版链路加质量门**：发版 CI 先跑 lint / typecheck / test，不过不建包、不发布；依赖安装改用 `npm ci`
- **其它**：聊天顺序反转修复、自定义模型增删与 topP / limit 配置、暇客专属图标、侧边栏移除两个无对应视图的入口

### V1.7.1 — 内嵌宿主的消息链路与状态机

事件泵自愈（宿主死亡后自动重建）、switchModel 入参形状、setAuth 重启竞态、发送后轮询补发渲染事件、默认模型优先选已配置 Key 的 Provider、免费额度用尽的错误提示。

### V1.6.0 — 安全加固 + 发版链路打通

- **🛡️ CSP 内容安全策略**：渲染层启用 `script-src 'self'` 严格模式；白屏诊断脚本外置为独立文件，Inter 字体本地化打包（不再依赖外部 CDN）
- **🔗 外链管控**：markdown 外链交给系统浏览器打开，不再另开继承 `webSecurity:false` + preload 权限的新窗口
- **📦 CLI 国内下载源**：内置 CLI 预编译归档由 CI 转存到本项目码云 release，首次启动下载走国内网络（校验 SHA256）
- **🔁 SSE 连接修复**：修掉重连时旧流未中止导致的**事件双发**，以及连接回调泄漏引发的 **API Key 重复下发**
- **🚦 CI 质量门**：修复失效的 typecheck 门（`| true` 吞退出码导致永远绿）；发布流程补齐 Windows 自动更新清单，并新增发版前自动清理旧 release（码云 1GB 配额）
- **🧹 Provider 模板换代**：按官方文档更新在售模型 ID，新增豆包 / MiniMax / 混元 / OpenCode Zen

### V1.5.0 — 任意文件附件 + 模型能力提示

继 v1.4.0 之后继续打磨附件体验，并解决"模型不支持图片/二进制"导致的报错困惑：

- **📎 任意文件附加**：放开**任意二进制文件**（pdf / docx / xlsx / zip…）。binary 文件以**绝对路径**形式拼进消息，Agent 用 Read / Bash 等工具按需读取，不会浪费上下文
- **🎨 视觉区分**：binary 附件 chip 用**虚线边框 + 扩展名徽章**（PDF / XLSX / DOCX）和"内联附件"明确区分
- **⚠️ 模型能力事前提示**：附加图片时，若当前模型不支持视觉（DeepSeek-V3、Qwen Turbo 等），chip 显示 ⚠️ 角标，引导切换到 GPT-4o / Claude / Gemini Pro
- **🇨🇳 错误消息中文化**：Provider 报错自动转译成中文友好提示 + 建议下一步操作
- **🚧 离线模式拦截**：内核离线时禁止添加 binary 路径附件，明确提示原因

### V1.4.0 — 聊天附件

新增聊天附件功能，支持向对话中附加文件和图片：

- **📎 点按钮选文件**：点击输入框工具栏的回形针按钮，从系统文件选择器选取文件
- **🖱️ 拖入文件**：将文件直接拖入输入框区域，松手即添加（支持多文件批量拖入）
- **📋 粘贴截图**：Ctrl/Cmd+V 粘贴剪贴板截图（ShareX / Snipping Tool 等），图片以缩略图形式展示
- **🖼️ 图片预览**：图片附件在输入框和历史消息中显示缩略图
- **📄 文件路径**：文本/代码文件走 `file://` 协议，AI 可按需读取，不浪费上下文
- **🎬 进出动画**：附件 chip 带滑入/滑出动画，拖入时输入框显示品牌色虚线边框 + 提示文字
- **📱 跨平台文件选择器**：Windows 默认显示所有文件类型；macOS/Linux 保留类型筛选下拉

### V1.3.1 — 稳定性修复

- **窗口可拖动**：修复 Win/Linux 下标题栏空白区无法拖动窗口的问题
- **搜索框居中**：修复 Win/Linux 下全局搜索框因窗口按钮挤压而偏左
- **内存泄漏**：MemoryView 不再在每次渲染重复注册键盘监听器
- **并发发送**：连续发送消息时正确中止上一条请求
- **数据健壮性**：本地持久化数据损坏时安全兜底，不再导致界面崩溃白屏

### V1.3.0 — OpenClaw 风格重设计

对全站 UI 进行 **OpenClaw 风格重设计**：

- **全新视觉系统**：浅色优先、珊瑚粉（#FB7185）品牌色、`mc-*` 语义 token、统一字号与圆角规范
- **统一窗口框架**：macOS 保留系统交通灯，Win/Linux 自绘窗口控件，三平台主题切换一致
- **全局 AppHeader + 宽 Sidebar**：面包屑、中央搜索（⌘K）、主题切换、220px 可折叠侧边栏
- **聊天体验升级**：双边圆角气泡 + 头像/时间戳、大卡片输入区、模型选择器下沉到底部工具栏
- **各 View 视觉收口**：Settings / Skills / Memory / MCP / Terminal 统一卡片、空态、选中态
- **全局搜索**：⌘K 跨会话 / 技能 / 设置快速跳转

详细改造过程与架构决策见：

- [PROJECT.md](PROJECT.md) — 项目总览、架构、完整改动记录
- [UI-REDESIGN-PLAN.md](UI-REDESIGN-PLAN.md) — UI 改造计划与验收清单
- [CONTRIBUTING.md](CONTRIBUTING.md) — 开发环境与发布流程

## 安装

### 下载预编译包

> **GitHub**（全量）：Windows / macOS / Linux 全部安装包与历史版本；**码云**（国内快）：只提供源码归档与发布页，**不附带二进制制品**。
> 码云单文件上限 100MB，且 GitHub runner → 码云上传大文件实测会挂满超时（v1.7.2 / v1.8.0 两次发版都卡在第一个 80MB+ 文件上），所以安装包统一走 GitHub。

| 平台 | 制品（v1.11.0） |
|------|------|
| 🪟 **Windows** (x64) | [⬇ Xiake-Setup-1.11.0-win-x64.exe](https://github.com/shdowzh888/xiake/releases/download/v1.11.0/Xiake-Setup-1.11.0-win-x64.exe) |
| 🐧 **Linux** (x64) | [tar.xz](https://github.com/shdowzh888/xiake/releases/download/v1.11.0/Xiake-1.11.0-linux-x64.tar.xz) / [deb](https://github.com/shdowzh888/xiake/releases/download/v1.11.0/Xiake-1.11.0-linux-amd64.deb) / [AppImage](https://github.com/shdowzh888/xiake/releases/download/v1.11.0/Xiake-1.11.0-linux-x86_64.AppImage) |
| 🍎 **macOS** (Apple Silicon) | [tar.xz](https://github.com/shdowzh888/xiake/releases/download/v1.11.0/Xiake-1.11.0-mac-arm64.tar.xz) / [DMG](https://github.com/shdowzh888/xiake/releases/download/v1.11.0/Xiake-1.11.0-mac-arm64.dmg) |
| 🍎 **macOS** (Intel) | [tar.xz](https://github.com/shdowzh888/xiake/releases/download/v1.11.0/Xiake-1.11.0-mac-x64.tar.xz) / [DMG](https://github.com/shdowzh888/xiake/releases/download/v1.11.0/Xiake-1.11.0-mac-x64.dmg) |

> ⚠️ **码云不提供二进制制品**：码云 release 只同步发布页与源码归档，安装包（Windows / macOS / Linux 全部格式）请到 [GitHub Release v1.11.0](https://github.com/shdowzh888/xiake/releases/tag/v1.11.0) 下载。

> **历史版本**：二进制只在 [GitHub Releases](https://github.com/shdowzh888/xiake/releases) 保留（永久）；码云发布页随版本累积，不含安装包。<br>
> **macOS 用户**：首次打开提示"无法验证开发者"→ 系统设置 → 隐私与安全性 → 仍要打开。

### 从源码构建

```bash
git clone git@gitee.com:shdowzh/xiake.git
cd xiake

# 国内用户建议先配置 npm 镜像加速依赖下载
cp .npmrc.example .npmrc   # 或手动创建 .npmrc 添加镜像配置

npm install
npm run electron:dev          # 开发模式（Vite + Electron 热重载）
npm run electron:build:win    # 构建 Windows 安装包 (NSIS exe)
npm run electron:build:mac    # 构建 macOS (DMG + tar.xz)
npm run electron:build:linux  # 构建 Linux (AppImage + deb + tar.xz)
npm run electron:build:all    # 构建全部平台
```

> **关于内核**：v1.7 起为 OpenCode v2 单内核（`@opencode/sdk` 进程内宿主），不需要下载或安装任何 CLI 二进制；启动时也不会再检测/安装任何 CLI。

## 使用

### 首次启动

1. 启动后进入引导程序 → 点击"开始使用"
2. 内核（OpenCode v2 进程内宿主）自动就绪，无需安装任何 CLI
3. 在"设置 → Provider"填入任一 API Key 即可开始对话

### 基础聊天

在底部输入框输入消息，Enter 发送。AI 的工具调用过程实时展示：每次工具调用是一张可展开的卡片（输入 / 输出 / 耗时），思考过程可展开查看；输入框上方显示当前上下文用量，重开会话时历史里的工具调用也会回填。

左侧是 52px 图标轨 + 对话栏：对话按项目分组（项目 = 本机工作目录），顶部可搜索；输入框顶部的项目 chip 显示本条消息会在哪个目录执行，点开即可切换。

<p align="center">
  <img src="screenshots/chat-main.png" width="720" alt="聊天界面 — 项目分组与工具调用" />
</p>

### 项目

项目直接绑定本机目录（与 Claude Code / Codex 的本地项目一致）：

- 新建对话时选项目，会话从创建起就有正确的 cwd；项目行悬停 `+` 直接在该目录新建。
- 把已有对话移动到另一个项目：右键 →「移到项目…」，走内核 `session.move` 真正迁移，不是本地改标签。
- 项目列表可整体折叠；项目多时用可搜索的项目选择器，不会铺满菜单。
- 目录被移动或删除时会标「目录缺失」；从侧栏移除项目只隐藏分组，会话保留在「对话」区。

### 配置外部模型

支持 8+ 主流 Provider，填入 API Key 即可使用。Key 经 safeStorage 加密存于本地，并自动同步到内核配置。

<p align="center">
  <img src="screenshots/settings-provider.png" width="720" alt="Provider 配置界面" />
</p>

配置步骤：
1. 左下角「设置」→ Provider 标签
2. 找到对应 Provider，填入 API Key
3. 填入后该 Provider 的模型自动出现在模型选择器中

### 终端

v1.7 单内核下终端已彻底下线：opencode-v2 未接入 PTY，终端视图、xterm 依赖与 `terminal:*` IPC 均已删除。

### 技能

可视化管理 AI 行为规则。支持分类查看（内置 / 用户 / 商店），可从商店一键下载，也可手动创建。

<p align="center">
  <img src="screenshots/skills.png" width="720" alt="技能管理界面" />
</p>

### MCP 服务器

左侧「MCP」进入，页面直接读写内核加载的 `~/.config/opencode/opencode.jsonc`：可添加（本地命令 / 远程 URL）、停用 / 启用、删除（两步确认）。保存或删除后应用会自动重启内核让改动生效。

环境变量与请求头等密钥字段请直接编辑该文件，页面只显示「含环境变量 / 含请求头」标记，不显示其内容。

### 记忆

用户画像（USER.md）和项目记忆（MEMORY.md）自动注入对话上下文，支持 Markdown 实时编辑。

<p align="center">
  <img src="screenshots/memory.png" width="720" alt="记忆编辑界面" />
</p>

## 技术栈

| 层 | 技术 |
|---|---|
| 框架 | Electron 45 |
| 前端 | React 19 + TypeScript + Zustand |
| 样式 | Tailwind CSS 3 |
| 内核 | @opencode/sdk 2（主进程进程内宿主） |
| 配置 | jsonc-parser（保留注释读写 opencode.jsonc） |
| 存储 | node:sqlite（Electron 内置） |
| 构建 | Vite + electron-builder |

## 架构

```
Renderer (React)
    ├─ ChatView    — 聊天界面（Part 多态渲染）
    ├─ SkillsView  — 技能管理
    ├─ MemoryView  — 记忆编辑
    ├─ McpView     — MCP 服务器（读写 opencode.jsonc）
    └─ SettingsView — Provider 配置 + 模型参数
    │
    ├─ lib/engine (IPC 桥)   — opencode-v2 内核，主进程 SDK 宿主
    └─ directChat (Fallback) — 内核不可用时透明降级，纯文本
```

## 开发

```bash
npm install
npm run electron:dev    # 开发模式（Vite + Electron 热重载）
npm run build           # 仅构建前端
npm run electron:build  # 构建桌面安装包
```

## 相关项目

- [OpenCode](https://github.com/anomalyco/opencode) — 当前内核上游（v1.7 起）
- 旧 Agent 引擎（v1.6 及之前使用，已下线）

## License

MIT © Xiake（暇客）Contributors
