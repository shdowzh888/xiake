// Sidebar 项 — 展开态（220px）/ 折叠态（52px）双模式
// 选中态只靠一层淡色填充 + 文字加重表达，不再画左侧色条

import type { LucideIcon } from 'lucide-react'

interface SidebarItemProps {
  icon: LucideIcon
  label: string
  active?: boolean
  collapsed?: boolean
  onClick: () => void
  badge?: string | number
  disabled?: boolean
}

export default function SidebarItem({
  icon: Icon,
  label,
  active,
  collapsed,
  onClick,
  badge,
  disabled,
}: SidebarItemProps) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={collapsed ? label : undefined}
      className={`
        group relative flex items-center rounded-lg mc-press
        ${collapsed ? 'w-9 h-9 justify-center' : 'w-full h-8 px-2.5 gap-2.5'}
        ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}
        ${active
          ? 'bg-mc-bg-active text-mc-text font-medium'
          : 'text-mc-text-secondary hover:text-mc-text hover:bg-mc-hover'
        }
      `}
    >
      <Icon size={16} strokeWidth={active ? 1.75 : 1.5} className={`shrink-0 ${active ? 'text-mc-brand-text' : ''}`} />
      {!collapsed && <span className="text-sm flex-1 text-left truncate">{label}</span>}
      {!collapsed && badge !== undefined && (
        <span
          className={`min-w-[18px] h-[18px] px-1.5 flex items-center justify-center rounded-full text-2xs font-medium tabular-nums ${
            active ? 'bg-mc-brand/15 text-mc-brand-text' : 'bg-mc-fill text-mc-text-muted'
          }`}
        >
          {badge}
        </span>
      )}
      {collapsed && (
        <span className="absolute left-full top-1/2 -translate-y-1/2 ml-2 px-2 py-1 bg-mc-surface text-mc-text text-xs rounded-lg opacity-0 scale-95 group-hover:opacity-100 group-hover:scale-100 origin-left transition-[opacity,transform] duration-150 pointer-events-none whitespace-nowrap z-50 shadow-mc-popover">
          {label}
        </span>
      )}
    </button>
  )
}
