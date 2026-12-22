# 提问与表单（session.form）实现方案

> 状态：**已实现**（2026-12-20，未发版；落地记录见 §9）。内核通道已具备，界面侧此前为零接入。
> 本文是排期第三项「表单」的施工图，与 `FEATURE-GAP-PLAN.md` 的 P2-5、`PROJECT.md` 的「消息排队」「检查点回滚」同一系列。

## 1. 要解决什么

内核内置了一个 `question` 工具：Agent 在跑任务途中可以向你提问（单选 / 多选 / 自由输入），
拿到答案后继续。界面这一侧把 `form.created / form.replied / form.cancelled` 三条事件当信号直接丢掉，
所以模型一问就永久卡在等待态，用户完全看不见、也没法回答。

## 2. 内核已具备什么（读 `@opencode/core`、`@opencode/schema` 源码确认）

**触发面**：模型调用内置工具 `question`（plugin id `opencode.tool.question`），入参

```jsonc
{ "questions": [ { "question": "...", "header": "...", "options": [ { "label": "...", "description": "..." } ], "multiple": false } ] }
```

内核把每个问题映射成一个表单字段：`key = q0 / q1 / …`、`title = header`、`description = question`、
`type = multiple ? "multiselect" : "string"`、`options` 取 label、并置 `custom: true`（=「自己填」那一项）。
答完内核整理成 `answers: string[][]` 回给模型，模型看到的是 `User has answered your questions: "..."="..."`。

**阻塞语义**：实现是 `forms.ask()` = `create()` 之后 `Deferred.await` 直到结算。也就是说表单没答之前，
这一轮一直是忙态；`cancel` 带 `message` 会作为工具失败回给模型，不带就是「用户关掉了这个问题」（工具侧抛
`The user dismissed this question`）。

**通道**：

| 方法 | 入参 | 出参 / 语义 |
| --- | --- | --- |
| `session.form.list` | `{ sessionID }` | `FormInfo[]`，**只返回 pending**（正好用来做首屏恢复） |
| `session.form.get` | `{ sessionID, formID }` | `FormDetail`（含 `state`） |
| `session.form.reply` | `{ sessionID, formID, answer }` | `void`；answer 值类型 `string / number / boolean / string[]` |
| `session.form.cancel` | `{ sessionID, formID, message? }` | `void` |

**事件**：`form.created`（载荷带整张表单）、`form.replied`（`{ id, sessionID, answer }`）、
`form.cancelled`（`{ id, sessionID }`）。三条都已在主进程 `opencodeEvents.cjs` 白名单里并转发到渲染层。

**字段类型全表**：`string`（`format`/`minLength`/`maxLength`/`pattern`/`placeholder`/`default`/`options`/`custom`）、
`number`、`integer`、`boolean`、`multiselect`（`options`/`minItems`/`maxItems`/`default`）、`external`（`url`）；
所有字段通用 `key / title / description / required / hidden / when[{ key, op: eq|neq, value }]`。

**权限**：工具执行前会 `permission.assert({ action: "question", resources: ["*"] })`。Plan agent 显式 allow；
默认 agent 只有在命中 `ask` 策略时才拦（源码里是 `policy?.effect === "ask"` 才问）。**真机要复核**——
若真的弹了权限卡，现有 `PermissionDialog` 能接，只是文案会是裸的 `question`，届时补中文标签。

## 3. 界面侧现状

- 事件：`src/stores/sseHandlers.ts` 的 `SSE_HANDLER_MAP` 里三条都指向 `handleKernelSignal`（空操作）。
- IPC / 引擎 / store / UI：全都没有 `session.form.*`，与做「检查点回滚」之前的状态一致。

## 4. 方案

| 方案 | 形态 | 取舍 |
| --- | --- | --- |
| **A（推荐）** | 贴在输入框上方的表单卡，内部可滚动，最高约 45vh | 与回滚条 / 排队条同层；多张可堆叠；不遮消息；表单未答期间本来就是忙态，答完模型立刻继续 |
| B | 居中弹层 | 更聚焦，但盖住对话，且与 `PermissionDialog` 的浮层位置打架 |
| C | 消息流内联（挂在 `question` 工具卡里） | 语义最准，但工具卡默认折在活动行里，表单等于看不见 |

