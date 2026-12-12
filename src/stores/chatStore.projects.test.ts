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

import { useChatStore, findProjectForSession, normalizeDir as normalizeDirStore } from '@/stores/chatStore'
import { normalizeDir as normalizeDirIndex } from '@/stores/projectIndex'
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

// 内核项目表拿不到时，刷新不能整段放弃 —— 本地 project-paths / hidden-projects
// 的变更必须照样生效（宿主挂着时「移除项目」这类本地变更全都不生效，是当时的缺陷）。
describe('内核项目表不可用时降级（不整段放弃刷新）', () => {
  const pathWrites = () => ipcMock.settingsSet.mock.calls.filter((c) => c[0] === 'project-paths')
  const dirs = () => useChatStore.getState().projects.map((p) => p.directory)
  // 上一次列表里有一条已经不该在的目录 —— 用它区分「重新算过」和「原地不动」
  const STALE = 'D:/work/stale'

  beforeEach(() => {
    vi.clearAllMocks()
    engineMock.listProjects.mockRejectedValue(new Error('内核宿主未就绪'))
    ipcMock.settingsGet.mockImplementation((key: string) => {
      if (key === 'project-paths') return Promise.resolve(JSON.stringify([ALPHA, BETA]))
      return Promise.resolve(null)
    })
    ipcMock.settingsSet.mockResolvedValue(undefined)
    ipcMock.pathExistsMany.mockResolvedValue([true, true, true])
    useChatStore.setState({
      sessions: [],
      projects: [
        { id: 'p1', directory: ALPHA, name: 'alpha' },
        { id: 'p0', directory: STALE, name: 'stale' },
      ],
      hiddenProjects: [],
      lastProjectDirectory: null,
    })
  })

  it('listProjects 抛异常 → 本地 project-paths 里的项目仍在列表里', async () => {
    await useChatStore.getState().loadProjects()
    expect(dirs()).toContain(ALPHA)
    expect(dirs()).toContain(BETA)
  })

  it('降级时刷新照常进行：列表重新算过，上一次的 id 沿用', async () => {
    await useChatStore.getState().loadProjects()
    const state = useChatStore.getState()
    // 列表是**重新算出来的**，不是上次那份原地不动 —— 否则本地变更永远不生效
    expect(state.projects.map((p) => p.directory)).not.toContain(STALE)
    // 上一次的 id 沿用（会话带 projectID 不会整片失配）
    expect(state.projects.find((p) => p.directory === ALPHA)?.id).toBe('p1')
  })

  it('降级期间不写 project-paths', async () => {
    await useChatStore.getState().loadProjects()
    expect(pathWrites()).toHaveLength(0)
  })
})


// 子项目被移除（进 hidden-projects）+ 父目录项目仍可见 —— 这一支以前没有用例，
// 规则漂移（projectID 命中不了就按路径兜底）就是从这里漏出去的：
// 被移除的子项目会话会被父项目吸收，会话从「对话」区凭空消失。
describe('子项目被移除、父项目仍可见（会话归属不猜）', () => {
  const PARENT = 'D:/Projects'
  const CHILD = 'D:/Projects/xiake'
  const pathWrites = () => ipcMock.settingsSet.mock.calls.filter((c) => c[0] === 'project-paths')
  const dirs = () => useChatStore.getState().projects.map((p) => p.directory)

  beforeEach(() => {
    vi.clearAllMocks()
    engineMock.listProjects.mockResolvedValue({
      ok: true,
      data: [
        { id: 'p-parent', canonical: PARENT, name: 'Projects' },
        { id: 'p-child', canonical: CHILD, name: 'xiake' },
      ],
    })
    ipcMock.settingsGet.mockImplementation((key: string) => {
      if (key === 'project-paths') return Promise.resolve(JSON.stringify([PARENT]))
      if (key === 'hidden-projects') return Promise.resolve(JSON.stringify([CHILD]))
      return Promise.resolve(null)
    })
    ipcMock.settingsSet.mockResolvedValue(undefined)
    ipcMock.pathExistsMany.mockResolvedValue([true])
    useChatStore.setState({
      sessions: [makeSession({ id: 's1', title: 'x', directory: CHILD, projectID: 'p-child' })],
      projects: [],
      hiddenProjects: [CHILD],
      lastProjectDirectory: null,
    })
  })

  it('已移除的子项目不会被加回项目列表，父项目仍在', async () => {
    await useChatStore.getState().loadProjects()
    expect(dirs()).toContain(PARENT)
    expect(dirs()).not.toContain(CHILD)
  })

  it('会话不归到父项目 —— 归属为空即留在「对话」区', async () => {
    await useChatStore.getState().loadProjects()
    const state = useChatStore.getState()
    const session = state.sessions.find((s) => s.id === 's1')!
    expect(findProjectForSession(session, state.projects)).toBeUndefined()
  })

  it('来源提示的两个前提都成立：归属为空 + 目录在 hidden-projects 之下', async () => {
    await useChatStore.getState().loadProjects()
    const state = useChatStore.getState()
    const session = state.sessions.find((s) => s.id === 's1')!
    // 侧栏「对话」区 = 不属于任何项目的会话（归属为空就是它进对话区的条件）
    expect(findProjectForSession(session, state.projects)).toBeUndefined()
    // 「N 条来自已移除的项目」提示 = 上面这些会话里，目录落在 hidden-projects 之下
    const hidden = state.hiddenProjects.map(normalizeDirStore)
    const dir = normalizeDirStore(session.directory)
    expect(hidden.some((h) => dir === h || dir.startsWith(h + '/'))).toBe(true)
  })

  it('这一支没被写进 project-paths', async () => {
    await useChatStore.getState().loadProjects()
    expect(pathWrites()).toHaveLength(0)
  })
})


