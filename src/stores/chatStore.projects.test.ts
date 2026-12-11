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
import type { SessionInfo } from '@/lib/xiakeTypes'

const ALPHA = 'D:/work/alpha'
const BETA = 'D:/work/beta'

/** 造一个最小可用的会话（store 只读 id / directory / projectID / title） */
const makeSession = (over: Partial<SessionInfo> = {}): SessionInfo => ({
  id: 's1',
  slug: 's1',
  projectID: '',
  directory: '',
  title: 't',
  version: '1',
  time: { created: 0, updated: 0 },
  ...over,
})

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

// project-paths 的语义是「用户显式添加过的目录」（见 CLAUDE.md）。
// 「有会话的目录」只在内存里当项目，不许自动写进这个键 ——
// 读路径（loadProjects 被 loadSessions 调用）偷偷改用户设置、用户分不清
// 哪些是自己加的，这些代价都来自那一次自动写盘。
describe('自动项目路径不落盘（project-paths 只装用户显式添加的目录）', () => {
  const GAMMA = 'D:/work/gamma'

  const pathWrites = () => ipcMock.settingsSet.mock.calls.filter((c) => c[0] === 'project-paths')
  const hiddenWrites = () => ipcMock.settingsSet.mock.calls.filter((c) => c[0] === 'hidden-projects')
  const dirs = () => useChatStore.getState().projects.map((p) => p.directory)

  beforeEach(() => {
    vi.clearAllMocks()
    engineMock.listProjects.mockResolvedValue({ ok: true, data: [] })
    ipcMock.settingsGet.mockImplementation((key: string) => {
      if (key === 'project-paths') return Promise.resolve(JSON.stringify([ALPHA]))
      return Promise.resolve(null)
    })
    ipcMock.settingsSet.mockResolvedValue(undefined)
    ipcMock.pathExistsMany.mockResolvedValue([true])
    useChatStore.setState({
      sessions: [],
      projects: [],
      hiddenProjects: [],
      lastProjectDirectory: null,
    })
  })

  it('有会话的目录进内存项目列表，但不写进 project-paths', async () => {
    useChatStore.setState({
      sessions: [makeSession({ id: 's1', title: 'g', directory: GAMMA, projectID: 'p1' })],
    })
    engineMock.listProjects.mockResolvedValue({ ok: true, data: [{ id: 'p1', canonical: GAMMA }] })
    await useChatStore.getState().loadProjects()
    expect(dirs()).toContain(GAMMA)
    expect(pathWrites()).toHaveLength(0)
  })

  it('会话删光后目录不再作为项目出现，project-paths 全程没被动过', async () => {
    useChatStore.setState({
      sessions: [makeSession({ id: 's1', title: 'g', directory: GAMMA, projectID: 'p1' })],
    })
    engineMock.listProjects.mockResolvedValue({ ok: true, data: [{ id: 'p1', canonical: GAMMA }] })
    await useChatStore.getState().loadProjects()
    expect(dirs()).toContain(GAMMA)

    useChatStore.setState({ sessions: [] })
    await useChatStore.getState().loadProjects()
    expect(dirs()).not.toContain(GAMMA)
    expect(pathWrites()).toHaveLength(0)
  })

  it('内核没给这个目录建项目时（会话目录没登记过）同样不落盘', async () => {
    useChatStore.setState({
      sessions: [makeSession({ id: 's1', title: 'g', directory: GAMMA })],
    })
    await useChatStore.getState().loadProjects()
    expect(dirs()).toContain(GAMMA)
    expect(pathWrites()).toHaveLength(0)
  })

  it('用户显式添加的项目仍然写入 project-paths', async () => {
    await useChatStore.getState().addProject(GAMMA)
    expect(pathWrites()).toHaveLength(1)
    expect(JSON.parse(pathWrites()[0][1] as string)).toEqual([ALPHA, GAMMA])
  })

  it('移除项目：从 project-paths 删除并记进 hidden-projects', async () => {
    await useChatStore.getState().removeProject(ALPHA)
    expect(JSON.parse(pathWrites()[0][1] as string)).toEqual([])
    expect(JSON.parse(hiddenWrites()[0][1] as string)).toEqual([ALPHA])
  })

  it('移除项目后 loadProjects 不会把它又写回 project-paths', async () => {
    useChatStore.setState({
      sessions: [makeSession({ id: 's1', title: 'g', directory: ALPHA, projectID: 'p1' })],
    })
    engineMock.listProjects.mockResolvedValue({ ok: true, data: [{ id: 'p1', canonical: ALPHA }] })
    await useChatStore.getState().removeProject(ALPHA)
    // 移除动作自己写过一次（删掉 ALPHA），之后的 loadProjects 不许再补回来
    expect(pathWrites()).toHaveLength(1)
    expect(JSON.parse(pathWrites()[0][1] as string)).toEqual([])
  })
})
