// 输入框工具栏的 @ 按钮：选一个技能提及到正文里
//
// 选中后做两件事：正文插入 @name 文本，并记下这个技能；发送时把带 id 的技能作为
// 内核 PromptInput.skills 一起提交（只有 id 的技能能结构化附带，本地文件兜底的技能只有文本）。

import { useEffect, useRef, useState } from 'react'
import { AtSign, Sparkles } from 'lucide-react'
import { useSkillsStore } from '@/stores/skillsStore'
import { useUIStore } from '@/stores/uiStore'
import type { SkillInfo } from '@/lib/xiakeTypes'

export default function SkillMentionMenu({
  onPick,
  disabled,
}: {
  onPick: (skill: SkillInfo) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const skills = useSkillsStore((s) => s.skills)
  const loading = useSkillsStore((s) => s.loading)
  const loadSkills = useSkillsStore((s) => s.loadSkills)
  const setCurrentView = useUIStore((s) => s.setCurrentView)

  useEffect(() => {
    if (!open) return
    if (skills.length === 0) void loadSkills()
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, skills.length, loadSkills])

  const visible = skills.filter((s) => !s.hidden)

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        title="@ 提及技能"
        aria-label="@ 提及技能"
        className="mc-press w-7 h-7 flex items-center justify-center rounded-lg text-mc-text-muted hover:text-mc-text hover:bg-mc-hover disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
      >
        <AtSign size={16} strokeWidth={1.5} />
      </button>

      {open && (
        <div className="mc-popover origin-bottom-left absolute bottom-full left-0 mb-2 w-72 rounded-xl bg-mc-surface border border-mc-border-subtle shadow-mc-popover z-50 py-1.5">
          <div className="mc-label px-3.5 pt-2 pb-1 text-mc-text-muted">技能</div>
          {loading && visible.length === 0 ? (
            <div className="px-3.5 py-3 text-2xs text-mc-text-muted">加载中…</div>
          ) : visible.length === 0 ? (
            <div className="px-3.5 py-3 text-2xs text-mc-text-muted">
              没有可用技能。内核没连上时这里读的是本地技能目录。
            </div>
          ) : (
            <div className="max-h-64 overflow-y-auto">
              {visible.map((skill) => (
                <button
                  key={skill.id || skill.name}
                  onClick={() => {
                    setOpen(false)
                    onPick(skill)
                  }}
                  className="mx-1.5 w-[calc(100%-0.75rem)] flex flex-col items-start gap-0.5 px-2 py-1.5 rounded-lg hover:bg-mc-hover transition-colors cursor-pointer text-left"
                >
                  <span className="flex items-center gap-1.5 text-xs text-mc-text truncate max-w-full">
                    <Sparkles size={11} strokeWidth={1.75} className="shrink-0 text-mc-text-muted" />
                    {skill.name}
                    {!skill.id && (
                      <span className="text-2xs text-mc-text-muted">（仅文本）</span>
                    )}
                  </span>
                  {skill.description && (
                    <span className="text-2xs text-mc-text-muted line-clamp-2 max-w-full">
                      {skill.description}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
          <div className="mt-1 pt-1 border-t border-mc-separator">
            <button
              onClick={() => {
                setOpen(false)
                setCurrentView('skills')
              }}
              className="mx-1.5 w-[calc(100%-0.75rem)] h-7 px-2 rounded-lg text-2xs text-mc-text-secondary hover:bg-mc-hover hover:text-mc-text text-left cursor-pointer"
            >
              管理技能…
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