选 A。挂载顺序：表单卡 > 回滚条 > 排队条（都在 `MessageInput` 的 `mc-reading-col` 里）。

## 5. 改动清单（预计 14 个文件，与「检查点回滚」同级别）

| 层 | 文件 | 说明 |
| --- | --- | --- |
| 主进程 | `electron/services/opencodeHost.cjs` | `engine:session:form:list/get/reply/cancel`；list 走 `requireHostForList`，其余走 `requireHost` |
| 桥接 | `electron/preload.cjs`、`src/lib/ipc.ts` | 四个桥 + 类型 |
| 引擎 | `src/lib/engine/opencodev2.ts`、`types.ts` | `listForms / getForm / replyForm / cancelForm` |
| 归一化 | 新增 `src/lib/engine/form.ts` | `FormInfo/FormDetail` → 界面态；字段收敛成可渲染联合类型，未知 type 丢弃 |
| store | `src/stores/chatStore.ts` | `sessionForms[sessionID]`、`refreshForms`、`replyForm`、`cancelForm`；删会话时清空 |
| 事件 | `src/stores/sseHandlers.ts` | `created` 入列、`replied` / `cancelled` 出列；三条改掉 `handleKernelSignal` |
| UI | 新增 `src/views/ChatView/FormPanel.tsx` | 卡片 + 字段渲染 + 校验 + 提交 / 跳过 |
| UI | `src/views/ChatView/MessageInput.tsx` | 挂载 |
| UI | `src/views/ChatView/PermissionDialog.tsx` | `question` 动作给中文标题与图标 |
| 测试 | `form.test.ts`、`chatStore.test.ts`、`sseHandlers.test.ts`、`opencodev2.test.ts` | 归一化 / 可见性求值 / 答案校验 / 归约 / 透传 |

## 6. 交互口径（先定死，避免实现时跑偏）

- **控件映射**：有 `options` 的 `string` → 单选列表（末位按 `custom` 加「自己填…」输入框）；`multiselect` → 多选；
  `boolean` → 是 / 否；`number` / `integer` → 数字框；`external` → 只给「打开链接」按钮，**不做 iframe**。
- **联动**：`when` 与 `hidden` 全部在客户端求值（`eq/neq` 比字符串 / 数字 / 布尔），不为此问内核；
  被隐藏的字段既不校验也不提交。
- **校验**：`required`、`minLength/maxLength`、`pattern`、`minimum/maximum`、`minItems/maxItems`；
  不合法时字段标红并禁用提交。
- **提交**：`answer` 只带可见且有值的 key。`AlreadySettled`（别的窗口已答）→ 移除该卡并提示，不刷错误条；
  `InvalidAnswer` → 保留卡片、标红提示。
- **跳过**：卡片右侧「跳过」→ `cancel({ message: "用户跳过了这个问题" })`，让模型区分「跳过」与「失败」；
  `form.cancelled` 事件走同一条出列路径。
- **首屏 / 切会话**：打开会话时用 `form.list` 拉 pending 表单补位；宿主不可用时保留旧值（沿用 CLAUDE.md 陷阱 17 / 22 的口径）。
- **多张共存**：同会话按创建顺序堆叠，答完一张收一张。
- **留痕**：默认不留 —— 答完卡片直接收起，答案由模型下一条消息体现。（备选：消息流里留一条折叠记录，待定。）

## 7. 验证计划

1. 单测：`form.ts` 归一化与可见性求值、答案校验；store 入列 / 出列 / reply 失败分支；引擎四个方法透传。
2. 真机（`deepseek-flash` 会话）：让它用 `question` 工具连问两个问题 → 验单选 / 多选 / 自由输入 / 跳过；
   再触发一次并发两张表单；最后切走再切回验证首屏恢复。
3. 顺手确认 `question` 到底弹不弹权限卡，弹的话补中文标签。

## 8. 待拍板

