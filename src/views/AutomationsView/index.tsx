// 定时任务视图 — 内核自动化（prompt / Code Mode 脚本 / shell 命令）的计划表
//
// 内核没有 automation.* 事件，状态刷新全靠 automationsStore 的轮询；
// 本文件只管渲染与表单，IPC 细节都在 store 里。

import { useEffect, useState } from 'react'
import {
  AlertCircle,
  CalendarClock,
  Clock,
  Code2,
  MessageSquare,
  Pause,
  Pencil,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Terminal,
  Timer,
  Trash2,
} from 'lucide-react'
import Button from '@/components/ui/Button'
import Modal from '@/components/ui/Modal'
import Input from '@/components/ui/Input'
import StatusDot from '@/components/ui/StatusDot'
import EmptyHint from '@/components/ui/EmptyHint'
import Spinner from '@/components/ui/Spinner'
import ViewHeader from '@/components/ui/ViewHeader'
import { getAPI, isElectron } from '@/lib/ipc'
import { useAutomationsStore } from '@/stores/automationsStore'
import { useChatStore } from '@/stores/chatStore'
import { isEphemeralSessionId } from '@/stores/chatFlow'
import { useUIStore } from '@/stores/uiStore'
import type {
  AutomationAction,
  AutomationActionType,
  AutomationCreateInput,
  AutomationInfo,
  AutomationTrigger,
  AutomationTriggerType,
  KernelAgentInfo,
} from '@/lib/xiakeTypes'

// === 常量 ===

const TRIGGER_OPTIONS: { value: AutomationTriggerType; label: string }[] = [
  { value: 'at', label: '一次性' },
  { value: 'every', label: '间隔' },
  { value: 'cron', label: 'cron' },
  { value: 'event', label: '事件' },
]

const ACTION_OPTIONS: { value: AutomationActionType; label: string }[] = [
  { value: 'prompt', label: '提示' },
  { value: 'code', label: '脚本' },
  { value: 'shell', label: '命令' },
]

type TargetMode = 'session' | 'subagent'

const TARGET_OPTIONS: { value: TargetMode; label: string }[] = [
  { value: 'session', label: '当前会话' },
  { value: 'subagent', label: 'subagent' },
]

// 触发器类型 → 图标与色块（色块只标识类别，状态一律交给状态点）
const TRIGGER_ICON: Record<AutomationTriggerType, typeof Clock> = {
  at: CalendarClock,
  every: Timer,
  cron: Clock,
  event: Radio,
}

const TRIGGER_TILE: Record<AutomationTriggerType, string> = {
  at: 'mc-tile-sky',
  every: 'mc-tile-violet',
  cron: 'mc-tile-amber',
  event: 'mc-tile-teal',
}

const ACTION_ICON: Record<AutomationActionType, typeof MessageSquare> = {
  prompt: MessageSquare,
  code: Code2,
  shell: Terminal,
}

// 内核 status 取值（@opencode/schema：active / paused / done）——未知取值走 muted + 原样显示
const STATUS_META: Record<string, { label: string; tone: 'success' | 'warning' | 'error' | 'brand' | 'muted' }> = {
  active: { label: '运行中', tone: 'success' },
  paused: { label: '已暂停', tone: 'warning' },
  done: { label: '已完成', tone: 'muted' },
}

// 内核 lastOutcome 取值（fired / late / skipped / disabled / failed / expired）
const OUTCOME_LABELS: Record<string, string> = {
  fired: '已触发',
  late: '延迟触发',
  skipped: '已跳过',
  disabled: '已禁用',
  failed: '失败',
  expired: '已过期',
}

// === 表单状态 ===

interface FormState {
  name: string
  triggerType: AutomationTriggerType
  at: string
  every: string
  cron: string
  server: string
  event: string
  tz: string
  actionType: AutomationActionType
  prompt: string
  code: string
  command: string
  targetMode: TargetMode
  subagent: string
  /** 编辑已有任务时沿用原来的落点会话（内核没有 update 接口，编辑 = 新建 + 删旧，不能丢原落点） */
  targetSession: string
}

