// 会话工具菜单 — 输入框工具栏上的可见入口
//
// 内核能力（切换 Agent、运行内置命令、压缩上下文、分叉会话）此前只藏在 ⌘K 命令面板里，
// 界面上没有按钮，等于没有入口。这里给它们一个常驻菜单：
// 需要挑具体条目（哪个 Agent / 哪条命令）的，转交命令面板的对应二级列表。

import { useEffect, useRef, useState } from 'react'
import {
  MoreHorizontal, Bot, Terminal, Minimize2, GitBranch, Cpu, Settings, Wrench, Sparkles, Brain, Search,
  FileDiff, ShieldCheck, Archive, Inbox, ImagePlus,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useChatStore } from '@/stores/chatStore'
import { isEphemeralSessionId } from '@/stores/chatFlow'
import { useUIStore } from '@/stores/uiStore'
import { getEngine } from '@/lib/engine'
import { openCommandPalette } from '@/components/Layout/commandPaletteEvents'
import JobsDrawer from '@/components/ChatView/JobsDrawer'
import ImageGenDialog from '@/components/ChatView/ImageGenDialog'
import { useJobsStore } from '@/stores/jobsStore'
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
  // 后台任务抽屉 / 图片生成对话框：入口在菜单里，开合状态挂在本组件
  const [jobsOpen, setJobsOpen] = useState(false)
  const [imageOpen, setImageOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const addToast = useUIStore((s) => s.addToast)
  // 进行中的后台任务数：菜单里给个实时提示（store 已挂着 job.updated 订阅）
  const runningJobs = useJobsStore((s) => s.jobs.filter((j) => j.status === 'running').length)
  const loadJobs = useJobsStore((s) => s.load)

  // 静默拉一次：既让「进行中」计数准，也给桌面通知建立对比基线（否则首次快照会误报历史任务）
  useEffect(() => {
    void loadJobs(true)
  }, [loadJobs])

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
    if (isEphemeralSessionId(currentSessionID)) return addToast('离线临时对话不支持压缩上下文', 'error')
    const sid = currentSessionID
    const setStatus = (type: 'busy' | 'idle') =>
      useChatStore.setState((s) => ({ sessionStatus: { ...s.sessionStatus, [sid]: { type } } }))
    setStatus('busy')
    try {
      const r = await getEngine().compactSession(sid)
      if (!r.ok) {
        // 失败不会有内核事件来收尾：不主动置空闲的话，界面会永远停在「执行中」
        setStatus('idle')
        addToast(`压缩失败：${r.error}`, 'error')
        return
      }
      addToast('已请求压缩上下文', 'success')
    } catch (e) {
      setStatus('idle')
      addToast(`压缩失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  const fork = async () => {
    if (!currentSessionID) return addToast('先打开一个会话', 'error')
    if (isEphemeralSessionId(currentSessionID)) return addToast('离线临时对话不支持分叉', 'error')
    const r = await getEngine().forkSession(currentSessionID)
    if (!r.ok) return addToast(`分叉失败：${r.error}`, 'error')
    await useChatStore.getState().loadSessions()
    addToast('已分叉出新会话', 'success')
  }

  const archive = async () => {
    if (!currentSessionID) return addToast('先打开一个会话', 'error')
    if (isEphemeralSessionId(currentSessionID)) return addToast('离线临时对话不支持归档', 'error')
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
        {
          key: 'jobs',
          label: '后台任务…',
          hint: runningJobs > 0 ? `${runningJobs} 个进行中` : undefined,
          icon: Inbox,
          onClick: () => setJobsOpen(true),
        },
      ],
    },
    {
      label: '内核能力',
      rows: [
        { key: 'model', label: '切换模型', icon: Cpu, onClick: () => openModelPicker() },
        { key: 'agent', label: '切换 Agent…', icon: Bot, onClick: () => openCommandPalette('agent') },
        { key: 'command', label: '运行内核命令…', icon: Terminal, onClick: () => openCommandPalette('command') },
        { key: 'image', label: '生成图片…', icon: ImagePlus, onClick: () => setImageOpen(true) },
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

      {/* 两个面板本体：打开时才挂载（各自管自己的数据与退订）*/}
      {jobsOpen && <JobsDrawer onClose={() => setJobsOpen(false)} />}
      {imageOpen && <ImageGenDialog open onClose={() => setImageOpen(false)} />}
    </div>
  )
}
