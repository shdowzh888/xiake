// 会话列表 — 基于内核 Session API（engine:session:list）
// 与侧栏同属底材层：不画底色，靠右侧发丝线与内容面分界
// 顶部「项目」区是手动分组：已归入项目的会话只在该项目下出现，不再进时间分组

import { useEffect, useMemo, useRef, useState } from 'react'
import { useChatStore } from '@/stores/chatStore'
import { useUIStore } from '@/stores/uiStore'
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
  FolderX,
  ChevronRight,
  ChevronDown,
  Archive,
} from 'lucide-react'
import ContextMenu from '@/components/ui/ContextMenu'
import { openArchivedSessions } from '@/lib/guides'
import NewFolderInput from '@/components/ui/NewFolderInput'
import EmptyHint from '@/components/ui/EmptyHint'
import type { SessionInfo } from '@/lib/xiakeTypes'
import type { SessionFolder } from '@/lib/sessionFolders'

const GROUP_LABELS = ['置顶', '今天', '昨天', '本周', '更早'] as const
type SessionGroupLabel = typeof GROUP_LABELS[number]

// 搜索框右侧的快捷键角标：mac 显示 ⌘K，其余平台显示 Ctrl K
const SEARCH_KBD = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent) ? '⌘K' : 'Ctrl K'

