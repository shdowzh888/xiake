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
  abortSession: vi.fn(() => Promise.resolve()),
  setAuth: vi.fn(() => Promise.resolve()),
  on: vi.fn(() => () => {}),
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

  it('发送失败 → 忙态恢复空闲', async () => {
    engineMock.sendMessage.mockRejectedValueOnce(new Error('boom'))
    await useChatStore.getState().sendMessage('hi')
    expect(useChatStore.getState().sessionStatus['sess-1']).toEqual({ type: 'idle' })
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
