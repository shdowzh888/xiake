// sseHandlers 纯函数测试
// 每个 handler 是 (state, payload) -> Partial<ChatState>，无副作用，适合表驱动测试

import { describe, it, expect, afterEach } from 'vitest'
import {
  handlePartDelta,
  applyMergedDelta,
  handlePartUpdated,
  handlePartRemoved,
  handleMessageUpdated,
  handleMessageRemoved,
  handleSessionCreated,
  handleSessionUpdated,
  handleSessionDeleted,
  handleSessionStatus,
  handleSessionIdle,
  handleSessionDiff,
  handleSessionError,
  handleInboxEnqueued,
  handleRevertStaged,
  handleRevertCleared,
  handleInboxRemoved,
  handleInboxDeliveryChanged,
  handleFormCreated,
  handleFormRemoved,
  handlePermissionAsked,
  handlePermissionReplied,
  SSE_HANDLER_MAP,
} from '@/stores/sseHandlers'
import type { ChatState } from '@/stores/chatStore'
import { clearFreeFailures, listFreeFailures } from '@/lib/freeModelState'
import type { TextPart, MessageWithParts, Part, SSEEventPayload } from '@/lib/xiakeTypes'

// ── fixtures ──

const SID = 's1'
const MID = 'm1'
const PID = 'p1'

function textPart(id: string, text: string): TextPart {
  return { type: 'text', id, messageID: MID, sessionID: SID, text }
}

function message(parts: Part[], mid = MID, role: 'user' | 'assistant' = 'assistant'): MessageWithParts {
  return {
    info: {
      id: mid,
      sessionID: SID,
      role,
      time: { created: 1 },
      agent: 'main',
      model: { providerID: '', modelID: '' },
    },
    parts,
  }
}

// 构造最小可用的 ChatState（handlers 只读数据字段，不调方法）
function makeState(over: Partial<ChatState> = {}): ChatState {
  return {
    serverState: { status: 'disconnected' },
    currentSessionID: null,
    sessions: [],
    pinnedSessionIds: [],
    messages: {},
    sessionStatus: {},
    sessionInbox: {},
    inboxPaused: {},
    sessionRevert: {},
    sessionForms: {},
    permissionRequests: {},
    sessionDiffs: {},
    lastError: null,
    currentProvider: 'xiake',
    currentModel: '',
    availableProviders: [],
    draftAttachments: {},
    ...over,
  } as unknown as ChatState
}

function payload(properties: unknown): SSEEventPayload {
  return { type: 'test', properties } as unknown as SSEEventPayload
}

// ── tests ──

describe('message.part.delta', () => {
  it('把 delta 追加到已存在的 text part', () => {
    const state = makeState({ messages: { [SID]: [message([textPart(PID, 'hello')])] } })
    const update = handlePartDelta(state, payload({ sessionID: SID, messageID: MID, partID: PID, field: 'text', delta: ' world' }))
    expect(update?.messages?.[SID][0].parts[0]).toMatchObject({ type: 'text', text: 'hello world' })
  })

  it('partID / messageID 不匹配时返回 null（不抛错）', () => {
    const state = makeState({ messages: { [SID]: [message([textPart(PID, 'hello')])] } })
    expect(handlePartDelta(state, payload({ sessionID: SID, messageID: MID, partID: 'nope', field: 'text', delta: 'x' }))).toBeNull()
    expect(handlePartDelta(state, payload({ sessionID: SID, messageID: 'nope', partID: PID, field: 'text', delta: 'x' }))).toBeNull()
  })

  it('session 不存在时返回 null', () => {
    const state = makeState({ messages: {} })
    expect(handlePartDelta(state, payload({ sessionID: SID, messageID: MID, partID: PID, field: 'text', delta: 'x' }))).toBeNull()
  })
})

