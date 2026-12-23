// chatStore.sendMessage fallback 决策测试
// 不跑真正的 API，只验证路由逻辑 + 状态变更

import { describe, it, expect, vi, beforeEach } from 'vitest'

// mock 掉所有外部依赖
// 内核：chatStore/chatFlow 走 getEngine()。此前这里 mock 的是已删除的旧 HTTP/SSE 客户端，
// 断言恒真、agent 路径零覆盖 —— 现在 mock 真内核，agent 分支才测得到
const engineMock = vi.hoisted(() => ({
  isConnected: false,
  createSession: vi.fn(() => Promise.resolve({ id: 'sess-1', title: 't', time: { updated: 0 } })),
  sendMessage: vi.fn(() => Promise.resolve()),
  listInbox: vi.fn((): Promise<any[]> => Promise.resolve([])),
  cancelInbox: vi.fn((): Promise<{ ok: boolean; error?: string }> => Promise.resolve({ ok: true })),
  getMessages: vi.fn((): Promise<any[]> => Promise.resolve([])),
  stageRevert: vi.fn((): Promise<any> => Promise.resolve({ messageID: 'msg_1', fileCount: 0 })),
  clearRevert: vi.fn(() => Promise.resolve()),
  commitRevert: vi.fn(() => Promise.resolve()),
  listForms: vi.fn((): Promise<any[]> => Promise.resolve([])),
  replyForm: vi.fn((): Promise<{ ok: boolean; error?: string; code?: string }> => Promise.resolve({ ok: true })),
  cancelForm: vi.fn((): Promise<{ ok: boolean; error?: string; code?: string }> => Promise.resolve({ ok: true })),
  abortSession: vi.fn(() => Promise.resolve()),
  updateSession: vi.fn(() => Promise.resolve({ id: 'sess-1', title: 't', time: { updated: 0 } })),
  moveSession: vi.fn(() => Promise.resolve({ ok: true })),
  deleteSession: vi.fn(() => Promise.resolve()),
  setAuth: vi.fn(() => Promise.resolve()),
  on: vi.fn((..._args: any[]) => () => {}),
  onConnectionChange: vi.fn(() => () => {}),
}))

vi.mock('@/lib/engine', () => ({
  getEngine: () => engineMock,
}))

vi.mock('@/lib/directChat', () => ({
  directChat: vi.fn(() => Promise.resolve()),
  getDefaultProvider: vi.fn(() => Promise.resolve({ providerId: 'openai', modelId: 'gpt-4o' })),
}))

vi.mock('@/lib/ipc', () => ({
  isElectron: vi.fn(() => true),
  getAPI: vi.fn(() => ({
    settings: { get: vi.fn(() => Promise.resolve(null)), set: vi.fn(() => Promise.resolve()) },
    secret: { getApiKey: vi.fn(() => Promise.resolve('test-key')), setApiKey: vi.fn(() => Promise.resolve()), deleteApiKey: vi.fn(() => Promise.resolve()), listApiKeyProviders: vi.fn(() => Promise.resolve(['openai'])), isEncryptionAvailable: vi.fn(() => Promise.resolve(true)) },
    files: { readMemory: vi.fn(() => Promise.resolve(null)), writeMemory: vi.fn(), readSkills: vi.fn(() => Promise.resolve([])), readSkill: vi.fn(), writeSkill: vi.fn(), deleteSkill: vi.fn() },
    native: { openDirectory: vi.fn(), openFile: vi.fn(), showItemInFolder: vi.fn(), pathExistsMany: vi.fn(() => Promise.resolve([])) },
  })),
}))

vi.mock('@/lib/secret', () => ({
  getApiKey: vi.fn(() => Promise.resolve('test-key')),
  setApiKey: vi.fn(() => Promise.resolve()),
  deleteApiKey: vi.fn(() => Promise.resolve()),
  listApiKeyProviders: vi.fn(() => Promise.resolve(['openai'])),
  loadAllApiKeys: vi.fn(() => Promise.resolve({ openai: 'test-key' })),
  isEncryptionAvailable: vi.fn(() => Promise.resolve(true)),
}))

import { useChatStore } from '@/stores/chatStore'
import { directChat, getDefaultProvider } from '@/lib/directChat'
import type { FormInfo } from '@/lib/xiakeTypes'

