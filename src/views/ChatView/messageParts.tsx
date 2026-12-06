// 单个 part 的渲染：文本（markdown）、思考、工具卡片、附件等
// 从 MessageBubble 抽出来：MessageBubble 与 TurnActivity 都要用，放在一处避免循环依赖

import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { memo, useMemo, useState, type ReactNode } from 'react'
import { Brain, ChevronRight, Paperclip, Bot, Cog } from 'lucide-react'
import type { Part } from '@/lib/xiakeTypes'
import ToolCallCard from './ToolCallCard'
import { useAppearanceStore } from '@/stores/appearanceStore'
import Spinner from '@/components/ui/Spinner'
import Disclosure from '@/components/ui/Disclosure'

marked.setOptions({ gfm: true, breaks: true })

function parseMarkdown(content: string): string {
  const html = marked.parse(content) as string
  return DOMPurify.sanitize(html)
}

export const TextPartView = memo(function TextPartView({ part }: { part: { id: string; text: string } }) {
  const html = useMemo(() => parseMarkdown(part.text), [part.text])
  if (!part.text) return null
  return <div className="markdown-content text-sm leading-relaxed" dangerouslySetInnerHTML={{ __html: html }} />
})

// === Reasoning Block ===
export function ReasoningBlock({ text, isStreaming }: { text: string; isStreaming?: boolean }) {
  const [show, setShow] = useState(false)

  if (isStreaming) {
    return (
      <div className="flex items-center gap-1.5 text-2xs text-mc-text-muted mb-1.5">
        <Spinner size={10} tone="muted" />
        正在思考…
      </div>
    )
  }

  return (
    <div className="mb-1.5">
      <button
        onClick={() => setShow(!show)}
        className="flex items-center gap-1.5 px-1 -ml-1 py-0.5 text-2xs text-mc-text-muted hover:text-mc-text rounded transition-colors cursor-pointer"
      >
        <Brain size={11} strokeWidth={1.75} />
        思考过程 · <span className="tabular-nums">{text.length}</span> 字
        <ChevronRight size={10} className={`transition-transform duration-200 ${show ? 'rotate-90' : ''}`} />
      </button>
      <Disclosure open={show}>
        <div className="mt-1 ml-1 pl-3 border-l border-mc-separator text-2xs text-mc-text-muted leading-relaxed max-h-[200px] overflow-y-auto whitespace-pre-wrap">
          {text}
        </div>
      </Disclosure>
    </div>
  )
}

export function renderPart(part: Part, isStreaming: boolean): ReactNode {
  // 显示开关（设置 → 外观 → 聊天显示）。这里只读当前值，订阅在调用方（MessageBubble / TurnActivity），
  // 开关变化时由它们重渲染
  const { showToolCalls, showReasoning } = useAppearanceStore.getState()
  switch (part.type) {
    case 'text':
      return <TextPartView key={part.id} part={part} />
    case 'reasoning':
      return showReasoning && part.text ? (
        <ReasoningBlock key={part.id} text={part.text} isStreaming={isStreaming} />
      ) : null
    case 'tool':
      return showToolCalls ? <ToolCallCard key={part.id} part={part} /> : null
    case 'step-start':
    case 'step-finish':
    case 'snapshot':
    case 'patch':
      return null
    case 'file':
      return (
        <div key={part.id} className="flex items-center gap-1.5 text-2xs text-mc-text-muted">
          <Paperclip size={10} />
          {part.filename || 'file'}
        </div>
      )
    case 'agent':
      return (
        <div key={part.id} className="flex items-center gap-1.5 text-2xs text-mc-text-muted">
          <Bot size={10} />
          {part.name}
        </div>
      )
    case 'subtask':
      return (
        <div key={part.id} className="flex items-center gap-1.5 text-2xs text-mc-text-muted">
          <Cog size={10} />
          {part.description}
        </div>
      )
    default:
      return null
  }
}