describe('applyMergedDelta', () => {
  it('与 handlePartDelta 对单次 delta 产出一致', () => {
    const base = [message([textPart(PID, 'ab')])]
    const s1 = makeState({ messages: { [SID]: base } })
    const s2 = makeState({ messages: { [SID]: [message([textPart(PID, 'ab')])] } })
    const a = applyMergedDelta(s1, SID, MID, PID, 'text', 'cd')
    const b = handlePartDelta(s2, payload({ sessionID: SID, messageID: MID, partID: PID, field: 'text', delta: 'cd' }))
    expect(a?.messages?.[SID][0].parts[0]).toEqual(b?.messages?.[SID][0].parts[0])
  })

  it('不可变：不修改原 state 的 part 对象', () => {
    const original = textPart(PID, 'ab')
    const state = makeState({ messages: { [SID]: [message([original])] } })
    applyMergedDelta(state, SID, MID, PID, 'text', 'cd')
    // 原 part 对象的 text 不应被改动（实现是不可变更新，非旧注释说的 mutate）
    expect(original.text).toBe('ab')
  })
})

describe('message.part.updated', () => {
  it('替换已存在的 part', () => {
    const state = makeState({ messages: { [SID]: [message([textPart(PID, 'old')])] } })
    const updated = textPart(PID, 'new')
    const u = handlePartUpdated(state, payload({ sessionID: SID, part: updated, time: 2 }))
    expect(u?.messages?.[SID][0].parts[0]).toBe(updated)
  })

  it('part 不存在时 push 进 parts', () => {
    const state = makeState({ messages: { [SID]: [message([textPart(PID, 'keep')])] } })
    const u = handlePartUpdated(state, payload({ sessionID: SID, part: textPart('p2', 'added'), time: 2 }))
    expect(u?.messages?.[SID][0].parts).toHaveLength(2)
  })

  it('消息容器不存在时建 assistant 占位（part 先于 message.updated 到达）', () => {
    const state = makeState({ messages: { [SID]: [] } })
    const part = textPart(PID, 'streaming')
    const u = handlePartUpdated(state, payload({ sessionID: SID, part, time: 2 }))
    const placeholder = u?.messages?.[SID][0]
    expect(placeholder).toBeDefined()
    expect(placeholder!.info.role).toBe('assistant')
    expect(placeholder!.parts[0]).toBe(part)
  })
})

describe('message.part.removed', () => {
  it('按 partID 移除 part', () => {
    const state = makeState({ messages: { [SID]: [message([textPart('p1', 'a'), textPart('p2', 'b')])] } })
    const u = handlePartRemoved(state, payload({ sessionID: SID, messageID: MID, partID: 'p1' }))
    expect(u?.messages?.[SID][0].parts).toHaveLength(1)
    expect(u?.messages?.[SID][0].parts[0]).toHaveProperty('id', 'p2')
  })
})

describe('message.updated / message.removed', () => {
  it('updated 合并 info 到已有消息', () => {
    const state = makeState({ messages: { [SID]: [message([textPart(PID, 'x')])] } })
    const info = { id: MID, sessionID: SID, role: 'assistant' as const, time: { created: 1, completed: 9 }, agent: 'main', model: { providerID: 'p', modelID: 'm' } }
    const u = handleMessageUpdated(state, payload({ sessionID: SID, info }))
    expect(u?.messages?.[SID][0].info).toEqual(info)
  })

  it('updated 在消息不存在时新建（parts 为空）', () => {
    const state = makeState({ messages: { [SID]: [] } })
    const info = { id: MID, sessionID: SID, role: 'user' as const, time: { created: 1 }, agent: 'main', model: { providerID: '', modelID: '' } }
    const u = handleMessageUpdated(state, payload({ sessionID: SID, info }))
    expect(u?.messages?.[SID][0]).toEqual({ info, parts: [] })
  })

  it('removed 按 messageID 过滤掉消息', () => {
    const state = makeState({ messages: { [SID]: [message([textPart(PID, 'x')], 'm1'), message([textPart('p2', 'y')], 'm2')] } })
    const u = handleMessageRemoved(state, payload({ sessionID: SID, messageID: 'm1' }))
    expect(u?.messages?.[SID]).toHaveLength(1)
    expect(u?.messages?.[SID][0].info.id).toBe('m2')
  })
})

