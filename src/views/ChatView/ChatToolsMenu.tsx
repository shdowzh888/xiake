// 会话工具菜单 — 输入框工具栏上的可见入口
//
// 内核能力（切换 Agent、运行内置命令、压缩上下文、分叉会话）此前只藏在 ⌘K 命令面板里，
// 界面上没有按钮，等于没有入口。这里给它们一个常驻菜单：
// 需要挑具体条目（哪个 Agent / 哪条命令）的，转交命令面板的对应二级列表。

import { useEffect, useRef, useState } from 'react'
import {
  MoreHorizontal, Bot, Terminal, Minimize2, GitBranch, Cpu, Settings, Wrench, Sparkles, Brain, Search,
  FileDiff, ShieldCheck, Archive,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useChatStore } from '@/stores/chatStore'
import { useUIStore } from '@/stores/uiStore'
import { getEngine } from '@/lib/engine'
import { openCommandPalette } from '@/components/Layout/CommandPalette'
import { goProviderSettings, openModelPicker, openSessionDiff, openPermissions } from '@/lib/guides'

const KBD = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent) ? '⌘K' : 'Ctrl K'

interface ToolRow {
  key: string
  label: string
  hint?: string
  icon: LucideIcon
  onClick: () => void | Promise<void>
}

export default function ChatToolsMenu() {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const addToast = useUIStore((s) => s.addToast)

  useEffect(() => {
    if (!open) return
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [open])

  const goView = (view: 'memory' | 'skills' | 'mcp') => {
    useUIStore.getState().setCurrentView(view)
  }

  const compact = async () => {
    if (!currentSessionID) return addToast('先打开一个会话', 'error')
    useChatStore.setState((s) => ({
      sessionStatus: { ...s.sessionStatus, [currentSessionID]: { type: 'busy' as const } },
    }))
    const r = await getEngine().compactSession(currentSessionID)
    addToast(r.ok ? '已请求压缩上下文' : `压缩失败：${r.error}`, r.ok ? 'success' : 'error')
  }

  const fork = async () => {
    if (!currentSessionID) return addToast('先打开一个会话', 'error')
    const r = await getEngine().forkSession(currentSessionID)
    if (!r.ok) return addToast(`分叉失败：${r.error}`, 'error')
    await useChatStore.getState().loadSessions()
    addToast('已分叉出新会话', 'success')
  }

  const archive = async () => {
    if (!currentSessionID) return addToast('先打开一个会话', 'error')
    const ok = await useChatStore.getState().setSessionArchived(currentSessionID, true)
    addToast(ok ? '已归档，可在「已归档的对话」里找回' : '归档失败', ok ? 'success' : 'error')
  }

  const groups: { label: string; rows: ToolRow[] }[] = [
    {
      label: '本会话',
      rows: [
        { key: 'compact', label: '压缩上下文', hint: currentSessionID ? undefined : '需先打开会话', icon: Minimize2, onClick: compact },
        { key: 'fork', label: '分叉会话', hint: currentSessionID ? undefined : '需先打开会话', icon: GitBranch, onClick: fork },
        { key: 'diff', label: '查看改动（diff）', hint: currentSessionID ? undefined : '需先打开会话', icon: FileDiff, onClick: () => openSessionDiff() },
        { key: 'permissions', label: '权限与授权…', icon: ShieldCheck, onClick: () => openPermissions() },
        { key: 'archive', label: '归档会话', hint: currentSessionID ? undefined : '需先打开会话', icon: Archive, onClick: archive },
      ],
    },
    {
      label: '内核能力',
      rows: [
        { key: 'model', label: '切换模型', icon: Cpu, onClick: () => openModelPicker() },
        { key: 'agent', label: '切换 Agent…', icon: Bot, onClick: () => openCommandPalette('agent') },
        { key: 'command', label: '运行内核命令…', icon: Terminal, onClick: () => openCommandPalette('command') },
      ],
    },
    {
      label: '配置',
      rows: [
        { key: 'providers', label: 'Provider 与账号', icon: Settings, onClick: () => goProviderSettings() },
        { key: 'mcp', label: 'MCP 服务器', icon: Wrench, onClick: () => goView('mcp') },
        { key: 'skills', label: '技能', icon: Sparkles, onClick: () => goView('skills') },
        { key: 'memory', label: '记忆', icon: Brain, onClick: () => goView('memory') },
        { key: 'palette', label: '命令面板', hint: KBD, icon: Search, onClick: () => openCommandPalette() },
      ],
    },
  ]

  const activate = (row: ToolRow) => {
    setOpen(false)
    void Promise.resolve(row.onClick()).catch((e) => addToast(String(e?.message || e), 'error'))
  }

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((v) => !v)}
        title="会话工具与设置"
        className="mc-press w-7 h-7 flex items-center justify-center rounded-lg text-mc-text-muted hover:text-mc-text hover:bg-mc-hover cursor-pointer"
      >
        <MoreHorizontal size={16} strokeWidth={1.5} />
      </button>

      {open && (
        <div className="mc-popover origin-bottom-left absolute bottom-full left-0 mb-2 w-60 rounded-xl bg-mc-surface border border-mc-border-subtle shadow-mc-popover z-50 py-1.5">
          {groups.map((g) => (
            <div key={g.label}>
              <div className="mc-label px-3.5 pt-2.5 pb-1 text-mc-text-muted">{g.label}</div>
              {g.rows.map((row) => {
                const Icon = row.icon
                return (
                  <button
                    key={row.key}
                    onClick={() => activate(row)}
                    className="mx-1.5 w-[calc(100%-0.75rem)] flex items-center gap-2 px-2 h-8 rounded-lg text-xs text-mc-text-secondary hover:bg-mc-hover hover:text-mc-text transition-colors cursor-pointer"
                  >
                    <span className="w-4 shrink-0 flex justify-center">
                      <Icon size={13} strokeWidth={1.75} />
                    </span>
                    <span className="flex-1 text-left truncate">{row.label}</span>
                    {row.hint && <span className="shrink-0 text-2xs text-mc-text-muted">{row.hint}</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
