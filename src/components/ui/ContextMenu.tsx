import { useEffect, useRef } from 'react'

export interface ContextMenuItem {
  label: string
  icon?: React.ReactNode
  onClick: () => void
  danger?: boolean
}

interface ContextMenuProps {
  x: number
  y: number
  items: ContextMenuItem[]
  onClose: () => void
}

export default function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handlePointer = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    // 延迟一拍再挂全局监听：右键触发菜单的那次 contextmenu 事件可能还在派发，
    // 同步挂上会被同一次事件命中，菜单刚出现就被关掉（右键盘点了没反应的根因）
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handlePointer)
      document.addEventListener('contextmenu', handlePointer)
      window.addEventListener('keydown', handleKey)
    }, 0)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('mousedown', handlePointer)
      document.removeEventListener('contextmenu', handlePointer)
      window.removeEventListener('keydown', handleKey)
    }
  }, [onClose])

  return (
    <div
      ref={ref}
      className="mc-popover mc-glass origin-top-left fixed z-50 min-w-[168px] p-1 rounded-xl shadow-mc-popover"
      style={{ left: x, top: y }}
    >
      {items.map((item, i) => (
        <button
          key={i}
          onClick={() => { item.onClick(); onClose() }}
          className={`mc-press w-full flex items-center gap-2.5 px-2.5 h-7 text-sm rounded-md cursor-pointer ${
            item.danger
              ? 'text-mc-error hover:bg-mc-error/10'
              : 'text-mc-text hover:bg-mc-hover'
          }`}
        >
          {item.icon && <span className="shrink-0 opacity-70">{item.icon}</span>}
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  )
}