describe('session.*', () => {
  const session = (id: string, title = 't') => ({
    id, slug: id, projectID: 'p', directory: '/d', title, version: '1',
    time: { created: 1, updated: 1 },
  })

  it('created 前置新 session 并去重', () => {
    const state = makeState({ sessions: [session('a')] })
    const u = handleSessionCreated(state, payload({ sessionID: 'b', info: session('b') }))
    expect(u?.sessions?.map(s => s.id)).toEqual(['b', 'a'])
    // 已存在的不重复加
    expect(handleSessionCreated(makeState({ sessions: [session('a')] }), payload({ sessionID: 'a', info: session('a') }))).toBeNull()
  })

  it('updated 合并 session info', () => {
    const state = makeState({ sessions: [session('a', 'old')] })
    const u = handleSessionUpdated(state, payload({ sessionID: 'a', info: { id: 'a', title: 'new' } }))
    expect(u?.sessions?.[0].title).toBe('new')
  })

  it('deleted 移除 session 及其 messages/status，并清 currentSessionID', () => {
    const state = makeState({
      sessions: [session('a'), session('b')],
      messages: { a: [message([textPart(PID, 'x')])], b: [] },
      sessionStatus: { a: { type: 'busy' }, b: { type: 'idle' } },
      currentSessionID: 'a',
    })
    const u = handleSessionDeleted(state, payload({ sessionID: 'a', info: session('a') }))
    expect(u?.sessions?.map(s => s.id)).toEqual(['b'])
    expect(u?.messages).not.toHaveProperty('a')
    expect(u?.sessionStatus).not.toHaveProperty('a')
    expect(u?.currentSessionID).toBeNull()
  })

  it('status 写入 sessionStatus（带 sessionID）', () => {
    const state = makeState()
    const u = handleSessionStatus(state, payload({ sessionID: SID, status: { type: 'busy', message: 'working' } }))
    expect(u?.sessionStatus?.[SID]).toEqual({ type: 'busy', message: 'working' })
  })

  it('status 缺 sessionID 时回落到 currentSessionID', () => {
    const state = makeState({ currentSessionID: SID })
    const u = handleSessionStatus(state, payload({ status: { type: 'idle' } }))
    expect(u?.sessionStatus?.[SID]).toEqual({ type: 'idle' })
  })

  it('idle 标记 idle', () => {
    const state = makeState()
    const u = handleSessionIdle(state, payload({ sessionID: SID }))
    expect(u?.sessionStatus?.[SID]).toEqual({ type: 'idle' })
  })

  it('diff 写入 sessionDiffs', () => {
    const state = makeState()
    const diff = [{ path: '/a.ts', content: '-x\n+y' }]
    const u = handleSessionDiff(state, payload({ sessionID: SID, diff }))
    expect(u?.sessionDiffs?.[SID]).toBe(diff)
  })

  it('error 设置 lastError 并把该 session 标 idle', () => {
    const state = makeState({ messages: { [SID]: [message([textPart(PID, 'x')])] } })
    const u = handleSessionError(state, payload({ sessionID: SID, error: { name: 'X', message: 'boom' } }))
    expect(u?.lastError).toBeTruthy()
    expect(u?.sessionStatus?.[SID]).toEqual({ type: 'idle' })
  })
})

