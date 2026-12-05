// 侧栏「项目」区 — 项目（分组）+ 组内对话
//
// 与对话列表里的「项目」共用同一份数据（chatStore.sessionFolders）：
// 一个对话最多属于一个项目；这里只做导航与新建，改名 / 删除仍在对话列表的右键菜单里。
// 默认只展开「包含当前对话」的项目，其余折叠；用户点过之后以用户的选择为准。

import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Folder, FolderPlus, MessageSquare } from 'lucide-react'
import { useChatStore } from '@/stores/chatStore'
import { useUIStore } from '@/stores/uiStore'
import NewFolderInput from '@/components/ui/NewFolderInput'
import type { SessionInfo } from '@/lib/xiakeTypes'

export default function SidebarGroups() {
  const sessions = useChatStore((s) => s.sessions)
  const sessionFolders = useChatStore((s) => s.sessionFolders)
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const setCurrentSession = useChatStore((s) => s.setCurrentSession)
  const loadMessages = useChatStore((s) => s.loadMessages)
  const loadSessionFolders = useChatStore((s) => s.loadSessionFolders)
  const createSessionFolder = useChatStore((s) => s.createSessionFolder)
  const setCurrentView = useUIStore((s) => s.setCurrentView)
  const [creating, setCreating] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})

  // 侧栏常驻，而对话列表只在聊天视图里挂载 —— 这里自己拉一次项目
  useEffect(() => {
    void loadSessionFolders()
  }, [loadSessionFolders])

  const groups = useMemo(() => {
    const byID = new Map(sessions.map((s) => [s.id, s]))
    return sessionFolders.map((folder) => ({
      folder,
      items: folder.sessionIds
        .map((id) => byID.get(id))
        .filter((s): s is SessionInfo => !!s)
        .sort((a, b) => b.time.updated - a.time.updated),
    }))
  }, [sessions, sessionFolders])

  const openSession = (id: string) => {
    setCurrentView('chat')
    setCurrentSession(id)
    void loadMessages(id)
  }

  const toggle = (folderID: string, currentlyOpen: boolean) =>
    setExpanded((prev) => ({ ...prev, [folderID]: !currentlyOpen }))

  return (
    <div>
      <div className="flex items-center justify-between px-2.5 pb-1">
        <span className="mc-label text-mc-text-muted">项目</span>
        <button
          onClick={() => setCreating(true)}
          className="mc-press p-1 -mr-1 text-mc-text-muted hover:text-mc-text hover:bg-mc-hover rounded-md cursor-pointer"
          title="新建项目"
        >
          <FolderPlus size={13} strokeWidth={1.75} />
        </button>
      </div>

      <div className="space-y-0.5">
        {groups.map(({ folder, items }) => {
          const hasCurrent = items.some((s) => s.id === currentSessionID)
          const isOpen = expanded[folder.id] ?? hasCurrent
          return (
            <div key={folder.id}>
              <button
                onClick={() => toggle(folder.id, isOpen)}
                className="mc-press flex w-full items-center gap-2 h-8 px-2.5 rounded-lg text-mc-text-secondary hover:text-mc-text hover:bg-mc-hover cursor-pointer"
              >
                {isOpen ? (
                  <ChevronDown size={12} strokeWidth={1.75} className="shrink-0 text-mc-text-muted" />
                ) : (
                  <ChevronRight size={12} strokeWidth={1.75} className="shrink-0 text-mc-text-muted" />
                )}
                <Folder size={14} strokeWidth={1.5} className="shrink-0" />
                {/* 不用 truncate：会话标题的 .truncate 是回归脚本的选择器，避免多命中 */}
                <span className="min-w-0 flex-1 text-left text-sm overflow-hidden text-ellipsis whitespace-nowrap">
                  {folder.name}
                </span>
                {items.length > 0 && (
                  <span className="min-w-[18px] h-[18px] px-1.5 flex items-center justify-center rounded-full text-2xs font-medium tabular-nums bg-mc-fill text-mc-text-muted">
                    {items.length}
                  </span>
                )}
              </button>

              {isOpen &&
                items.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => openSession(s.id)}
                    className={`mc-press flex w-full items-center gap-2 h-7 pl-8 pr-2.5 rounded-lg cursor-pointer ${
                      s.id === currentSessionID
                        ? 'bg-mc-bg-active text-mc-text font-medium'
                        : 'text-mc-text-secondary hover:text-mc-text hover:bg-mc-hover'
                    }`}
                  >
                    <MessageSquare size={12} strokeWidth={1.5} className="shrink-0 text-mc-text-muted" />
                    <span className="min-w-0 flex-1 text-left text-xs overflow-hidden text-ellipsis whitespace-nowrap">
                      {s.title || '无标题'}
                    </span>
                  </button>
                ))}
            </div>
          )
        })}

        {creating && (
          <NewFolderInput
            onSubmit={(name) => {
              setCreating(false)
              void createSessionFolder(name)
            }}
            onCancel={() => setCreating(false)}
          />
        )}

        {!creating && groups.length === 0 && (
          <p className="px-2.5 py-1 text-2xs leading-relaxed text-mc-text-muted">
            还没有项目。点右上角 + 新建，再在对话列表里右键对话归类。
          </p>
        )}
      </div>
    </div>
  )
}
