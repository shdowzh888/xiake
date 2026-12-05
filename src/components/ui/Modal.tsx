import type { ReactNode } from 'react'
import { X } from 'lucide-react'

interface ModalProps {
  open: boolean
  onClose: () => void
  title?: string
  children: ReactNode
  width?: string
}

export default function Modal({ open, onClose, title, children, width = 'max-w-md' }: ModalProps) {
  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center animate-fade-in" role="dialog" aria-modal="true">
      {/* Backdrop — 压暗 + 模糊，把注意力收束到弹窗 */}
      <div
        className="absolute inset-0 bg-black/40 backdrop-blur-[6px]"
        onClick={onClose}
      />
      {/* Content */}
      <div className={`relative ${width} w-full mx-4 bg-mc-surface rounded-2xl shadow-mc-popover animate-modal-in max-h-[85vh] overflow-hidden flex flex-col`}>
        {title && (
          <div className="shrink-0 flex items-center justify-between pl-5 pr-3 py-2.5 border-b border-mc-separator">
            <h2 className="text-sm font-semibold tracking-heading text-mc-text">{title}</h2>
            <button
              onClick={onClose}
              className="mc-press p-1.5 text-mc-text-muted hover:text-mc-text hover:bg-mc-hover rounded-md cursor-pointer"
              aria-label="关闭"
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          </div>
        )}
        <div className="p-5 overflow-y-auto">{children}</div>
      </div>
    </div>
  )
}
