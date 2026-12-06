// 整轮活动行的纯计算单测：拆分「中间工作 / 最终回答」与摘要统计

import { describe, it, expect } from 'vitest'
import { formatDuration, formatToolName, getInputSummary, splitTurnParts, summarizeTurn } from './toolMeta'
import type { Part, ToolPart } from '@/lib/xiakeTypes'

const tool = (id: string, state: Record<string, unknown>, name = 'read_file'): ToolPart =>
  ({ type: 'tool', id, sessionID: 's', messageID: 'm', callID: id, tool: name, state } as unknown as ToolPart)

const text = (id: string, t: string): Part => ({ type: 'text', id, sessionID: 's', messageID: 'm', text: t })

const reasoning = (id: string, t: string): Part =>
  ({ type: 'reasoning', id, sessionID: 's', messageID: 'm', text: t, time: { start: 1, end: 2 } } as unknown as Part)

describe('splitTurnParts', () => {
  it('整轮没有工具时不做拆分', () => {
    const parts = [text('a', 'hello'), text('b', 'world')]
    expect(splitTurnParts(parts)).toEqual({ work: [], final: parts })
  })

  it('最后一个工具之后的文本是最终回答，其余（工具 / 思考 / 中间文本）算中间工作', () => {
    const parts: Part[] = [
      text('t1', '我先看看'),
      tool('c1', { status: 'completed', input: {}, time: { start: 1, end: 2 } }),
      reasoning('r1', 'thinking'),
      tool('c2', { status: 'completed', input: {}, time: { start: 3, end: 4 } }),
      text('t2', '结论是这样'),
    ]
    const { work, final } = splitTurnParts(parts)
    expect(final.map((p) => p.id)).toEqual(['t2'])
    expect(work.map((p) => p.id)).toEqual(['t1', 'c1', 'r1', 'c2'])
  })

  it('整轮以工具结尾时最终回答为空（全部进活动行）', () => {
    const parts: Part[] = [tool('c1', { status: 'completed', input: {} }), text('t1', '收尾说明')]
    const { work, final } = splitTurnParts(parts)
    // 最后一个工具之后的文本仍算最终回答
    expect(final.map((p) => p.id)).toEqual(['t1'])
    expect(work.map((p) => p.id)).toEqual(['c1'])

    const noText: Part[] = [tool('c1', { status: 'completed', input: {} })]
    expect(splitTurnParts(noText).final).toEqual([])
  })
})

describe('summarizeTurn', () => {
  it('统计工具数、失败数、耗时与正在跑的工具', () => {
    const parts: Part[] = [
      tool('c1', { status: 'completed', input: { file_path: 'a.ts' }, time: { start: 1000, end: 3000 } }),
      tool('c2', { status: 'error', input: { command: 'npm test' }, time: { start: 3000, end: 4500 } }),
      tool('c3', { status: 'running', input: { file_path: 'b.ts' }, time: { start: 4500 } }, 'read_file'),
    ]
    const s = summarizeTurn(parts)
    expect(s.toolCount).toBe(3)
    expect(s.failedCount).toBe(1)
    expect(s.durationMs).toBe(3500)
    expect(s.startedAt).toBe(1000)
    expect(s.running).toEqual({ name: 'Read File', summary: 'b.ts' })
  })

  it('拿不到工具时间就不报耗时，但仍然给最早开始时间', () => {
    const s = summarizeTurn([tool('c1', { status: 'completed', input: {} })])
    expect(s.durationMs).toBeNull()
    expect(s.startedAt).toBeNull()
    expect(s.toolCount).toBe(1)
  })

  it('step-finish 的 token 与费用累加', () => {
    const parts: Part[] = [
      { type: 'step-finish', id: 'f1', sessionID: 's', messageID: 'm', reason: 'stop', cost: 0.002, tokens: { total: 100 } } as unknown as Part,
      { type: 'step-finish', id: 'f2', sessionID: 's', messageID: 'm', reason: 'stop', cost: 0.003, tokens: { total: 50 } } as unknown as Part,
    ]
    const s = summarizeTurn(parts)
    expect(s.tokens).toBe(150)
    expect(s.cost).toBeCloseTo(0.005)
  })
})

describe('文案小工具', () => {
  it('formatToolName 美化下划线名', () => {
    expect(formatToolName('read_file')).toBe('Read File')
    expect(formatToolName(undefined)).toBe('Tool')
  })

  it('getInputSummary 取关键入参', () => {
    expect(getInputSummary({ status: 'completed', input: { command: 'ls' } } as any)).toBe('ls')
    expect(getInputSummary({ status: 'completed', input: {} } as any)).toBe('')
    expect(getInputSummary(undefined)).toBe('')
  })

  it('formatDuration：10 秒内保留一位小数，非法值返回 null', () => {
    expect(formatDuration(1500)).toBe('1.5s')
    expect(formatDuration(42000)).toBe('42s')
    expect(formatDuration(null)).toBeNull()
    expect(formatDuration(-1)).toBeNull()
  })
})