describe('permission.*', () => {
  it('asked 追加权限请求', () => {
    const state = makeState({ permissionRequests: { [SID]: [] } })
    const req = { id: 'r1', sessionID: SID, permission: 'bash', patterns: ['*'], metadata: {}, always: [] }
    const u = handlePermissionAsked(state, payload(req))
    expect(u?.permissionRequests?.[SID]).toHaveLength(1)
    expect(u?.permissionRequests?.[SID][0].id).toBe('r1')
  })

  it('replied 按 requestID 移除请求', () => {
    const state = makeState({
      permissionRequests: { [SID]: [
        { id: 'r1', sessionID: SID, permission: 'bash', patterns: ['*'], metadata: {}, always: [] },
        { id: 'r2', sessionID: SID, permission: 'edit', patterns: ['*'], metadata: {}, always: [] },
      ] },
    })
    const u = handlePermissionReplied(state, payload({ sessionID: SID, requestID: 'r1', reply: 'once' }))
    expect(u?.permissionRequests?.[SID]).toHaveLength(1)
    expect(u?.permissionRequests?.[SID][0].id).toBe('r2')
  })
})

// 失败记账：模型以内核失败消息自带的 model 为准（不是界面当前选中的模型）；
// 额度类（429 / provider.free-limit）只做 2 分钟冷却（不看 retryAfterMs），只拉黑实际失败的那个模型
describe('失败记账（内核失败消息自带 model）', () => {
  afterEach(() => clearFreeFailures())

  function failedInfo(over: Record<string, unknown> = {}) {
    const now = Date.now()
    return {
      id: 'm-fail',
      sessionID: SID,
      role: 'assistant',
      time: { created: now, completed: now },
      agent: 'build',
      model: { providerID: 'opencode', modelID: 'mimo-v2.6-flash-free' },
      error: {
        name: 'provider.free-limit',
        message: 'Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going.',
        data: { status: 429, retryAfterMs: 64020000 },
      },
      ...over,
    }
  }

  it('记在失败消息自己的模型上，不是界面当前选中的模型', () => {
    // 2026-12-13 实测的坑：真正失败的是 mimo，却把用户自己的 DeepSeek 模型记成了「额度用完」
    const state = makeState({ currentProvider: 'deepseek', currentModel: 'deepseek-flash' })
    handleMessageUpdated(state, payload({ sessionID: SID, info: failedInfo() }))
    const recs = listFreeFailures().filter((r) => r.kind === 'model')
    expect(recs).toHaveLength(1)
    expect(recs[0].key).toBe('opencode/mimo-v2.6-flash-free')
  })

  it('额度类只做 2 分钟冷却（不看 retryAfterMs）', () => {
    const state = makeState({})
    handleMessageUpdated(state, payload({ sessionID: SID, info: failedInfo() }))
    const rec = listFreeFailures().find((r) => r.kind === 'model')
    expect(rec!.until - rec!.at).toBe(2 * 60 * 1000)
  })

  it('额度类不再全局拉黑所有免费模型（只做 1 分钟短冷却）', () => {
    const state = makeState({})
    handleMessageUpdated(state, payload({ sessionID: SID, info: failedInfo() }))
    const quota = listFreeFailures().find((r) => r.kind === 'quota')
    expect(quota).toBeTruthy()
    expect(quota!.until - Date.now()).toBeLessThanOrEqual(60 * 1000)
  })

  it('用户自己的 provider 撞到同名文案 → 不记模型黑名单（不误伤付费模型）', () => {
    const state = makeState({})
    handleMessageUpdated(
      state,
      payload({
        sessionID: SID,
        info: failedInfo({ model: { providerID: 'deepseek', modelID: 'deepseek-flash' } }),
      }),
    )
    expect(listFreeFailures().filter((r) => r.kind === 'model')).toHaveLength(0)
  })

  it('模型真的坏了（非额度类）→ 仍记 24 小时', () => {
    const state = makeState({})
    handleMessageUpdated(
      state,
      payload({
        sessionID: SID,
        info: failedInfo({
          model: { providerID: 'opencode', modelID: 'big-pickle' },
          error: { name: 'Error', message: 'Model is unavailable' },
        }),
      }),
    )
    const rec = listFreeFailures().find((r) => r.kind === 'model')
    expect(rec!.key).toBe('opencode/big-pickle')
    expect(rec!.until - rec!.at).toBe(24 * 60 * 60 * 1000)
  })

  it('回填历史的旧失败不重新拉黑模型', () => {
    const old = Date.now() - 10 * 60 * 1000
    const state = makeState({})
    handleMessageUpdated(
      state,
      payload({
        sessionID: SID,
        info: failedInfo({ time: { created: old, completed: old } }),
      }),
    )
    expect(listFreeFailures().filter((r) => r.kind === 'model')).toHaveLength(0)
  })
})

