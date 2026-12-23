// 整轮活动行的纯计算单测：拆分「中间工作 / 最终回答」与摘要统计

import { describe, it, expect } from 'vitest'
import {
  formatDuration,
  formatToolName,
  getInputSummary,
  groupTurns,
  isEmptyTurnEnd,
  isSameTurn,
  assignTurnErrors,
  splitTurnParts,
  summarizeTurn,
  sumTokenInfo,
} from './toolMeta'
import type { MessageWithParts, Part, ToolPart } from '@/lib/xiakeTypes'
import type { ChatErrorInfo } from '@/lib/errorTranslate'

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

// v2 内核一轮 = N 条助手消息（每跑一次工具落一条），界面必须把它们合成一轮，
// 否则一轮 20 个工具会摊成 20 个「模型头 + 活动行」。
describe('groupTurns（助手消息按轮分组）', () => {
  const msg = (id: string, role: 'user' | 'assistant', parts: Part[] = []): MessageWithParts =>
    ({
      info: { id, sessionID: 's', role, time: { created: 0 }, model: { providerID: 'opencode', modelID: 'm' } },
      parts,
    }) as unknown as MessageWithParts

  it('连续的助手消息合成一轮，parts 按时间顺序拼接', () => {
    const turns = groupTurns([
      msg('u1', 'user'),
      msg('a1', 'assistant', [tool('c1', { status: 'completed', input: {} })]),
      msg('a2', 'assistant', [tool('c2', { status: 'completed', input: {} })]),
      msg('a3', 'assistant', [text('t1', '结论')]),
    ])
    expect(turns.length).toBe(2)
    // 用户消息自己一轮
    expect(turns[0].messages.map((m) => m.info.id)).toEqual(['u1'])
    expect(turns[0].messages[0].info.role).toBe('user')
    // 三条助手消息合成一轮
    expect(turns[1].messages.map((m) => m.info.id)).toEqual(['a1', 'a2', 'a3'])
    expect(turns[1].parts.map((p) => p.id)).toEqual(['c1', 'c2', 't1'])
    // key 取首条消息 id：轮次长大也不换
    expect(turns[1].key).toBe('a1')
  })

  it('用户消息把两侧的助手消息隔开', () => {
    const turns = groupTurns([
      msg('a1', 'assistant', [tool('c1', { status: 'completed', input: {} })]),
      msg('u1', 'user'),
      msg('a2', 'assistant', [tool('c2', { status: 'completed', input: {} })]),
    ])
    expect(turns.length).toBe(3)
    expect(turns.map((g) => g.messages.map((m) => m.info.id))).toEqual([['a1'], ['u1'], ['a2']])
  })

  it('整轮只有一个模型头 + 一行活动行：工具数是整轮汇总', () => {
    const turns = groupTurns([
      msg('a1', 'assistant', [tool('c1', { status: 'completed', input: {} })]),
      msg('a2', 'assistant', [tool('c2', { status: 'completed', input: {} }), tool('c3', { status: 'completed', input: {} })]),
      msg('a3', 'assistant', [text('t1', '好了')]),
    ])
    expect(turns.length).toBe(1)
    // 活动行统计的是整轮：3 个工具，而不是每条消息各 1–2 个
    expect(summarizeTurn(turns[0].parts).toolCount).toBe(3)
    // 最后一个工具之后的文本才是最终回答
    expect(splitTurnParts(turns[0].parts).final.map((p) => p.id)).toEqual(['t1'])
  })

  it('空消息列表 → 没有轮次', () => {
    expect(groupTurns([])).toEqual([])
  })
})