export default function ConversationList() {
  const sessions = useChatStore((s) => s.sessions)
  const pinnedSessionIds = useChatStore((s) => s.pinnedSessionIds)
  const sessionFolders = useChatStore((s) => s.sessionFolders)
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const setCurrentSession = useChatStore((s) => s.setCurrentSession)
  const loadMessages = useChatStore((s) => s.loadMessages)
  const deleteSession = useChatStore((s) => s.deleteSession)
  const createSession = useChatStore((s) => s.createSession)
  const renameSession = useChatStore((s) => s.renameSession)
  const togglePinSession = useChatStore((s) => s.togglePinSession)
  const loadPinnedSessions = useChatStore((s) => s.loadPinnedSessions)
  const loadSessionFolders = useChatStore((s) => s.loadSessionFolders)
  const createSessionFolder = useChatStore((s) => s.createSessionFolder)
  const renameSessionFolder = useChatStore((s) => s.renameSessionFolder)
  const deleteSessionFolder = useChatStore((s) => s.deleteSessionFolder)
  const moveSessionToFolder = useChatStore((s) => s.moveSessionToFolder)
  const setSessionArchived = useChatStore((s) => s.setSessionArchived)
  const { conversationListOpen, toggleConversationList } = useUIStore()
  const addToast = useUIStore((s) => s.addToast)
  const [query, setQuery] = useState('')
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [collapsedFolderIDs, setCollapsedFolderIDs] = useState<string[]>([])
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    loadPinnedSessions()
    loadSessionFolders()
  }, [loadPinnedSessions, loadSessionFolders])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        inputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  const isSearching = query.trim().length > 0

  const filteredSessions = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return sessions
    return sessions.filter(s => (s.title || '无标题').toLowerCase().includes(q) || s.id.toLowerCase().includes(q))
  }, [sessions, query])

  // 项目 → 会话：只认列表里真实存在的会话，按更新时间倒序
  const folderGroups = useMemo(() => {
    const byID = new Map(sessions.map((s) => [s.id, s]))
    return sessionFolders.map((folder) => ({
      folder,
      items: folder.sessionIds
        .map((id) => byID.get(id))
        .filter((s): s is SessionInfo => !!s)
        .sort((a, b) => b.time.updated - a.time.updated),
    }))
  }, [sessions, sessionFolders])

  // 会话 → 所属项目（一个会话最多属于一个项目）
  const folderOfSession = useMemo(() => {
    const map = new Map<string, SessionFolder>()
    for (const folder of sessionFolders) {
      for (const id of folder.sessionIds) map.set(id, folder)
    }
    return map
  }, [sessionFolders])

  // 已归入项目的会话不再进时间分组；搜索时按现有行为直接平铺结果，不按项目分组
  const timeGroupSessions = useMemo(
    () => (isSearching ? filteredSessions : filteredSessions.filter((s) => !folderOfSession.has(s.id))),
    [filteredSessions, folderOfSession, isSearching],
  )

  const groups = useMemo(
    () => groupSessions(timeGroupSessions, pinnedSessionIds),
    [timeGroupSessions, pinnedSessionIds],
  )

  const handleSelect = async (id: string) => {
    setCurrentSession(id)
    loadMessages(id)
  }

  const handleNew = async () => {
    const session = await createSession('新对话')
    if (session) loadMessages(session.id)
  }

  const handleDelete = async (id: string) => {
    await deleteSession(id)
  }

  const handleRename = async (session: SessionInfo) => {
    const title = window.prompt('重命名对话', session.title || '无标题')
    if (!title || !title.trim() || title.trim() === session.title) return
    await renameSession(session.id, title.trim())
  }

  const handleArchive = async (id: string) => {
    const ok = await setSessionArchived(id, true)
    addToast(ok ? '已归档，可在「已归档的对话」里找回' : '归档失败', ok ? 'success' : 'error')
  }

  const handleCreateFolder = async (name: string) => {
    setCreatingFolder(false)
    await createSessionFolder(name)
  }

  const handleRenameFolder = async (folder: SessionFolder) => {
    const name = window.prompt('重命名项目', folder.name)
    if (!name || !name.trim() || name.trim() === folder.name) return
    await renameSessionFolder(folder.id, name.trim())
  }

  const handleDeleteFolder = async (folder: SessionFolder) => {
    await deleteSessionFolder(folder.id)
  }

  const handleToggleFolder = (folderID: string) => {
    setCollapsedFolderIDs((prev) => (prev.includes(folderID) ? prev.filter((id) => id !== folderID) : [...prev, folderID]))
  }

  const renderSession = (session: SessionInfo) => (
    <SessionItem
      key={session.id}
      session={session}
      isPinned={pinnedSessionIds.includes(session.id)}
      isActive={session.id === currentSessionID}
      folders={sessionFolders}
      currentFolder={folderOfSession.get(session.id)}
      onSelect={() => handleSelect(session.id)}
      onDelete={() => handleDelete(session.id)}
      onRename={() => handleRename(session)}
      onTogglePin={() => togglePinSession(session.id)}
      onArchive={() => handleArchive(session.id)}
      onMoveToFolder={(folderID) => moveSessionToFolder(session.id, folderID)}
    />
  )

  if (!conversationListOpen) return null

  return (
    <div className="w-conv-list flex flex-col border-r border-mc-separator shrink-0">
      {/* Header — 与侧栏 Logo 行、聊天顶栏同高 */}
      <div className="h-11 shrink-0 flex items-center justify-between pl-4 pr-2">
        <span className="mc-label text-mc-text-muted">对话历史</span>
        <div className="flex items-center">
          <button
            onClick={handleNew}
            className="mc-press p-1.5 text-mc-text-muted hover:text-mc-text hover:bg-mc-hover rounded-md cursor-pointer"
            title="新对话"
          >
            <Plus size={14} strokeWidth={1.75} />
          </button>
          <button
            onClick={openArchivedSessions}
            className="mc-press p-1.5 text-mc-text-muted hover:text-mc-text hover:bg-mc-hover rounded-md cursor-pointer"
            title="已归档的对话"
          >
            <Archive size={14} strokeWidth={1.75} />
          </button>
          <button
            onClick={() => setCreatingFolder(true)}
            className="mc-press p-1.5 text-mc-text-muted hover:text-mc-text hover:bg-mc-hover rounded-md cursor-pointer"
            title="新建项目"
          >
            <FolderPlus size={14} strokeWidth={1.75} />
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

      {/* Search — 底材上的填充式输入框，聚焦时才浮起成白纸 */}
      <div className="px-3 pb-2">
        <div className="relative">
          <Search size={12} strokeWidth={1.75} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-mc-text-muted pointer-events-none" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索对话"
            className="w-full h-8 pl-8 pr-12 text-xs bg-mc-fill border border-transparent rounded-lg text-mc-text placeholder:text-mc-text-muted outline-none transition-all duration-200 focus:bg-mc-surface focus:shadow-mc-float focus:pr-7"
          />
          {query ? (
            <button
              onClick={() => setQuery('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-mc-text-muted hover:text-mc-text cursor-pointer"
              title="清空搜索"
            >
              <X size={12} />
            </button>
          ) : (
            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-2xs text-mc-text-muted/80 pointer-events-none">
              {SEARCH_KBD}
            </span>
          )}
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto py-1 animate-page-enter">
        {/* 项目区：手动分组，落在时间分组之上。
            独立于空态判断 —— 没有会话时也要有新建项目的落点；搜索时只留新建输入 */}
        {(creatingFolder || (!isSearching && sessionFolders.length > 0)) && (
          <div className="mb-2">
            <div className="flex items-baseline gap-1.5 px-4 h-6 mc-label text-mc-text-muted">
              项目
              <span className="normal-case tracking-normal opacity-70 tabular-nums">{sessionFolders.length}</span>
            </div>
            {!isSearching &&
              folderGroups.map(({ folder, items }) => {
                const collapsed = collapsedFolderIDs.includes(folder.id)
                return (
                  <div key={folder.id} className="mb-0.5">
                    <FolderRow
                      folder={folder}
                      count={items.length}
                      collapsed={collapsed}
                      onToggle={() => handleToggleFolder(folder.id)}
                      onRename={() => handleRenameFolder(folder)}
                      onDelete={() => handleDeleteFolder(folder)}
                    />
                    {!collapsed && items.map(renderSession)}
                  </div>
                )
              })}
            {creatingFolder && (
              <NewFolderInput onSubmit={handleCreateFolder} onCancel={() => setCreatingFolder(false)} />
            )}
          </div>
        )}

        {sessions.length === 0 ? (
          <EmptyHint icon={MessageSquare} title="暂无对话" description="点击右上角 + 创建新对话" />
        ) : filteredSessions.length === 0 ? (
          <EmptyHint icon={Search} title="没有匹配的对话" description="换个关键词试试" />
        ) : (
          GROUP_LABELS.map(label => {
            const items = groups[label]
            if (!items.length) return null
            return (
              <div key={label} className="mb-2">
                {/* 分组名吸顶：底材同色的模糊幕，列表从下面滑过 */}
                <div className="sticky top-0 z-10 flex items-baseline gap-1.5 px-4 h-7 bg-mc-chrome/85 backdrop-blur-md mc-label text-mc-text-muted">
                  {label}
                  <span className="normal-case tracking-normal opacity-70 tabular-nums">{items.length}</span>
                </div>
                {items.map(renderSession)}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

function SessionItem({
  session,
  isActive,
  isPinned,
  folders,
  currentFolder,
  onSelect,
  onDelete,
  onRename,
  onTogglePin,
  onArchive,
  onMoveToFolder,
}: {
  session: SessionInfo
  isActive: boolean
  isPinned: boolean
  folders: SessionFolder[]
  currentFolder?: SessionFolder
  onSelect: () => void
  onDelete: () => void
  onRename: () => void
  onTogglePin: () => void
  onArchive: () => void
  onMoveToFolder: (folderID: string | null) => void
}) {
  const timeStr = formatTime(session.time.updated)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)

  return (
    <>
      <div
        className={`
          group relative flex items-start gap-2.5 mx-2 px-2.5 py-2 rounded-lg cursor-pointer
          transition-[background-color] duration-150
          ${isActive ? 'bg-mc-bg-active' : 'hover:bg-mc-hover'}
        `}
        onClick={onSelect}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }) }}
      >
        <MessageSquare size={14} strokeWidth={1.5} className={`mt-[2px] flex-shrink-0 ${isActive ? 'text-mc-brand-text' : 'text-mc-text-muted'}`} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            {isPinned && <Pin size={10} className="shrink-0 text-mc-accent" />}
            <div className={`text-sm leading-[1.35] truncate ${isActive ? 'text-mc-text font-medium' : 'text-mc-text'}`}>{session.title || '无标题'}</div>
          </div>
          <div className="mt-0.5 text-2xs tracking-caption text-mc-text-muted tabular-nums">{timeStr}</div>
        </div>
        <button
          onClick={(e) => { e.stopPropagation(); onDelete() }}
          className="opacity-0 group-hover:opacity-100 p-1 -mr-1 mt-0.5 rounded text-mc-text-muted hover:text-mc-error transition-all cursor-pointer"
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
            { label: '归档', icon: <Archive size={11} />, onClick: onArchive },
            ...folders.map(folder => ({
              label: `移到 ${folder.name}`,
              icon: <Folder size={11} />,
              onClick: () => onMoveToFolder(folder.id),
            })),
            ...(currentFolder
              ? [{ label: '移出项目', icon: <FolderX size={11} />, onClick: () => onMoveToFolder(null) }]
              : []),
            { label: '复制 ID', icon: <Copy size={11} />, onClick: () => navigator.clipboard?.writeText(session.id) },
            { label: '删除', icon: <Trash2 size={11} />, danger: true, onClick: onDelete },
          ]}
        />
      )}
    </>
  )
}