// session.error：只管界面提示（错误进会话历史，失败引导卡按轮次归属后留在失败的那一轮）
// 错误进会话历史（数组），失败引导卡按轮次归属后留在失败的那一轮
describe('session.error', () => {
  afterEach(() => clearFreeFailures())

  it('额度用完 → 错误进会话历史（记账不在这里做，见下面的「失败记账」）', () => {
    const state = makeState({ currentProvider: 'opencode', currentModel: 'deepseek-v4.1-flash-free' })
    const u = handleSessionError(
      state,
      payload({
        sessionID: SID,
        error: { name: 'ProviderAuthError', data: { message: 'Free usage limit reached. Connect a provider to keep going.' } },
      }),
    )
    expect(u?.sessionErrors?.[SID]).toHaveLength(1)
    expect(u?.sessionErrors?.[SID][0].category).toBe('quota-exhausted')
  })

  it('错误进会话历史（追加，不覆盖）', () => {
    const state = makeState({ currentProvider: 'opencode', currentModel: 'm' })
    const first = handleSessionError(
      state,
      payload({ sessionID: SID, error: { name: 'Error', data: { message: 'boom' } } }),
    )
    const second = handleSessionError(
      { ...state, sessionErrors: first?.sessionErrors } as ChatState,
      payload({ sessionID: SID, error: { name: 'Error', data: { message: 'boom again' } } }),
    )
    expect(second?.sessionErrors?.[SID]).toHaveLength(2)
  })
})

describe('SSE_HANDLER_MAP 接线', () => {
  it('每个事件类型都映射到 handler', () => {
    const expected = [
      'message.part.delta', 'message.part.updated', 'message.part.removed',
      'message.updated', 'message.removed',
      'session.created', 'session.updated', 'session.deleted',
      'session.status', 'session.idle', 'session.diff', 'session.error',
      'permission.asked', 'permission.replied',
    ]
    for (const type of expected) {
      expect(SSE_HANDLER_MAP[type], `缺 handler: ${type}`).toBeDefined()
    }
  })
})

// ── 等价内容不再 set：轮询每拍都会回放一次，没变就不该重建数组 / 打掉 memo ──

describe('内容等价时不返回更新', () => {
  it('part 内容相同 → null（不触发渲染）', () => {
    const state = makeState({ messages: { [SID]: [message([textPart(PID, 'same')])] } })
    expect(handlePartUpdated(state, payload({ sessionID: SID, part: textPart(PID, 'same') }))).toBeNull()
  })

  it('part 内容变了 → 仍然替换', () => {
    const state = makeState({ messages: { [SID]: [message([textPart(PID, 'old')])] } })
    const u = handlePartUpdated(state, payload({ sessionID: SID, part: textPart(PID, 'new') }))
    expect(u?.messages?.[SID][0].parts[0]).toMatchObject({ text: 'new' })
  })

  it('工具 part：state 相同 → null，state 变了 → 更新', () => {
    const tool = (status: string) =>
      ({
        type: 'tool',
        id: 'tool-1',
        sessionID: SID,
        messageID: MID,
        callID: 'call_1',
        tool: 'bash',
        state: { status, input: { command: 'ls' } },
      }) as unknown as Part
    const state = makeState({ messages: { [SID]: [message([tool('running')])] } })
    expect(handlePartUpdated(state, payload({ sessionID: SID, part: tool('running') }))).toBeNull()
    const u = handlePartUpdated(state, payload({ sessionID: SID, part: tool('completed') }))
    expect(u?.messages?.[SID][0].parts[0]).toMatchObject({ state: { status: 'completed' } })
  })

  it('message info 相同 → null', () => {
    const info = { id: MID, sessionID: SID, role: 'assistant' as const, time: { created: 1 }, agent: 'main', model: { providerID: '', modelID: '' } }
    const state = makeState({ messages: { [SID]: [{ info, parts: [] }] } })
    expect(handleMessageUpdated(state, payload({ sessionID: SID, info: { ...info } }))).toBeNull()
    const changed = handleMessageUpdated(state, payload({ sessionID: SID, info: { ...info, time: { created: 1, completed: 9 } } }))
    expect(changed?.messages?.[SID][0].info.time.completed).toBe(9)
  })
})