describe('chatStore fallback 决策', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // 重置 store 到初始状态
    useChatStore.setState({
      serverState: { status: 'disconnected' },
      currentSessionID: null,
      currentProvider: 'openai',
      currentModel: 'gpt-4o',
      messages: {},
      sessionStatus: {},
      permissionRequests: {},
      sessionDiffs: {},
      lastError: null,
    })
  })

  it('server 未连接时走 directChat fallback', async () => {
    const state = useChatStore.getState()
    expect(state.serverState.status).toBe('disconnected')

    // sendMessage 应该走 fallback 路径
    await useChatStore.getState().sendMessage('test message')

    // directChat 应该被调用
    expect(directChat).toHaveBeenCalled()
  })

  it('空消息不触发任何调用', async () => {
    await useChatStore.getState().sendMessage('   ')
    expect(directChat).not.toHaveBeenCalled()
  })

  it('无可用 provider 时设置 lastError', async () => {
    vi.mocked(getDefaultProvider).mockResolvedValueOnce(null)
    useChatStore.setState({ currentModel: '' })

    await useChatStore.getState().sendMessage('test')

    // 应该设置了错误状态
    const state = useChatStore.getState()
    expect(state.lastError).toBeTruthy()
  })
})

describe('内核在线时的发送路径', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      serverState: { status: 'ready', port: 0, password: '', mode: 'opencode-v2' },
      currentSessionID: 'sess-1',
      currentProvider: 'openai',
      currentModel: 'gpt-4o',
      lastError: null,
      // 忙态会跨用例残留：上个用例留下的 busy 会让这里的发送被当成排队（见下一条用例）
      sessionStatus: {},
      sessionInbox: {},
    })
    engineMock.isConnected = true
    engineMock.sendMessage.mockResolvedValue(undefined)
  })

  it('内核在线且发送成功 → 不走 directChat', async () => {
    await useChatStore.getState().sendMessage('hi')
    expect(engineMock.sendMessage).toHaveBeenCalled()
    expect(directChat).not.toHaveBeenCalled()
  })

  it('内核在线但发送失败 → 消费错误，不自动降级', async () => {
    engineMock.sendMessage.mockRejectedValueOnce(new Error('401 unauthorized'))
    await useChatStore.getState().sendMessage('hi')
    expect(directChat).not.toHaveBeenCalled()
    expect(useChatStore.getState().lastError).toContain('发送失败')
  })

  // 让引擎的发送挂起，模拟一轮还在跑的对话
  function pendingSend() {
    let release: () => void = () => {}
    engineMock.sendMessage.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    const sending = useChatStore.getState().sendMessage('hi')
    return { sending, release: () => release() }
  }

  it('发送后立刻置忙（出停止按钮、禁用发送），内核收尾事件到达前保持忙态', async () => {
    const { sending, release } = pendingSend()
    await vi.waitFor(() => expect(engineMock.sendMessage).toHaveBeenCalled())
    expect(useChatStore.getState().sessionStatus['sess-1']).toEqual({ type: 'busy' })

    release()
    await sending
    expect(useChatStore.getState().sessionStatus['sess-1']).toEqual({ type: 'busy' })
  })

  it('忙碌时发送 → 走内核队列（delivery: queue），失败也不抹掉正在跑的忙态', async () => {
    useChatStore.setState({ sessionStatus: { 'sess-1': { type: 'busy' } } })
    await useChatStore.getState().sendMessage('排队')
    expect(engineMock.sendMessage).toHaveBeenCalledWith(
      'sess-1',
      expect.anything(),
      expect.objectContaining({ delivery: 'queue' }),
    )

    // 排队失败：这一轮还在跑，不能把忙态恢复成空闲
    engineMock.sendMessage.mockRejectedValueOnce(new Error('boom'))
    await useChatStore.getState().sendMessage('再排一条')
    expect(useChatStore.getState().sessionStatus['sess-1']).toEqual({ type: 'busy' })
  })

  it('发送失败 → 忙态恢复空闲', async () => {
    engineMock.sendMessage.mockRejectedValueOnce(new Error('boom'))
    await useChatStore.getState().sendMessage('hi')
    expect(useChatStore.getState().sessionStatus['sess-1']).toEqual({ type: 'idle' })
  })

  it('排队消息还在 admission 途中按停止 → 仍打上「已停止」标记', async () => {
    let release: () => void = () => {}
    engineMock.sendMessage.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    useChatStore.setState({
      sessionStatus: { 'sess-1': { type: 'busy' } },
      sessionInbox: {},
      inboxPaused: {},
      lastError: null,
      lastErrorInfo: null,
    })
    const inboxItem = { id: 'i1', sessionID: 'sess-1', text: '排队的话', delivery: 'queue', fileCount: 0, createdAt: 1 }
    engineMock.listInbox.mockResolvedValueOnce([inboxItem])

    const sending = useChatStore.getState().sendMessage('排队')
    await vi.waitFor(() => expect(engineMock.sendMessage).toHaveBeenCalled())

    // 队列列表里还没有这条（enqueued / refreshInbox 都没到）时点停止
    await useChatStore.getState().abortSession()
    expect(useChatStore.getState().inboxPaused['sess-1']).toBe(true)

    release()
    await sending
    await vi.waitFor(() => expect(useChatStore.getState().sessionInbox['sess-1']?.length).toBe(1))
    expect(useChatStore.getState().inboxPaused['sess-1']).toBe(true)
  })

  it('停止：Agent 模式下通知内核中断并置空闲', async () => {
    const { sending, release } = pendingSend()
    await vi.waitFor(() => expect(engineMock.sendMessage).toHaveBeenCalled())

    await useChatStore.getState().abortSession()
    expect(engineMock.abortSession).toHaveBeenCalledWith('sess-1')
    expect(useChatStore.getState().sessionStatus['sess-1']).toEqual({ type: 'idle' })

    release()
    await sending
  })

  it('停止：内核中断失败也不影响界面置空闲', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    engineMock.abortSession.mockRejectedValueOnce(new Error('kernel gone'))
    const { sending, release } = pendingSend()
    await vi.waitFor(() => expect(engineMock.sendMessage).toHaveBeenCalled())

    await useChatStore.getState().abortSession()
    expect(useChatStore.getState().sessionStatus['sess-1']).toEqual({ type: 'idle' })

    release()
    await sending
  })
})

