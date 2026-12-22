// 项目选择器 — 项目多了以后，右键菜单里平铺「移到 xxx」会溢出屏幕。
// 统一成一个可搜索的弹层：移动会话 / 新建对话 / 输入框切换项目都走这里。

import { useEffect, useMemo, useRef, useState } from 'react'
import { Folder, FolderPlus, Search, X } from 'lucide-react'
import { projectUniqueLabel, type KernelProjectEntry } from '@/stores/chatStore'

interface ProjectPickerProps {
  title: string
  projects: KernelProjectEntry[]
  /** 当前所在项目：列表中高亮，不参与选择 */
  currentDirectory?: string
  onPick: (directory: string) => void
  onAddProject?: () => void
  onClose: () => void
}

export default function ProjectPicker({
  title,
  projects,
  currentDirectory,
  onPick,
  onAddProject,
  onClose,
}: ProjectPickerProps) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const items = useMemo(() => {
    const q = query.trim().toLowerCase()
    return projects
      .filter((p) => p.exists !== false)
      .filter(
        (p) =>
          !q ||
          p.name.toLowerCase().includes(q) ||
          p.directory.toLowerCase().includes(q),
      )
  }, [projects, query])

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // 弹层开着时 projects 可能被 loadProjects 刷新变短：高亮下标越界会让 Enter / 高亮都失效，
  // 所以下标按当前列表长度夹一次（渲染期派生，不额外加 effect）
  const activeIndex = Math.min(index, Math.max(items.length - 1, 0))

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setIndex((i) => Math.min(i + 1, Math.max(items.length - 1, 0)))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setIndex((i) => Math.max(i - 1, 0))
      } else if (e.key === 'Enter') {
        if (e.isComposing || e.keyCode === 229) return
        const target = items[activeIndex]
        // 「当前」项目不可选（鼠标分支同样跳过）：选它只会触发一次冗余的 session.move
        const isCurrent = !!target && !!currentDirectory && target.directory === currentDirectory
        if (target && !isCurrent) {
          e.preventDefault()
          onPick(target.directory)
          onClose()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [items, activeIndex, onPick, onClose, currentDirectory])

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[18vh] px-4" role="dialog" aria-label={title}>
      {/* 遮罩：点空白关闭 */}
      <div className="absolute inset-0 bg-mc-overlay-scrim" onClick={onClose} />

      <div className="mc-popover mc-glass relative w-full max-w-[440px] rounded-xl shadow-mc-popover p-2">
        <div className="flex items-center gap-2 px-2 py-1.5">
          <Search size={13} strokeWidth={1.75} className="shrink-0 text-mc-text-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setIndex(0)
            }}
            placeholder={`${title}：搜索项目`}
            className="flex-1 min-w-0 bg-transparent text-sm text-mc-text placeholder:text-mc-text-muted outline-none"
          />
          <button
            onClick={onClose}
            className="shrink-0 p-1 rounded text-mc-text-muted hover:text-mc-text hover:bg-mc-hover cursor-pointer"
            aria-label="关闭"
          >
            <X size={12} />
          </button>
        </div>

        <div className="max-h-[320px] overflow-y-auto pt-1">
          {items.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-mc-text-muted">
              {projects.length === 0 ? '还没有项目，先添加一个目录' : '没有匹配的项目'}
            </p>
          ) : (
            items.map((project, i) => {
              const isCurrent = !!currentDirectory && project.directory === currentDirectory
              return (
                <button
                  key={project.directory}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => {
                    if (isCurrent) return
                    onPick(project.directory)
                    onClose()
                  }}
                  disabled={isCurrent}
                  className={`w-full flex items-center gap-2.5 px-2.5 h-9 rounded-lg text-left cursor-pointer ${
                    i === activeIndex && !isCurrent ? 'bg-mc-hover' : ''
                  } ${isCurrent ? 'opacity-50 cursor-default' : ''}`}
                  title={project.directory}
                >
                  <Folder size={13} strokeWidth={1.75} className="shrink-0 text-mc-text-muted" />
                  <span className="min-w-0 flex-1 text-sm text-mc-text truncate">
                    {projectUniqueLabel(project, projects)}
                  </span>
                  {isCurrent ? (
                    <span className="shrink-0 text-2xs text-mc-text-muted">当前</span>
                  ) : (
                    <span className="shrink-0 max-w-[45%] text-2xs text-mc-text-muted truncate opacity-70">
                      {project.directory}
                    </span>
                  )}
                </button>
              )
            })
          )}
        </div>

        {onAddProject && (
          <div className="mt-1 border-t border-mc-separator pt-1">
            <button
              onClick={() => {
                onAddProject()
                onClose()
              }}
              className="w-full flex items-center gap-2.5 px-2.5 h-8 rounded-lg text-sm text-mc-text-secondary hover:text-mc-text hover:bg-mc-hover cursor-pointer"
            >
              <FolderPlus size={13} strokeWidth={1.75} className="shrink-0 text-mc-text-muted" />
              添加项目…
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