// 失败卡片挂在「以空消息收尾的那一轮」上：内核失败时会留一条没有 part 的助手消息。
// 不能按整轮判空 —— 前面几轮跑过工具时整轮并不空，但末条空消息才是失败现场。
describe('isEmptyTurnEnd（这一轮是不是以空消息收尾）', () => {
  const msg = (id: string, role: 'user' | 'assistant', parts: Part[] = []): MessageWithParts =>
    ({
      info: { id, sessionID: 's', role, time: { created: 0 }, model: { providerID: 'opencode', modelID: 'm' } },
      parts,
    }) as unknown as MessageWithParts

  it('末条为空消息（内核失败现场）→ 空轮', () => {
    const turns = groupTurns([
      msg('a1', 'assistant', [tool('c1', { status: 'completed', input: {} })]),
      msg('a2', 'assistant', []),
    ])
    expect(turns.length).toBe(1)
    expect(isEmptyTurnEnd(turns[0])).toBe(true)
  })

  it('末条带最终回答 → 不是空轮（不挂失败卡片）', () => {
    const turns = groupTurns([
      msg('a1', 'assistant', [tool('c1', { status: 'completed', input: {} })]),
      msg('a2', 'assistant', [text('t1', '好了')]),
    ])
    expect(isEmptyTurnEnd(turns[0])).toBe(false)
  })
})

// 合成一轮后，中间那条消息里的文本归到「中间工作」：
// 只有最后一个工具之后的文本才是最终回答（原来按消息拆时它可能是那条消息的最终回答）。
describe('合成一轮后的文本归属', () => {
  const msg = (id: string, role: 'user' | 'assistant', parts: Part[] = []): MessageWithParts =>
    ({
      info: { id, sessionID: 's', role, time: { created: 0 }, model: { providerID: 'opencode', modelID: 'm' } },
      parts,
    }) as unknown as MessageWithParts

  it('中间消息里的文本算中间工作，最后一个工具之后的文本才是最终回答', () => {
    const turns = groupTurns([
      msg('a1', 'assistant', [tool('c1', { status: 'completed', input: {} }), text('t1', '先说结论')]),
      msg('a2', 'assistant', [tool('c2', { status: 'completed', input: {} })]),
      msg('a3', 'assistant', [text('t2', '最终回答')]),
    ])
    const { work, final } = splitTurnParts(turns[0].parts)
    expect(final.map((p) => p.id)).toEqual(['t2'])
    expect(work.map((p) => p.id)).toEqual(['c1', 't1', 'c2'])
  })
})

// memo 保活：分组每次都造新的 TurnGroup 对象，靠比消息对象才能判出「这一轮没变」。
// 打掉 memo 就会每拍全量重渲染 + 重解析 markdown（陷阱 11）。
describe('isSameTurn（这一轮有没有变）', () => {
  const msg = (id: string, role: 'user' | 'assistant', parts: Part[] = []): MessageWithParts =>
    ({
      info: { id, sessionID: 's', role, time: { created: 0 }, model: { providerID: 'opencode', modelID: 'm' } },
      parts,
    }) as unknown as MessageWithParts

  it('消息对象同引用 → 同一轮（memo 可以跳过重渲染）', () => {
    const a1 = msg('a1', 'assistant', [tool('c1', { status: 'completed', input: {} })])
    const t1 = groupTurns([a1])[0]
    const t2 = groupTurns([a1])[0]
    // 重新分组 → 轮次对象换了引用
    expect(t1).not.toBe(t2)
    expect(isSameTurn(t1, t2)).toBe(true)
  })

  it('消息内容变了（换成新对象）→ 不是同一轮', () => {
    const a1 = msg('a1', 'assistant', [tool('c1', { status: 'completed', input: {} })])
    const a1b = msg('a1', 'assistant', [tool('c1', { status: 'error', input: {} })])
    expect(isSameTurn(groupTurns([a1])[0], groupTurns([a1b])[0])).toBe(false)
  })

  it('这一轮又长了一条助手消息 → 不是同一轮', () => {
    const a1 = msg('a1', 'assistant', [tool('c1', { status: 'completed', input: {} })])
    const a2 = msg('a2', 'assistant', [tool('c2', { status: 'completed', input: {} })])
    expect(isSameTurn(groupTurns([a1])[0], groupTurns([a1, a2])[0])).toBe(false)
  })
})

