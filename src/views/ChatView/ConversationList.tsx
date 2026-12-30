// 会话列表 — B 方案（图标轨 + 对话栏）
// 项目 = 真实工作目录（内核 project 表）：新建对话直接落在项目目录，移到项目走 session.move
// 结构：项目（目录分组）→ 置顶 → 其余对话；不按时间分组
// 行高 32px 单行：标题省略，时间靠右；列表独立滚动，搜索与新建固定

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useChatStore, normalizeDir, type KernelProjectEntry } from '@/stores/chatStore'
import { buildProjectLookup, findProjectByLookup } from '@/stores/projectIndex'
import { useUIStore } from '@/stores/uiStore'
import { useAppearanceStore, CONV_LIST_WIDTHS } from '@/stores/appearanceStore'
import { getAPI, isElectron } from '@/lib/ipc'
import {
  Plus,
  MessageSquare,
  Trash2,
  PanelLeftClose,
  Search,
  X,
  Edit,
  Pin,
  PinOff,
  Copy,
  Folder,
  FolderPlus,
  ChevronRight,
  ChevronDown,
  Archive,
  MoreHorizontal,
  FolderMinus,
} from 'lucide-react'
import ContextMenu from '@/components/ui/ContextMenu'
import ProjectPicker from '@/components/ui/ProjectPicker'
import Modal from '@/components/ui/Modal'
import Input from '@/components/ui/Input'
import Button from '@/components/ui/Button'
import { openArchivedSessions, NEW_CHAT_PICKER_EVENT } from '@/lib/guides'
import EmptyHint from '@/components/ui/EmptyHint'
import type { SessionInfo } from '@/lib/xiakeTypes'