describe('直连 fallback 模式下的停止', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      serverState: { status: 'disconnected' },
      currentSessionID: null,
      currentProvider: 'openai',
      currentModel: 'gpt-4o',
      lastError: null,
    })
    engineMock.isConnected = false
  })

  it('只中止本地请求，不去调内核', async () => {
    let release: () => void = () => {}
    vi.mocked(directChat).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(undefined as never)
        }),
    )
    const sending = useChatStore.getState().sendMessage('hi')
    await vi.waitFor(() => expect(directChat).toHaveBeenCalled())

    await useChatStore.getState().abortSession()
    expect(engineMock.abortSession).not.toHaveBeenCalled()

    release()
    await sending
  })
})

describe('消息队列（inbox）', () => {
  const inboxItem = {
    id: 'i1',
    sessionID: 'sess-1',
    text: '排队的话',
    delivery: 'queue' as const,
    fileCount: 0,
    createdAt: 1,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      serverState: { status: 'ready', port: 0, password: '', mode: 'opencode-v2' },
      currentSessionID: 'sess-1',
      currentProvider: 'openai',
      currentModel: 'gpt-4o',
      lastError: null,
      sessionStatus: {},
      sessionInbox: {},
      inboxPaused: {},
    })
    engineMock.isConnected = true
    engineMock.listInbox.mockResolvedValue([])
    engineMock.cancelInbox.mockResolvedValue({ ok: true })
  })

  it('切换会话时拉取该会话的队列', async () => {
    engineMock.listInbox.mockResolvedValueOnce([inboxItem])
    useChatStore.getState().setCurrentSession('sess-1')
    await vi.waitFor(() => expect(useChatStore.getState().sessionInbox['sess-1']).toHaveLength(1))
    expect(engineMock.listInbox).toHaveBeenCalledWith('sess-1')
  })

  it('宿主没就绪时保留上一次的队列，不清空', async () => {
    useChatStore.setState({ sessionInbox: { 'sess-1': [inboxItem] } })
    engineMock.listInbox.mockRejectedValueOnce(new Error('内核宿主未就绪'))
    await useChatStore.getState().refreshInbox('sess-1')
    expect(useChatStore.getState().sessionInbox['sess-1']).toEqual([inboxItem])
  })

  it('非 Agent 模式：清掉残留队列，不去打扰内核', async () => {
    useChatStore.setState({
      serverState: { status: 'disconnected' },
      sessionInbox: { 'sess-1': [inboxItem] },
    })
    await useChatStore.getState().refreshInbox('sess-1')
    expect(useChatStore.getState().sessionInbox['sess-1']).toBeUndefined()
    expect(engineMock.listInbox).not.toHaveBeenCalled()
  })

  it('队列非空时按停止 → 打上「已停止」标记（排队条文案据此改）', async () => {
    useChatStore.setState({ sessionStatus: { 'sess-1': { type: 'busy' } }, sessionInbox: { 'sess-1': [inboxItem] } })
    await useChatStore.getState().abortSession()
    expect(useChatStore.getState().inboxPaused['sess-1']).toBe(true)
  })

  it('队列为空时按停止 → 不留标记', async () => {
    useChatStore.setState({ sessionStatus: { 'sess-1': { type: 'busy' } }, sessionInbox: {} })
    await useChatStore.getState().abortSession()
    expect(useChatStore.getState().inboxPaused['sess-1']).toBeUndefined()
  })

  it('取消最后一条排队消息 → 标记一起清掉', async () => {
    useChatStore.setState({ sessionInbox: { 'sess-1': [inboxItem] }, inboxPaused: { 'sess-1': true } })
    await useChatStore.getState().cancelInboxItem('sess-1', 'i1')
    expect(useChatStore.getState().inboxPaused['sess-1']).toBeUndefined()
  })

  it('新一轮发送清掉「已停止」标记（这批消息会在本轮正常结束时排到）', async () => {
    useChatStore.setState({ sessionStatus: {}, inboxPaused: { 'sess-1': true } })
    await useChatStore.getState().sendMessage('hi')
    expect(useChatStore.getState().inboxPaused['sess-1']).toBeUndefined()
  })

  it('取消失败写 lastError 且保留条目；成功后移除', async () => {
    useChatStore.setState({ sessionInbox: { 'sess-1': [inboxItem] } })
    engineMock.cancelInbox.mockResolvedValueOnce({ ok: false, error: 'host not running' })
    await useChatStore.getState().cancelInboxItem('sess-1', 'i1')
    expect(useChatStore.getState().sessionInbox['sess-1']).toHaveLength(1)
    expect(useChatStore.getState().lastError).toContain('取消排队失败')

    // 第二次按默认 mock（ok:true）→ 条目移除
    await useChatStore.getState().cancelInboxItem('sess-1', 'i1')
    expect(useChatStore.getState().sessionInbox['sess-1']).toEqual([])
  })
})

