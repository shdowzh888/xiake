// todo 清单面板 —— 停靠在输入框正上方
//
// 内核没有 todo 的 API：清单是 Agent 调 `todowrite` 工具写下的，
// 所以只能从当前会话的消息里解析 —— 取最后一个 todowrite 工具 part，
// 待办数组在 part.state.input.todos（进行中 / 已完成都在 input 里），
// 兜底再看 part.state.output.todos（输出被 flatten 成字符串时按 JSON 试一次）。
//
// 摆放按 Kilo Code / DeepAgents / Claude Code 的共识：输入框正上方一个紧凑面板，
// 收起时只留「完成数 / 总数 + 当前项」，点开看全表 —— 不铺在消息流里，也不做常驻大面板。
// 没有 todo 时整个组件不渲染（不占空间、不显示空壳）。

import { useMemo, useState } from 'react'
import { Check, ChevronDown, Circle, CircleSlash, ListTodo } from 'lucide-react'
import { useChatStore } from '@/stores/chatStore'
import Disclosure from '@/components/ui/Disclosure'
import type { MessageWithParts, Part, ToolPart } from '@/lib/xiakeTypes'

type TodoStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled'

interface TodoItem {
  content: string
  status: TodoStatus
}

// 工具名匹配：大小写不敏感，允许带下划线/连字符与前后缀（todowrite / todo_write / opencode-todowrite）
function isTodoTool(tool: string): boolean {
  return typeof tool === 'string' && tool.toLowerCase().replace(/[_-]/g, '').includes('todowrite')
}

function normalizeStatus(raw: unknown): TodoStatus {
  if (raw === 'in_progress' || raw === 'in-progress' || raw === 'active') return 'in_progress'
  if (raw === 'completed' || raw === 'done') return 'completed'
  if (raw === 'cancelled' || raw === 'canceled') return 'cancelled'
  return 'pending'
}

function normalizeTodos(raw: unknown): TodoItem[] {
  if (!Array.isArray(raw)) return []
  const out: TodoItem[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const content =
      typeof rec.content === 'string'
        ? rec.content
        : typeof rec.text === 'string'
          ? rec.text
          : typeof rec.title === 'string'
            ? rec.title
            : ''
    if (!content) continue
    out.push({ content, status: normalizeStatus(rec.status) })
  }
  return out
}

/** 从工具状态里取待办数组：input 优先（v2 的 input 在全阶段都留着），output 兜底 */
function pickTodos(state: ToolPart['state'] | undefined): TodoItem[] {
  if (!state) return []
  const input = state.input as Record<string, unknown> | undefined
  // input.todos 是数组就用它（哪怕是空数组 —— 那表示 Agent 清空了清单）
  if (input && Array.isArray(input.todos)) return normalizeTodos(input.todos)

  // 输出只在 completed 态有（其余状态没这个字段）—— 用 in 收窄，避免取不存在的属性
  const output: unknown = 'output' in state ? state.output : undefined
  if (output && typeof output === 'object') {
    const obj = output as Record<string, unknown>
    if (Array.isArray(obj.todos)) return normalizeTodos(obj.todos)
  }
  // 工具输出被 flatten 成字符串了：按 JSON 试一次，失败就当没有
  if (typeof output === 'string') {
    try {
      const parsed = JSON.parse(output)
      const list = Array.isArray(parsed) ? parsed : (parsed as Record<string, unknown>)?.todos
      return normalizeTodos(list)
    } catch {
      // 不是 JSON —— 忽略
    }
  }
  return []
}

/**
 * 取当前会话里最后一个 todowrite 工具 part 的待办。
 *
 * 倒着扫并在命中第一个 todowrite 时立刻停：要的是「最后一个」，
 * 正序扫全量是白费力气 —— 而 messages 的引用每次流式更新都会变，
 * 这个 useMemo 也就每次都重跑一遍，长会话里等于每拍都全表扫描。
 * 倒扫命中即停后，平均只看最后一条消息的几个 part。
 */
