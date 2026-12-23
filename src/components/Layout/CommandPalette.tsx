// 命令面板 — ⌘K / Ctrl+K 唤醒：搜索与命令合一
//
// 内核里能用的能力（模型目录、Agent、内置命令、压缩 / 分叉会话）在这里统一给出入口：
// 根列表只放高频动作与二级入口（切换模型 / Agent / 运行内核命令），输入关键词后
// 额外搜出会话、技能与设置项。二级列表用 subpage 承载，Esc / 退格返回根列表。

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Search, Plus, Minimize2, GitBranch, Bot, Terminal, MessageSquare, Sparkles,
  Settings, Sun, Moon, Monitor, Cpu, ChevronRight, ChevronLeft, Brain, Wrench, Palette, Clock, ShieldCheck, Gauge,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useChatStore } from '@/stores/chatStore'
import { isEphemeralSessionId } from '@/stores/chatFlow'
import { useSkillsStore } from '@/stores/skillsStore'
import { useUIStore, type SettingsTab } from '@/stores/uiStore'
import { useThemeStore, type ThemeId } from '@/stores/themeStore'
import { getEngine } from '@/lib/engine'
import { isFreeTierModel } from '@/lib/freeModelState'
import type { KernelAgentInfo, KernelCommandInfo, KernelModelInfo } from '@/lib/xiakeTypes'
import type { ViewId } from '@/lib/types'

export const PALETTE_OPEN_EVENT = 'xiake:open-palette'

/** 标题栏的搜索条也走这里唤醒面板，保证只有一个人口 */
export type PaletteDrill = 'model' | 'agent' | 'command'

/** drill：直接打开某个二级列表（工具菜单里的「切换 Agent…」等）；不传就是根列表 */
export function openCommandPalette(drill?: PaletteDrill) {
  const detail = typeof drill === 'string' ? { drill } : undefined
  window.dispatchEvent(new CustomEvent(PALETTE_OPEN_EVENT, { detail }))
}

const KBD = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent) ? '⌘K' : 'Ctrl K'

interface PaletteItem {
  id: string
  group: string
  label: string
  hint?: string
  badge?: string
  keywords?: string
  icon: LucideIcon
  tint: string
  /** 根列表空查询时是否展示 */
  pinned?: boolean
  /** 选中后进入二级列表而不是执行 */
  drill?: PaletteDrill
  run?: () => void | Promise<void>
}