describe('检查点回滚（revert）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      serverState: { status: 'ready', port: 0, password: '', mode: 'opencode-v2' },
      currentSessionID: 'sess-1',
      currentProvider: 'openai',
      currentModel: 'gpt-4o',
      lastError: null,
      sessionRevert: {},
      sessionStatus: {},
      messages: {},
    })
    engineMock.isConnected = true
    engineMock.stageRevert.mockResolvedValue({ messageID: 'msg_1', fileCount: 0 })
    engineMock.clearRevert.mockResolvedValue(undefined)
    engineMock.commitRevert.mockResolvedValue(undefined)
  })

  it('stageRevert 成功后记下回滚点（files 只在勾选时透传）', async () => {
    engineMock.stageRevert.mockResolvedValueOnce({ messageID: 'msg_1', fileCount: 2 })
    const ok = await useChatStore.getState().stageRevert('sess-1', 'msg_1', true)
    expect(ok).toBe(true)
    expect(engineMock.stageRevert).toHaveBeenCalledWith('sess-1', 'msg_1', { files: true })
    expect(useChatStore.getState().sessionRevert['sess-1']).toEqual({ messageID: 'msg_1', fileCount: 2 })

    await useChatStore.getState().stageRevert('sess-1', 'msg_2')
    expect(engineMock.stageRevert).toHaveBeenLastCalledWith('sess-1', 'msg_2', undefined)
  })

  it('stageRevert 失败（忙时 BusyError）→ 返回 false、写 lastError、不留回滚点', async () => {
    engineMock.stageRevert.mockRejectedValueOnce(new Error('session is busy'))
    const ok = await useChatStore.getState().stageRevert('sess-1', 'msg_1')
    expect(ok).toBe(false)
    expect(useChatStore.getState().lastError).toContain('回滚失败')
    expect(useChatStore.getState().sessionRevert['sess-1']).toBeUndefined()
  })

  it('clearRevert 清掉回滚点', async () => {
    useChatStore.setState({ sessionRevert: { 'sess-1': { messageID: 'msg_1', fileCount: 0 } } })
    await useChatStore.getState().clearRevert('sess-1')
    expect(engineMock.clearRevert).toHaveBeenCalledWith('sess-1')
    expect(useChatStore.getState().sessionRevert['sess-1']).toBeUndefined()
  })

  it('commitRevert 清掉回滚点并重载消息（内核已经删了这批消息）', async () => {
    useChatStore.setState({ sessionRevert: { 'sess-1': { messageID: 'msg_1', fileCount: 0 } } })
    await useChatStore.getState().commitRevert('sess-1')
    expect(engineMock.commitRevert).toHaveBeenCalledWith('sess-1')
    expect(useChatStore.getState().sessionRevert['sess-1']).toBeUndefined()
    expect(engineMock.getMessages).toHaveBeenCalled()
  })
})

