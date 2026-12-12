// chatStore.createSession 失败路径与竞态测试
//
// 背景（真机 2026-12-11）：内核宿主是**异步**启动的，界面能比内核先点「新建对话」。
// 新建静默失败后有两个后果：
//   ① 侧栏里不出现新会话 —— 用户看到「新建对话啥都没有」
//   ② 当前会话还指着上一条对话 —— 紧接着发的消息被送进上一条对话
// 修法：主进程等宿主就绪；真失败时清掉当前会话并把真实原因给出去。

import { describe, it, expect, vi, beforeEach } from 'vitest'

const engineMock = vi.hoisted(() => ({
  isConnected: false,
  createSession: vi.fn(),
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
    secret: {
      getApiKey: vi.fn(() => Promise.resolve('test-key')),
      setApiKey: vi.fn(() => Promise.resolve()),
      deleteApiKey: vi.fn(() => Promise.resolve()),
      listApiKeyProviders: vi.fn(() => Promise.resolve(['openai'])),
      isEncryptionAvailable: vi.fn(() => Promise.resolve(true)),
    },
    files: {
      readMemory: vi.fn(() => Promise.resolve(null)),
      writeMemory: vi.fn(),
      readSkills: vi.fn(() => Promise.resolve([])),
      readSkill: vi.fn(),
      writeSkill: vi.fn(),
      deleteSkill: vi.fn(),
    },
    native: {
      openDirectory: vi.fn(),
      openFile: vi.fn(),
      showItemInFolder: vi.fn(),
      pathExistsMany: vi.fn(() => Promise.resolve([])),
    },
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
import { needsModelSetup } from '@/lib/errorTranslate'

// 主进程 IPC 拒绝时的真实报文（Electron 会把 invoke 的错误包成这句）
const HOST_ERR = "Error invoking remote method 'engine:session:create': Error: host not running"

const newSession = (id: string) => ({
  id,
  title: '新对话',
  directory: 'D:/projects/demo',
  time: { created: 1, updated: 1 },
})

describe('chatStore.createSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      serverState: { status: 'ready', port: 0, password: '', mode: 'opencode-v2' },
      currentSessionID: null,
      sessions: [],
      pinnedSessionIds: [],
      projects: [],
      lastProjectDirectory: null,
      lastError: null,
      messages: {},
    })
  })

  it('新建失败：清掉当前会话，并把真实原因写进 lastError', async () => {
    engineMock.createSession.mockRejectedValue(new Error(HOST_ERR))
    useChatStore.setState({ currentSessionID: 'old-session' })

    const session = await useChatStore.getState().createSession('新对话')

    expect(session).toBeNull()
    // 关键：不留当前会话，下一条消息就不会落进上一条对话
    expect(useChatStore.getState().currentSessionID).toBeNull()
    expect(useChatStore.getState().lastError).toContain('host not running')
    expect(useChatStore.getState().lastError).toContain('新建对话失败')
  })

  it('新建成功：新会话进列表并成为当前会话', async () => {
    engineMock.createSession.mockResolvedValue(newSession('new-1'))
    useChatStore.setState({ currentSessionID: 'old-session' })

    const session = await useChatStore.getState().createSession('新对话')

    expect(session?.id).toBe('new-1')
    expect(useChatStore.getState().currentSessionID).toBe('new-1')
    expect(useChatStore.getState().sessions[0]?.id).toBe('new-1')
  })

  it('等待期间用户切走会话：不把当前会话抢回来', async () => {
    let release: (s: unknown) => void = () => {}
    engineMock.createSession.mockImplementation(() => new Promise((res) => { release = res }))
    useChatStore.setState({ currentSessionID: 'old-session' })

    const pending = useChatStore.getState().createSession('新对话')
    // 用户在等待期间点了别的会话
    useChatStore.getState().setCurrentSession('other-session')
    release(newSession('new-1'))
    await pending

    expect(useChatStore.getState().currentSessionID).toBe('other-session')
    // 新会话仍然要进列表，不能凭空消失
    expect(useChatStore.getState().sessions.some((s) => s.id === 'new-1')).toBe(true)
  })

  it('发送时新建的会话不被挂起的 create 抢走', async () => {
    // 挂起「新建对话」，模拟它在等内核宿主
    let release: (s: unknown) => void = () => {}
    engineMock.createSession.mockImplementation((opts: { title?: string }) => {
      // store 的新建（标题「新对话」）挂起；chatFlow 的补建直接给结果
      if (opts?.title === '新对话') return new Promise((res) => { release = res })
      return Promise.resolve({ ...newSession('sent-session'), title: opts?.title })
    })
    engineMock.isConnected = true
    engineMock.sendMessage.mockResolvedValue(undefined)
    useChatStore.setState({
      currentSessionID: null,
      serverState: { status: 'ready', port: 0, password: '', mode: 'opencode-v2' },
      currentProvider: 'openai',
      currentModel: 'gpt-4o',
    })

    const pending = useChatStore.getState().createSession('新对话')
    // 用户没等，直接发了消息：没有当前会话 → chatFlow 自己建一个
    await useChatStore.getState().sendMessage('hi')
    const sentSession = useChatStore.getState().currentSessionID
    expect(sentSession).toBeTruthy()

    release(newSession('new-1'))
    await pending

    // 挂起的 create 不能把刚发过消息的会话顶掉
    expect(useChatStore.getState().currentSessionID).toBe(sentSession)
  })

  it('新建成功：清掉上次「新建对话失败」的残留错误条', async () => {
    // 用户失败一次 → 重试成功，状态栏不该还挂着那条已经过期的错误
    // （ChatStatusBar 里 lastError 优先级最高）
    engineMock.createSession.mockResolvedValue(newSession('new-1'))
    useChatStore.setState({
      lastError: '新建对话失败：host not running',
      lastErrorInfo: {
        category: 'unknown',
        friendly: 'host not running',
        raw: 'host not running',
        sessionID: 'old-session',
        at: Date.now(),
      },
    })

    await useChatStore.getState().createSession('新对话')

    expect(useChatStore.getState().lastError).toBeNull()
    expect(useChatStore.getState().lastErrorInfo).toBeNull()
  })

  it('新建成功：不抹掉发送失败等其他错误条', async () => {
    // 只清「新建对话失败」那一条：发送失败是另一回事，不能被顺手抹掉
    engineMock.createSession.mockResolvedValue(newSession('new-1'))
    useChatStore.setState({ lastError: '发送失败：额度用完' })

    await useChatStore.getState().createSession('新对话')

    expect(useChatStore.getState().lastError).toBe('发送失败：额度用完')
  })

  it('等待期间冒出的发送失败错误不被新建成功清掉', async () => {
    // 旧的一条「新建对话失败」还在 → 等内核期间又发消息失败了 →
    // 那条新的发送失败必须留着。判定要按写回那一刻的 lastError 算，
    // 拿 await 之前的旧值判会把新错误一起清掉。
    let release: (s: unknown) => void = () => {}
    engineMock.createSession.mockImplementation(() => new Promise((res) => { release = res }))
    useChatStore.setState({ lastError: '新建对话失败：host not running' })

    const pending = useChatStore.getState().createSession('新对话')
    // 等待期间发送失败：lastError 变成新的发送失败
    useChatStore.setState({ lastError: '发送失败：额度用完' })
    release(newSession('new-1'))
    await pending

    expect(useChatStore.getState().lastError).toBe('发送失败：额度用完')
  })

  it('等待期间用户切走会话后新建失败：不动用户刚选的会话', async () => {
    let fail: (e: unknown) => void = () => {}
    engineMock.createSession.mockImplementation(() => new Promise((_res, rej) => { fail = rej }))
    useChatStore.setState({ currentSessionID: 'old-session' })

    const pending = useChatStore.getState().createSession('新对话')
    useChatStore.getState().setCurrentSession('other-session')
    fail(new Error(HOST_ERR))
    await pending

    expect(useChatStore.getState().currentSessionID).toBe('other-session')
    expect(useChatStore.getState().lastError).toContain('host not running')
  })

  it('新建失败：按本次错误重新分类，不留上一条发送失败的额度分类', async () => {
    // 上一条是发送失败（额度用完）→ 状态栏已经在给「去配置 / 换个模型」按钮。
    // 这次是新建失败（内核没运行）→ 按钮必须跟着换，否则排查方向被带偏
    // （ChatStatusBar 只看 lastErrorInfo 决定给不给按钮，与错误文本无关）。
    engineMock.createSession.mockRejectedValue(new Error(HOST_ERR))
    useChatStore.setState({
      lastError: '发送失败：免费额度已用完',
      lastErrorInfo: {
        category: 'quota-exhausted',
        friendly: '免费额度已用完',
        raw: 'FreeUsageLimitError',
        sessionID: 'old-session',
        at: Date.now(),
      },
    })

    await useChatStore.getState().createSession('新对话')

    const state = useChatStore.getState()
    expect(state.lastError).toContain('新建对话失败')
    // 不再挂着上一条的额度分类
    expect(state.lastErrorInfo?.category).not.toBe('quota-exhausted')
    // 按本次错误重新分类：host not running 属于 unknown
    expect(state.lastErrorInfo?.category).toBe('unknown')
    // unknown 不需要「去配置 / 换模型」，状态栏不会给出误导性按钮
    expect(needsModelSetup(state.lastErrorInfo!.category)).toBe(false)
  })
})