// ── 消息队列（session.inbox）──

describe('inbox 事件归约', () => {
  const inboxItem = (over: Record<string, unknown> = {}) => ({
    id: 'i1',
    sessionID: SID,
    type: 'user',
    delivery: 'queue',
    time: { created: 1 },
    payload: { text: '排队的话' },
    ...over,
  })

  const enqueuedEvent = (item: Record<string, unknown>) => payload({ sessionID: SID, inboxID: item.id, item })

  it('enqueued 追加条目并归一化（正文 / 附件数 / 时间）', () => {
    const state = makeState()
    const r = handleInboxEnqueued(state, enqueuedEvent(inboxItem({ payload: { text: '排队的话', files: [{ uri: 'a' }] } })))
    expect(r?.sessionInbox?.[SID]).toEqual([
      { id: 'i1', sessionID: SID, text: '排队的话', delivery: 'queue', fileCount: 1, createdAt: 1 },
    ])
  })

  // 真机载荷（@opencode/schema 的 InboxEnqueued.data）：item 本身不带 id / sessionID，
  // 两者在外层 data 上；漏了补齐就会归一化失败、排队条只能等下一次列表刷新才出现
  it('item 不带 id / sessionID 时用外层 data 补齐（真机载荷形状）', () => {
    const state = makeState()
    const r = handleInboxEnqueued(
      state,
      payload({
        sessionID: SID,
        inboxID: 'i9',
        item: { type: 'user', delivery: 'queue', time: { created: 7 }, payload: { text: '真机形状' } },
      }),
    )
    expect(r?.sessionInbox?.[SID]).toEqual([
      { id: 'i9', sessionID: SID, text: '真机形状', delivery: 'queue', fileCount: 0, createdAt: 7 },
    ])
  })

  it('同 id 重复 enqueued 不产生第二条（覆盖式合并）', () => {
    const state = makeState({
      sessionInbox: { [SID]: [{ id: 'i1', sessionID: SID, text: '旧', delivery: 'queue', fileCount: 0, createdAt: 1 }] },
    })
    const r = handleInboxEnqueued(state, enqueuedEvent(inboxItem()))
    expect(r?.sessionInbox?.[SID]).toHaveLength(1)
    expect(r?.sessionInbox?.[SID]?.[0].text).toBe('排队的话')
  })

  it('delivered / cancelled 都按 inboxID 移除；没命中返回 null', () => {
    const item = { id: 'i1', sessionID: SID, text: 'x', delivery: 'queue' as const, fileCount: 0, createdAt: 1 }
    const state = makeState({ sessionInbox: { [SID]: [item] } })
    expect(handleInboxRemoved(state, payload({ sessionID: SID, inboxID: 'nope' }))).toBeNull()
    expect(handleInboxRemoved(state, payload({ sessionID: SID, inboxID: 'i1' }))?.sessionInbox?.[SID]).toEqual([])
  })

  it('队列最后一条被事件移除时顺带清掉「已停止」标记；还有剩余则保留', () => {
    const item = { id: 'i1', sessionID: SID, text: 'x', delivery: 'queue' as const, fileCount: 0, createdAt: 1 }
    const state = makeState({ sessionInbox: { [SID]: [item] }, inboxPaused: { [SID]: true } })
    const r = handleInboxRemoved(state, payload({ sessionID: SID, inboxID: 'i1' }))
    expect(r?.sessionInbox?.[SID]).toEqual([])
    // 断言必须合并进 state 后看结果：只看 partial 的话，旧实现压根不返回 inboxPaused，
    // 可选链拿到 undefined 也会通过 —— 用例就锁不住「清标记」这个行为
    const next = { ...state, ...r }
    expect(next.inboxPaused?.[SID]).toBeUndefined()

    const two = makeState({
      sessionInbox: { [SID]: [item, { ...item, id: 'i2' }] },
      inboxPaused: { [SID]: true },
    })
    const r2 = handleInboxRemoved(two, payload({ sessionID: SID, inboxID: 'i1' }))
    expect(r2?.sessionInbox?.[SID]).toHaveLength(1)
    // 还有剩余：暂停态保留（合并后的 state 里仍然为 true）
    expect({ ...two, ...r2 }.inboxPaused?.[SID]).toBe(true)
  })

  it('delivery.changed 只改投递方式；没变化返回 null', () => {
    const item = { id: 'i1', sessionID: SID, text: 'x', delivery: 'queue' as const, fileCount: 0, createdAt: 1 }
    const state = makeState({ sessionInbox: { [SID]: [item] } })
    const r = handleInboxDeliveryChanged(state, payload({ sessionID: SID, inboxID: 'i1', delivery: 'steer' }))
    expect(r?.sessionInbox?.[SID]?.[0]).toMatchObject({ delivery: 'steer', text: 'x' })
    expect(handleInboxDeliveryChanged(state, payload({ sessionID: SID, inboxID: 'i1', delivery: 'queue' }))).toBeNull()
  })

  it('删除会话时清掉该会话的队列、暂停态、回滚点与待答表单', () => {
    const state = makeState({
      sessionInbox: { [SID]: [] },
      inboxPaused: { [SID]: true },
      sessionRevert: { [SID]: { messageID: 'msg_1', fileCount: 0 } },
      sessionForms: {
        [SID]: [{ id: 'f1', sessionID: SID, title: 'Q', fields: [] }],
      },
    })
    const r = handleSessionDeleted(state, payload({ sessionID: SID }))
    expect(r?.sessionInbox?.[SID]).toBeUndefined()
    expect(r?.inboxPaused?.[SID]).toBeUndefined()
    expect(r?.sessionRevert?.[SID]).toBeUndefined()
    expect(r?.sessionForms?.[SID]).toBeUndefined()
  })
})