export default function ConversationList() {
  const sessions = useChatStore((s) => s.sessions)
  const pinnedSessionIds = useChatStore((s) => s.pinnedSessionIds)
  const projects = useChatStore((s) => s.projects)
  const hiddenProjects = useChatStore((s) => s.hiddenProjects)
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const setCurrentSession = useChatStore((s) => s.setCurrentSession)
  const loadMessages = useChatStore((s) => s.loadMessages)
  const deleteSession = useChatStore((s) => s.deleteSession)
  const createSession = useChatStore((s) => s.createSession)
  const renameSession = useChatStore((s) => s.renameSession)
  const togglePinSession = useChatStore((s) => s.togglePinSession)
  const loadPinnedSessions = useChatStore((s) => s.loadPinnedSessions)
  const loadProjects = useChatStore((s) => s.loadProjects)
  const addProject = useChatStore((s) => s.addProject)
  const renameProject = useChatStore((s) => s.renameProject)
  const removeProject = useChatStore((s) => s.removeProject)
  const createSessionInProject = useChatStore((s) => s.createSessionInProject)
  const moveSessionToProject = useChatStore((s) => s.moveSessionToProject)
  const setSessionArchived = useChatStore((s) => s.setSessionArchived)
  const { conversationListOpen, toggleConversationList } = useUIStore()
  const pendingNewChatPicker = useUIStore((s) => s.pendingNewChatPicker)
  const consumeNewChatPicker = useUIStore((s) => s.consumeNewChatPicker)
  const addToast = useUIStore((s) => s.addToast)
  const [query, setQuery] = useState('')
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({})
  const [headerMenu, setHeaderMenu] = useState<{ x: number; y: number } | null>(null)
  // 重命名弹窗（Electron 不支持 window.prompt，必须用自定义 Modal）
  const [renameTarget, setRenameTarget] = useState<
    | { kind: 'session'; id: string; original: string }
    | { kind: 'project'; directory: string; original: string }
    | null
  >(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)

  useEffect(() => {
    loadPinnedSessions()
    loadProjects()
  }, [loadPinnedSessions, loadProjects])

  const isSearching = query.trim().length > 0

  const filteredSessions = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return sessions
    return sessions.filter(
      (s) => (s.title || '无标题').toLowerCase().includes(q) || s.id.toLowerCase().includes(q),
    )
  }, [sessions, query])

  const pinnedSet = useMemo(() => new Set(pinnedSessionIds), [pinnedSessionIds])

  // 会话 → 项目：projectID 精确命中优先，路径命中取最深的根（避免父目录抢走子项目会话）
  // 用项目索引（归一化路径预先算好），而不是每个会话都扫一遍项目列表 ——
  // 会话上千时那是几十万次字符串比较，侧栏每次刷新都要重来一遍。
  const projectOfSession = useMemo(() => {
    const map = new Map<string, KernelProjectEntry>()
    const lookup = buildProjectLookup(projects)
    for (const s of sessions) {
      const project = findProjectByLookup(s, lookup)
      if (project) map.set(s.id, project)
    }
    return map
  }, [sessions, projects])

  const projectGroups = useMemo(
    () =>
      projects.map((project) => ({
        project,
        items: sessions
          .filter((s) => projectOfSession.get(s.id) === project)
          .sort((a, b) => b.time.updated - a.time.updated),
      })),
    [projects, sessions, projectOfSession],
  )

  // 置顶是快捷方式：即使会话属于某个项目，也仍出现在置顶区
  const pinnedSessions = useMemo(
    () => filteredSessions.filter((s) => pinnedSet.has(s.id)),
    [filteredSessions, pinnedSet],
  )

  // 平铺区只放不属于任何项目的会话，避免和项目区重复
  const flatSessions = useMemo(
    () => filteredSessions.filter((s) => !pinnedSet.has(s.id) && !projectOfSession.has(s.id)),
    [filteredSessions, pinnedSet, projectOfSession],
  )

  // 这些会话原本属于「已从侧栏移除」的项目：单独提示，避免看起来像凭空冒出来的对话
  const orphanedSessions = useMemo(() => {
    const hidden = hiddenProjects.map(normalizeDir)
    return flatSessions.filter((s) => {
      const dir = normalizeDir(s.directory)
      return !!dir && hidden.some((h) => dir === h || dir.startsWith(h + '/'))
    })
  }, [flatSessions, hiddenProjects])

  const handleSelect = async (id: string) => {
    setCurrentSession(id)
    loadMessages(id)
  }

  // 新会话落在哪个项目，就把那个项目组展开 —— 用户手动折叠过时，
  // 新会话建好了却看不见（真机 2026-12-11 复现）
  const expandProjectOf = useCallback(
    (dir?: string) => {
      if (!dir) return
      const key = normalizeDir(dir)
      const hit = projects.find((p) => normalizeDir(p.directory) === key)
      setExpandedProjects((prev) => ({ ...prev, [hit?.directory ?? dir]: true }))
    },
    [projects],
  )

  const handleNew = useCallback(async () => {
    // 不带目录：store 用「上次用的项目」作默认 cwd
    const session = await createSession('新对话')
    if (session) {
      loadMessages(session.id)
      expandProjectOf(session.directory)
    } else {
      // 失败必须出声：原来这里什么都不提示，用户只看到「啥都没有」
      addToast(useChatStore.getState().lastError || '新建对话失败', 'error')
    }
  }, [createSession, loadMessages, expandProjectOf, addToast])

  const handleNewInProject = async (directory: string) => {
    const session = await createSessionInProject(directory, '新对话')
    if (session) {
      loadMessages(session.id)
      expandProjectOf(directory)
    } else {
      // 原来写死「目录可能已被移动或删除」—— 与真实原因无关，纯误导
      addToast(useChatStore.getState().lastError || '新建对话失败', 'error')
    }
  }

  // 新建对话 / 移动会话共用同一个可搜索的项目选择器
  const [picker, setPicker] = useState<
    { mode: 'new' } | { mode: 'move'; sessionID: string } | null
  >(null)
  const [projectsCollapsed, setProjectsCollapsed] = useState(false)

  // 新建对话：有项目时先让用户选一个（项目 = 目录），没有项目就直接用默认目录
  const openNewChat = useCallback(() => {
    const usable = projects.filter((p) => p.exists !== false)
    if (usable.length === 0) {
      void handleNew()
      return
    }
    setPicker({ mode: 'new' })
  }, [projects, handleNew])

  // 图标轨的「+ 新建对话」也走同一套选择：支持事件触发与跨视图挂载后消费 pendingNewChatPicker
  useEffect(() => {
    const onOpen = () => openNewChat()
    window.addEventListener(NEW_CHAT_PICKER_EVENT, onOpen)
    return () => window.removeEventListener(NEW_CHAT_PICKER_EVENT, onOpen)
  }, [openNewChat])

  useEffect(() => {
    if (!pendingNewChatPicker) return
    const id = window.setTimeout(() => {
      consumeNewChatPicker()
      openNewChat()
    }, 0)
    return () => window.clearTimeout(id)
  }, [pendingNewChatPicker, consumeNewChatPicker, openNewChat])

  const handlePickProject = async () => {
    if (!isElectron()) return
    const dir = await getAPI().native.openDirectory()
    if (dir) await addProject(dir)
  }

  const handleDelete = async (id: string) => {
    await deleteSession(id)
  }

  const handleRename = (session: SessionInfo) => {
    const original = session.title || '无标题'
    setRenameTarget({ kind: 'session', id: session.id, original })
    setRenameDraft(original)
  }

  const handleArchive = async (id: string) => {
    const ok = await setSessionArchived(id, true)
    addToast(ok ? '已归档，可在「已归档的对话」里找回' : '归档失败', ok ? 'success' : 'error')
  }

  const handleRenameProject = (project: KernelProjectEntry) => {
    setRenameTarget({ kind: 'project', directory: project.directory, original: project.name })
    setRenameDraft(project.name)
  }

  const submitRename = async () => {
    if (!renameTarget || renameBusy) return
    const trimmed = renameDraft.trim()
    if (!trimmed || trimmed === renameTarget.original) {
      setRenameTarget(null)
      return
    }
    setRenameBusy(true)
    try {
      if (renameTarget.kind === 'session') {
        await renameSession(renameTarget.id, trimmed)
      } else {
        await renameProject(renameTarget.directory, trimmed)
      }
      setRenameTarget(null)
    } catch (e) {
      addToast(e instanceof Error ? e.message : '重命名失败', 'error')
    } finally {
      setRenameBusy(false)
    }
  }

  const handleRemoveProject = async (project: KernelProjectEntry) => {
    const ok = window.confirm(`从侧栏移除「${project.name}」？\n会话不会被删除，会落到「未归入项目」。`)
    if (!ok) return
    await removeProject(project.directory)
  }

  const handleMoveToProject = async (sessionID: string, directory: string) => {
    const r = await moveSessionToProject(sessionID, directory)
    if (sessionID === currentSessionID && r.ok) {
      // 会话 cwd 变了：重新拉一次消息，让状态条与顶栏跟上
      loadMessages(sessionID)
    }
    addToast(r.ok ? '已移到项目' : `移动失败：${r.error || '未知错误'}`, r.ok ? 'success' : 'error')
  }

  const toggleProject = (directory: string, currentlyOpen: boolean) => {
    setExpandedProjects((prev) => ({ ...prev, [directory]: !currentlyOpen }))
  }

  const renderSession = (session: SessionInfo, indent = false) => (
    <SessionItem
      key={session.id}
      session={session}
      indent={indent}
      isPinned={pinnedSet.has(session.id)}
      isActive={session.id === currentSessionID}
      onSelect={() => handleSelect(session.id)}
      onDelete={() => handleDelete(session.id)}
      onRename={() => handleRename(session)}
      onTogglePin={() => togglePinSession(session.id)}
      onArchive={() => handleArchive(session.id)}
      onRequestMove={() => setPicker({ mode: 'move', sessionID: session.id })}
    />
  )

  // 外观设置里的「对话栏」开关与宽度（设置 → 外观 → 侧边栏）
  const convListVisible = useAppearanceStore((s) => s.convListVisible)
  const convListWidth = useAppearanceStore((s) => s.convListWidth)

  // 弹层与重命名 Modal 独立提取：对话栏折叠或隐藏时点侧栏「+ 新建对话」仍须正常弹出 ProjectPicker，
  // 不能被 `if (!conversationListOpen || !convListVisible) return null` 吞掉
  const overlays = (
    <>
      {picker && (
        <ProjectPicker
          title={picker.mode === 'new' ? '新建对话' : '移到项目'}
          projects={projects}
          currentDirectory={
            picker.mode === 'move' ? projectOfSession.get(picker.sessionID)?.directory : undefined
          }
          onPick={(dir) => {
            if (picker.mode === 'new') {
              void handleNewInProject(dir)
            } else {
              void handleMoveToProject(picker.sessionID, dir)
            }
          }}
          onAddProject={handlePickProject}
          onClose={() => setPicker(null)}
        />
      )}
      {renameTarget && (
        <Modal
          open
          onClose={() => { if (!renameBusy) setRenameTarget(null) }}
          title={renameTarget.kind === 'session' ? '重命名对话' : '重命名项目'}
          width="max-w-sm"
        >
          <div className="space-y-4">
            <Input
              variant="box"
              autoFocus
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void submitRename()
                } else if (e.key === 'Escape' && !renameBusy) {
                  setRenameTarget(null)
                }
              }}
              placeholder={renameTarget.kind === 'session' ? '输入新的对话标题' : '输入新的项目名称'}
            />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" disabled={renameBusy} onClick={() => setRenameTarget(null)}>
                取消
              </Button>
              <Button
                variant="brand"
                size="sm"
                disabled={renameBusy || !renameDraft.trim()}
                onClick={() => void submitRename()}
              >
                保存
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )

  if (!conversationListOpen || !convListVisible) return overlays

  return (
    <div
      className="flex flex-col border-r border-mc-separator shrink-0 min-h-0"
      style={{ width: CONV_LIST_WIDTHS[convListWidth] }}
    >
      {/* Header — 与图标轨 Logo 行、聊天顶栏同高。动作压到 3 个：新建 / 更多 / 收起 */}
      <div className="h-11 shrink-0 flex items-center justify-between pl-4 pr-2">
        <span className="mc-label text-mc-text-muted">对话</span>
        <div className="flex items-center">
          <button
            onClick={openNewChat}
            className="mc-press p-1.5 text-mc-text-muted hover:text-mc-text hover:bg-mc-hover rounded-md cursor-pointer"
            title="新建对话（可选择项目）"
          >
            <Plus size={14} strokeWidth={1.75} />
          </button>
          <button
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              setHeaderMenu({ x: rect.right - 168, y: rect.bottom + 4 })
            }}
            className="mc-press p-1.5 text-mc-text-muted hover:text-mc-text hover:bg-mc-hover rounded-md cursor-pointer"
            title="更多操作"
          >
            <MoreHorizontal size={14} strokeWidth={1.75} />
          </button>
          <button
            onClick={toggleConversationList}
            className="mc-press p-1.5 text-mc-text-muted hover:text-mc-text hover:bg-mc-hover rounded-md cursor-pointer"
            title="收起面板"
          >
            <PanelLeftClose size={14} strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Search — 底材上的填充式输入框，聚焦时才浮起成白纸；快捷键归命令面板 */}
      <div className="px-3 pb-2">
        <div className="relative">
          <Search
            size={12}
            strokeWidth={1.75}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-mc-text-muted pointer-events-none"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索对话"
            className="w-full h-8 pl-8 pr-7 text-xs bg-mc-fill border border-transparent rounded-lg text-mc-text placeholder:text-mc-text-muted outline-none transition-all duration-200 focus:bg-mc-surface focus:shadow-mc-float"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-mc-text-muted hover:text-mc-text cursor-pointer"
              title="清空搜索"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* List — 只有这里滚动；标题和搜索固定 */}
      <div className="flex-1 min-h-0 overflow-y-auto py-1">
        {/* 离线 / 内核未就绪时不把整栏替换成空态：项目是本地持久化的，切视图也要一直在 */}
        {sessions.length === 0 && projects.length === 0 ? (
          <EmptyHint icon={MessageSquare} title="暂无对话" description="点击右上角 + 创建新对话" className="h-full" />
        ) : isSearching && filteredSessions.length === 0 ? (
          <EmptyHint icon={Search} title="没有匹配的对话" description="换个关键词试试" className="h-full" />
        ) : isSearching ? (
          <>
            <div className="flex items-baseline gap-1.5 px-4 h-6 mc-label text-mc-text-muted">
              搜索结果
              <span className="normal-case tracking-normal opacity-70 tabular-nums">{filteredSessions.length}</span>
            </div>
            {filteredSessions.map((s) => renderSession(s))}
          </>
        ) : (
          <>
            {/* 项目区：项目 = 工作目录，常驻显示。
                整节可折叠：项目多时收起来，别把对话挤到屏幕外 */}
            <div className="mb-1">
              <div className="flex items-baseline gap-1.5 px-4 h-6 mc-label text-mc-text-muted">
                <button
                  onClick={() => setProjectsCollapsed((v) => !v)}
                  className="mc-press -ml-0.5 flex items-center gap-1 text-mc-text-muted hover:text-mc-text cursor-pointer"
                  title={projectsCollapsed ? '展开项目' : '收起项目'}
                >
                  {projectsCollapsed ? (
                    <ChevronRight size={11} strokeWidth={2} />
                  ) : (
                    <ChevronDown size={11} strokeWidth={2} />
                  )}
                  项目
                </button>
                <span className="normal-case tracking-normal opacity-70 tabular-nums">{projects.length}</span>
                <button
                  onClick={handlePickProject}
                  className="mc-press ml-auto p-0.5 -mr-1 text-mc-text-muted hover:text-mc-text hover:bg-mc-hover rounded cursor-pointer"
                  title="添加项目（选择目录）"
                >
                  <FolderPlus size={12} strokeWidth={1.75} />
                </button>
              </div>
              {!projectsCollapsed &&
                projectGroups.map(({ project, items }) => {
                const isOpen =
                  expandedProjects[project.directory] ?? items.some((s) => s.id === currentSessionID)
                return (
                  <div key={project.directory} className="mb-0.5">
                    <ProjectRow
                      project={project}
                      count={items.length}
                      collapsed={!isOpen}
                      onToggle={() => toggleProject(project.directory, isOpen)}
                      onNewChat={() => handleNewInProject(project.directory)}
                      onRename={() => handleRenameProject(project)}
                      onRemove={() => handleRemoveProject(project)}
                    />
                    {isOpen && items.map((s) => renderSession(s, true))}
                  </div>
                )
              })}
              {projects.length === 0 && (
                <p className="px-4 py-1 text-2xs leading-relaxed text-mc-text-muted">
                  还没有项目，点上方 + 选择目录；之后在该目录新建的对话会自动归入
                </p>
              )}
            </div>

            {/* 置顶：没有会话时连提示一起收掉，别在空列表上留一句用不上的说明 */}
            {(pinnedSessions.length > 0 || sessions.length > 0) && (
              <div className="mb-1">
                <div className="flex items-baseline gap-1.5 px-4 h-6 mc-label text-mc-text-muted">
                  置顶
                  <span className="normal-case tracking-normal opacity-70 tabular-nums">{pinnedSessions.length}</span>
                </div>
                {pinnedSessions.length > 0 ? (
                  pinnedSessions.map((s) => renderSession(s))
                ) : (
                  <p className="px-4 py-1 text-2xs leading-relaxed text-mc-text-muted">
                    右键任意对话可置顶，置顶后固定在这里
                  </p>
                )}
              </div>
            )}

            {flatSessions.length > 0 && (
              <div className="mb-1">
                <div className="flex items-baseline gap-1.5 px-4 h-6 mc-label text-mc-text-muted">
                  对话
                  <span className="normal-case tracking-normal opacity-70 tabular-nums">{flatSessions.length}</span>
                </div>
                {orphanedSessions.length > 0 && (
                  <p className="px-4 py-0.5 text-2xs leading-relaxed text-mc-text-muted">
                    {orphanedSessions.length} 条来自已移除的项目；右键「移到项目」可归类
                  </p>
                )}
                {flatSessions.map((s) => renderSession(s))}
              </div>
            )}
          </>
        )}
      </div>

      {headerMenu && (
        <ContextMenu
          x={headerMenu.x}
          y={headerMenu.y}
          onClose={() => setHeaderMenu(null)}
          items={[
            { label: '已归档的对话', icon: <Archive size={11} />, onClick: openArchivedSessions },
            { label: '添加项目', icon: <FolderPlus size={11} />, onClick: handlePickProject },
          ]}
        />
      )}

      {overlays}
    </div>
  )
}

