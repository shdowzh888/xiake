// ChatView 入口 — 基于 OpenCode v2 内核的实时聊天
// SSE + 连接初始化已移至 App.tsx，此处只读状态

import { useEffect, useState } from 'react'
import { useChatStore } from '@/stores/chatStore'
import type { MessageWithParts } from '@/lib/xiakeTypes'
import ConversationList from './ConversationList'
import ArchivedSessionsModal from './ArchivedSessionsModal'
import SessionDiffModal from './SessionDiffModal'
import PermissionsModal from './PermissionsModal'
import { OPEN_ARCHIVED_EVENT, OPEN_PERMISSIONS_EVENT, OPEN_SESSION_DIFF_EVENT } from '@/lib/guides'
import ChatHeader from './ChatHeader'
import ChatStatusBar from './ChatStatusBar'
import MessageList from './MessageList'
import PermissionDialog from './PermissionDialog'
import MessageInput from './MessageInput'
import EmptyState from './EmptyState'

// 空数组常量：保持引用稳定，避免每次渲染造新数组
const EMPTY_MESSAGES: MessageWithParts[] = []

export default function ChatView() {
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  // 只订阅当前会话的消息：store 里 messages 是「会话ID → 消息数组」的映射，
  // 订阅整张表会让别的会话有更新时也把整个聊天视图拖着重渲染。
  const sessionMessages = useChatStore((s) => (s.currentSessionID ? s.messages[s.currentSessionID] : undefined))
  const messages = sessionMessages ?? EMPTY_MESSAGES

  // 切换 session 时加载消息
  useEffect(() => {
    if (currentSessionID) {
      useChatStore.getState().loadMessages(currentSessionID)
    }
  }, [currentSessionID])

  const showEmpty = !currentSessionID || !messages.length

  // 三个会话级面板：本体挂在这里（弹层是 fixed 定位，不能塞进输入框那棵带裁剪的子树），
  // 触发方（工具菜单 / 会话列表）只发事件
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [diffOpen, setDiffOpen] = useState(false)
  const [permissionsOpen, setPermissionsOpen] = useState(false)

  useEffect(() => {
    const openArchived = () => setArchivedOpen(true)
    const openDiff = () => setDiffOpen(true)
    const openPermissions = () => setPermissionsOpen(true)
    window.addEventListener(OPEN_ARCHIVED_EVENT, openArchived)
    window.addEventListener(OPEN_SESSION_DIFF_EVENT, openDiff)
    window.addEventListener(OPEN_PERMISSIONS_EVENT, openPermissions)
    return () => {
      window.removeEventListener(OPEN_ARCHIVED_EVENT, openArchived)
      window.removeEventListener(OPEN_SESSION_DIFF_EVENT, openDiff)
      window.removeEventListener(OPEN_PERMISSIONS_EVENT, openPermissions)
    }
  }, [])

  return (
    <div className="flex h-full bg-mc-chrome">
      {/* 对话列表 */}
      <ConversationList />

      {/* 主聊天区：内容面 */}
      <div className="relative flex-1 flex flex-col min-w-0 bg-mc-surface">
        {/* 单一状态条 — 只在异常 / 初始化 / 离线时显示 */}
        <ChatStatusBar hasMessages={!showEmpty} />

        <div className="relative flex-1 min-h-0 flex flex-col">
          {/* 顶栏浮在内容之上：消息滑到栏下时被材质虚化，而不是被一条线硬生生截断 */}
          <div className="absolute inset-x-0 top-0 z-20 pointer-events-none">
            <div className="pointer-events-auto">
              <ChatHeader />
            </div>
          </div>

          {/* 权限弹窗挂在消息区容器上，而不是 MessageList 内部：
              空态（当前会话还没有消息）时 MessageList 不渲染，挂在里面就弹不出来 ——
              定时任务的 shell 动作、后台任务都可能在这种时候请求授权 */}
          <div className="relative flex-1 min-h-0 flex flex-col">
            {showEmpty ? <EmptyState /> : <MessageList />}
            <PermissionDialog />
          </div>
          <MessageInput />
        </div>
      </div>

      {/* 打开时才挂载：面板靠首次渲染进入「读取中」，不用在 effect 里同步改状态 */}
      {archivedOpen && <ArchivedSessionsModal onClose={() => setArchivedOpen(false)} />}
      {diffOpen && <SessionDiffModal onClose={() => setDiffOpen(false)} />}
      {permissionsOpen && <PermissionsModal onClose={() => setPermissionsOpen(false)} />}
    </div>
  )
}