function emptyForm(): FormState {
  return {
    name: '',
    triggerType: 'at',
    at: '',
    every: '',
    cron: '',
    server: '',
    event: '',
    tz: '',
    actionType: 'prompt',
    prompt: '',
    code: '',
    command: '',
    targetMode: 'session',
    subagent: '',
    targetSession: '',
  }
}

function formFrom(info: AutomationInfo): FormState {
  const t = info.trigger
  const a = info.action
  const subagent = a?.to?.subagent || ''
  return {
    ...emptyForm(),
    name: info.name || '',
    triggerType: (t?.type as AutomationTriggerType) || 'at',
    at: t?.at || '',
    every: t?.every || '',
    cron: t?.cron || '',
    server: t?.server || '',
    event: t?.event || '',
    tz: t?.tz || info.tz || '',
    actionType: (a?.type as AutomationActionType) || 'prompt',
    prompt: a?.prompt || '',
    code: a?.code || '',
    command: a?.command || '',
    targetMode: subagent ? 'subagent' : 'session',
    subagent,
    // 原任务的运行容器会话（prompt 的 to.session / 子代理的父会话）
    targetSession: info.sessionID || a?.to?.session || '',
  }
}

// === 格式化 ===

function truncate(text: string, max = 40): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? one.slice(0, max) + '…' : one
}

function describeTrigger(trigger?: AutomationTrigger): string {
  const t = trigger
  switch (t?.type) {
    case 'at':
      return `一次性：${t.at || '—'}`
    case 'every':
      return `每 ${t.every || '—'}`
    case 'cron':
      return `cron：${t.cron || '—'}`
    case 'event':
      return `事件：${t.server || '—'} / ${t.event || '—'}`
    default:
      return '未知触发器'
  }
}

function describeAction(action?: AutomationAction): string {
  const a = action
  switch (a?.type) {
    case 'prompt':
      return `提示：${truncate(a.prompt || '')}`
    case 'code':
      return `脚本：${truncate(a.code || '')}`
    case 'shell':
      return `命令：${a.command || '—'}`
    default:
      return '未知动作'
  }
}

/** 内核时间是 DateTimeUtc，IPC 过来可能是 Date 也可能是毫秒数，两种都能格式化 */
function formatTime(value: unknown): string {
  if (value === undefined || value === null || value === '') return '—'
  const d = value instanceof Date ? value : new Date(value as string | number)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString()
}

/** 目标：prompt 的落点（现有会话或 subagent）+ 创建它的会话 */
function describeTargets(info: AutomationInfo): string[] {
  const out: string[] = []
  const to = info.action?.to
  if (to?.subagent) out.push(`子代理 ${to.subagent}`)
  else if (to?.session) out.push(`会话 ${to.session.slice(0, 8)}`)
  if (info.sessionID && info.sessionID !== to?.session) out.push(`会话 ${info.sessionID.slice(0, 8)}`)
  return out
}

function outcomeLabel(outcome: string): string {
  return OUTCOME_LABELS[outcome] || outcome
}

// === 校验与组装 ===

function validate(form: FormState): string | null {
  if (!form.name.trim()) return '请填写名称'
  if (form.triggerType === 'at' && !form.at.trim()) return '请填写触发时刻'
  if (form.triggerType === 'every' && !form.every.trim()) return '请填写间隔'
  if (form.triggerType === 'cron' && !form.cron.trim()) return '请填写 cron 表达式'
  if (form.triggerType === 'event') {
    if (!form.server.trim()) return '请填写 MCP 服务器名'
    if (!form.event.trim()) return '请填写事件名'
  }
  if (form.actionType === 'prompt') {
    if (!form.prompt.trim()) return '请填写提示内容'
    if (form.targetMode === 'subagent' && !form.subagent.trim()) return '请选择子代理'
    // 会话落点不在这儿拦：没有打开会话时 store 会自动新建一个作为运行容器
    // （内核对「无落点的 prompt」「没有父会话的 subagent」会直接拒绝）
  }
  if (form.actionType === 'code' && !form.code.trim()) return '请填写脚本内容'
  if (form.actionType === 'shell' && !form.command.trim()) return '请填写命令'
  return null
}

