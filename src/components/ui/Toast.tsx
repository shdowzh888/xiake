import { useUIStore } from '@/stores/uiStore'
import { X, CheckCircle, AlertCircle, Info } from 'lucide-react'

const icons = {
  success: CheckCircle,
  error: AlertCircle,
  info: Info,
}

// 图标按类型着色，不再另画一个色点
const colors = {
  success: 'text-mc-success',
  error: 'text-mc-error',
  info: 'text-mc-text-secondary',
}

// 提示从右上角出现（标题栏下方）：不遮挡底部的输入框和发送按钮
export default function Toast() {
  const { toasts, removeToast } = useUIStore()

  if (toasts.length === 0) return null

  return (
    <div className="fixed top-[52px] right-3 z-[100] flex flex-col items-end gap-2">
      {toasts.map((toast) => {
        const Icon = icons[toast.type]
        return (
          <div
            key={toast.id}
            className="mc-popover mc-glass origin-top-right flex items-start gap-2.5 pl-3.5 pr-2 py-2.5 rounded-2xl shadow-mc-popover min-w-[240px] max-w-[360px]"
          >
            <Icon size={15} strokeWidth={1.75} className={`mt-px flex-shrink-0 ${colors[toast.type]}`} />
            <span className="text-xs text-mc-text flex-1 leading-relaxed">{toast.message}</span>
            <button
              onClick={() => removeToast(toast.id)}
              className="mc-press flex-shrink-0 p-1 -mr-0.5 rounded-md text-mc-text-muted hover:text-mc-text hover:bg-mc-hover cursor-pointer"
              aria-label="关闭"
            >
              <X size={12} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