function extractTodos(messages: MessageWithParts[] | undefined): TodoItem[] {
  if (!messages || messages.length === 0) return []
  for (let i = messages.length - 1; i >= 0; i--) {
    const parts: Part[] = messages[i].parts ?? []
    for (let j = parts.length - 1; j >= 0; j--) {
      const part = parts[j]
      if (part.type !== 'tool') continue
      if (!isTodoTool(part.tool)) continue
      return pickTodos(part.state)
    }
  }
  return []
}

function StatusIcon({ status }: { status: TodoStatus }) {
  if (status === 'completed') return <Check size={12} strokeWidth={2.5} className="text-mc-success shrink-0" />
  if (status === 'in_progress')
    return <span className="w-[7px] h-[7px] rounded-full bg-mc-warning shrink-0" aria-label="进行中" />
  if (status === 'cancelled') return <CircleSlash size={11} className="text-mc-text-muted shrink-0" />
  return <Circle size={11} className="text-mc-text-muted shrink-0" />
}

export default function TodoPanel() {
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const messages = useChatStore((s) => (currentSessionID ? s.messages[currentSessionID] : undefined))
  const revert = useChatStore((s) => (currentSessionID ? s.sessionRevert[currentSessionID] : undefined))
  // 展开态绑定到具体会话 ID：切会话或清单清空时自动收起，无需 effect 同步 reset
  const [expandedSession, setExpandedSession] = useState<string | null>(null)

  // 已标记回滚点时与 MessageList 一致：只从界限之前的可见消息里提取待办，不展示被回滚藏起的未来清单
  const visibleMessages = useMemo(() => {
    if (!messages || !revert) return messages
    const idx = messages.findIndex((m) => m.info.id === revert.messageID)
    return idx >= 0 ? messages.slice(0, idx) : messages
  }, [messages, revert])

  const todos = useMemo(() => extractTodos(visibleMessages), [visibleMessages])
  const expanded = todos.length > 0 && currentSessionID !== null && expandedSession === currentSessionID

  // 没有 todo —— 整个组件不渲染
  if (todos.length === 0) return null

  const total = todos.length
  const done = todos.filter((t) => t.status === 'completed').length
  const current = todos.find((t) => t.status === 'in_progress')
  const next = todos.find((t) => t.status === 'pending')
  const currentText = current?.content || next?.content || ''
  const currentLabel = current ? '正在做' : next ? '下一步' : '全部完成'

  return (
    <div className="mc-card mb-1.5 overflow-hidden">
      <button
        onClick={() => setExpandedSession((prev) => (prev === currentSessionID ? null : currentSessionID))}
        className="w-full flex items-center gap-1.5 px-3 py-1.5 text-left hover:bg-mc-hover transition-colors cursor-pointer"
        title={expanded ? '收起清单' : '展开清单'}
      >
        <ListTodo size={12} strokeWidth={1.75} className="text-mc-text-muted shrink-0" />
        <span className="text-xs text-mc-text tabular-nums shrink-0">
          {done}/{total}
        </span>
        {currentText ? (
          <>
            <span className="text-xs text-mc-text-muted shrink-0">· {currentLabel}：</span>
            <span className="text-xs text-mc-text-secondary truncate min-w-0">{currentText}</span>
          </>
        ) : (
          <span className="text-xs text-mc-text-muted truncate min-w-0">· {currentLabel}</span>
        )}
        <ChevronDown
          size={12}
          strokeWidth={1.75}
          className={`text-mc-text-muted shrink-0 ml-auto transition-transform duration-200 ${
            expanded ? 'rotate-180' : ''
          }`}
        />
      </button>

      <Disclosure open={expanded}>
        <ul className="px-3 pb-2.5 pt-0.5 space-y-1">
          {todos.map((t, i) => (
            <li key={`${t.status}-${i}`} className="flex items-start gap-2 min-w-0">
              <span className="mt-[3px]">
                <StatusIcon status={t.status} />
              </span>
              <span
                className={`text-sm leading-[1.5] min-w-0 break-words ${
                  t.status === 'completed'
                    ? 'text-mc-text-muted'
                    : t.status === 'cancelled'
                      ? 'text-mc-text-muted line-through'
                      : 'text-mc-text-secondary'
                }`}
              >
                {t.content}
              </span>
            </li>
          ))}
        </ul>
      </Disclosure>
    </div>
  )
}
