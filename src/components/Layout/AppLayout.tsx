import type { ReactNode } from 'react'
import Sidebar from '@/components/Sidebar'
import AppHeader from './AppHeader'
import CommandPalette from './CommandPalette'
import { useAppearanceStore } from '@/stores/appearanceStore'

interface AppLayoutProps {
  children: ReactNode
}

export default function AppLayout({ children }: AppLayoutProps) {
  // 图标轨可在「设置 → 外观 → 侧边栏」里关掉；关掉后仍可用命令面板进设置
  const sidebarVisible = useAppearanceStore((s) => s.sidebarVisible)
  return (
    <div className="flex flex-col h-screen mc-ambient text-mc-text overflow-hidden">
      <AppHeader />
      <div className="flex flex-1 min-h-0">
        {sidebarVisible && <Sidebar />}
        {/* 主内容是一张压在底材上的「纸」：靠顶部 / 左侧的发丝线与侧栏、标题栏分界 */}
        <main className="flex-1 flex flex-col min-w-0 overflow-hidden bg-mc-surface shadow-[inset_1px_1px_0_var(--separator)]">
          {children}
        </main>
      </div>
      <CommandPalette />
    </div>
  )
}