1. 位置：A（贴输入框）/ B（居中弹层）/ C（流内联）—— 默认 A。
2. 留痕：答完收起（默认）/ 流内留一条折叠记录。
3. 范围：`question` 的单选 / 多选 / 自由输入做透 + 通用类型 number/integer/boolean 一并支持，
   `external` 只给链接 —— 默认按此切分。

## 9. 落地记录（2026-12-20）

按方案 A 实现，改动面与 §5 的清单一致（多出的 `scripts/electron-dev.cjs` 与本文无关，见 PROJECT.md）：

- 主进程 `electron/services/opencodeHost.cjs`：`engine:session:form:list` 走 `requireHostForList`，
  `get / reply / cancel` 走 `requireHost`；reply / cancel 捕获内核错误后分类为
  `already_settled / not_found / invalid_answer / error` 返回（`classifyFormError`），不往外抛。
- 桥接：`electron/preload.cjs` 四个桥 + `src/lib/ipc.ts` 四个类型。
- 引擎：`src/lib/engine/types.ts` 接口 + `opencodev2.ts` 的 `listForms / getForm / replyForm / cancelForm`。
- 归一化 / 校验：`src/lib/engine/form.ts`（含 `SKIP_FORM_MESSAGE`、`FormValues`、
  `isFieldVisible`、`validateField`、`validateFormAnswer`、`buildFormAnswer`、`classifyFormError`）。
  - 隐藏字段（`hidden` 或 `when` 不满足）不校验、不提交；`when` 的 `neq` 在源字段未填时判不匹配（与内核 `matches` 同口径）。
  - **external 字段提交时自动带 `true`**：内核 `validateAnswer2` 对 external 只认 `value === true`（「已确认」），
    不带会返回 `External form field must be acknowledged`。
- store：`sessionForms` + `refreshForms / replyForm / cancelForm`；`setCurrentSession` 拉 `form.list` 补位
  （宿主不可用保留旧值）；成功 / `already_settled` / `not_found` 都把卡片出列，其余失败保留卡片返回原因，
  不写 `lastError`；`deleteSession` 与 `session.deleted` 一并清。
- 事件：`sseHandlers.ts` 的 `form.created` 入列（`{ form }` 载荷，重复 id 忽略）、
  `form.replied / form.cancelled` 出列。
- UI：`src/views/ChatView/FormPanel.tsx` 贴在输入框上方（表单卡 > 回滚条 > 排队条，`MessageInput.tsx` 挂载）；
  `PermissionDialog.tsx` 给 `question` 补了中文标签与图标。
- 测试：`src/lib/engine/form.test.ts`（归一化 / 联动 / 校验 / 提交载荷 / 错误分类）、
  `chatStore.test.ts`（refresh / reply / cancel / 删会话）、`sseHandlers.test.ts`（created / replied / cancelled / 删会话）、
  `opencodev2.test.ts`（四个方法透传与错误收敛）。
- **2026-12-23 审计补强**：
  - `external.url` 强制 `http:` / `https:` 协议白名单（`isAllowedFormUrl`），`FormPanel` 链接显示目标主机；
  - `form.ts` 新增 `resolveVisibleFields` 按声明顺序计算多级 `when` 级联可见性（A → B → C），将 `''` / `[]` 视作未填与内核 `matches(undefined)` 对齐；非必填空 `multiselect` 跳过 `minItems`；`buildFormAnswer` 对所有 `external` 字段无条件写 `true`；`classifyFormError` 去掉 `^` 锚点兼容 Electron IPC 前缀；
  - `FormPanel.tsx` 的 `MultiSelect` 改为正交独立 state（`pickedOptions` / `extraCustom` / `customText`），修复自定义输入途经预设项名时吞勾选、点不中与丢失多默认自定义项，数字框防 `NaN`；
  - `chatStore.ts` 的 `refreshForms` / `replyForm` / `cancelForm` 统一加 per-session 序号守卫防旧响应复活已答/已跳过表单。
- 未做真机验证（需要模型实际调用 `question` 工具）；权限弹窗是否真的出现也待真机复核（§2 已注明）。