function SessionItem({
  session,
  isActive,
  isPinned,
  indent,

  onSelect,
  onDelete,
  onRename,
  onTogglePin,
  onArchive,
  onRequestMove,
}: {
  session: SessionInfo
  isActive: boolean
  isPinned: boolean
  indent?: boolean
  onSelect: () => void
  onDelete: () => void
  onRename: () => void
  onTogglePin: () => void
  onArchive: () => void
  onRequestMove: () => void
}) {
  const timeStr = formatRelativeTime(session.time.updated)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)

  return (
    <>
      <div
        className={`
          group relative flex items-center gap-2 mx-2 mt-0.5 h-8 ${indent ? 'pl-8' : 'pl-2.5'} pr-2 rounded-lg cursor-pointer
          transition-[background-color] duration-150
          ${isActive ? 'bg-mc-bg-active' : 'hover:bg-mc-hover'}
        `}
        onClick={onSelect}
        onContextMenu={(e) => {
          e.preventDefault()
          // 阻止冒泡到 document：ContextMenu 用 document 的 contextmenu 做「点外面关闭」，
          // 同一次右键会先把刚打开的菜单关掉
          e.stopPropagation()
          setMenu({ x: e.clientX, y: e.clientY })
        }}
      >
        <MessageSquare
          size={14}
          strokeWidth={1.5}
          className={`shrink-0 ${isActive ? 'text-mc-brand-text' : 'text-mc-text-muted'}`}
        />
        {isPinned && <Pin size={10} className="shrink-0 text-mc-accent" />}
        <div
          className={`min-w-0 flex-1 truncate text-[13px] leading-5 ${
            isActive ? 'text-mc-text font-medium' : 'text-mc-text'
          }`}
        >
          {session.title || '无标题'}
        </div>
        {/* 平时显示时间；悬停时让位给删除 */}
        <span className="shrink-0 text-2xs tracking-caption text-mc-text-muted tabular-nums group-hover:hidden">
          {timeStr}
        </span>
        <button
          onClick={(e) => {
            e.stopPropagation()
            onDelete()
          }}
          className="hidden group-hover:flex items-center justify-center w-5 h-5 shrink-0 rounded text-mc-text-muted hover:text-mc-error transition-colors cursor-pointer"
          title="删除"
        >
          <Trash2 size={12} />
        </button>
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: '重命名', icon: <Edit size={11} />, onClick: onRename },
            { label: isPinned ? '取消置顶' : '置顶', icon: isPinned ? <PinOff size={11} /> : <Pin size={11} />, onClick: onTogglePin },
            { label: '移到项目…', icon: <Folder size={11} />, onClick: onRequestMove },
            { label: '归档', icon: <Archive size={11} />, onClick: onArchive },
            { label: '复制 ID', icon: <Copy size={11} />, onClick: () => navigator.clipboard?.writeText(session.id) },
            { label: '删除', icon: <Trash2 size={11} />, danger: true, onClick: onDelete },
          ]}
        />
      )}
    </>
  )
}