/** 只填当前类型用到的字段，其余不塞占位值 */
function buildInput(form: FormState, currentSessionID: string | null): AutomationCreateInput {
  const trigger: AutomationTrigger = { type: form.triggerType }
  if (form.triggerType === 'at') {
    trigger.at = form.at.trim()
    if (form.tz.trim()) trigger.tz = form.tz.trim()
  } else if (form.triggerType === 'every') {
    trigger.every = form.every.trim()
    if (form.tz.trim()) trigger.tz = form.tz.trim()
  } else if (form.triggerType === 'cron') {
    trigger.cron = form.cron.trim()
    if (form.tz.trim()) trigger.tz = form.tz.trim()
  } else {
    trigger.server = form.server.trim()
    trigger.event = form.event.trim()
  }

  // 编辑已有任务时优先沿用原落点会话；新建任务才用当前打开的真实内核会话（排除离线 ephemeral- 临时会话）
  const realCurrent = currentSessionID && !isEphemeralSessionId(currentSessionID) ? currentSessionID : null
  const targetSession = (form.targetSession && !isEphemeralSessionId(form.targetSession) ? form.targetSession : null) || realCurrent

  const action: AutomationAction = { type: form.actionType }
  if (form.actionType === 'prompt') {
    action.prompt = form.prompt
    if (form.targetMode === 'subagent') action.to = { subagent: form.subagent.trim() }
    else if (targetSession) action.to = { session: targetSession }
    // 没有当前会话时留空：store 会准备一个会话并补上落点
  } else if (form.actionType === 'code') {
    action.code = form.code
  } else {
    action.command = form.command.trim()
  }

  const input: AutomationCreateInput = { name: form.name.trim(), trigger, action }
  // 带上创建会话：内核据此为 subagent 目标每次运行派生子会话
  if (targetSession) input.sessionID = targetSession
  return input
}

// === 视图 ===

