import type { InputHTMLAttributes } from 'react'

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string
  error?: string
  /** 表单密度：'underline' = 行内下划线 (旧默认)，'box' = 圆角盒装 (用在卡片内) */
  variant?: 'underline' | 'box'
}

export default function Input({ label, error, className = '', variant = 'underline', ...props }: InputProps) {
  const baseUnderline = 'w-full bg-transparent border-0 border-b px-0 py-2 text-sm placeholder:text-mc-text-muted focus:outline-none focus:ring-0 transition-colors duration-150'
  const baseBox = 'w-full bg-mc-fill border rounded-lg px-3 py-1.5 text-sm text-mc-text placeholder:text-mc-text-muted focus:outline-none transition-all duration-150 focus:bg-mc-surface focus:shadow-[0_0_0_3px_rgb(var(--accent-rgb)_/_0.14)]'

  const errorState = error
    ? variant === 'underline'
      ? 'border-mc-error/60 focus:border-mc-error text-mc-error'
      : 'border-mc-error/60 focus:border-mc-error text-mc-error'
    : variant === 'underline'
      ? 'border-mc-border focus:border-mc-accent text-mc-text'
      : 'border-mc-separator focus:border-mc-accent text-mc-text'

  return (
    <div className="space-y-1">
      {label && (
        <label className="block text-xs font-medium text-mc-text-secondary">{label}</label>
      )}
      <input
        className={`${variant === 'underline' ? baseUnderline : baseBox} ${errorState} ${className}`}
        {...props}
      />
      {error && <p className="text-xs text-mc-error">{error}</p>}
    </div>
  )
}