function ProjectRow({
  project,
  count,
  collapsed,
  onToggle,
  onNewChat,
  onRename,
  onRemove,
}: {
  project: KernelProjectEntry
  count: number
  collapsed: boolean
  onToggle: () => void
  onNewChat: () => void
  onRename: () => void
  onRemove: () => void
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)

  return (
    <>
      <div
        className="group/proj flex items-center gap-2 mx-2 px-2 h-8 rounded-lg hover:bg-mc-hover cursor-pointer"
        onClick={onToggle}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setMenu({ x: e.clientX, y: e.clientY })
        }}
        title={project.directory}
      >
        {collapsed ? (
          <ChevronRight size={12} strokeWidth={1.75} className="shrink-0 text-mc-text-muted" />
        ) : (
          <ChevronDown size={12} strokeWidth={1.75} className="shrink-0 text-mc-text-muted" />
        )}
        {/* 项目统一用同一个色块，不做随机配色 */}
        <span className="w-5 h-5 rounded-md mc-tile-amber flex items-center justify-center shrink-0">
          <Folder size={11} strokeWidth={1.5} />
        </span>
        {/* 不用 truncate：会话标题的 .truncate 是回归脚本的选择器，避免多命中 */}
        <div className="flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-sm text-mc-text">
          {project.name}
        </div>
        {project.exists === false ? (
          <span className="shrink-0 text-2xs text-mc-warning" title="目录已不存在，请重新选择或移除项目">
            目录缺失
          </span>
        ) : (
          <span className="text-2xs text-mc-text-muted tabular-nums group-hover/proj:hidden">{count}</span>
        )}
        <button
          onClick={(e) => {
            e.stopPropagation()
            if (project.exists === false) return
            onNewChat()
          }}
          disabled={project.exists === false}
          className={`hidden group-hover/proj:flex items-center justify-center w-5 h-5 shrink-0 rounded cursor-pointer ${
            project.exists === false
              ? 'text-mc-text-muted/40 cursor-not-allowed'
              : 'text-mc-text-muted hover:text-mc-text hover:bg-mc-fill'
          }`}
          title={project.exists === false ? '目录不存在，无法新建对话' : '在此项目新建对话'}
        >
          <Plus size={12} />
        </button>
        <button
          onClick={(e) => {
            e.stopPropagation()
            const rect = e.currentTarget.getBoundingClientRect()
            setMenu({ x: rect.right - 168, y: rect.bottom + 4 })
          }}
          className="hidden group-hover/proj:flex items-center justify-center w-5 h-5 shrink-0 rounded text-mc-text-muted hover:text-mc-text hover:bg-mc-fill cursor-pointer"
          title="项目操作"
        >
          <MoreHorizontal size={12} />
        </button>
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            ...(project.exists === false ? [] : [{ label: '在此新建对话', icon: <Plus size={11} />, onClick: onNewChat }]),
            { label: '重命名', icon: <Edit size={11} />, onClick: onRename },
            { label: '从侧栏移除', icon: <FolderMinus size={11} />, danger: true, onClick: onRemove },
          ]}
        />
      )}
    </>
  )
}

function formatRelativeTime(timestamp: number): string {
  const date = new Date(timestamp)
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfYesterday = startOfToday - 86400000
  const startOfWeek = startOfToday - 6 * 86400000

  if (timestamp >= startOfToday) {
    const diffMins = Math.floor((now.getTime() - timestamp) / 60000)
    if (diffMins < 1) return '刚刚'
    if (diffMins < 60) return `${diffMins} 分钟前`
    return `${Math.floor(diffMins / 60)} 小时前`
  }
  if (timestamp >= startOfYesterday) return '昨天'
  if (timestamp >= startOfWeek) {
    return `周${'日一二三四五六'[date.getDay()]}`
  }
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`
}
