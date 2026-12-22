// 图标轨 — 常驻 52px 导航（B 方案）
// 只做视图入口 + 新会话；会话、项目全部在右侧 ConversationList
// 工具提示由 SidebarItem 的 collapsed 模式提供

import {
  MessageSquare,
  Brain,
  Sparkles,
  Plug,
  Settings,
  Plus,
  Clock,
} from 'lucide-react'
import { useUIStore } from '@/stores/uiStore'
import { useChatStore } from '@/stores/chatStore'
import SidebarItem from './SidebarItem'
import Logo from '@/components/ui/Logo'
import type { ViewId } from '@/lib/types'

const MAIN_NAV: { id: ViewId; icon: typeof MessageSquare; label: string }[] = [
  // 终端视图未上线，暂从导航移除：内核已有 pty / persistentPty，但打包脚本把 @lydell/node-pty
  // stub 掉了，进程内宿主调 pty.* 必然失败 —— 前置任务见 FEATURE-GAP-PLAN.md 附录 E
  { id: 'memory', icon: Brain, label: '记忆' },
  { id: 'skills', icon: Sparkles, label: '技能' },
  { id: 'mcp', icon: Plug, label: 'MCP' },
]

export default function Sidebar() {
  const { currentView, setCurrentView } = useUIStore()
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const setCurrentSession = useChatStore((s) => s.setCurrentSession)

  const startNewChat = () => {
    setCurrentView('chat')
    // 清空当前 session，让 ChatView 显示 EmptyState；
    // 用户发送第一条消息时 chatFlow 会自动创建真实 session。
    if (currentSessionID) {
      setCurrentSession(null)
    }
    // 走 store 状态而非同步自定义事件：从非聊天页点 + 时 ConversationList 尚未挂载，挂载后会消费该标记弹出项目选择
    useUIStore.getState().requestNewChatPicker()
  }

  return (
    <aside className="w-sidebar flex flex-col shrink-0 select-none">
      {/* 顶部 Logo 行 —— 与右侧两栏的 44px 栏对齐 */}
      <div className="h-11 shrink-0 flex items-center justify-center">
        <div className="mc-brand-tile w-[26px] h-[26px] rounded-lg flex items-center justify-center">
          <Logo size={15} />
        </div>
      </div>

      <div className="flex-1 min-h-0 flex flex-col items-center gap-1 px-2 pt-1">
        {/* 新建对话：图标轨里唯一的高亮动作 */}
        <button
          onClick={startNewChat}
          className="mc-press mc-quiet w-[34px] h-[34px] mb-1 flex items-center justify-center rounded-lg cursor-pointer"
          title="新建对话"
        >
          <Plus size={16} strokeWidth={2.25} className="text-mc-accent" />
        </button>

        <SidebarItem
          icon={MessageSquare}
          label="聊天"
          active={currentView === 'chat'}
          collapsed
          onClick={() => setCurrentView('chat')}
        />
        <SidebarItem
          icon={Clock}
          label="定时任务"
          active={currentView === 'automations'}
          collapsed
          onClick={() => setCurrentView('automations')}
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

      <div className="p-2 flex flex-col items-center gap-1">
        <SidebarItem
          icon={Settings}
          label="设置"
          active={currentView === 'settings'}
          collapsed
          onClick={() => setCurrentView('settings')}
        />
        <span
          className="w-1.5 h-1.5 rounded-full bg-mc-success mt-1"
          title={`v${__APP_VERSION__}`}
        />
      </div>
    </aside>
  )
}
