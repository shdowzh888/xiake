// 宽 Sidebar — OpenClaw 风（简化导航版）
// 220px 展开态 / 52px 折叠态
// 只做导航入口 + 新会话按钮；会话列表在右侧 ConversationList
// 与标题栏同属一层底材，靠主内容纸面的发丝线分界，自己不画底色

import {
  MessageSquare,
  Brain,
  Sparkles,
  Plug,
  Settings,
  Plus,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import { useUIStore } from '@/stores/uiStore'
import { useChatStore } from '@/stores/chatStore'
import SidebarItem from './SidebarItem'
import SidebarGroups from './SidebarGroups'
import Logo from '@/components/ui/Logo'
import type { ViewId } from '@/lib/types'

const MAIN_NAV: { id: ViewId; icon: typeof MessageSquare; label: string }[] = [
  // terminal 视图依赖 fork 内核 PTY，opencode-v2 单内核下不可用，暂从导航移除
  { id: 'memory', icon: Brain, label: '记忆' },
  { id: 'skills', icon: Sparkles, label: '技能' },
  { id: 'mcp', icon: Plug, label: 'MCP' },
]

export default function Sidebar() {
  const { currentView, setCurrentView, sidebarCollapsed, toggleSidebar } = useUIStore()
  const sessions = useChatStore((s) => s.sessions)
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const setCurrentSession = useChatStore((s) => s.setCurrentSession)

  const startNewChat = () => {
    setCurrentView('chat')
    // 清空当前 session，让 ChatView 显示 EmptyState；
    // 用户发送第一条消息时 chatFlow 会自动创建真实 session。
    if (currentSessionID) {
      setCurrentSession(null)
    }
  }

  const widthClass = sidebarCollapsed ? 'w-sidebar' : 'w-sidebar-expanded'

  return (
    <aside
      className={widthClass + ' flex flex-col shrink-0 select-none transition-all duration-200'}
    >
      {/* 顶部：Logo + 标题 + 折叠按钮 —— 行高与右侧两栏的 44px 栏对齐 */}
      <div className={`h-11 shrink-0 flex items-center ${sidebarCollapsed ? 'justify-center' : 'justify-between pl-3 pr-2'}`}>
        <div className="flex items-center gap-2 min-w-0">
          <div className="mc-brand-tile w-[26px] h-[26px] rounded-lg flex items-center justify-center shrink-0">
            <Logo size={15} />
          </div>
          {!sidebarCollapsed && (
            <span className="text-sm font-semibold tracking-heading text-mc-text truncate">暇客</span>
          )}
        </div>
        {!sidebarCollapsed && (
          <button
            onClick={toggleSidebar}
            className="mc-press p-1.5 text-mc-text-muted hover:text-mc-text hover:bg-mc-hover rounded-md cursor-pointer"
            title="收起"
          >
            <ChevronLeft size={14} />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto pt-2 pb-3">
        {/* + 新会话：浮在底材上的白色按钮 */}
        <div className={(sidebarCollapsed ? 'px-[9px]' : 'px-3') + ' mb-4'}>
          <button
            onClick={startNewChat}
            className={
              'mc-press mc-quiet flex items-center justify-center gap-2 rounded-lg font-medium cursor-pointer ' +
              (sidebarCollapsed ? 'w-[34px] h-[34px]' : 'w-full h-9 px-3')
            }
            title="新建对话"
          >
            <Plus size={16} strokeWidth={2.25} className="shrink-0 text-mc-accent" />
            {!sidebarCollapsed && <span className="text-sm">新建对话</span>}
          </button>
        </div>

        {!sidebarCollapsed ? (
          <div className="space-y-4 px-3">
            {/* 聊天 */}
            <div>
              <div className="mc-label px-2.5 pb-1 text-mc-text-muted">聊天</div>
              <div className="space-y-0.5">
                <SidebarItem
                  icon={MessageSquare}
                  label="聊天"
                  active={currentView === 'chat'}
                  onClick={() => setCurrentView('chat')}
                  badge={sessions.length > 0 ? sessions.length : undefined}
                />
              </div>
            </div>

            {/* 项目：与对话列表里的「项目」共用同一份数据 */}
            <SidebarGroups />

            {/* 控制 */}
            <div>
              <div className="mc-label px-2.5 pb-1 text-mc-text-muted">控制</div>
              <div className="space-y-0.5">
                {MAIN_NAV.map((item) => (
                  <SidebarItem
                    key={item.id}
                    icon={item.icon}
                    label={item.label}
                    active={currentView === item.id}
                    onClick={() => setCurrentView(item.id)}
                  />
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1 px-2">
            <button
              onClick={toggleSidebar}
              className="mc-press p-1.5 mb-1 text-mc-text-muted hover:text-mc-text hover:bg-mc-hover rounded-md cursor-pointer"
              title="展开"
            >
              <ChevronRight size={14} />
            </button>
            <SidebarItem
              icon={MessageSquare}
              label="聊天"
              active={currentView === 'chat'}
              collapsed
              onClick={() => setCurrentView('chat')}
            />
            {MAIN_NAV.map((item) => (
              <SidebarItem
                key={item.id}
                icon={item.icon}
                label={item.label}
                active={currentView === item.id}
                collapsed
                onClick={() => setCurrentView(item.id)}
              />
            ))}
          </div>
        )}
      </div>

      <div className={(sidebarCollapsed ? 'p-2' : 'p-3') + ' space-y-1'}>
        <SidebarItem
          icon={Settings}
          label="设置"
          active={currentView === 'settings'}
          collapsed={sidebarCollapsed}
          onClick={() => setCurrentView('settings')}
        />
        {!sidebarCollapsed && (
          <div className="flex items-center gap-2 px-2.5 h-6 text-2xs tracking-caption text-mc-text-muted">
            <span className="w-1.5 h-1.5 rounded-full bg-mc-success" />
            <span className="tabular-nums">v{__APP_VERSION__}</span>
          </div>
        )}
      </div>
    </aside>
  )
}
