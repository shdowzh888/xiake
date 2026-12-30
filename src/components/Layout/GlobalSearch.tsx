// 标题栏搜索条 — 只是命令面板的入口：点它或按 ⌘K / Ctrl+K 都唤醒同一个面板
// （搜索与命令合一，避免标题栏和快捷键各有一套逻辑）

import { Search } from 'lucide-react'
import { openCommandPalette } from './commandPaletteEvents'

// 快捷键角标：mac 显示 ⌘K，其余平台显示 Ctrl K
const KBD = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent) ? '⌘K' : 'Ctrl K'

export default function GlobalSearch() {
  return (
    <button
      onClick={() => openCommandPalette()}
      title="搜索与命令"
      className="mc-press flex items-center gap-2 w-full px-3 h-8 rounded-lg bg-mc-fill hover:bg-mc-hover transition-colors cursor-pointer text-left"
    >
      <Search size={14} strokeWidth={1.75} className="text-mc-text-muted shrink-0" />
      <span className="flex-1 min-w-0 text-xs text-mc-text-muted truncate">搜索或输入命令…</span>
      <span className="shrink-0 text-2xs text-mc-text-muted px-1.5 py-px rounded border border-mc-separator">
        {KBD}
      </span>
    </button>
  )
}