export default function AutomationsView() {
  const automations = useAutomationsStore((s) => s.automations)
  const loading = useAutomationsStore((s) => s.loading)
  const error = useAutomationsStore((s) => s.error)
  const busy = useAutomationsStore((s) => s.busy)
  const load = useAutomationsStore((s) => s.load)
  const create = useAutomationsStore((s) => s.create)
  const pause = useAutomationsStore((s) => s.pause)
  const resume = useAutomationsStore((s) => s.resume)
  const run = useAutomationsStore((s) => s.run)
  const remove = useAutomationsStore((s) => s.remove)
  const startPolling = useAutomationsStore((s) => s.startPolling)
  const stopPolling = useAutomationsStore((s) => s.stopPolling)

  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const realCurrentSessionID = currentSessionID && !isEphemeralSessionId(currentSessionID) ? currentSessionID : null

  // subagent 目标必须是内核里真正可作子代理的 Agent：
  // 实测填 primary-only 的 agent（如 build）会被内核拒绝 —— "Agent build is primary-only"。
  // mode 为空或 all 的 agent 都能派发子任务，这里按 mode 过滤后给用户下拉选。
  const [subagents, setSubagents] = useState<KernelAgentInfo[]>([])
  const refreshSubagents = () => {
    if (!isElectron()) return
    getAPI()
      .engine.agents()
      .then((list) => {
        const arr = Array.isArray(list) ? list : []
        setSubagents(arr.filter((a) => a.mode === 'subagent' || a.mode === 'all' || !a.mode))
      })
      .catch(() => {})
  }
  useEffect(() => {
    refreshSubagents()
  }, [])

  const [booted, setBooted] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<AutomationInfo | null>(null)
  const [form, setForm] = useState<FormState>(emptyForm)
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [confirmId, setConfirmId] = useState<string | null>(null)

  // 内核没有 automation 事件：挂载期间开轮询，卸载时停
  useEffect(() => {
    void load().finally(() => setBooted(true))
    startPolling()
    return () => stopPolling()
  }, [load, startPolling, stopPolling])

  const openCreate = () => {
    refreshSubagents()
    setEditing(null)
    // 默认落在「当前会话」：没有打开会话时 store 会自动新建一个作为运行容器，
    // 而 subagent 目标还得额外挑一个可作子代理的 Agent，默认进那条路只会让人卡住
    setForm({ ...emptyForm(), targetMode: 'session' })
    setFormError(null)
    setEditorOpen(true)
  }

  const openEdit = (info: AutomationInfo) => {
    refreshSubagents()
    setEditing(info)
    setForm(formFrom(info))
    setFormError(null)
    setEditorOpen(true)
  }

  const handleSubmit = async () => {
    if (submitting) return
    const problem = validate(form)
    setFormError(problem)
    if (problem) return
    setSubmitting(true)
    try {
      const created = await create(buildInput(form, currentSessionID))
      if (!created) return
      // 内核没有 update 接口：编辑 = 新建一条 + 删掉旧的
      if (editing) {
        const deleted = await remove(editing.id)
        if (!deleted) {
          useUIStore.getState().addToast('新版本已创建，但旧任务删除失败，请手动删除', 'error')
        }
      }
      setEditorOpen(false)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex flex-col h-full bg-mc-chrome">
      <ViewHeader icon={Clock} tint="violet" title="定时任务" sub="让 Agent 按计划执行提示、脚本或命令" />

      {/* 工具条：新建在左，刷新在右 */}
      <div className="flex items-center justify-between px-6 pb-3">
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" icon={<Plus size={12} />} onClick={openCreate}>
            新建定时任务
          </Button>
          <span className="text-2xs text-mc-text-muted tabular-nums">{automations.length} 个</span>
        </div>
        <Button variant="ghost" size="sm" icon={<RefreshCw size={12} />} onClick={() => load()}>
          刷新
        </Button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto bg-mc-surface shadow-[inset_1px_0_0_var(--separator)]">
        <div className="mx-auto w-full max-w-3xl px-6 pb-6">
          {error && (
            <div className="flex items-start gap-1.5 text-2xs text-mc-error bg-mc-error/10 rounded-lg px-2.5 py-1.5 mb-3">
              <AlertCircle size={12} className="mt-px shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {loading || !booted ? (
            <div className="flex items-center justify-center h-64">
              <Spinner size={16} tone="muted" />
            </div>
          ) : automations.length === 0 ? (
            <div className="flex h-64">
              <EmptyHint
                icon={Clock}
                title="还没有定时任务"
                description="让 Agent 按计划执行提示、脚本或命令"
                action={
                  <Button variant="brand" size="sm" icon={<Plus size={12} />} onClick={openCreate}>
                    新建定时任务
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="space-y-2 animate-rise">
              {automations.map((info) => (
                <AutomationCard
                  key={info.id}
                  info={info}
                  busy={busy === info.id}
                  confirming={confirmId === info.id}
                  onRun={() => run(info.id)}
                  onPause={() => pause(info.id)}
                  onResume={() => resume(info.id)}
                  onEdit={() => openEdit(info)}
                  onDelete={() => setConfirmId(info.id)}
                  onConfirmDelete={async () => {
                    setConfirmId(null)
                    await remove(info.id)
                  }}
                  onCancelDelete={() => setConfirmId(null)}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      <Modal
        open={editorOpen}
        onClose={() => { if (!submitting) setEditorOpen(false) }}
        title={editing ? `编辑：${editing.name}` : '新建定时任务'}
        width="max-w-lg"
      >
        <div className="space-y-4">
          <Input
            variant="box"
            label="名称"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="每日晨报"
          />

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-mc-text-secondary">触发器</label>
            <Segment
              options={TRIGGER_OPTIONS}
              value={form.triggerType}
              onChange={(v) => setForm({ ...form, triggerType: v })}
            />
          </div>

          {form.triggerType === 'at' && (
            <Input
              variant="box"
              label="触发时刻"
              value={form.at}
              onChange={(e) => setForm({ ...form, at: e.target.value })}
              placeholder="2026-12-06T09:00"
            />
          )}
          {form.triggerType === 'every' && (
            <Input
              variant="box"
              label="间隔"
              value={form.every}
              onChange={(e) => setForm({ ...form, every: e.target.value })}
              placeholder="5 minutes"
            />
          )}
          {form.triggerType === 'cron' && (
            <Input
              variant="box"
              label="cron 表达式"
              value={form.cron}
              onChange={(e) => setForm({ ...form, cron: e.target.value })}
              placeholder="0 9 * * *"
            />
          )}
          {form.triggerType === 'event' && (
            <div className="grid grid-cols-2 gap-2">
              <Input
                variant="box"
                label="MCP 服务器"
                value={form.server}
                onChange={(e) => setForm({ ...form, server: e.target.value })}
                placeholder="my-server"
              />
              <Input
                variant="box"
                label="事件名"
                value={form.event}
                onChange={(e) => setForm({ ...form, event: e.target.value })}
                placeholder="issue.created"
              />
            </div>
          )}
          {form.triggerType !== 'event' && (
            <Input
              variant="box"
              label="时区（可选）"
              value={form.tz}
              onChange={(e) => setForm({ ...form, tz: e.target.value })}
              placeholder="Asia/Shanghai"
            />
          )}

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-mc-text-secondary">动作</label>
            <Segment
              options={ACTION_OPTIONS}
              value={form.actionType}
              onChange={(v) => setForm({ ...form, actionType: v })}
            />
          </div>

          {form.actionType === 'prompt' && (
            <>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-mc-text-secondary">提示内容</label>
                <textarea
                  value={form.prompt}
                  onChange={(e) => setForm({ ...form, prompt: e.target.value })}
                  className="mc-field h-24 resize-none leading-relaxed"
                  placeholder="总结今天的提交并写进 CHANGELOG.md"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-mc-text-secondary">目标</label>
                <Segment
                  options={TARGET_OPTIONS}
                  value={form.targetMode}
                  onChange={(v) => setForm({ ...form, targetMode: v })}
                />
                {form.targetMode === 'session' ? (
                  <p className="text-2xs text-mc-text-muted">
                    {form.targetSession
                      ? `发到原会话 ${form.targetSession.slice(0, 8)}`
                      : realCurrentSessionID
                        ? `发到当前会话 ${realCurrentSessionID.slice(0, 8)}`
                        : '未打开内核会话，保存时会自动新建一个会话作为运行容器'}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-mc-text-secondary">子代理</label>
                    {subagents.length === 0 ? (
                      <p className="text-2xs text-mc-text-muted">
                        内核里没有可作子代理的 Agent —— 需要在「设置 → 内核」里配一个 mode 为 subagent 的 Agent
                      </p>
                    ) : (
                      <select
                        className="mc-field w-full"
                        value={form.subagent}
                        onChange={(e) => setForm({ ...form, subagent: e.target.value })}
                      >
                        <option value="">选择一个子代理</option>
                        {subagents.map((a) => (
                          <option key={a.name} value={a.name}>
                            {a.name}
                            {a.description ? ` — ${a.description}` : ''}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {form.actionType === 'code' && (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-mc-text-secondary">Code Mode 脚本</label>
              <textarea
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value })}
                className="mc-field font-mono h-32 resize-none leading-relaxed"
                spellCheck={false}
                placeholder="const res = await tools.read({ path: 'README.md' });"
              />
            </div>
          )}

          {form.actionType === 'shell' && (
            <Input
              variant="box"
              label="shell 命令"
              value={form.command}
              onChange={(e) => setForm({ ...form, command: e.target.value })}
              placeholder="git fetch --all"
            />
          )}

          {formError && (
            <div className="flex items-start gap-1.5 text-2xs text-mc-error bg-mc-error/10 rounded-lg px-2.5 py-1.5">
              <AlertCircle size={12} className="mt-px shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setEditorOpen(false)}>
              取消
            </Button>
            <Button variant="brand" size="sm" onClick={handleSubmit} disabled={submitting}>
              {submitting ? '保存中...' : editing ? '保存' : '创建'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}

// === 分段选择器 ===

function Segment<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[]
  value: T
  onChange: (v: T) => void
}) {
  return (
    <div className="mc-segment-track inline-flex items-center p-[2px] rounded-lg">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={`mc-press px-2.5 h-7 rounded-[6px] text-xs cursor-pointer ${
            value === o.value ? 'mc-segment-thumb text-mc-text font-medium' : 'text-mc-text-muted hover:text-mc-text'
          }`}
          aria-pressed={value === o.value}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

// === 状态徽标 ===

function StatusBadge({ status }: { status: string }) {
  const meta = STATUS_META[status]
  return (
    <span className="inline-flex items-center gap-1 text-2xs text-mc-text-secondary bg-mc-fill px-1.5 py-0.5 rounded">
      <StatusDot tone={meta?.tone || 'muted'} />
      {meta?.label || status || '未知'}
    </span>
  )
}

// === 单条自动化卡片 ===

function AutomationCard({
  info,
  busy,
  confirming,
  onRun,
  onPause,
  onResume,
  onEdit,
  onDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  info: AutomationInfo
  busy: boolean
  confirming: boolean
  onRun: () => void
  onPause: () => void
  onResume: () => void
  onEdit: () => void
  onDelete: () => void
  onConfirmDelete: () => void
  onCancelDelete: () => void
}) {
  const triggerType = (info.trigger?.type || 'at') as AutomationTriggerType
  const TriggerIcon = TRIGGER_ICON[triggerType] || Clock
  const actionType = (info.action?.type || 'prompt') as AutomationActionType
  const ActionIcon = ACTION_ICON[actionType] || MessageSquare
  const paused = info.status === 'paused'
  const finished = info.status === 'done'
  // 内核只让「定时类」自动化立即运行，事件监听不支持
  const eventTriggered = triggerType === 'event'
  const targets = describeTargets(info)

  return (
    <div className="mc-card p-3">
      <div className="flex items-start gap-2.5">
        <span className={`mc-tile ${TRIGGER_TILE[triggerType] || 'mc-tile-sky'}`}>
          <TriggerIcon size={14} strokeWidth={1.75} />
        </span>

        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <h4 className="text-sm font-medium text-mc-text truncate">{info.name}</h4>
            <StatusBadge status={info.status} />
          </div>

          <p className="text-2xs text-mc-text-muted truncate">{describeTrigger(info.trigger)}</p>

          <p className="text-2xs text-mc-text-secondary truncate flex items-center gap-1">
            <ActionIcon size={11} className="shrink-0 text-mc-text-muted" />
            <span className="truncate">{describeAction(info.action)}</span>
          </p>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs text-mc-text-muted">
            {targets.map((t) => (
              <span key={t} className="inline-flex items-center gap-1">
                {t}
              </span>
            ))}
            <span className="inline-flex items-center gap-1">
              <CalendarClock size={10} className="shrink-0" />
              下次 {formatTime(info.nextDueAt)}
            </span>
            <span className="tabular-nums">已运行 {info.runCount ?? 0} 次</span>
            <span>上次 {formatTime(info.lastRunAt)}</span>
            {info.lastOutcome && <span>结果 {outcomeLabel(info.lastOutcome)}</span>}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {busy && <Spinner size={12} tone="muted" className="mr-1" />}
          <Button
            variant="ghost"
            size="sm"
            icon={<Play size={11} />}
            onClick={onRun}
            disabled={busy || eventTriggered}
            title={eventTriggered ? '事件触发的任务不支持立即运行' : '立即运行'}
          >
            立即运行
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon={paused ? <Play size={11} /> : <Pause size={11} />}
            onClick={paused ? onResume : onPause}
            disabled={busy || finished}
            title={finished ? '已结束的任务无法暂停或恢复' : undefined}
          >
            {paused ? '恢复' : '暂停'}
          </Button>
          <Button variant="ghost" size="sm" icon={<Pencil size={11} />} onClick={onEdit} disabled={busy}>
            编辑
          </Button>
          {confirming ? (
            <>
              <Button variant="danger" size="sm" onClick={onConfirmDelete} disabled={busy}>
                确认删除
              </Button>
              <Button variant="ghost" size="sm" onClick={onCancelDelete}>
                取消
              </Button>
            </>
          ) : (
            <Button variant="ghost" size="sm" icon={<Trash2 size={11} />} onClick={onDelete} disabled={busy}>
              删除
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
