// chatStore.loadProjects 的项目目录存在性检查
// 关注两点：
//   1. 目录存在性是「批量一次 IPC 往返」查完的，不是每个项目查一次
//   2. 只有明确的 false 才标成「目录不存在」—— 查询失败 / 结果缺位都不能误标
//      （误标会让用户以为项目丢了，实际上项目还在）

import { describe, it, expect, vi, beforeEach } from 'vitest'

const engineMock = vi.hoisted(() => ({
  listProjects: vi.fn(),
}))

vi.mock('@/lib/engine', () => ({
  getEngine: () => engineMock,
}))

const ipcMock = vi.hoisted(() => ({
  settingsGet: vi.fn(),
  settingsSet: vi.fn(),
  pathExistsMany: vi.fn(),
}))

vi.mock('@/lib/ipc', () => ({
  isElectron: vi.fn(() => true),
  getAPI: vi.fn(() => ({
    settings: { get: ipcMock.settingsGet, set: ipcMock.settingsSet },
    native: { pathExistsMany: ipcMock.pathExistsMany },
  })),
}))

vi.mock('@/lib/directChat', () => ({
  directChat: vi.fn(() => Promise.resolve()),
  getDefaultProvider: vi.fn(() => Promise.resolve({ providerId: 'openai', modelId: 'gpt-4o' })),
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

const ALPHA = 'D:/work/alpha'
const BETA = 'D:/work/beta'

describe('loadProjects 的目录存在性检查', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    engineMock.listProjects.mockResolvedValue({ ok: true, data: [] })
    ipcMock.settingsGet.mockImplementation((key: string) => {
      if (key === 'project-paths') return Promise.resolve(JSON.stringify([ALPHA, BETA]))
      return Promise.resolve(null)
    })
    ipcMock.settingsSet.mockResolvedValue(undefined)
    ipcMock.pathExistsMany.mockResolvedValue([true, true])
    useChatStore.setState({
      sessions: [],
      projects: [],
      hiddenProjects: [],
      lastProjectDirectory: null,
    })
  })

  it('所有项目的目录一次 IPC 查完，不是每个项目一次', async () => {
    await useChatStore.getState().loadProjects()
    expect(ipcMock.pathExistsMany).toHaveBeenCalledTimes(1)
    expect(ipcMock.pathExistsMany).toHaveBeenCalledWith([ALPHA, BETA])
  })

  it('按返回顺序把存在性映射到对应项目', async () => {
    ipcMock.pathExistsMany.mockResolvedValue([true, false])
    await useChatStore.getState().loadProjects()
    const byDir = new Map(useChatStore.getState().projects.map((p) => [p.directory, p.exists]))
    expect(byDir.get(ALPHA)).toBe(true)
    expect(byDir.get(BETA)).toBe(false)
  })

  it('查询失败 → 一律按存在处理，不误标「目录不存在」', async () => {
    ipcMock.pathExistsMany.mockRejectedValue(new Error('ipc down'))
    await useChatStore.getState().loadProjects()
    const projects = useChatStore.getState().projects
    expect(projects.length).toBe(2)
    expect(projects.every((p) => p.exists === true)).toBe(true)
  })

  it('结果缺位 → 缺的那几个按存在处理', async () => {
    ipcMock.pathExistsMany.mockResolvedValue([false])
    await useChatStore.getState().loadProjects()
    const byDir = new Map(useChatStore.getState().projects.map((p) => [p.directory, p.exists]))
    expect(byDir.get(ALPHA)).toBe(false)
    expect(byDir.get(BETA)).toBe(true)
  })
})
