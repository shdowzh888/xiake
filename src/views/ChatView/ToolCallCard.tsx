// 工具调用可视化卡片
// 显示 agent 的工具调用过程：pending → running → completed / error
//
// 折叠态单行：图标 工具名 · 摘要 · 状态徽标 · 耗时；详情用 grid 行高过渡展开

import { useState } from 'react'
import type { ToolPart, ToolState } from '@/lib/xiakeTypes'
import { ChevronRight, Wrench, FileText, Terminal, FolderOpen, CheckCircle2, XCircle } from 'lucide-react'
import Spinner from '@/components/ui/Spinner'
import StatusDot from '@/components/ui/StatusDot'
import Disclosure from '@/components/ui/Disclosure'

interface ToolCallCardProps {
  part: ToolPart
}

/** 工具图标映射 */
function getToolIcon(toolName?: string) {
  const name = toolName || ''
  if (name.includes('file') || name.includes('read') || name.includes('write')) return FileText
  if (name.includes('bash') || name.includes('shell') || name.includes('exec')) return Terminal
  if (name.includes('search') || name.includes('find') || name.includes('glob')) return FolderOpen
  return Wrench
}

/** 工具类别色块：只标识「这是哪一类工具」，不表示状态 */
function getToolTint(toolName?: string): string {
  const name = toolName || ''
  if (name.includes('file') || name.includes('read') || name.includes('write')) return 'mc-tile-sky'
  if (name.includes('bash') || name.includes('shell') || name.includes('exec')) return 'mc-tile-amber'
  if (name.includes('search') || name.includes('find') || name.includes('glob')) return 'mc-tile-teal'
  return 'mc-tile-violet'
}

/** 工具名称美化 */
function formatToolName(toolName?: string): string {
  return (toolName || 'tool')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase())
}

/** 内核给的工具输出 / 错误可能是结构化对象：统一转成文本再渲染，字符串原样 */
function toText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  return JSON.stringify(value, null, 2)
}

/** 从 tool input 中提取关键信息做摘要 */
function getInputSummary(state: ToolState): string {
  const input = (state as any).input
  if (!input) return ''

  if (input.file_path || input.path) return input.file_path || input.path
  if (input.command) return input.command
  if (input.pattern || input.query) return input.pattern || input.query
  if (input.directory) return input.directory
  return ''
}

export default function ToolCallCard({ part }: ToolCallCardProps) {
  const [expanded, setExpanded] = useState(false)
  const Icon = getToolIcon(part.tool)
  const tint = getToolTint(part.tool)
  const state = part.state
  const summary = getInputSummary(state)

  // 耗时：10 秒内保留一位小数（否则秒级以内的命令只会显示 0s）；内核给的时间不是数字时就不显示，别渲染出 NaN
  const t = (state as any).time
  const secs = (state.status === 'completed' || state.status === 'error') && t
    ? (Number(t.end) - Number(t.start)) / 1000
    : NaN
  const duration = Number.isFinite(secs) && secs >= 0
    ? secs < 10 ? secs.toFixed(1) : String(Math.round(secs))
    : null
  const output = toText((state as any).output)
  const errorText = toText((state as any).error)

  return (
    <div className="my-1 rounded-xl bg-mc-fill overflow-hidden">
      {/* 单行 header */}
      <button
        className="w-full flex items-center gap-2 pl-2 pr-2.5 py-1.5 hover:bg-mc-hover transition-colors text-left cursor-pointer"
        onClick={() => setExpanded(!expanded)}
      >
        {/* Tool 图标 */}
        <span className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 ${tint}`}>
          <Icon size={12} strokeWidth={1.75} />
        </span>

        {/* Tool 名 */}
        <span className="text-xs font-medium text-mc-text shrink-0">{formatToolName(part.tool)}</span>

        {/* 摘要 */}
        {summary && (
          <span className="text-2xs text-mc-text-muted truncate flex-1 font-mono">{summary}</span>
        )}
        {!summary && <span className="flex-1" />}

        {/* 状态徽标 */}
        {state.status === 'pending' && <StatusDot tone="muted" pulse />}
        {state.status === 'running' && <Spinner size={10} />}
        {state.status === 'completed' && <CheckCircle2 size={12} strokeWidth={1.75} className="text-mc-success shrink-0" />}
        {state.status === 'error' && <XCircle size={12} strokeWidth={1.75} className="text-mc-error shrink-0" />}

        {/* 耗时 */}
        {duration !== null && (
          <span className="text-2xs text-mc-text-muted shrink-0 font-mono tabular-nums">{duration}s</span>
        )}

        {/* 展开图标 */}
        <ChevronRight size={11} className={`text-mc-text-muted shrink-0 transition-transform duration-200 ${expanded ? 'rotate-90' : ''}`} />
      </button>

      {/* 详情面板 —— 弹簧高度：展开中途再点一次会带着速度反向 */}
      <Disclosure open={expanded}>
          <div className="border-t border-mc-separator px-3 py-2.5 space-y-2.5">
            {/* 输入参数 */}
            {state.status !== 'pending' && (state as any).input && (
              <div>
                <div className="mc-label mb-1 text-mc-text-muted">输入</div>
                <pre className="text-xs text-mc-text bg-mc-elevated/60 rounded-lg p-2.5 overflow-x-auto max-h-[200px] overflow-y-auto font-mono leading-relaxed">
                  {typeof (state as any).input === 'string'
                    ? (state as any).input
                    : JSON.stringify((state as any).input, null, 2)}
                </pre>
              </div>
            )}

            {/* 输出 — completed */}
            {state.status === 'completed' && output && (
              <div>
                <div className="mc-label mb-1 text-mc-text-muted">输出</div>
                <pre className="text-xs text-mc-text bg-mc-elevated/60 rounded-lg p-2.5 overflow-x-auto max-h-[300px] overflow-y-auto font-mono leading-relaxed whitespace-pre-wrap">
                  {output.length > 2000
                    ? output.slice(0, 2000) + '\n... (截断)'
                    : output}
                </pre>
              </div>
            )}

            {/* 错误 — error */}
            {state.status === 'error' && (
              <div>
                <div className="mc-label mb-1 text-mc-error">错误</div>
                <pre className="text-xs text-mc-error bg-mc-error/10 rounded-lg p-2.5 overflow-x-auto font-mono leading-relaxed">
                  {errorText}
                </pre>
              </div>
            )}
          </div>
      </Disclosure>
    </div>
  )
}