describe('deleteSession 本地状态清理', () => {
  it('删除会话时一并清掉 inboxPaused / sessionRevert / sessionErrors', async () => {
    vi.clearAllMocks()
    useChatStore.setState({
      serverState: { status: 'ready', port: 0, password: '', mode: 'opencode-v2' },
      currentSessionID: 'sess-1',
      sessions: [{ id: 'sess-1' } as any],
      archivedSessions: [],
      pinnedSessionIds: [],
      messages: { 'sess-1': [] },
      sessionStatus: { 'sess-1': { type: 'busy' } },
      sessionInbox: { 'sess-1': [] },
      inboxPaused: { 'sess-1': true },
      sessionRevert: { 'sess-1': { messageID: 'm', fileCount: 0 } },
      sessionForms: { 'sess-1': [{ id: 'f1', sessionID: 'sess-1', title: 'Q', fields: [] }] },
      sessionErrors: { 'sess-1': [] },
      permissionRequests: {},
    })
    await useChatStore.getState().deleteSession('sess-1')
    const st = useChatStore.getState()
    expect(st.sessions.find((s) => s.id === 'sess-1')).toBeUndefined()
    expect(st.sessionRevert['sess-1']).toBeUndefined()
    expect(st.inboxPaused['sess-1']).toBeUndefined()
    expect(st.sessionForms['sess-1']).toBeUndefined()
    expect(st.sessionErrors['sess-1']).toBeUndefined()
  })
})

