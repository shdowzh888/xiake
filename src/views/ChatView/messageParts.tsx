// 单个 part 的渲染：文本（markdown）、思考、工具卡片、附件等
// 从 MessageBubble 抽出来：MessageBubble 与 TurnActivity 都要用，放在一处避免循环依赖

import { memo, useCallback, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import { Brain, ChevronRight, Paperclip, Bot, Cog } from 'lucide-react'
import type { Part } from '@/lib/xiakeTypes'
import { loadMarkdown, getMarkdownParser, type MarkdownParser } from '@/lib/markdown'
import { getAPI, isElectron } from '@/lib/ipc'
import ToolCallCard from './ToolCallCard'
import { useAppearanceStore } from '@/stores/appearanceStore'
import Spinner from '@/components/ui/Spinner'
import Disclosure from '@/components/ui/Disclosure'

async function copyText(text: string): Promise<boolean> {
  if (isElectron()) {
    try {
      const r = await getAPI().native.writeClipboard(text)
      if (r?.ok) return true
    } catch {
      // 回落浏览器 Clipboard API
    }
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 兜底走 execCommand
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

/**
 * Markdown 文本渲染。
 *
 * marked + DOMPurify + highlight.js 走动态导入，与主 chunk 分离：
 * 首屏往往还没有任何消息，没必要为它提前解析这些库。
 *
 * 渲染路径保持同步：拿到解析器就直接 parse。关键是「什么时候拿到」——
 * 解析器在启动时已预热的话，首帧就能同步取到，直接输出排版好的 HTML；
 * 还没就绪就先不渲染这一段（而不是先渲染原文再 upgrade）：
 * 先渲染原文会「闪一下 **粗体** 原文、再变成排版好的粗体」，那一下很扎眼。
 */
export const TextPartView = memo(function TextPartView({ part }: { part: { id: string; text: string } }) {
  const text = part.text
  // 首帧就同步取一次：预热已完成时直接带上解析器，不等 useEffect
  const [parse, setParse] = useState<MarkdownParser | null>(() => getMarkdownParser())
  const [failed, setFailed] = useState(false)

  // 解析器只加载一次；text 变化不重新加载。
  // 用 useEffect 而不是 useMemo：这里是副作用（发请求 + setState），不是派生值计算。
  useEffect(() => {
    let alive = true
    loadMarkdown()
      .then((fn) => {
        if (alive) setParse(() => fn)
      })
      .catch(() => {
        // 解析器加载失败：退回纯文本渲染，不让整条消息消失
        if (alive) setFailed(true)
      })
    return () => {
      alive = false
    }
  }, [])

  // useMemo 必须在任何提前 return 之前调用（Hooks 调用次数不能变）
  const html = useMemo(() => {
    const safeText = typeof text === 'string' ? text : String(text ?? '')
    if (!parse) return escapeHtml(safeText)
    try {
      return parse(safeText)
    } catch {
      return escapeHtml(safeText)
    }
  }, [parse, text])

  // 代码块一键复制（事件委托：避免在 HTML 里写内联事件处理器，完全符合严格 CSP）
  const handleClick = useCallback((e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    const btn = target?.closest?.('button[data-code-copy]') as HTMLButtonElement | null
    if (!btn) return
    const block = btn.closest('.mc-code-block')
    const code = block?.querySelector('pre code')?.textContent ?? ''
    if (!code) return
    void copyText(code).then((ok) => {
      if (!ok || !btn.isConnected) return
      btn.textContent = '已复制'
      btn.dataset.copied = '1'
      window.setTimeout(() => {
        if (!btn.isConnected) return
        btn.textContent = '复制'
        delete btn.dataset.copied
      }, 1500)
    })
  }, [])

  // 解析器还没就绪：这段先不渲染（空几十毫秒，比闪原文好）
  if (!parse && !failed) return null
  if (!text) return null
  return (
    <div
      className="markdown-content text-sm leading-relaxed"
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
})

/** 解析器未就绪时的兜底：转义成纯文本，避免 markdown 标记被当成 HTML */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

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
      <Disclosure open={show} unmountOnClose>
        <div className="mt-1 ml-1 pl-3 border-l border-mc-separator text-2xs text-mc-text-muted leading-relaxed max-h-[200px] overflow-y-auto whitespace-pre-wrap">
          {text}
        </div>
      </Disclosure>
    </div>
  )
}

export function MessagePartView({ part, isStreaming }: { part: Part; isStreaming: boolean }): ReactNode {
  // 显示开关（设置 → 外观 → 聊天显示）。这里只读当前值，订阅在调用方（MessageBubble / TurnActivity），
  // 开关变化时由它们重渲染
  const { showToolCalls, showReasoning } = useAppearanceStore.getState()
  switch (part.type) {
    case 'text':
      return <TextPartView part={part} />
    case 'reasoning':
      return showReasoning && part.text ? (
        <ReasoningBlock text={part.text} isStreaming={isStreaming} />
      ) : null
    case 'tool':
      return showToolCalls ? <ToolCallCard part={part} /> : null
    case 'step-start':
    case 'step-finish':
    case 'snapshot':
    case 'patch':
      return null
    case 'file':
      return (
        <div className="flex items-center gap-1.5 text-2xs text-mc-text-muted">
          <Paperclip size={10} />
          {part.filename || 'file'}
        </div>
      )
    case 'agent':
      return (
        <div className="flex items-center gap-1.5 text-2xs text-mc-text-muted">
          <Bot size={10} />
          {part.name}
        </div>
      )
    case 'subtask':
      return (
        <div className="flex items-center gap-1.5 text-2xs text-mc-text-muted">
          <Cog size={10} />
          {part.description}
        </div>
      )
    default:
      return null
  }
}
