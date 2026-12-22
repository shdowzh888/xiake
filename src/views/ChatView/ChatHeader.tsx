// 聊天顶栏 — 面包屑 + 状态徽标 + 对话列表折叠按钮
// 模型选择器已移到 MessageInput 底部工具栏
//
// 顶栏浮在消息区之上：平时与内容面同色、无边线；内容滚离顶部后才浮出一条底边线（滚动边缘效果）

import { useChatStore, selectors } from '@/stores/chatStore'
import { useUIStore } from '@/stores/uiStore'
import { useAppearanceStore } from '@/stores/appearanceStore'
import { PanelLeft, ChevronRight } from 'lucide-react'
import StatusDot from '@/components/ui/StatusDot'

export default function ChatHeader() {
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const sessions = useChatStore((s) => s.sessions)
  const sessionStatus = useChatStore((s) => currentSessionID ? s.sessionStatus[currentSessionID] : undefined)
  const serverConnected = useChatStore(selectors.serverConnected)
  const isAgentMode = useChatStore(selectors.isAgentMode)
  const conversationListOpen = useUIStore((s) => s.conversationListOpen)
  const convListVisible = useAppearanceStore((s) => s.convListVisible)
  const chatScrolled = useUIStore((s) => s.chatScrolled)
  const { toggleConversationList } = useUIStore()

  const currentSession = sessions.find((s) => s.id === currentSessionID)
  const isBusy = sessionStatus?.type === 'busy'

  return (
    <div
      className={`flex items-center justify-between pl-3 pr-4 h-11 bg-mc-material-bar backdrop-blur-xl backdrop-saturate-150 no-drag transition-[box-shadow] duration-200 ${
        chatScrolled ? 'shadow-[inset_0_-1px_0_var(--separator)]' : ''
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        {convListVisible && !conversationListOpen && (
          <button onClick={toggleConversationList} className="mc-press p-1.5 -ml-1.5 text-mc-text-muted hover:text-mc-text hover:bg-mc-hover rounded-md cursor-pointer" title="展开对话列表">
            <PanelLeft size={14} strokeWidth={1.5} />
          </button>
        )}

        <nav className="flex items-center gap-1 text-sm min-w-0">
          <span className="text-mc-text-muted shrink-0">聊天</span>
          {currentSession && (
            <>
              <ChevronRight size={12} className="text-mc-text-muted/70 shrink-0" />
              <span className="text-mc-text font-medium truncate max-w-[280px]">{currentSession.title || '无标题'}</span>
            </>
          )}
          {!currentSession && <span className="text-mc-text-secondary">新对话</span>}
        </nav>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {isBusy ? (
          <span className="flex items-center gap-1.5 h-6 px-2.5 rounded-full bg-mc-accent/10 text-2xs font-medium text-mc-accent">
            <StatusDot tone="brand" pulse />
            执行中
          </span>
        ) : (
          <span
            className="flex items-center gap-1.5 h-6 px-2.5 rounded-full bg-mc-fill text-2xs text-mc-text-secondary"
            title={isAgentMode ? 'Agent 模式：工具调用 / 文件操作 / 权限管理 均可用' : serverConnected ? 'Agent 内核已连接，正在就绪' : '离线模式：无 Agent 能力'}
          >
            <StatusDot
              tone={isAgentMode ? 'success' : serverConnected ? 'brand' : 'warning'}
              pulse={!isAgentMode && serverConnected}
            />
            {isAgentMode ? 'Agent' : serverConnected ? '准备中' : '离线'}
          </span>
        )}
      </div>
    </div>
  )
}