describe('提问表单（session.form）', () => {
  const formInfo: FormInfo = {
    id: 'f1',
    sessionID: 'sess-1',
    title: 'Questions',
    fields: [{ key: 'q0', type: 'string', title: '选一个', required: false, hidden: false, when: [], custom: false }],
  }

  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      serverState: { status: 'ready', port: 0, password: '', mode: 'opencode-v2' },
      currentSessionID: 'sess-1',
      lastError: null,
      lastErrorInfo: null,
      sessionForms: {},
      sessionInbox: {},
      inboxPaused: {},
    })
    engineMock.isConnected = true
    engineMock.listForms.mockResolvedValue([])
    engineMock.listInbox.mockResolvedValue([])
    engineMock.replyForm.mockResolvedValue({ ok: true })
    engineMock.cancelForm.mockResolvedValue({ ok: true })
  })

  it('refreshForms 拉取待答表单并写入 store；宿主不可用时保留上一次的结果', async () => {
    engineMock.listForms.mockResolvedValueOnce([formInfo])
    await useChatStore.getState().refreshForms('sess-1')
    expect(engineMock.listForms).toHaveBeenCalledWith('sess-1')
    expect(useChatStore.getState().sessionForms['sess-1']).toHaveLength(1)

    engineMock.listForms.mockRejectedValueOnce(new Error('内核宿主未就绪'))
    await useChatStore.getState().refreshForms('sess-1')
    expect(useChatStore.getState().sessionForms['sess-1']).toHaveLength(1)
  })

  it('切换会话时拉取该会话的表单', async () => {
    engineMock.listForms.mockResolvedValueOnce([formInfo])
    useChatStore.getState().setCurrentSession('sess-1')
    await vi.waitFor(() => expect(useChatStore.getState().sessionForms['sess-1']).toHaveLength(1))
    expect(engineMock.listForms).toHaveBeenCalledWith('sess-1')
  })

  it('非 Agent 模式：清掉残留表单，不去打扰内核', async () => {
    useChatStore.setState({
      serverState: { status: 'disconnected' },
      sessionForms: { 'sess-1': [formInfo] },
    })
    await useChatStore.getState().refreshForms('sess-1')
    expect(useChatStore.getState().sessionForms['sess-1']).toBeUndefined()
    expect(engineMock.listForms).not.toHaveBeenCalled()
  })

  it('replyForm 成功 → 卡片收起，答案原样透传', async () => {
    useChatStore.setState({ sessionForms: { 'sess-1': [formInfo] } })
    const res = await useChatStore.getState().replyForm('sess-1', 'f1', { q0: 'A' })
    expect(res).toEqual({ ok: true })
    expect(engineMock.replyForm).toHaveBeenCalledWith('sess-1', 'f1', { q0: 'A' })
    expect(useChatStore.getState().sessionForms['sess-1']).toBeUndefined()
  })

  it('replyForm 撞上 AlreadySettled → 卡片也收起，返回分类给界面轻提示，不写 lastError', async () => {
    useChatStore.setState({ sessionForms: { 'sess-1': [formInfo] } })
    engineMock.replyForm.mockResolvedValueOnce({ ok: false, code: 'already_settled', error: 'Form already settled: f1' })
    const res = await useChatStore.getState().replyForm('sess-1', 'f1', { q0: 'A' })
    expect(res.ok).toBe(false)
    expect(res.code).toBe('already_settled')
    expect(useChatStore.getState().sessionForms['sess-1']).toBeUndefined()
    expect(useChatStore.getState().lastError).toBeNull()
  })

  it('replyForm 撞上 InvalidAnswer → 保留卡片并返回原因（不写 lastError）', async () => {
    useChatStore.setState({ sessionForms: { 'sess-1': [formInfo] } })
    engineMock.replyForm.mockResolvedValueOnce({
      ok: false,
      code: 'invalid_answer',
      error: 'Missing required form field: q0',
    })
    const res = await useChatStore.getState().replyForm('sess-1', 'f1', {})
    expect(res).toMatchObject({ ok: false, code: 'invalid_answer', error: 'Missing required form field: q0' })
    expect(useChatStore.getState().sessionForms['sess-1']).toHaveLength(1)
    expect(useChatStore.getState().lastError).toBeNull()
  })

  it('cancelForm（跳过）带固定 message 透传，成功后卡片收起', async () => {
    useChatStore.setState({ sessionForms: { 'sess-1': [formInfo] } })
    const res = await useChatStore.getState().cancelForm('sess-1', 'f1')
    expect(res).toEqual({ ok: true })
    expect(engineMock.cancelForm).toHaveBeenCalledWith('sess-1', 'f1', '用户跳过了这个问题')
    expect(useChatStore.getState().sessionForms['sess-1']).toBeUndefined()
  })

  it('多张表单：答完一张只收那一张，其余保留', async () => {
    useChatStore.setState({
      sessionForms: { 'sess-1': [formInfo, { ...formInfo, id: 'f2' }] },
    })
    await useChatStore.getState().replyForm('sess-1', 'f1', { q0: 'A' })
    expect(useChatStore.getState().sessionForms['sess-1']?.map((f) => f.id)).toEqual(['f2'])
  })
})

