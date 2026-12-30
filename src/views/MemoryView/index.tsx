// 记忆视图 — 左侧大纲 + 右侧编辑器 + 底部状态栏 + Cmd/Ctrl+S 保存
//
// 分层：顶栏与大纲在底材层（chrome），编辑区是主内容那张「纸」（surface），
// 两者之间只靠一条发丝线分界，不画粗描边。

import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { isElectron, getAPI } from '@/lib/ipc'
import { useUIStore } from '@/stores/uiStore'
import { Brain, User, FileText } from 'lucide-react'
import ViewHeader from '@/components/ui/ViewHeader'
import StatusDot from '@/components/ui/StatusDot'
import Spinner from '@/components/ui/Spinner'

type MemoryType = 'user' | 'memory'

interface OutlineItem {
  level: number
  text: string
  lineNo: number
}

const IS_MAC = isElectron() && window.electronAPI?.platform === 'darwin'

export default function MemoryView() {
  const [activeType, setActiveType] = useState<MemoryType>('user')
  const [content, setContent] = useState('')
  const [saved, setSaved] = useState(false)
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null)
  const [loading, setLoading] = useState(() => isElectron())
  const [readError, setReadError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const activeTypeRef = useRef<MemoryType>(activeType)

  useEffect(() => {
    activeTypeRef.current = activeType
  }, [activeType])

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!isElectron()) return
    let alive = true
    getAPI().files.readMemory(activeType)
      .then((data) => {
        if (!alive) return
        setReadError(null)
        setContent(data || getDefaultContent(activeType))
        setSaved(false)
        setLastSavedAt(null)
      })
      .catch((err) => {
        if (!alive) return
        const msg = err instanceof Error ? err.message : String(err)
        console.error('[MemoryView] readMemory failed:', err)
        // 读取失败绝不用默认模板覆盖编辑器：否则用户一旦保存会把磁盘原有记忆文件破坏掉
        setReadError(`读取失败：${msg}`)
        useUIStore.getState().addToast(`读取记忆文件失败：${msg}`, 'error')
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => { alive = false }
  }, [activeType, reloadTick])

  const handleSave = useCallback(async () => {
    // 加载中或读取失败时禁止保存，避免串写另一个 Tab 文件或用模板覆盖原文件
    if (!isElectron() || loading || readError) return
    const targetType = activeType
    try {
      await getAPI().files.writeMemory(targetType, content)
      if (activeTypeRef.current !== targetType) return
      setSaved(true)
      setLastSavedAt(Date.now())
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
      savedTimerRef.current = setTimeout(() => setSaved(false), 2000)
    } catch (err) {
      useUIStore.getState().addToast(`保存失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    }
  }, [activeType, content, loading, readError])

  // Cmd+S / Ctrl+S 保存
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault()
        handleSave()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [handleSave])

  // 解析 markdown 大纲
  const outline = useMemo(() => parseOutline(content), [content])

  // 跳转到指定行（lineNo > 0 需计入上一行末尾的换行符，确保光标落在目标行开头）
  const jumpTo = useCallback((lineNo: number) => {
    const ta = textareaRef.current
    if (!ta) return
    const lines = ta.value.split('\n')
    const charPos = lineNo > 0 ? lines.slice(0, lineNo).join('\n').length + 1 : 0
    ta.focus()
    ta.setSelectionRange(charPos, charPos)
    const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 20
    ta.scrollTop = lineNo * lineHeight - 100
  }, [])

  const tabs: { type: MemoryType; icon: typeof User; label: string }[] = [
    { type: 'user', icon: User, label: 'USER.md' },
    { type: 'memory', icon: FileText, label: 'MEMORY.md' },
  ]

  const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0

  return (
    <div className="flex flex-col h-full bg-mc-chrome">
      <ViewHeader
        icon={Brain}
        tint="violet"
        title="记忆"
        sub="本地 Markdown 文件 · 内核每次启动都会读"
        actions={
          <div className="mc-segment-track flex items-center p-[2px] rounded-lg">
            {tabs.map(({ type, icon: Icon, label }) => (
              <button
                key={type}
                onClick={() => {
                  if (type === activeType) return
                  // 同步置 loading，杜绝切 Tab 后单帧内 content 仍是旧文件却允许 Ctrl+S 的窗口
                  setLoading(true)
                  setActiveType(type)
                }}
                className={`mc-press flex items-center gap-1.5 px-2.5 h-6 rounded-[6px] text-xs cursor-pointer ${
                  activeType === type
                    ? 'mc-segment-thumb text-mc-text font-medium'
                    : 'text-mc-text-muted hover:text-mc-text'
                }`}
                aria-pressed={activeType === type}
              >
                <Icon size={12} strokeWidth={1.75} />
                {label}
              </button>
            ))}
          </div>
        }
      />

      {loading ? (
        <div className="flex-1 flex items-center justify-center bg-mc-surface shadow-[inset_1px_0_0_var(--separator)]">
          <Spinner size={16} tone="muted" />
        </div>
      ) : readError ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 bg-mc-surface shadow-[inset_1px_0_0_var(--separator)] px-6 text-center">
          <p className="text-xs text-mc-error">{readError}</p>
          <p className="text-2xs text-mc-text-muted">为避免覆盖原有文件，已禁用编辑保存，请检查磁盘权限后重试。</p>
          <button
            type="button"
            onClick={() => {
              setLoading(true)
              setReadError(null)
              setReloadTick((t) => t + 1)
            }}
            className="mc-press px-3 h-7 rounded-lg text-xs border border-mc-separator text-mc-text hover:bg-mc-hover cursor-pointer"
          >
            重新读取
          </button>
        </div>
      ) : (
        <div className="flex flex-1 min-h-0">
          {/* 左侧大纲：底材层，点一行跳到对应行 */}
          {outline.length > 0 && (
            <aside className="w-52 shrink-0 overflow-y-auto px-2 py-3 space-y-0.5">
              <div className="mc-label px-2 pb-1 text-mc-text-muted">大纲</div>
              {outline.map((item, i) => (
                <button
                  key={i}
                  onClick={() => jumpTo(item.lineNo)}
                  className={`mc-press w-full text-left px-2 h-7 rounded-md truncate cursor-pointer transition-colors ${
                    item.level === 1
                      ? 'text-xs font-medium text-mc-text hover:bg-mc-hover'
                      : 'text-2xs text-mc-text-secondary hover:text-mc-text hover:bg-mc-hover'
                  }`}
                  style={{ paddingLeft: `${(item.level - 1) * 12 + 8}px` }}
                  title={item.text}
                >
                  {item.text}
                </button>
              ))}
            </aside>
          )}

          {/* 右侧编辑器：内容面 */}
          <div className="flex-1 flex flex-col min-w-0 bg-mc-surface shadow-[inset_1px_0_0_var(--separator)]">
            <textarea
              ref={textareaRef}
              value={content}
              onChange={(e) => { setContent(e.target.value); setSaved(false) }}
              className="flex-1 w-full bg-transparent px-6 py-5 text-sm text-mc-text font-mono leading-relaxed resize-none focus:outline-none"
              placeholder="输入内容..."
              spellCheck={false}
            />
            {/* 底部状态栏：数字用等宽字形，保存状态用状态点表达 */}
            <div className="shrink-0 flex items-center justify-between gap-4 px-6 h-8 border-t border-mc-separator text-2xs text-mc-text-muted tabular-nums">
              <span>{content.length} 字符 · {wordCount} 词</span>
              <span className="flex items-center gap-1.5">
                {lastSavedAt && <StatusDot tone={saved ? 'success' : 'muted'} />}
                {lastSavedAt ? `已保存 ${formatTime(lastSavedAt)}` : saved ? '已保存' : '未保存'}
              </span>
              <span>{IS_MAC ? '⌘S' : 'Ctrl+S'} 保存</span>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function parseOutline(md: string): OutlineItem[] {
  const lines = md.split('\n')
  return lines
    .map((line, i) => {
      const m = line.match(/^(#{1,3})\s+(.+)$/)
      if (!m) return null
      return { level: m[1].length, text: m[2], lineNo: i }
    })
    .filter(Boolean) as OutlineItem[]
}

function getDefaultContent(type: MemoryType): string {
  if (type === 'user') {
    return `# 用户画像\n\n用户使用中文交流。时区：CST / UTC+8。\n工具偏好：本地免费工具优先。\n工作风格：不确定时先查证不瞎猜。\n`
  }
  return `# 项目记忆\n\n## 环境\n- OS: \n- Node: \n\n## 关键事实\n- \n\n## 约束\n- \n`
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp)
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}
