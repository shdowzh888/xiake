// 项目名称输入 — 侧栏「项目」区与对话列表「项目」区共用
//
// 失焦即放弃：确认只认 Enter，避免点别的控件时误建项目

import { useEffect, useRef, useState } from 'react'
import { FolderPlus } from 'lucide-react'

export default function NewFolderInput({
  onSubmit,
  onCancel,
}: {
  onSubmit: (name: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const done = useRef(false)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const submit = () => {
    if (done.current) return
    const name = value.trim()
    if (!name) {
      done.current = true
      onCancel()
      return
    }
    done.current = true
    onSubmit(name)
  }

  return (
    <div className="flex items-center gap-2 mx-2 px-2 h-8">
      <FolderPlus size={12} strokeWidth={1.5} className="shrink-0 text-mc-text-muted" />
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            submit()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            done.current = true
            onCancel()
          }
        }}
        onBlur={() => {
          done.current = true
          onCancel()
        }}
        placeholder="项目名称"
        className="flex-1 min-w-0 h-7 px-2 text-xs bg-mc-fill border border-transparent focus:bg-mc-surface focus:border-mc-border-subtle rounded-lg text-mc-text placeholder:text-mc-text-muted outline-none"
      />
    </div>
  )
}