describe('session.revert.committed 消息重载', () => {
  it('本地没有回滚点记录时也重载消息（handler 返回 null 不能被 if(update) 短路）', async () => {
    vi.clearAllMocks()
    useChatStore.setState({
      serverState: { status: 'ready', port: 0, password: '', mode: 'opencode-v2' },
      currentSessionID: 'sess-1',
      sessionRevert: {},
      messages: {},
      sessionStatus: {},
    })
    engineMock.isConnected = true
    engineMock.getMessages.mockResolvedValueOnce([])
    const handlers: Record<string, (p: any) => void> = {}
    engineMock.on.mockImplementation((type: string, cb: any) => {
      handlers[type] = cb
      return () => {}
    })
    const unsub = useChatStore.getState().initSSE()
    try {
      handlers['session.revert.committed']({
        type: 'session.revert.committed',
        properties: { sessionID: 'sess-1' },
      })
      await vi.waitFor(() => expect(engineMock.getMessages).toHaveBeenCalledWith('sess-1'))
    } finally {
      unsub()
      engineMock.on.mockImplementation(() => () => {})
    }
  })

  it('loadMessages 跳过 ephemeral- 直连会话与断连态，不覆写本地消息', async () => {
    vi.clearAllMocks()
    const fakeMsg = { info: { id: 'm1', sessionID: 'ephemeral-1', role: 'user' }, parts: [] } as any
    useChatStore.setState({ messages: { 'ephemeral-1': [fakeMsg], 'sess-1': [fakeMsg] } })
    engineMock.isConnected = true
    await useChatStore.getState().loadMessages('ephemeral-1')
    expect(engineMock.getMessages).not.toHaveBeenCalled()
    expect(useChatStore.getState().messages['ephemeral-1']).toHaveLength(1)

    engineMock.isConnected = false
    await useChatStore.getState().loadMessages('sess-1')
    expect(engineMock.getMessages).not.toHaveBeenCalled()
    expect(useChatStore.getState().messages['sess-1']).toHaveLength(1)
  })

  it('内核恢复后在 ephemeral- 会话发消息自动新建真实会话；删除 ephemeral- 会话不调内核', async () => {
    vi.clearAllMocks()
    useChatStore.setState({
      serverState: { status: 'ready', port: 0, password: '', mode: 'opencode-v2' },
      currentSessionID: 'ephemeral-old',
      currentProvider: 'openai',
      currentModel: 'gpt-4o',
      messages: { 'ephemeral-old': [] },
      sessionStatus: {},
    })
    engineMock.isConnected = true
    engineMock.createSession.mockResolvedValueOnce({
      id: 'sess-real',
      slug: 'sess-real',
      projectID: '',
      directory: '',
      title: 'hello',
      version: '',
      time: { updated: 1 },
    } as any)
    await useChatStore.getState().sendMessage('hello')
    expect(engineMock.createSession).toHaveBeenCalledTimes(1)
    expect(engineMock.sendMessage).toHaveBeenCalledWith('sess-real', expect.anything(), expect.anything())

    vi.clearAllMocks()
    useChatStore.setState({
      messages: { 'ephemeral-old': [{ info: { id: 'm1', sessionID: 'ephemeral-old', role: 'user' }, parts: [] } as any] },
    })
    await useChatStore.getState().deleteSession('ephemeral-old')
    expect(engineMock.deleteSession).not.toHaveBeenCalled()
    expect(useChatStore.getState().messages['ephemeral-old']).toBeUndefined()
  })

  it('createSession 去重、deleteSession 失败写 lastError、ephemeral- 拦截内核写操作', async () => {
    vi.clearAllMocks()
    const existing = {
      id: 'sess-dup',
      slug: 'sess-dup',
      projectID: '',
      directory: '',
      title: 'old',
      version: '',
      time: { created: 1, updated: 1 },
    } as any
    useChatStore.setState({ sessions: [existing], lastError: null, lastErrorInfo: null })
    engineMock.createSession.mockResolvedValueOnce({ ...existing, title: 'new', time: { created: 1, updated: 2 } })
    await useChatStore.getState().createSession('new')
    expect(useChatStore.getState().sessions.filter((s) => s.id === 'sess-dup')).toHaveLength(1)

    engineMock.deleteSession.mockRejectedValueOnce(new Error('disk locked'))
    await useChatStore.getState().deleteSession('sess-dup')
    expect(useChatStore.getState().lastError).toContain('disk locked')
    expect(useChatStore.getState().lastErrorInfo).toBeNull()

    vi.clearAllMocks()
    expect(await useChatStore.getState().stageRevert('ephemeral-1', 'm1')).toBe(false)
    expect(engineMock.stageRevert).not.toHaveBeenCalled()
    expect(await useChatStore.getState().setSessionArchived('ephemeral-1', true)).toBe(false)
    expect(engineMock.updateSession).not.toHaveBeenCalled()
    expect(await useChatStore.getState().moveSessionToProject('ephemeral-1', '/tmp/proj')).toEqual({ ok: true })
    expect(engineMock.moveSession).not.toHaveBeenCalled()
  })
})