// 失败引导卡要留在失败的那一轮上：内核失败会留下一条空助手消息，
// 那条消息所在的轮次就是失败现场（以前只挂在最后一条助手消息上，一发新消息就没了）。
describe('assignTurnErrors（错误归属到失败的那一轮）', () => {
  const msg = (id: string, role: 'user' | 'assistant', parts: Part[] = [], created = 0): MessageWithParts =>
    ({
      info: { id, sessionID: 's', role, time: { created }, model: { providerID: 'opencode', modelID: 'm' } },
      parts,
    }) as unknown as MessageWithParts

  const err = (at: number, friendly = '免费额度已用完'): ChatErrorInfo => ({
    category: 'quota-exhausted',
    friendly,
    raw: 'raw',
    sessionID: 's',
    at,
  })

  const tool = (id: string): Part =>
    ({ type: 'tool', id, sessionID: 's', messageID: 'm', callID: id, tool: 'read_file', state: { status: 'completed', input: {} } } as unknown as Part)

  it('失败那一轮拿到自己的错误；后面再成功一轮也不影响', () => {
    const turns = groupTurns([
      msg('u1', 'user', [text('t0', '问题')], 100),
      msg('a1', 'assistant', [tool('c1')], 110),
      msg('a2', 'assistant', [], 200), // 失败现场：内核留了一条空助手消息（与 a1 同属一轮）
      msg('u2', 'user', [text('t1', '再来')], 300),
      msg('a3', 'assistant', [text('t2', '好了')], 310), // 后面这一轮成功了
    ])
    // u1 / a1+a2（失败那一轮）/ u2 / a3
    expect(turns).toHaveLength(4)
    const map = assignTurnErrors(turns, [err(210)])
    expect(map.get('a1')?.friendly).toBe('免费额度已用完')
    expect(map.has('a3')).toBe(false)
  })

  it('两轮都失败：各拿各的错误', () => {
    const turns = groupTurns([
      msg('u1', 'user', [text('t0', '问题')], 100),
      msg('a1', 'assistant', [tool('c1')], 110),
      msg('a2', 'assistant', [], 200),
      msg('u2', 'user', [text('t1', '再来')], 300),
      msg('a3', 'assistant', [tool('c2')], 310),
      msg('a4', 'assistant', [], 400),
    ])
    const map = assignTurnErrors(turns, [err(210, '第一次失败'), err(410, '第二次失败')])
    expect(map.get('a1')?.friendly).toBe('第一次失败')
    expect(map.get('a3')?.friendly).toBe('第二次失败')
  })

  it('被中断留下的空轮次不会错挂后来的错误', () => {
    const turns = groupTurns([
      msg('u1', 'user', [text('t0', '问题')], 100),
      msg('a1', 'assistant', [], 200), // 用户中断：空轮，没有错误
      msg('u2', 'user', [text('t1', '再来')], 300),
      msg('a2', 'assistant', [tool('c1')], 400),
      msg('a3', 'assistant', [], 450), // 这轮才失败
    ])
    const map = assignTurnErrors(turns, [err(460)])
    expect(map.get('a2')?.friendly).toBe('免费额度已用完')
    expect(map.has('a1')).toBe(false)
  })

  it('没有错误 → 没有归属', () => {
    const turns = groupTurns([msg('a1', 'assistant', [], 200)])
    expect(assignTurnErrors(turns, []).size).toBe(0)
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

  it('sumTokenInfo：兼容 v2 无 total 的分项求和与带 total 的旧结构', () => {
    expect(sumTokenInfo(undefined)).toBe(0)
    expect(sumTokenInfo({ input: 100, output: 50, reasoning: 20, cache: { read: 30, write: 10 } } as any)).toBe(210)
    expect(sumTokenInfo({ input: 10, output: 5, reasoning: 0, total: 99, cache: { read: 0, write: 0 } })).toBe(99)
  })
})