// ── 提问表单（session.form）──

describe('form 事件归约', () => {
  const rawForm = {
    id: 'f1',
    sessionID: SID,
    title: 'Questions',
    fields: [{ key: 'q0', title: '选一个', type: 'string', options: [{ value: 'A', label: 'A' }], custom: true }],
  }

  it('created 入列（真机载荷：{ form } 在 properties 上），并归一化字段', () => {
    const r = handleFormCreated(makeState(), payload({ form: rawForm }))
    const list = r?.sessionForms?.[SID]
    expect(list).toHaveLength(1)
    expect(list?.[0]).toMatchObject({ id: 'f1', sessionID: SID, title: 'Questions' })
    expect(list?.[0].fields[0]).toMatchObject({ key: 'q0', type: 'string', custom: true })
  })

  it('多张表单按到达顺序堆叠；重复 id 不重复入列', () => {
    const first = handleFormCreated(makeState(), payload({ form: rawForm }))!
    const second = handleFormCreated({ ...makeState(), ...first }, payload({ form: { ...rawForm, id: 'f2' } }))!
    const list = second.sessionForms?.[SID] || []
    expect(list.map((f) => f.id)).toEqual(['f1', 'f2'])
    // 同一张表单再次到达（事件 + list 补齐）→ 无事发生
    expect(handleFormCreated({ ...makeState(), ...second }, payload({ form: rawForm }))).toBeNull()
  })

  it('created 载荷缺 id / sessionID 时丢弃', () => {
    expect(handleFormCreated(makeState(), payload({ form: { ...rawForm, id: '' } }))).toBeNull()
    expect(handleFormCreated(makeState(), payload({}))).toBeNull()
  })

  it('replied 按 id 出列；最后一张移除后清掉该会话的键', () => {
    const state = makeState({
      sessionForms: {
        [SID]: [
          { id: 'f1', sessionID: SID, title: 'A', fields: [] },
          { id: 'f2', sessionID: SID, title: 'B', fields: [] },
        ],
      },
    })
    const one = handleFormRemoved(state, payload({ id: 'f1', sessionID: SID }))
    expect(one?.sessionForms?.[SID]?.map((f) => f.id)).toEqual(['f2'])
    const two = handleFormRemoved({ ...state, ...one }, payload({ id: 'f2', sessionID: SID }))
    expect(two?.sessionForms?.[SID]).toBeUndefined()
  })

  it('cancelled 走同一条出列路径（跳过 / 中断都靠它收起卡片）', () => {
    const state = makeState({ sessionForms: { [SID]: [{ id: 'f1', sessionID: SID, title: 'A', fields: [] }] } })
    expect(SSE_HANDLER_MAP['form.cancelled'](state, payload({ id: 'f1', sessionID: SID }))?.sessionForms?.[SID]).toBeUndefined()
    expect(SSE_HANDLER_MAP['form.replied'](state, payload({ id: 'f1', sessionID: SID }))?.sessionForms?.[SID]).toBeUndefined()
    expect(SSE_HANDLER_MAP['form.created'](state, payload({ form: { ...rawForm, id: 'f2' } }))?.sessionForms?.[SID]).toHaveLength(2)
  })

  it('未知 id / 缺参数时返回 null（不动列表）', () => {
    const state = makeState({ sessionForms: { [SID]: [{ id: 'f1', sessionID: SID, title: 'A', fields: [] }] } })
    expect(handleFormRemoved(state, payload({ id: 'nope', sessionID: SID }))).toBeNull()
    expect(handleFormRemoved(state, payload({ id: 'f1' }))).toBeNull()
    expect(handleFormRemoved(makeState(), payload({ id: 'f1', sessionID: SID }))).toBeNull()
  })
})

// ── 检查点回滚（session.revert）──

describe('revert 事件归约', () => {
  it('staged 记下回滚点与文件数（真机载荷：revert 在 data 上）', () => {
    const r = handleRevertStaged(
      makeState(),
      payload({ sessionID: SID, revert: { messageID: 'msg_1', snapshot: 'snap_1', files: [{ file: 'a.ts' }] } }),
    )
    expect(r?.sessionRevert?.[SID]).toEqual({ messageID: 'msg_1', fileCount: 1 })
  })

  it('staged 缺 messageID 时丢弃（画不出截断点，也 commit 不了）', () => {
    expect(handleRevertStaged(makeState(), payload({ sessionID: SID, revert: { files: [{ file: 'a.ts' }] } }))).toBeNull()
  })

  it('cleared / committed 都清掉回滚点；本来就没有时返回 null', () => {
    const state = makeState({ sessionRevert: { [SID]: { messageID: 'msg_1', fileCount: 0 } } })
    expect(handleRevertCleared(state, payload({ sessionID: SID }))?.sessionRevert?.[SID]).toBeUndefined()
    expect(handleRevertCleared(makeState(), payload({ sessionID: SID }))).toBeNull()
  })
})

