// opencodev2 引擎适配器单测：轮询收尾判定（假计时器）+ v2 消息映射（纯函数）
// IPC 整体 mock：只验证适配器自己的逻辑，不碰真实内核
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// 引擎事件回调收到的事件载荷（测试里用到的最小形状）
interface Ev {
  type: string
  properties?: Record<string, unknown>
}
type Handler = (payload: Ev) => void
const partType = (p: Ev) => (p.properties as { part: { type: string } }).part.type

const h = vi.hoisted(() => {
  const state = {
    pushEvent: null as null | ((payload: Ev) => void),
    messages: [] as Record<string, unknown>[],
    promptFails: false,
  }
  const api = {
    ensureHost: vi.fn(async () => ({ ok: true })),
    sessionPrompt: vi.fn(async () => {
      if (state.promptFails) throw new Error('prompt rejected')
      return {}
    }),
    sessionMessages: vi.fn(async () => state.messages),
    sessionInboxList: vi.fn(async () => [] as unknown[]),
    sessionInboxCancel: vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true })),
    // 原始返回值形状宽松：正常给 messageID + files，异常用例要能返回空对象
    sessionRevertStage: vi.fn(async (): Promise<Record<string, unknown>> => ({ messageID: 'msg_1', files: [] })),
    sessionRevertClear: vi.fn(async () => undefined),
    sessionRevertCommit: vi.fn(async () => undefined),
    sessionFormList: vi.fn(async (): Promise<unknown[]> => []),
    sessionFormGet: vi.fn(async (): Promise<Record<string, unknown> | null> => null),
    sessionFormReply: vi.fn(async (): Promise<{ ok: boolean; error?: string; code?: string }> => ({ ok: true })),
    sessionFormCancel: vi.fn(async (): Promise<{ ok: boolean; error?: string; code?: string }> => ({ ok: true })),
    setAuth: vi.fn(async () => ({ ok: true })),
    onEvent: vi.fn((cb: (payload: Ev) => void) => {
      state.pushEvent = cb
      return () => {
        state.pushEvent = null
      }
    }),
  }
  return { state, api }
})

vi.mock('@/lib/ipc', () => ({
  isElectron: () => true,
  getAPI: () => ({ engine: h.api }),
}))

import { OpencodeV2Engine } from './opencodev2'
import { findTurnIdle, mapV2Message } from './v2message'
import type { ToolPart } from '../xiakeTypes'

const S = 'ses_1'
// 推进时间。轮询首拍立即，之后按 300 / 600 / 1000 / 1500ms 退避（有变化回到最快档）
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
// 内核消息行的最小形状；created 是 epoch 毫秒
function msg(type: string, created: number, extra: Record<string, unknown> = {}) {
  return { id: `${type}_${created}_${Math.random()}`, type, time: { created }, ...extra }
}

const TOOL_CALL = {
  type: 'tool',
  id: 'call_9',
  name: 'bash',
  executed: true,
  time: { start: 1000, end: 2500 },
  state: { status: 'completed', input: { command: 'ls' }, content: [{ type: 'text', text: 'a.txt' }] },
}

let engine: OpencodeV2Engine
let onIdle: ReturnType<typeof vi.fn<Handler>>

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  h.state.messages = []
  h.state.promptFails = false
  h.api.sessionMessages.mockClear()
  h.api.sessionPrompt.mockClear()
  h.api.sessionInboxList.mockClear()
  h.api.sessionInboxCancel.mockClear()
  h.api.sessionInboxList.mockResolvedValue([])
  h.api.sessionInboxCancel.mockResolvedValue({ ok: true })
  h.api.sessionFormList.mockClear()
  h.api.sessionFormGet.mockClear()
  h.api.sessionFormReply.mockClear()
  h.api.sessionFormCancel.mockClear()
  h.api.sessionFormList.mockResolvedValue([])
  h.api.sessionFormGet.mockResolvedValue(null)
  h.api.sessionFormReply.mockResolvedValue({ ok: true })
  h.api.sessionFormCancel.mockResolvedValue({ ok: true })
  engine = new OpencodeV2Engine()
  engine.connect({})
  onIdle = vi.fn<Handler>()
  engine.on('session.idle', onIdle)
})

