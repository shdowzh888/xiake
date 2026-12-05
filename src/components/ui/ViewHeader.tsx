// 非聊天视图的大标题头（记忆 / 技能 / MCP / 设置）
//
// 与旧 ViewToolbar 的差别：标题从 13px 提到全站唯一的大字号，左侧配一枚类别色块，
// 层级一眼可辨；右侧动作区不变。rem 写法跟随设置页的「界面字号」。

import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

export type Tint = 'coral' | 'amber' | 'teal' | 'sky' | 'indigo' | 'violet'

interface ViewHeaderProps {
  icon: LucideIcon
  /** 类别色块：只标识「这是哪一类」，不表示状态 */
  tint: Tint
  title: string
  /** 标题下方的补充说明（路径、计数、状态点等） */
  sub?: ReactNode
  /** 右侧动作区 */
  actions?: ReactNode
}

export default function ViewHeader({ icon: Icon, tint, title, sub, actions }: ViewHeaderProps) {
  return (
    <div className="shrink-0 flex items-center justify-between gap-4 px-6 pt-5 pb-4 no-drag">
      <div className="flex items-center gap-3 min-w-0">
        <span className={`mc-tile mc-tile-lg mc-tile-${tint}`}>
          <Icon size={18} strokeWidth={1.75} />
        </span>
        <div className="min-w-0">
          <h1 className="mc-view-title truncate">{title}</h1>
          {sub && <div className="mc-view-sub truncate">{sub}</div>}
        </div>
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  )
}
