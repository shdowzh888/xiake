// 工具与整轮活动的纯计算：名称美化、输入摘要、整轮拆分与摘要
// 纯函数、无 React 依赖，方便单测

import type { MessageWithParts, Part, TokenInfo, ToolPart, ToolState } from '@/lib/xiakeTypes'
import type { ChatErrorInfo } from '@/lib/errorTranslate'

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

// ───────────────────────── 轮次分组 ─────────────────────────

/**
 * 一轮 = 连续的多条助手消息。
 *
 * v2 内核每跑一次工具就落一条助手消息（最后一轮带最终回答），
 * 所以一轮 20 个工具 = 20 条助手消息。界面若按消息逐条渲染，
 * 一轮会摊成 20 个「模型头 + 活动行」，高度和阅读成本都失控。
 * 连续（中间没有用户消息）的助手消息合成一轮：整轮只出一个模型头 + 一行活动行。
 */
export interface TurnGroup {
  /** 稳定 key：首条消息 id（轮次长大也不换，React key 不会跳） */
  key: string
  messages: MessageWithParts[]
  /** 整轮 parts 拼接（按时间顺序） */
  parts: Part[]
}

export function groupTurns(messages: MessageWithParts[]): TurnGroup[] {
  const groups: TurnGroup[] = []
  for (const msg of messages) {
    const last = groups[groups.length - 1]
    // 只合并助手消息：用户消息自己一轮，同时把两侧的助手消息隔开
    if (msg.info.role === 'assistant' && last && last.messages[0].info.role === 'assistant') {
      last.messages.push(msg)
      last.parts.push(...msg.parts)
      continue
    }
    groups.push({ key: msg.info.id, messages: [msg], parts: [...msg.parts] })
  }
  return groups
}

/**
 * 这一轮是不是「以一条空消息收尾」。
 *
 * 内核在本轮失败时会留下一条没有任何 part 的助手消息 —— 失败卡片就挂在这条空消息上。
 * 不能按整轮判空：前面几轮跑过工具时整轮并不空，但最后那条空消息才是失败现场。
 */
export function isEmptyTurnEnd(turn: TurnGroup): boolean {
  const last = turn.messages[turn.messages.length - 1]
  return !last || last.parts.length === 0
}

/**
 * 把会话的错误历史分配给各个失败轮次。
 *
 * 内核失败会留下一条没有 part 的助手消息 —— 那条消息所在的轮次就是失败现场。
 * 一条错误属于「它发生之前最近的那条空消息轮次」：
 * 失败引导卡因此留在失败的那一轮上，后面再发消息、再成功一轮，
 * 上一轮的失败提示也不会消失（以前只挂在最后一条助手消息上，一发新消息就没了）；
 * 被用户中断留下的空轮次也不会错挂后来的错误。
 */
export function assignTurnErrors(turns: TurnGroup[], errors: ChatErrorInfo[]): Map<string, ChatErrorInfo> {
  const map = new Map<string, ChatErrorInfo>()
  if (!errors.length) return map
  // 空消息轮次（失败现场）
  const empties: { key: string; at: number }[] = []
  for (const t of turns) {
    const last = t.messages[t.messages.length - 1]
    if (!last || last.parts.length > 0) continue
    empties.push({ key: t.key, at: last.info.time?.created ?? 0 })
  }
  if (!empties.length) return map
  const sorted = [...errors].sort((a, b) => a.at - b.at)
  for (const e of sorted) {
    // 错误发生之前最近的那条空消息轮次
    let target: { key: string; at: number } | null = null
    for (const em of empties) {
      if (em.at > 0 && em.at <= e.at && (!target || em.at > target.at)) target = em
    }
    if (target) {
      map.set(target.key, e)
      continue
    }
    // 兜底：空消息没有时间戳 → 还没被认领的最后一条空轮次
    for (let i = empties.length - 1; i >= 0; i--) {
      if (!map.has(empties[i].key)) {
        map.set(empties[i].key, e)
        break
      }
    }
  }
  return map
}

/**
 * 两轮是不是同一轮（消息对象逐个同引用）。
 *
 * 分组每次都造新的 TurnGroup 对象，直接拿它当 memo 的 prop 会把
 * MessageBubble 的 memo 全部打掉 —— 每拍所有轮次都重渲染，工具卡与
 * markdown 跟着重解析（陷阱 11 说的就是这件事）。
 * store 只重建真正变了的那条消息（未变的消息保持同一引用），
 * 比消息对象就能判出「这一轮没变」。
 */
export function isSameTurn(a: TurnGroup, b: TurnGroup): boolean {
  if (a === b) return true
  if (a.messages.length !== b.messages.length) return false
  for (let i = 0; i < a.messages.length; i++) {
    if (a.messages[i] !== b.messages[i]) return false
  }
  return true
}

/** 耗时文案：10 秒内保留一位小数（否则秒级以内的命令只会显示 0s） */
export function formatDuration(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return null
  const secs = ms / 1000
  return secs < 10 ? `${secs.toFixed(1)}s` : `${Math.round(secs)}s`
}

/** 汇总单条消息的 token 数：兼容 v2 内核 TokenUsageInfo（无 total，需分项求和）与带 total 的旧/直连结构 */
export function sumTokenInfo(t: TokenInfo | undefined): number {
  if (!t) return 0
  if (typeof t.total === 'number' && Number.isFinite(t.total) && t.total > 0) return t.total
  return (
    (t.input ?? 0) +
    (t.output ?? 0) +
    (t.reasoning ?? 0) +
    (t.cache?.read ?? 0) +
    (t.cache?.write ?? 0)
  )
}