afterEach(() => {
  engine.disconnect()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('轮询收尾', () => {
  it('发出后首拍立即取数（不再先睡 1.5s），且只取尾部', async () => {
    const sentAt = Date.now()
    const onPart = vi.fn<Handler>()
    engine.on('message.part.updated', onPart)
    h.state.messages = [msg('assistant', sentAt + 100, { content: [{ type: 'text', text: 'ok' }] })]
    await engine.sendMessage(S, [{ type: 'text', text: 'hi' }])
    // prompt 提交完轮询就起来了：第一拍不等间隔
    expect(h.api.sessionMessages).toHaveBeenCalledTimes(1)
    expect(h.api.sessionMessages).toHaveBeenLastCalledWith(S, { tail: 30 })
    await advance(0)
    expect(onPart).toHaveBeenCalledTimes(1)
  })

  it('内容没变就不再派发（指纹命中），不会每拍重复触发渲染', async () => {
    const sentAt = Date.now()
    const onPart = vi.fn<Handler>()
    const onMsg = vi.fn<Handler>()
    engine.on('message.part.updated', onPart)
    engine.on('message.updated', onMsg)
    h.state.messages = [msg('assistant', sentAt + 100, { content: [{ type: 'text', text: 'ok' }] })]
    await engine.sendMessage(S, [{ type: 'text', text: 'hi' }])
    await advance(0)
    expect(onPart).toHaveBeenCalledTimes(1)
    expect(onMsg).toHaveBeenCalledTimes(1)

    await advance(5000)
    expect(h.api.sessionMessages.mock.calls.length).toBeGreaterThan(2)
    expect(onPart).toHaveBeenCalledTimes(1)
    expect(onMsg).toHaveBeenCalledTimes(1)
  })

  it('新会话：轮询到本轮的 idle 行才收尾，之后不再拉取', async () => {
    const sentAt = Date.now()
    const onPart = vi.fn<Handler>()
    engine.on('message.part.updated', onPart)
    await engine.sendMessage(S, [{ type: 'text', text: 'hi' }])
    await advance(0)
    expect(onIdle).not.toHaveBeenCalled()

    h.state.messages = [
      msg('user', sentAt - 1, { text: 'hi' }),
      msg('assistant', sentAt + 100, { content: [{ type: 'text', text: 'ok' }] }),
      msg('idle', sentAt + 900, { outcome: 'succeeded' }),
    ]
    await advance(2000)
    expect(onIdle).toHaveBeenCalledTimes(1)
    expect(onPart).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: expect.objectContaining({ part: expect.objectContaining({ type: 'text', text: 'ok' }) }),
      }),
      expect.anything(),
    )

    const calls = h.api.sessionMessages.mock.calls.length
    await advance(10000)
    expect(h.api.sessionMessages).toHaveBeenCalledTimes(calls)
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('第二轮：上一轮遗留的 idle 行不会让轮询提前收尾', async () => {
    const sentAt = Date.now()
    // 内核每轮结束追加一条 idle 行且不清理：上一轮的那条还在列表里
    h.state.messages = [
      msg('user', sentAt - 9000, { text: 'q1' }),
      msg('assistant', sentAt - 8000, { content: [{ type: 'text', text: 'a1' }] }),
      msg('idle', sentAt - 7000, { outcome: 'succeeded' }),
    ]
    await engine.sendMessage(S, [{ type: 'text', text: 'q2' }])
    await advance(0)
    await advance(2000)
    await advance(2000)
    expect(onIdle).not.toHaveBeenCalled()

    h.state.messages = [
      ...h.state.messages,
      msg('user', sentAt + 10, { text: 'q2' }),
      msg('assistant', sentAt + 500, { content: [{ type: 'text', text: 'a2' }] }),
      msg('idle', sentAt + 1000, { outcome: 'succeeded' }),
    ]
    await advance(2000)
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('长任务：超过原先的 200 拍上限仍在轮询，直到本轮 idle 行出现', async () => {
    const sentAt = Date.now()
    await engine.sendMessage(S, [{ type: 'text', text: 'long task' }])
    for (let i = 0; i < 210; i++) await advance(1500)
    expect(onIdle).not.toHaveBeenCalled()
    expect(h.api.sessionMessages.mock.calls.length).toBeGreaterThan(200)

    h.state.messages = [msg('idle', sentAt + 1, { outcome: 'succeeded' })]
    await advance(2000)
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('收到 session.idle 事件：界面立刻置空闲，轮询被叫醒补拍，宽限期到后自己收尾', async () => {
    await engine.sendMessage(S, [{ type: 'text', text: 'hi' }])
    await advance(0)
    const before = h.api.sessionMessages.mock.calls.length

    h.state.pushEvent?.({ type: 'session.idle', properties: { sessionID: S } })
    expect(onIdle).toHaveBeenCalledTimes(1)
    // 信号把正在睡的那一拍叫醒：不必等下一个间隔
    await advance(0)
    expect(h.api.sessionMessages.mock.calls.length).toBe(before + 1)

    await advance(6000)
    expect(onIdle).toHaveBeenCalledTimes(2)
    const calls = h.api.sessionMessages.mock.calls.length
    await advance(10000)
    expect(h.api.sessionMessages).toHaveBeenCalledTimes(calls)
    expect(onIdle).toHaveBeenCalledTimes(2)
  })

  it('收到内核收尾信号但没落 idle 行（如权限被拒）：宽限期补齐内容后才收尾', async () => {
    await engine.sendMessage(S, [{ type: 'text', text: 'hi' }])
    await advance(0)
    // 主进程把 session.execution.interrupted 翻译来的内部信号：没有 handler 订阅它
    h.state.pushEvent?.({ type: 'session.turn.done', properties: { sessionID: S } })
    expect(onIdle).not.toHaveBeenCalled()

    await advance(2000)
    expect(onIdle).not.toHaveBeenCalled()
    await advance(6000)
    expect(onIdle).toHaveBeenCalledTimes(1)

    const calls = h.api.sessionMessages.mock.calls.length
    await advance(10000)
    expect(h.api.sessionMessages).toHaveBeenCalledTimes(calls)
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('收尾信号属于别的会话：不影响本会话的轮询', async () => {
    const sentAt = Date.now()
    await engine.sendMessage(S, [{ type: 'text', text: 'hi' }])
    await advance(0)
    h.state.pushEvent?.({ type: 'session.turn.done', properties: { sessionID: 'ses_other' } })
    await advance(5000)
    expect(onIdle).not.toHaveBeenCalled()

    h.state.messages = [msg('idle', sentAt + 1, { outcome: 'succeeded' })]
    await advance(2000)
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('上一轮留下的收尾标记不会让下一轮提前结束', async () => {
    const sentAt = Date.now()
    await engine.sendMessage(S, [{ type: 'text', text: 'q1' }])
    h.state.messages = [msg('idle', sentAt + 1, { outcome: 'succeeded' })]
    await advance(2000)
    expect(onIdle).toHaveBeenCalledTimes(1)

    h.state.messages = [...h.state.messages, msg('user', Date.now() + 1, { text: 'q2' })]
    await engine.sendMessage(S, [{ type: 'text', text: 'q2' }])
    await advance(0)
    await advance(2000)
    await advance(2000)
    expect(onIdle).toHaveBeenCalledTimes(1)

    h.state.messages = [...h.state.messages, msg('idle', Date.now() + 5, { outcome: 'succeeded' })]
    await advance(2000)
    expect(onIdle).toHaveBeenCalledTimes(2)
  })

  it('发送失败：不启动轮询', async () => {
    h.state.promptFails = true
    await expect(engine.sendMessage(S, [{ type: 'text', text: 'hi' }])).rejects.toThrow('prompt rejected')
    await advance(5000)
    expect(h.api.sessionMessages).not.toHaveBeenCalled()
  })

  it('轮询回放带工具条目（实时工具卡片靠它），id 与加载历史的一致', async () => {
    const sentAt = Date.now()
    const onPart = vi.fn<Handler>()
    engine.on('message.part.updated', onPart)
    h.state.messages = [msg('assistant', sentAt + 100, { content: [{ type: 'text', text: 'checking' }, TOOL_CALL] })]
    await engine.sendMessage(S, [{ type: 'text', text: 'hi' }])
    await advance(0)
    expect(onPart.mock.calls.map(([p]) => partType(p))).toEqual(['text', 'tool'])
    const polledTool = (onPart.mock.calls[1][0].properties as { part: ToolPart }).part
    expect(polledTool).toMatchObject({ id: 'tool-call_9', callID: 'call_9', state: { status: 'completed' } })

    const history = await engine.getMessages(S)
    // 全量回填不带 tail
    expect(h.api.sessionMessages).toHaveBeenLastCalledWith(S)
    expect(history[0].parts.map((p) => p.type)).toEqual(['text', 'tool'])
    const tool = history[0].parts[1] as ToolPart
    expect(tool).toMatchObject({
      id: polledTool.id,
      callID: 'call_9',
      tool: 'bash',
      messageID: history[0].info.id,
      state: { status: 'completed', input: { command: 'ls' }, output: 'a.txt', time: { start: 1000, end: 2500 } },
    })
  })

  it('工具条目从 running 到 completed：id 不变，按 id 覆盖不会出两张卡', async () => {
    const sentAt = Date.now()
    const onPart = vi.fn<Handler>()
    engine.on('message.part.updated', onPart)
    const running = {
      id: 'msg_a',
      type: 'assistant',
      time: { created: sentAt + 100 },
      content: [{ type: 'tool', id: 'call_9', name: 'shell', state: { status: 'running', input: { command: 'ls' } } }],
    }
    h.state.messages = [running]
    await engine.sendMessage(S, [{ type: 'text', text: 'hi' }])
    await advance(0)
    const first = (onPart.mock.calls[0][0].properties as { part: ToolPart }).part
    expect(first).toMatchObject({ type: 'tool', id: 'tool-call_9', state: { status: 'running', input: { command: 'ls' } } })

    h.state.messages = [{ ...running, content: [TOOL_CALL] }]
    await advance(2000)
    const second = (onPart.mock.calls[1][0].properties as { part: ToolPart }).part
    expect(second.id).toBe(first.id)
    expect(second).toMatchObject({ state: { status: 'completed', output: 'a.txt' } })
  })

  it('getMessages 清掉该会话指纹：回填后轮询会重新对齐一次', async () => {
    const sentAt = Date.now()
    const onPart = vi.fn<Handler>()
    engine.on('message.part.updated', onPart)
    h.state.messages = [msg('assistant', sentAt + 100, { content: [{ type: 'text', text: 'ok' }] })]
    await engine.sendMessage(S, [{ type: 'text', text: 'hi' }])
    await advance(0)
    expect(onPart).toHaveBeenCalledTimes(1)

    await engine.getMessages(S)
    await advance(2000)
    expect(onPart.mock.calls.length).toBeGreaterThan(1)
  })
})

describe('findTurnIdle', () => {
  it('只认发送之后创建的 idle 行；缺时间字段的行不算', () => {
    // 真实用途里列表按时间正序，取到的是发送之后最早的那条
    const list = [msg('idle', 100), msg('idle', 500), { type: 'idle' }, msg('idle', 900)]
    expect(findTurnIdle(list, 400)?.time.created).toBe(500)
    expect(findTurnIdle(list, 500)?.time.created).toBe(500)
    expect(findTurnIdle(list, 900)?.time.created).toBe(900)
    expect(findTurnIdle(list, 1000)).toBeUndefined()
  })
})

describe('mapV2Message', () => {
  const assistant = {
    id: 'msg_1',
    type: 'assistant',
    time: { created: 5000, completed: 6000 },
    agent: 'build',
    model: { providerID: 'openai', id: 'gpt-4o' },
    tokens: { total: 42 },
    cost: 0,
    content: [
      { type: 'text', text: 'let me check' },
      TOOL_CALL,
      {
        type: 'tool',
        id: 'call_10',
        name: 'read',
        time: { start: 2600, end: 2700 },
        state: { status: 'error', input: { filePath: 'x.txt' }, error: { name: 'ENOENT', message: 'no such file' } },
      },
      { type: 'reasoning', text: 'thinking...' },
      { type: 'snapshot', id: 'snap' },
    ],
  }

  it('按原顺序映射 text / reasoning / 工具，未知条目丢弃', () => {
    const m = mapV2Message(assistant, S)!
    expect(m.info).toMatchObject({ id: 'msg_1', sessionID: S, role: 'assistant', tokens: { total: 42 } })
    expect(m.parts.map((p) => p.type)).toEqual(['text', 'tool', 'tool', 'reasoning'])
    expect(m.parts[1]).toMatchObject({
      type: 'tool',
      id: 'tool-call_9',
      tool: 'bash',
      state: { status: 'completed', output: 'a.txt', input: { command: 'ls' } },
    })
    expect(m.parts[2]).toMatchObject({
      type: 'tool',
      id: 'tool-call_10',
      tool: 'read',
      state: { status: 'error', error: 'ENOENT: no such file', time: { start: 2600, end: 2700 } },
    })
    expect(m.parts[0]).toMatchObject({ type: 'text', text: 'let me check', id: 'msg_1-0', messageID: 'msg_1' })
  })

  it('非 user / assistant 行返回 null；user 的 text 直接成 text part；files 映射成 file part', () => {
    expect(mapV2Message({ id: 'x', type: 'idle', time: { created: 1 } }, S)).toBeNull()
    expect(mapV2Message({ id: 'x', type: 'model-switched' }, S)).toBeNull()
    const user = mapV2Message(
      {
        id: 'u1',
        type: 'user',
        time: { created: 1 },
        text: 'hello',
        files: [
          { mime: 'image/png', data: 'iVBORw0KGgo=', name: 'shot.png' },
          { mime: 'application/pdf', source: { type: 'uri', uri: 'file:///tmp/a.pdf' }, name: 'a.pdf' },
        ],
      },
      S,
    )!
    expect(user.parts.map((p) => p.type)).toEqual(['file', 'file', 'text'])
    expect(user.parts[0]).toMatchObject({
      type: 'file',
      url: 'data:image/png;base64,iVBORw0KGgo=',
      filename: 'shot.png',
    })
    expect(user.parts[1]).toMatchObject({ type: 'file', url: 'file:///tmp/a.pdf', mime: 'application/pdf' })
  })

  it('形状不认识的工具条目返回 null，不会渲染出空卡片', () => {
    const m = mapV2Message(
      { id: 'm', type: 'assistant', time: { created: 1 }, content: [{ type: 'tool', foo: 'bar' }] },
      S,
    )!
    expect(m.parts).toEqual([])
  })
})

// ── 消息排队（session.inbox）──

describe('消息排队', () => {
  it("delivery: 'queue' 透传给内核，且不启动轮询（排队不等于新的一轮）", async () => {
    await engine.sendMessage(S, [{ type: 'text', text: '排队' }], { delivery: 'queue' })
    expect(h.api.sessionPrompt).toHaveBeenCalledWith(expect.objectContaining({ sessionID: S, delivery: 'queue' }))
    // 关键：没有新轮次就不该开始回放，否则当前这一轮的 idle 会被当成本轮收尾
    expect(h.api.sessionMessages).not.toHaveBeenCalled()
    await advance(5000)
    expect(onIdle).not.toHaveBeenCalled()
  })

  it('普通发送不带 delivery，并照旧起轮询', async () => {
    await engine.sendMessage(S, [{ type: 'text', text: 'hi' }])
    const arg = (h.api.sessionPrompt.mock.calls[0] as unknown[])[0] as Record<string, unknown>
    expect(arg.delivery).toBeUndefined()
    expect(h.api.sessionMessages).toHaveBeenCalledTimes(1)
  })

  it('listInbox 归一化内核条目（丢弃没有 id 的坏条目）', async () => {
    h.api.sessionInboxList.mockResolvedValueOnce([
      { id: 'i1', sessionID: S, type: 'user', delivery: 'queue', time: { created: 5 }, payload: { text: '排队的话' } },
      { type: 'user', payload: { text: '没有 id' } },
    ])
    const items = await engine.listInbox(S)
    expect(h.api.sessionInboxList).toHaveBeenCalledWith(S)
    expect(items).toEqual([
      { id: 'i1', sessionID: S, text: '排队的话', delivery: 'queue', fileCount: 0, createdAt: 5 },
    ])
  })

  it('cancelInbox：内核拒绝回 ok:false，抛错也收成 ok:false 不外泄', async () => {
    h.api.sessionInboxCancel.mockResolvedValueOnce({ ok: false, error: 'nope' })
    expect(await engine.cancelInbox(S, 'i1')).toEqual({ ok: false, error: 'nope' })

    h.api.sessionInboxCancel.mockRejectedValueOnce(new Error('boom'))
    expect(await engine.cancelInbox(S, 'i1')).toEqual({ ok: false, error: 'boom' })

    h.api.sessionInboxCancel.mockResolvedValueOnce({ ok: true })
    expect(await engine.cancelInbox(S, 'i1')).toEqual({ ok: true })
  })

  it('排队消息送达（外部开启新一轮）会让轮询重新起拍，并在本轮 idle 后收尾', async () => {
    // 第一轮：跑完即收尾，轮询停止
    const t0 = Date.now()
    await engine.sendMessage(S, [{ type: 'text', text: 'first' }])
    h.state.messages = [
      msg('assistant', t0 + 10, { content: [{ type: 'text', text: 'a1' }] }),
      msg('idle', t0 + 20, { outcome: 'succeeded' }),
    ]
    await advance(2000)
    expect(onIdle).toHaveBeenCalledTimes(1)
    const callsAfterFirst = h.api.sessionMessages.mock.calls.length

    // 排队消息送达：内核只发 session.status busy，没有走 sendMessage
    h.state.pushEvent?.({ type: 'session.status', properties: { sessionID: S, status: { type: 'busy' } } })
    await advance(0)
    expect(h.api.sessionMessages.mock.calls.length).toBeGreaterThan(callsAfterFirst)

    const t1 = Date.now()
    h.state.messages = [
      ...h.state.messages,
      msg('user', t1 + 1, { text: 'queued' }),
      msg('idle', t1 + 50, { outcome: 'succeeded' }),
    ]
    await advance(2000)
    expect(onIdle).toHaveBeenCalledTimes(2)
  })

  it('排队消息在上一轮刚进入宽限期时紧接送达：重启轮询且不被旧 idle 提前吞掉', async () => {
    const t0 = Date.now()
    await engine.sendMessage(S, [{ type: 'text', text: 'turn 1' }])
    await advance(0)
    // 第一轮进入收尾宽限期（模拟中断 / 尾拍尚在轮询中，polling.has(S) 仍为 true）
    h.state.pushEvent?.({ type: 'session.turn.done', properties: { sessionID: S } })
    await advance(0)
    // 第一轮的旧 idle 行随后落地
    h.state.messages = [
      msg('assistant', t0 + 10, { content: [{ type: 'text', text: 'a1' }] }),
      msg('idle', t0 + 20, { outcome: 'succeeded' }),
    ]
    // 推进 100ms，内核立刻投递排队消息，开启第二轮（此时第一轮轮询尚未退出）
    await advance(100)
    const t2 = Date.now()
    h.state.pushEvent?.({ type: 'session.status', properties: { sessionID: S, status: { type: 'busy' } } })
    await advance(0)
    // 第一轮旧 idle 与 4.5s 旧宽限期都不应把第二轮提前置 idle
    await advance(5000)
    expect(onIdle).not.toHaveBeenCalled()

    // 直到第二轮真正产出内容并落盘新的 idle 行才收尾
    const onPart = vi.fn<Handler>()
    engine.on('message.part.updated', onPart)
    h.state.messages = [
      ...h.state.messages,
      msg('assistant', t2 + 5200, { content: [{ type: 'text', text: 'a2' }] }),
      msg('idle', t2 + 5300, { outcome: 'succeeded' }),
    ]
    await advance(2000)
    expect(onPart).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: expect.objectContaining({ part: expect.objectContaining({ text: 'a2' }) }),
      }),
      expect.anything(),
    )
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  // ── 检查点回滚（session.revert）──

  describe('检查点回滚', () => {
    it('stageRevert 透传 files 并把内核返回值归一化', async () => {
      h.api.sessionRevertStage.mockResolvedValueOnce({ messageID: 'msg_9', files: [{ file: 'a.ts' }] })
      const rv = await engine.stageRevert(S, 'msg_9', { files: true })
      expect(h.api.sessionRevertStage).toHaveBeenCalledWith({ sessionID: S, messageID: 'msg_9', files: true })
      expect(rv).toEqual({ messageID: 'msg_9', fileCount: 1 })

      await engine.stageRevert(S, 'msg_9')
      expect(h.api.sessionRevertStage).toHaveBeenLastCalledWith({ sessionID: S, messageID: 'msg_9', files: undefined })
    })

    it('stageRevert 拿不到回滚点时报错（不能当成功）', async () => {
      h.api.sessionRevertStage.mockResolvedValueOnce({})
      await expect(engine.stageRevert(S, 'msg_9')).rejects.toThrow('回滚')
    })

    it('clear / commit 直接调内核（两个方法都无返回值）', async () => {
      await engine.clearRevert(S)
      await engine.commitRevert(S)
      expect(h.api.sessionRevertClear).toHaveBeenCalledWith(S)
      expect(h.api.sessionRevertCommit).toHaveBeenCalledWith(S)
    })
  })
})


// ── 提问表单（session.form）──

describe('提问表单', () => {
  const rawForm = {
    id: 'f1',
    sessionID: S,
    title: 'Questions',
    fields: [{ key: 'q0', title: '选一个', type: 'string', options: [{ value: 'A', label: 'A' }], custom: true }],
  }

  it('listForms 把内核表单归一化（丢弃非法条目），IPC 只传 sessionID', async () => {
    h.api.sessionFormList.mockResolvedValueOnce([rawForm, { id: 'bad' }])
    const list = await engine.listForms(S)
    expect(h.api.sessionFormList).toHaveBeenCalledWith(S)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: 'f1', sessionID: S })
    expect(list[0].fields[0]).toMatchObject({ key: 'q0', type: 'string' })
  })

  it('getForm 兼容 { data } 包装并映射结算状态', async () => {
    h.api.sessionFormGet.mockResolvedValueOnce({ data: { ...rawForm, state: { status: 'answered', answer: {} } } })
    const d = await engine.getForm(S, 'f1')
    expect(h.api.sessionFormGet).toHaveBeenCalledWith({ sessionID: S, formID: 'f1' })
    expect(d?.state).toBe('answered')
    expect(d?.title).toBe('Questions')
  })

  it('replyForm 透传 answer；内核回 ok:false 或抛错都收成结果对象', async () => {
    expect(await engine.replyForm(S, 'f1', { q0: 'A' })).toEqual({ ok: true })
    expect(h.api.sessionFormReply).toHaveBeenCalledWith({ sessionID: S, formID: 'f1', answer: { q0: 'A' } })

    h.api.sessionFormReply.mockResolvedValueOnce({ ok: false, code: 'already_settled', error: 'Form already settled: f1' })
    expect(await engine.replyForm(S, 'f1', { q0: 'A' })).toEqual({ ok: false, code: 'already_settled', error: 'Form already settled: f1' })

    h.api.sessionFormReply.mockRejectedValueOnce(new Error('Form already settled: f1'))
    const r = await engine.replyForm(S, 'f1', { q0: 'A' })
    expect(r.ok).toBe(false)
    expect(r.code).toBe('already_settled')
  })

  it('cancelForm 透传 message（跳过文案）；抛错不外泄', async () => {
    expect(await engine.cancelForm(S, 'f1', '用户跳过了这个问题')).toEqual({ ok: true })
    expect(h.api.sessionFormCancel).toHaveBeenCalledWith({ sessionID: S, formID: 'f1', message: '用户跳过了这个问题' })

    h.api.sessionFormCancel.mockRejectedValueOnce(new Error('host not running'))
    expect(await engine.cancelForm(S, 'f1')).toMatchObject({ ok: false, error: 'host not running', code: 'error' })
  })
})
