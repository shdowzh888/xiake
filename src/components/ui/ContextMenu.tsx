import { useEffect, useLayoutEffect, useRef, useState } from 'react'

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
  const [pos, setPos] = useState({ left: x, top: y })

  // 视口边界夹紧：贴近窗口底部/右侧右键时菜单不被裁剪，底部的「删除」等项始终可点
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const pad = 8
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad)
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad)
    const left = Math.min(Math.max(pad, x), maxLeft)
    const top = Math.min(Math.max(pad, y), maxTop)
    setPos({ left, top })
  }, [x, y, items.length])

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
      style={{ left: pos.left, top: pos.top }}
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