// normalizeDir 目前有两份实现（chatStore.ts 与 projectIndex.ts）。归属实现合并成一份后，
// 两处归一化口径必须仍然完全一致 —— 这里钉死它，别让它们悄悄分叉。
describe('两份 normalizeDir 实现的归一化口径一致', () => {
  it('同一批路径在两处得到完全相同的结果', () => {
    const samples = ['D:\\Projects\\app\\', 'D:/Projects/App', '/home/user/', 'C:\\', '', 'd:/a/b/c/']
    for (const s of samples) {
      expect(normalizeDirStore(s)).toBe(normalizeDirIndex(s))
    }
  })
})


// 内核没就绪 + 本地没有显式项目目录（loadProjects 的提前返回那一支）时，
// 本地变更必须照样生效：移除（hidden-projects）与改名（project-names）都写在本地设置里，
// 整段放弃会让用户看到「点了没反应」—— 设置其实已经保存，要等内核恢复才生效。
describe('内核不可用且没有显式项目目录时，本地变更照样生效', () => {
  const AUTO = 'D:/work/auto'
  const KEEP = 'D:/work/keep'
  const dirs = () => useChatStore.getState().projects.map((p) => p.directory)
  const nameOf = (dir: string) => useChatStore.getState().projects.find((p) => p.directory === dir)?.name

  beforeEach(() => {
    vi.clearAllMocks()
    engineMock.listProjects.mockRejectedValue(new Error('内核宿主未就绪'))
    ipcMock.settingsGet.mockImplementation((key: string) => {
      // project-paths 为空 → 命中「本地没有项目清单」的提前返回那一支
      if (key === 'hidden-projects') return Promise.resolve(JSON.stringify([AUTO]))
      if (key === 'project-names') return Promise.resolve(JSON.stringify({ [normalizeDirStore(KEEP)]: '新名字' }))
      return Promise.resolve(null)
    })
    ipcMock.settingsSet.mockResolvedValue(undefined)
    ipcMock.pathExistsMany.mockResolvedValue([true])
    useChatStore.setState({
      sessions: [],
      projects: [
        { id: 'p-auto', directory: AUTO, name: 'auto' },
        { id: 'p-keep', directory: KEEP, name: '旧名字' },
      ],
      hiddenProjects: [],
      lastProjectDirectory: null,
    })
  })

  it('被移除的目录消失、改名同步、hiddenProjects 写回', async () => {
    await useChatStore.getState().loadProjects()
    const state = useChatStore.getState()
    // 被移除的目录不再显示为项目
    expect(dirs()).not.toContain(AUTO)
    // 没被移除的仍在（内核没就绪也不闪没）
    expect(dirs()).toContain(KEEP)
    // 改名同步到界面
    expect(nameOf(KEEP)).toBe('新名字')
    // hiddenProjects 写回内存（侧栏「N 条来自已移除的项目」提示靠它）
    expect(state.hiddenProjects.map(normalizeDirStore)).toContain(normalizeDirStore(AUTO))
  })
})


// 内核不可用时，自动发现的项目（只有会话、不在 project-paths 里）也要沿用上一次的 id。
// 沿用逻辑跑在自动项目补建之前就会漏掉它：id 留空 → 会话按 projectID 命中不了 →
// 失去项目归属、掉进「对话」区，项目计数也不对。
describe('内核不可用时，自动发现的项目沿用上一次的 id', () => {
  const EXP = 'D:/work/exp'
  const AUTO = 'D:/work/auto'

  beforeEach(() => {
    vi.clearAllMocks()
    engineMock.listProjects.mockRejectedValue(new Error('内核宿主未就绪'))
    ipcMock.settingsGet.mockImplementation((key: string) => {
      // 有一条显式项目 → 不走提前返回那一支，自动项目才会进补建循环
      if (key === 'project-paths') return Promise.resolve(JSON.stringify([EXP]))
      return Promise.resolve(null)
    })
    ipcMock.settingsSet.mockResolvedValue(undefined)
    ipcMock.pathExistsMany.mockResolvedValue([true, true])
    useChatStore.setState({
      sessions: [makeSession({ id: 's-auto', title: 'a', directory: AUTO, projectID: 'p-auto' })],
      projects: [
        { id: 'p-exp', directory: EXP, name: 'exp' },
        { id: 'p-auto', directory: AUTO, name: 'auto' },
      ],
      hiddenProjects: [],
      lastProjectDirectory: null,
    })
  })

  it('自动项目沿用旧 id，会话归属不丢', async () => {
    await useChatStore.getState().loadProjects()
    const state = useChatStore.getState()
    expect(state.projects.find((p) => p.directory === AUTO)?.id).toBe('p-auto')
    expect(state.projects.find((p) => p.directory === EXP)?.id).toBe('p-exp')
    // 补建 + 沿用两轮下来不能多出重复条目
    expect(state.projects).toHaveLength(2)
    // 会话仍归属自动项目（projectID 精确命中）
    const s = state.sessions.find((x) => x.id === 's-auto')!
    expect(findProjectForSession(s, state.projects)?.id).toBe('p-auto')
  })
})