function FolderRow({
  folder,
  count,
  collapsed,
  onToggle,
  onRename,
  onDelete,
}: {
  folder: SessionFolder
  count: number
  collapsed: boolean
  onToggle: () => void
  onRename: () => void
  onDelete: () => void
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)

  return (
    <>
      <div
        className="flex items-center gap-2 mx-2 px-2 h-8 rounded-lg hover:bg-mc-hover cursor-pointer"
        onClick={onToggle}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }) }}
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
          {folder.name}
        </div>
        <span className="text-2xs text-mc-text-muted tabular-nums">{count}</span>
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: '重命名', icon: <Edit size={11} />, onClick: onRename },
            { label: '删除项目', icon: <Trash2 size={11} />, danger: true, onClick: onDelete },
          ]}
        />
      )}
    </>
  )
}

function groupSessions(sessions: SessionInfo[], pinnedSessionIds: string[]): Record<SessionGroupLabel, SessionInfo[]> {
  const pinned = new Set(pinnedSessionIds)
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfYesterday = startOfToday - 86400000
  const startOfWeek = startOfToday - now.getDay() * 86400000

  const buckets: Record<SessionGroupLabel, SessionInfo[]> = {
    置顶: [],
    今天: [],
    昨天: [],
    本周: [],
    更早: [],
  }

  for (const session of sessions) {
    if (pinned.has(session.id)) {
      buckets.置顶.push(session)
      continue
    }
    const t = session.time.updated
    if (t >= startOfToday) buckets.今天.push(session)
    else if (t >= startOfYesterday) buckets.昨天.push(session)
    else if (t >= startOfWeek) buckets.本周.push(session)
    else buckets.更早.push(session)
  }

  return buckets
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp)
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMins = Math.floor(diffMs / 60000)

  if (diffMins < 1) return '刚刚'
  if (diffMins < 60) return `${diffMins} 分钟前`

  const diffHours = Math.floor(diffMins / 60)
  if (diffHours < 24) return `${diffHours} 小时前`

  return date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
}
