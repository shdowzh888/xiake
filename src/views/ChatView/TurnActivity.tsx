// 整轮活动行：把一条助手消息里的「中间工作」（工具 / 思考 / 中间文本）折成一行
//
// 折叠态：运行中显示「正在 Read src/app.ts · 已用时 3s」，结束后显示「用时 12s · 8 个工具 · 1 失败」
// 展开态：按时间线逐条列出，每条仍可展开看输入 / 输出
// 最终回答不走这里 —— 它始终渲染在折叠之外（见 MessageBubble），失败数在折叠态也标红，不会被藏掉

import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, CheckCircle2, AlertTriangle } from 'lucide-react'
import type { Part } from '@/lib/xiakeTypes'
import Spinner from '@/components/ui/Spinner'
import Disclosure from '@/components/ui/Disclosure'
import { MessagePartView } from './messageParts'
import { formatDuration, summarizeTurn } from './toolMeta'
import { useAppearanceStore } from '@/stores/appearanceStore'

interface TurnActivityProps {
  parts: Part[]
  /** 这一轮是否还在跑（决定显示「正在 …」还是「用时 …」） */
  isBusy: boolean
}

// 找到最近的可滚动祖先：展开 / 收起时用它补偿滚动位置
function findScroller(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null
  while (node) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node
    node = node.parentElement
  }
  return null
}

export default function TurnActivity({ parts, isBusy }: TurnActivityProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const summary = useMemo(() => summarizeTurn(parts), [parts])
  // 显示开关：关掉的类别不进时间线（折叠态的统计数字仍按整轮算，方便知道这轮做过什么）
  const showToolCalls = useAppearanceStore((s) => s.showToolCalls)
  const showReasoning = useAppearanceStore((s) => s.showReasoning)
  const visibleParts = useMemo(
    () =>
      parts.filter((p) => (p.type === 'tool' ? showToolCalls : p.type === 'reasoning' ? showReasoning : true)),
    [parts, showToolCalls, showReasoning],
  )

  // 运行中每秒跳一次，让「已用时」动起来
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!isBusy) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [isBusy])

  const toggle = () => {
    // 这一行如果已经滚到视口上方，展开 / 收起会把它下面的内容顶走：
    // 按高度差补偿滚动位置，避免视口跳动（弹簧动画约 350ms 播完）
    const scroller = findScroller(rootRef.current)
    const root = rootRef.current
    if (scroller && root) {
      const before = scroller.scrollHeight
      const above = root.getBoundingClientRect().top < scroller.getBoundingClientRect().top
      setOpen((v) => !v)
      if (above) {
        setTimeout(() => {
          const delta = scroller.scrollHeight - before
          if (delta) scroller.scrollTop += delta
        }, 420)
      }
      return
    }
    setOpen((v) => !v)
  }

  const elapsed = isBusy && summary.startedAt !== null ? formatDuration(now - summary.startedAt) : null
  const duration = formatDuration(summary.durationMs)
  const running = isBusy ? summary.running : null

  return (
    <div ref={rootRef} className="my-2">
      <button
        onClick={toggle}
        aria-expanded={open}
        className="flex items-center gap-1.5 px-1 -ml-1 py-0.5 text-2xs text-mc-text-muted hover:text-mc-text rounded transition-colors cursor-pointer max-w-full"
      >
        <ChevronRight size={10} className={`shrink-0 transition-transform duration-200 ${open ? 'rotate-90' : ''}`} />
        {isBusy ? <Spinner size={10} /> : <CheckCircle2 size={11} strokeWidth={1.75} className="shrink-0 text-mc-success" />}

        {running ? (
          <span className="truncate">
            正在 {running.name}
            {running.summary ? <span className="font-mono opacity-80"> {running.summary}</span> : null}
          </span>
        ) : (
          <span className="tabular-nums">
            {duration ? `用时 ${duration}` : '已完成'}
            {summary.toolCount > 0 ? ` · ${summary.toolCount} 个工具` : ''}
          </span>
        )}

        {elapsed && <span className="tabular-nums opacity-80 shrink-0">· 已用时 {elapsed}</span>}

        {summary.failedCount > 0 && (
          <span className="flex items-center gap-1 text-mc-error shrink-0">
            <AlertTriangle size={10} strokeWidth={1.75} />
            {summary.failedCount} 失败
          </span>
        )}
      </button>

      <Disclosure open={open} unmountOnClose>
        <div className="mt-1 ml-1 pl-3 border-l border-mc-separator space-y-1">
          {visibleParts.map((p) => (
            <MessagePartView key={p.id} part={p} isStreaming={false} />
          ))}
        </div>
      </Disclosure>
    </div>
  )
}