export default function CommandPalette() {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  // 子页只存类型键，列表内容从最新 modelItems / agentItems / commandItems 实时派生，后台刷新自动生效
  const [subpageKind, setSubpageKind] = useState<PaletteDrill | null>(null)
  const [models, setModels] = useState<KernelModelInfo[]>([])
  const [agents, setAgents] = useState<KernelAgentInfo[]>([])
  const [commands, setCommands] = useState<KernelCommandInfo[]>([])
  const [catalogLoaded, setCatalogLoaded] = useState(false)
  const [pendingDrill, setPendingDrill] = useState<PaletteDrill | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const sessions = useChatStore((s) => s.sessions)
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const skills = useSkillsStore((s) => s.skills)
  const loadSkills = useSkillsStore((s) => s.loadSkills)

  const close = () => {
    setOpen(false)
    setQuery('')
    setSubpageKind(null)
    setPendingDrill(null)
    setIndex(0)
  }

  // 全局 ⌘K / Ctrl+K 与标题栏唤醒事件
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((v) => {
          if (v) { setQuery(''); setSubpageKind(null); setPendingDrill(null); setIndex(0) }
          return !v
        })
      }
    }
    const onOpen = (e: Event) => {
      const drill = (e as CustomEvent)?.detail?.drill
      setOpen(true); setQuery(''); setSubpageKind(null); setIndex(0)
      setPendingDrill(typeof drill === 'string' ? (drill as PaletteDrill) : null)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener(PALETTE_OPEN_EVENT, onOpen)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener(PALETTE_OPEN_EVENT, onOpen)
    }
  }, [])

  // 仅打开态处理 Escape：IME 组字时放行给输入法；在子页时先退回根列表（与底部「Esc 返回」提示一致），在根列表时才关闭
  useEffect(() => {
    if (!open) return
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return
      e.preventDefault()
      if (subpageKind) {
        setSubpageKind(null)
        setQuery('')
        setIndex(0)
      } else {
        setOpen(false)
        setQuery('')
        setPendingDrill(null)
        setIndex(0)
      }
    }
    window.addEventListener('keydown', onEsc)
    return () => window.removeEventListener('keydown', onEsc)
  }, [open, subpageKind])

  // 每次打开刷新内核目录（避免内核未就绪时首次打开锁死空列表，也确保新增 Agent/命令立即可见）
  useEffect(() => {
    if (!open) return
    let alive = true
    setCatalogLoaded(false)
    inputRef.current?.focus()
    loadSkills()
    const engine = getEngine()
    Promise.all([
      engine.listModels().catch(() => null),
      engine.listKernelAgents().catch(() => null),
      engine.listCommands().catch(() => null),
    ]).then(([m, a, c]) => {
      if (!alive) return
      if (m) setModels(m)
      if (a) setAgents(a)
      if (c) setCommands(c)
      setCatalogLoaded(true)
    })
    return () => { alive = false }
  }, [open, loadSkills])

  const toast = (message: string, type: 'success' | 'error' | 'info' = 'info') =>
    useUIStore.getState().addToast(message, type)

  const goView = (view: ViewId, tab?: SettingsTab) => {
    const ui = useUIStore.getState()
    if (tab) ui.setSettingsTab(tab)
    ui.setCurrentView(view)
  }

  const setBusy = (sessionID: string) =>
    useChatStore.setState((s) => ({ sessionStatus: { ...s.sessionStatus, [sessionID]: { type: 'busy' as const } } }))
  const setIdle = (sessionID: string) =>
    useChatStore.setState((s) => ({ sessionStatus: { ...s.sessionStatus, [sessionID]: { type: 'idle' as const } } }))

  const modelItems: PaletteItem[] = useMemo(
    () =>
      models
        .filter((m) => m?.id && m.enabled !== false)
        // 免费的排前面：开箱即用的那一批不该埋在收费模型中间
        .slice()
        .sort((a, b) => Number(isFreeTierModel(b.providerID, b.cost)) - Number(isFreeTierModel(a.providerID, a.cost)))
        .map((m) => ({
          id: `model:${m.providerID}/${m.id}`,
          group: '模型',
          label: m.name || m.id,
          hint: m.providerID,
          badge: isFreeTierModel(m.providerID, m.cost) ? '免费' : undefined,
          keywords: `${m.providerID} ${m.id} model 模型`,
          icon: Cpu,
          tint: 'mc-tile-sky',
          run: () => {
            useChatStore.getState().setModel(m.providerID, m.id)
            toast(`已切换模型：${m.name || m.id}`, 'success')
          },
        })),
    [models]
  )

  const agentItems: PaletteItem[] = useMemo(
    () =>
      agents
        .filter((a) => !a.hidden && a.mode !== 'subagent')
        .map((a) => ({
          id: `agent:${a.name}`,
          group: 'Agent',
          label: a.name,
          hint: a.description,
          keywords: `agent ${a.name} 智能体`,
          icon: Bot,
          tint: 'mc-tile-indigo',
          run: async () => {
            if (!currentSessionID) return toast('先打开一个会话再切换 Agent', 'error')
            if (isEphemeralSessionId(currentSessionID)) return toast('离线临时对话不支持切换 Agent', 'error')
            const r = await getEngine().switchAgent(currentSessionID, a.name)
            toast(r.ok ? `已切换 Agent：${a.name}` : `切换失败：${r.error}`, r.ok ? 'success' : 'error')
          },
        })),
    [agents, currentSessionID]
  )

  const commandItems: PaletteItem[] = useMemo(
    () =>
      commands.map((c) => ({
        id: `cmd:${c.name}`,
        group: '内核命令',
        label: `/${c.name}`,
        hint: c.description,
        keywords: `command 命令 ${c.name} ${c.description || ''}`,
        icon: Terminal,
        tint: 'mc-tile-amber',
        run: async () => {
          if (!currentSessionID) return toast('先打开一个会话再运行命令', 'error')
          if (isEphemeralSessionId(currentSessionID)) return toast('离线临时对话不支持运行内核命令', 'error')
          setBusy(currentSessionID)
          try {
            const r = await getEngine().runCommand(currentSessionID, c.name, '')
            if (!r.ok) {
              // 命令没起来就不会有内核事件收尾：失败时把忙态恢复，别让界面永远卡在「执行中」
              setIdle(currentSessionID)
              toast(`命令失败：${r.error}`, 'error')
            }
          } catch (e) {
            setIdle(currentSessionID)
            toast(`命令失败：${e instanceof Error ? e.message : String(e)}`, 'error')
          }
        },
      })),
    [commands, currentSessionID]
  )

  // 带 drill 打开时：目录有条目立刻进子页；加载完成后即使为空也进入子页（显示「暂无可用项」而非静默停在根列表）
  useEffect(() => {
    if (!open || !pendingDrill) return
    const count =
      pendingDrill === 'model'
        ? modelItems.length
        : pendingDrill === 'agent'
          ? agentItems.length
          : commandItems.length
    if (count === 0 && !catalogLoaded) return
    setSubpageKind(pendingDrill)
    setPendingDrill(null)
  }, [open, pendingDrill, catalogLoaded, modelItems.length, agentItems.length, commandItems.length])

  const subpage = useMemo(() => {
    if (!subpageKind) return null
    if (subpageKind === 'model') return { title: '切换模型', items: modelItems }
    if (subpageKind === 'agent') return { title: '切换 Agent', items: agentItems }
    return { title: '运行内核命令', items: commandItems }
  }, [subpageKind, modelItems, agentItems, commandItems])

  const rootItems: PaletteItem[] = useMemo(() => {
    const hasSession = !!currentSessionID
    const items: PaletteItem[] = [
      {
        id: 'new-chat', group: '操作', label: '新建对话', keywords: 'new chat 新建 对话',
        icon: Plus, tint: 'mc-tile-coral', pinned: true,
        run: async () => {
          const s = await useChatStore.getState().createSession('新对话')
          if (s) await useChatStore.getState().loadMessages(s.id)
          // 失败也要出声：命令面板里静默失败，用户以为命令没生效
          else toast(useChatStore.getState().lastError || '新建对话失败', 'error')
          goView('chat')
        },
      },
      {
        id: 'compact', group: '操作', label: '压缩当前会话上下文', hint: hasSession ? undefined : '需先打开会话',
        keywords: 'compact 压缩 上下文 summarize',
        icon: Minimize2, tint: 'mc-tile-teal', pinned: hasSession,
        run: async () => {
          if (!currentSessionID) return toast('先打开一个会话', 'error')
          if (isEphemeralSessionId(currentSessionID)) return toast('离线临时对话不支持压缩上下文', 'error')
          setBusy(currentSessionID)
          try {
            const r = await getEngine().compactSession(currentSessionID)
            if (!r.ok) setIdle(currentSessionID)
            toast(r.ok ? '已请求压缩上下文' : `压缩失败：${r.error}`, r.ok ? 'success' : 'error')
          } catch (e) {
            setIdle(currentSessionID)
            toast(`压缩失败：${e instanceof Error ? e.message : String(e)}`, 'error')
          }
        },
      },
      {
        id: 'fork', group: '操作', label: '分叉当前会话', hint: hasSession ? undefined : '需先打开会话',
        keywords: 'fork 分叉 复制 会话',
        icon: GitBranch, tint: 'mc-tile-violet', pinned: hasSession,
        run: async () => {
          if (!currentSessionID) return toast('先打开一个会话', 'error')
          if (isEphemeralSessionId(currentSessionID)) return toast('离线临时对话不支持分叉', 'error')
          const r = await getEngine().forkSession(currentSessionID)
          if (!r.ok) return toast(`分叉失败：${r.error}`, 'error')
          await useChatStore.getState().loadSessions()
          toast('已分叉出新会话', 'success')
        },
      },
      {
        id: 'drill-model', group: '内核能力', label: '切换模型', hint: `${modelItems.length} 个可用`,
        keywords: 'model 模型 切换 免费',
        icon: Cpu, tint: 'mc-tile-sky', pinned: true,
        drill: 'model',
      },
      {
        id: 'drill-agent', group: '内核能力', label: '切换 Agent', hint: `${agentItems.length} 个可用`,
        keywords: 'agent 智能体 切换 build plan',
        icon: Bot, tint: 'mc-tile-indigo', pinned: true,
        drill: 'agent',
      },
      {
        id: 'drill-command', group: '内核能力', label: '运行内核命令', hint: `${commandItems.length} 个已注册`,
        keywords: 'command 命令 init review goal automation',
        icon: Terminal, tint: 'mc-tile-amber', pinned: true,
        drill: 'command',
      },
      { id: 'view-automations', group: '视图', label: '定时任务', keywords: 'automation 定时 计划 任务', icon: Clock, tint: 'mc-tile-amber', pinned: true, run: () => goView('automations') },
      { id: 'view-memory', group: '视图', label: '记忆', keywords: 'memory 记忆', icon: Brain, tint: 'mc-tile-violet', pinned: true, run: () => goView('memory') },
      { id: 'view-skills', group: '视图', label: '技能', keywords: 'skill 技能', icon: Sparkles, tint: 'mc-tile-violet', pinned: true, run: () => goView('skills') },
      { id: 'view-mcp', group: '视图', label: 'MCP 服务器', keywords: 'mcp 服务器 工具', icon: Wrench, tint: 'mc-tile-teal', pinned: true, run: () => goView('mcp') },
      { id: 'view-settings', group: '视图', label: '设置', keywords: 'settings 设置', icon: Settings, tint: 'mc-tile-teal', pinned: true, run: () => goView('settings') },
      { id: 'set-providers', group: '设置', label: 'Provider 配置', keywords: 'provider key api 模型 配置', icon: Settings, tint: 'mc-tile-teal', run: () => goView('settings', 'providers') },
      { id: 'set-appearance', group: '设置', label: '外观设置', keywords: 'appearance 外观 字号 主题', icon: Palette, tint: 'mc-tile-coral', run: () => goView('settings', 'appearance') },
      { id: 'set-permissions', group: '设置', label: '权限规则', keywords: 'permission 权限 规则 allow deny ask', icon: ShieldCheck, tint: 'mc-tile-amber', run: () => goView('settings', 'permissions') },
      { id: 'set-usage', group: '设置', label: '用量与额度', keywords: 'usage 用量 额度 成本 token 统计', icon: Gauge, tint: 'mc-tile-sky', run: () => goView('settings', 'usage') },
      { id: 'set-about', group: '设置', label: '关于', keywords: 'about 关于 版本', icon: Settings, tint: 'mc-tile-teal', run: () => goView('settings', 'about') },
      ...(['light', 'dark', 'system'] as ThemeId[]).map((t) => ({
        id: `theme-${t}`,
        group: '外观',
        label: t === 'light' ? '浅色主题' : t === 'dark' ? '深色主题' : '跟随系统',
        keywords: `theme 主题 ${t}`,
        icon: t === 'light' ? Sun : t === 'dark' ? Moon : Monitor,
        tint: 'mc-tile-amber',
        pinned: true,
        run: () => useThemeStore.getState().setTheme(t),
      })),
    ]

    // 会话与技能只在有查询时才参与（根列表保持短）
    for (const s of sessions) {
      items.push({
        id: `session:${s.id}`, group: '会话', label: s.title || '无标题', hint: s.id.slice(0, 8),
        keywords: s.id, icon: MessageSquare, tint: 'mc-tile-coral',
        run: async () => {
          useChatStore.getState().setCurrentSession(s.id)
          await useChatStore.getState().loadMessages(s.id)
          goView('chat')
        },
      })
    }
    for (const sk of skills) {
      items.push({
        id: `skill:${sk.name}`, group: '技能', label: sk.name, hint: sk.description,
        keywords: sk.description, icon: Sparkles, tint: 'mc-tile-violet',
        run: () => goView('skills'),
      })
    }
    return items
  }, [currentSessionID, modelItems, agentItems, commandItems, sessions, skills])

  const q = query.trim().toLowerCase()

  const visible = useMemo(() => {
    const pool = subpage ? subpage.items : rootItems
    if (!q) return subpage ? pool : pool.filter((i) => i.pinned)
    return pool.filter((i) =>
      `${i.label} ${i.hint || ''} ${i.keywords || ''} ${i.group}`.toLowerCase().includes(q)
    )
  }, [subpage, rootItems, q])

  const activeIndex = Math.min(index, Math.max(visible.length - 1, 0))

  const activate = (item: PaletteItem) => {
    if (item.drill) {
      setSubpageKind(item.drill)
      setPendingDrill(null)
      setQuery('')
      setIndex(0)
      return
    }
    close()
    void Promise.resolve(item.run?.()).catch((e) => toast(String(e?.message || e), 'error'))
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setIndex(Math.min(activeIndex + 1, visible.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setIndex(Math.max(activeIndex - 1, 0))
    } else if (e.key === 'Enter') {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      e.preventDefault()
      const item = visible[activeIndex]
      if (item) activate(item)
    } else if (e.key === 'Backspace' && !query && subpageKind) {
      e.preventDefault()
      setSubpageKind(null)
      setIndex(0)
    }
  }

  if (!open) return null

  // 按 group 连续分段渲染（顺带记住扁平下标，键盘高亮才对得上）
  const sections: { group: string; items: { item: PaletteItem; i: number }[] }[] = []
  visible.forEach((item, i) => {
    const last = sections[sections.length - 1]
    if (last && last.group === item.group) last.items.push({ item, i })
    else sections.push({ group: item.group, items: [{ item, i }] })
  })

  return (
    <div
      className="fixed inset-0 z-[90] flex items-start justify-center pt-[12vh] bg-black/35"
      onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}
    >
      <div className="mc-popover w-[min(36rem,92vw)] rounded-xl bg-mc-surface border border-mc-border-subtle shadow-mc-popover overflow-hidden">
        <div className="flex items-center gap-2 px-3 h-11 border-b border-mc-separator">
          {subpage ? (
            <button
              onClick={() => { setSubpageKind(null); setIndex(0) }}
              className="mc-press p-1 -ml-1 rounded-md text-mc-text-muted hover:text-mc-text hover:bg-mc-hover cursor-pointer"
              title="返回"
            >
              <ChevronLeft size={15} />
            </button>
          ) : (
            <Search size={15} strokeWidth={1.75} className="text-mc-text-muted shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setIndex(0) }}
            onKeyDown={onKeyDown}
            placeholder={subpage ? `在「${subpage.title}」里筛选…` : '搜索会话、技能、模型、Agent、内核命令…'}
            className="flex-1 min-w-0 bg-transparent text-sm text-mc-text placeholder:text-mc-text-muted outline-none"
          />
          <span className="shrink-0 text-2xs text-mc-text-muted px-1.5 py-px rounded border border-mc-separator">
            {KBD}
          </span>
        </div>

        <div className="max-h-[min(26rem,56vh)] overflow-y-auto p-1.5">
          {sections.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-mc-text-muted">
              {q ? '未找到匹配结果' : '暂无可用项'}
            </div>
          ) : (
            sections.map((sec) => (
              <div key={sec.group} className="pb-1">
                <div className="mc-label px-2.5 pt-2 pb-1 text-mc-text-muted">{sec.group}</div>
                {sec.items.map(({ item, i }) => {
                  const Icon = item.icon
                  const selected = i === activeIndex
                  return (
                    <button
                      key={item.id}
                      onMouseEnter={() => setIndex(i)}
                      onClick={() => activate(item)}
                      className={`w-full flex items-center gap-2.5 px-2.5 h-9 text-left rounded-lg transition-colors cursor-pointer ${
                        selected ? 'bg-mc-hover' : ''
                      }`}
                    >
                      <span className={`mc-tile ${item.tint}`}>
                        <Icon size={14} strokeWidth={1.75} />
                      </span>
                      <span className="flex-1 min-w-0 text-sm text-mc-text truncate">{item.label}</span>
                      {item.badge && (
                        <span className="text-2xs px-1 rounded bg-mc-fill text-mc-text-muted shrink-0">{item.badge}</span>
                      )}
                      {item.hint && (
                        <span className="text-2xs text-mc-text-muted truncate max-w-[12rem] shrink-0">{item.hint}</span>
                      )}
                      {item.drill && <ChevronRight size={12} className="text-mc-text-muted shrink-0" />}
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center gap-3 px-3 h-8 border-t border-mc-separator text-2xs text-mc-text-muted">
          <span>↑↓ 选择</span>
          <span>Enter 执行</span>
          <span>Esc {subpage ? '返回' : '关闭'}</span>
        </div>
      </div>
    </div>
  )
}
