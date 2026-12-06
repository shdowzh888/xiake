// 工具与整轮活动的纯计算：名称美化、输入摘要、整轮拆分与摘要
// 纯函数、无 React 依赖，方便单测

import type { Part, ToolPart, ToolState } from '@/lib/xiakeTypes'

/** 工具名称美化：read_file → Read File */
export function formatToolName(toolName?: string): string {
  return (toolName || 'tool')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

/** 从 tool input 中提取关键信息做单行摘要 */
export function getInputSummary(state: ToolState | undefined): string {
  const input = (state as any)?.input
  if (!input) return ''

  if (input.file_path || input.path) return input.file_path || input.path
  if (input.command) return input.command
  if (input.pattern || input.query) return input.pattern || input.query
  if (input.directory) return input.directory
  return ''
}

export interface TurnSummary {
  toolCount: number
  failedCount: number
  /** 正在跑的那一个工具：折叠态显示「正在 Read src/app.ts」 */
  running: { name: string; summary: string } | null
  /** 最早开始时间：运行中用它算「已用时」 */
  startedAt: number | null
  /** 工具耗时合计（毫秒）；拿不到时间就为 null */
  durationMs: number | null
  tokens: number | null
  cost: number | null
}

/**
 * 把一条助手消息拆成「中间工作」与「最终回答」：
 * 最后一个工具调用之后的文本才是最终回答，其余（工具 / 思考 / 中间文本 / step 标记）都算中间工作。
 * 整轮没有工具时不做拆分（纯文本回答保持原样）。
 */
export function splitTurnParts(parts: Part[]): { work: Part[]; final: Part[] } {
  let lastTool = -1
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].type === 'tool') lastTool = i
  }
  if (lastTool < 0) return { work: [], final: parts }

  const work: Part[] = []
  const final: Part[] = []
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (i > lastTool && p.type === 'text') final.push(p)
    else work.push(p)
  }
  return { work, final }
}

export function summarizeTurn(parts: Part[]): TurnSummary {
  let toolCount = 0
  let failedCount = 0
  let running: TurnSummary['running'] = null
  let start = Number.POSITIVE_INFINITY
  let end = 0
  let tokens = 0
  let cost = 0
  let hasTokens = false
  let hasCost = false

  for (const p of parts) {
    if (p.type === 'tool') {
      const t = p as ToolPart
      const st = t.state as any
      toolCount++
      if (st?.status === 'error') failedCount++
      if (st?.status === 'running' || st?.status === 'pending') {
        running = { name: formatToolName(t.tool), summary: getInputSummary(t.state) }
      }
      const time = st?.time
      if (time && typeof time.start === 'number') {
        start = Math.min(start, time.start)
        if (typeof time.end === 'number') end = Math.max(end, time.end)
      }
      continue
    }
    if (p.type === 'step-finish') {
      const sf = p as any
      if (sf.tokens?.total) {
        tokens += sf.tokens.total
        hasTokens = true
      }
      if (typeof sf.cost === 'number' && sf.cost > 0) {
        cost += sf.cost
        hasCost = true
      }
    }
  }

  const hasStart = start < Number.POSITIVE_INFINITY
  return {
    toolCount,
    failedCount,
    running,
    startedAt: hasStart ? start : null,
    durationMs: hasStart && end > 0 && end >= start ? end - start : null,
    tokens: hasTokens ? tokens : null,
    cost: hasCost ? cost : null,
  }
}

/** 耗时文案：10 秒内保留一位小数（否则秒级以内的命令只会显示 0s） */
export function formatDuration(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return null
  const secs = ms / 1000
  return secs < 10 ? `${secs.toFixed(1)}s` : `${Math.round(secs)}s`
}
