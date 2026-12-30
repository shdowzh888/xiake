// 设置 · 内核 —— 自定义 Agent（agents）、内核命令（commands）与 opencode.jsonc 的其它配置项
//
// 数据源：主进程 engine:config:* / engine:config:agent:* / engine:config:command:* IPC。
// 写入只改目标节点（jsonc-parser），用户手写注释与其余键原样保留；语义无变化不落盘，
// 配置真变了才重启内核。内核 v2 schema 的键是复数：agents.<name> / commands.<name>。

import { useCallback, useEffect, useRef, useState } from 'react'
import { isElectron, getAPI } from '@/lib/ipc'
import { Bot, Terminal, FileCode, Plus, Trash2, RefreshCw, Save } from 'lucide-react'
import Button from '@/components/ui/Button'
import Modal from '@/components/ui/Modal'
import Input from '@/components/ui/Input'
import Spinner from '@/components/ui/Spinner'
import Switch from '@/components/ui/Switch'
import { useUIStore } from '@/stores/uiStore'
import type { KernelAgentInput, KernelCommandInput } from '@/lib/xiakeTypes'

interface AgentRow {
  name: string
  description?: string
  mode?: string
  model?: unknown
  system?: string
  hidden?: boolean
  disabled?: boolean
  steps?: number
}

interface CommandRow {
  name: string
  description?: string
  agent?: string
  model?: unknown
  template?: string
  subagent?: boolean
  subtask?: boolean
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}
function bool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined
}
function num(v: unknown): number | undefined {
  return typeof v === 'number' ? v : undefined
}

// model 在 schema 里是 string 或 { providerID, modelID }，展示统一成 provider/model
function modelLabel(model: unknown): string {
  if (typeof model === 'string') return model
  const m = asRecord(model)
  const providerID = str(m.providerID)
  const modelID = str(m.modelID)
  return providerID && modelID ? `${providerID}/${modelID}` : ''
}

const AGENT_MODES: { id: '' | 'subagent' | 'primary' | 'all'; label: string }[] = [
  { id: '', label: '不指定' },
  { id: 'primary', label: 'primary' },
  { id: 'subagent', label: 'subagent' },
  { id: 'all', label: 'all' },
]

export default function KernelTab() {
  const addToast = useUIStore((s) => s.addToast)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [path, setPath] = useState('')
  const [parseErrors, setParseErrors] = useState(0)
  const [agents, setAgents] = useState<AgentRow[]>([])
  const [commands, setCommands] = useState<CommandRow[]>([])
  const [rawText, setRawText] = useState('')
  const [rawDirty, setRawDirty] = useState(false)
  const rawDirtyRef = useRef(false)
  useEffect(() => {
    rawDirtyRef.current = rawDirty
  }, [rawDirty])

  const [agentModal, setAgentModal] = useState(false)
  const [agentEditing, setAgentEditing] = useState(false)
  const [agentForm, setAgentForm] = useState<KernelAgentInput>({ name: '' })
  const [commandModal, setCommandModal] = useState(false)
  const [commandEditing, setCommandEditing] = useState(false)
  const [commandForm, setCommandForm] = useState<KernelCommandInput>({ name: '', template: '' })

  // silent：写完后的回读不闪「加载中」；preserveRawIfDirty：上方 Agent/命令变更回读时不冲掉用户正在编辑的 rawText 草稿
  const load = useCallback(
    async (silent = false, preserveRawIfDirty = false) => {
      if (!isElectron()) {
        setLoading(false)
        return
      }
      if (!silent) setLoading(true)
      try {
        const r = await getAPI().engine.configRead()
        if (!r.ok) {
          addToast(r.error ?? '读取内核配置失败', 'error')
          return
        }
        setPath(r.path ?? '')
        setParseErrors(r.parseErrors ?? 0)
        const data = asRecord(r.data)
        setAgents(
          Object.entries(asRecord(data.agents)).map(([name, v]) => {
            const r = asRecord(v)
            return {
              name,
              description: str(r.description),
              mode: str(r.mode),
              model: r.model,
              system: str(r.system),
              hidden: bool(r.hidden),
              disabled: bool(r.disabled),
              steps: num(r.steps),
            }
          }),
        )
        setCommands(
          Object.entries(asRecord(data.commands)).map(([name, v]) => {
            const r = asRecord(v)
            return {
              name,
              description: str(r.description),
              agent: str(r.agent),
              model: r.model,
              template: str(r.template),
              subagent: bool(r.subagent),
              subtask: bool(r.subtask),
            }
          }),
        )
        if (!preserveRawIfDirty) {
          setRawText(r.text ?? '')
          setRawDirty(false)
        }
      } catch (e) {
        addToast(e instanceof Error ? e.message : '读取内核配置失败', 'error')
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [addToast],
  )

  useEffect(() => {
    const id = window.setTimeout(() => { void load() }, 0)
    return () => window.clearTimeout(id)
  }, [load])

  const toastResult = (r: { ok: boolean; changed?: boolean; restarted?: boolean; error?: string }, what: string) => {
    if (!r.ok) {
      addToast(r.error ?? `${what}失败`, 'error')
      return false
    }
    if (!r.changed) addToast(`${what}：内容无变化，未写盘`, 'info')
    else addToast(`${what}已写入` + (r.restarted ? '，内核已重启生效' : ''), 'success')
    return true
  }

  // === Agent ===
  const openNewAgent = () => {
    setAgentEditing(false)
    setAgentForm({ name: '', description: '', mode: '', model: '', system: '', hidden: false, disabled: false, steps: '' })
    setAgentModal(true)
  }
  const openEditAgent = (row: AgentRow) => {
    setAgentEditing(true)
    setAgentForm({
      name: row.name,
      description: row.description ?? '',
      mode: (row.mode as KernelAgentInput['mode']) ?? '',
      model: modelLabel(row.model),
      system: row.system ?? '',
      hidden: row.hidden === true,
      disabled: row.disabled === true,
      steps: typeof row.steps === 'number' ? row.steps : '',
    })
    setAgentModal(true)
  }
  const saveAgent = async () => {
    if (!isElectron()) return
    setBusy(true)
    try {
      const ok = toastResult(await getAPI().engine.agentSave(agentForm), `Agent ${agentForm.name.trim()}`)
      if (ok) setAgentModal(false)
    } catch (e) {
      addToast(e instanceof Error ? e.message : '保存失败', 'error')
    } finally {
      setBusy(false)
      // 无论成败都回读：保存会重启内核，IPC 回复可能丢失，列表不能停在旧状态；同时保护未保存的 rawText 草稿
      await load(true, rawDirtyRef.current)
    }
  }
  const removeAgent = async (name: string) => {
    if (!isElectron()) return
    setBusy(true)
    try {
      toastResult(await getAPI().engine.agentRemove(name), `删除 Agent ${name}`)
    } catch (e) {
      addToast(e instanceof Error ? e.message : '删除失败', 'error')
    } finally {
      setBusy(false)
      await load(true, rawDirtyRef.current)
    }
  }

  // === 命令 ===
  const openNewCommand = () => {
    setCommandEditing(false)
    setCommandForm({ name: '', description: '', agent: '', model: '', template: '', subagent: false, subtask: false })
    setCommandModal(true)
  }
  const openEditCommand = (row: CommandRow) => {
    setCommandEditing(true)
    setCommandForm({
      name: row.name,
      description: row.description ?? '',
      agent: row.agent ?? '',
      model: modelLabel(row.model),
      template: row.template ?? '',
      subagent: row.subagent === true,
      subtask: row.subtask === true,
    })
    setCommandModal(true)
  }
  const saveCommand = async () => {
    if (!isElectron()) return
    setBusy(true)
    try {
      const ok = toastResult(await getAPI().engine.commandSave(commandForm), `命令 ${commandForm.name.trim()}`)
      if (ok) setCommandModal(false)
    } catch (e) {
      addToast(e instanceof Error ? e.message : '保存失败', 'error')
    } finally {
      setBusy(false)
      await load(true, rawDirtyRef.current)
    }
  }
  const removeCommand = async (name: string) => {
    if (!isElectron()) return
    setBusy(true)
    try {
      toastResult(await getAPI().engine.commandRemove(name), `删除命令 ${name}`)
    } catch (e) {
      addToast(e instanceof Error ? e.message : '删除失败', 'error')
    } finally {
      setBusy(false)
      await load(true, rawDirtyRef.current)
    }
  }

  // === 其它配置项（整份文件）===
  const saveRaw = async () => {
    if (!isElectron()) return
    setBusy(true)
    let ok = false
    try {
      ok = toastResult(await getAPI().engine.configWrite(rawText), '内核配置')
    } catch (e) {
      addToast(e instanceof Error ? e.message : '保存失败', 'error')
    } finally {
      setBusy(false)
      // 写入失败（如 JSONC 少了个逗号）绝不能用磁盘旧文件把用户未保存的编辑覆盖掉
      if (ok) await load(true)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Spinner size={16} tone="muted" />
      </div>
    )
  }

  return (
    <div className="max-w-2xl space-y-6">
      <p className="text-2xs text-mc-text-muted leading-relaxed">
        写入 <span className="font-mono">{path || '~/.config/opencode/opencode.jsonc'}</span>
        ，只改动目标节点，手写注释与其余配置原样保留；保存后内核自动重启生效。
      </p>
      {parseErrors > 0 && (
        <p className="text-2xs text-mc-error leading-relaxed">
          当前文件不是合法 JSONC（{parseErrors} 处错误），写入会被拒绝以免损坏配置。请先在下方原文里修好。
        </p>
      )}

      {/* 自定义 Agent */}
      <section>
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-sm font-semibold text-mc-text">自定义 Agent</h3>
          <Button variant="secondary" size="sm" icon={<Plus size={12} />} onClick={openNewAgent}>
            添加
          </Button>
        </div>
        <p className="text-xs text-mc-text-muted mb-3">
          写进 opencode.jsonc 的 agents 字段。内核内置 Agent 不在此列，可在聊天工具菜单里切换。
        </p>
        {agents.length === 0 ? (
          <div className="mc-card p-4 text-2xs text-mc-text-muted">还没有自定义 Agent。</div>
        ) : (
          <div className="mc-group">
            {agents.map((row) => (
              <div key={row.name} className="mc-group-row gap-2">
                <span className="mc-tile mc-tile-lg mc-tile-violet">
                  <Bot size={15} strokeWidth={1.75} />
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <h4 className="text-sm font-medium text-mc-text truncate">{row.name}</h4>
                    {row.mode && (
                      <span className="text-2xs text-mc-text-secondary bg-mc-fill px-1.5 py-0.5 rounded">{row.mode}</span>
                    )}
                    {row.disabled && (
                      <span className="text-2xs text-mc-text-muted bg-mc-fill px-1.5 py-0.5 rounded">已停用</span>
                    )}
                  </div>
                  <p className="mt-0.5 text-2xs text-mc-text-muted truncate">
                    {row.description || modelLabel(row.model) || '无描述'}
                  </p>
                </div>
                <button
                  onClick={() => openEditAgent(row)}
                  disabled={busy}
                  className="mc-press h-7 px-2.5 rounded-lg text-xs text-mc-text-secondary hover:bg-mc-hover hover:text-mc-text cursor-pointer disabled:opacity-50"
                >
                  编辑
                </button>
                <button
                  onClick={() => removeAgent(row.name)}
                  disabled={busy}
                  className="mc-press w-7 h-7 flex items-center justify-center rounded-lg text-mc-text-muted hover:text-mc-error hover:bg-mc-error/10 cursor-pointer disabled:opacity-50"
                  title="删除"
                  aria-label={`删除 ${row.name}`}
                >
                  <Trash2 size={13} strokeWidth={1.75} />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 内核命令 */}
      <section>
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-sm font-semibold text-mc-text">内核命令</h3>
          <Button variant="secondary" size="sm" icon={<Plus size={12} />} onClick={openNewCommand}>
            添加
          </Button>
        </div>
        <p className="text-xs text-mc-text-muted mb-3">
          写进 commands 字段，保存后可在聊天工具菜单「运行内核命令」里调用。template 是必填项。
        </p>
        {commands.length === 0 ? (
          <div className="mc-card p-4 text-2xs text-mc-text-muted">还没有自定义命令。</div>
        ) : (
          <div className="mc-group">
            {commands.map((row) => (
              <div key={row.name} className="mc-group-row gap-2">
                <span className="mc-tile mc-tile-lg mc-tile-teal">
                  <Terminal size={15} strokeWidth={1.75} />
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <h4 className="text-sm font-medium text-mc-text truncate">/{row.name}</h4>
                    {row.agent && (
                      <span className="text-2xs text-mc-text-secondary bg-mc-fill px-1.5 py-0.5 rounded">{row.agent}</span>
                    )}
                    {row.subagent && (
                      <span className="text-2xs text-mc-text-muted bg-mc-fill px-1.5 py-0.5 rounded">subagent</span>
                    )}
                  </div>
                  <p className="mt-0.5 text-2xs text-mc-text-muted truncate">{row.description || '无描述'}</p>
                </div>
                <button
                  onClick={() => openEditCommand(row)}
                  disabled={busy}
                  className="mc-press h-7 px-2.5 rounded-lg text-xs text-mc-text-secondary hover:bg-mc-hover hover:text-mc-text cursor-pointer disabled:opacity-50"
                >
                  编辑
                </button>
                <button
                  onClick={() => removeCommand(row.name)}
                  disabled={busy}
                  className="mc-press w-7 h-7 flex items-center justify-center rounded-lg text-mc-text-muted hover:text-mc-error hover:bg-mc-error/10 cursor-pointer disabled:opacity-50"
                  title="删除"
                  aria-label={`删除 ${row.name}`}
                >
                  <Trash2 size={13} strokeWidth={1.75} />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 其它配置项：整份文件原文 */}
      <section>
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-sm font-semibold text-mc-text">其它配置项</h3>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" icon={<RefreshCw size={12} />} onClick={() => load()} disabled={busy}>
              重新载入
            </Button>
            <Button variant="brand" size="sm" icon={<Save size={12} />} onClick={saveRaw} disabled={busy || !rawDirty}>
              保存
            </Button>
          </div>
        </div>
        <p className="text-xs text-mc-text-muted mb-2">
          上面两栏没覆盖的键（model、small_model、permission、instructions、theme 等）直接改这份原文。
          保存会校验 JSONC，非法内容不会落盘。
        </p>
        <div className="mc-card p-2">
          <div className="flex items-center gap-1.5 px-1 pb-1.5 text-2xs text-mc-text-muted">
            <FileCode size={12} />
            <span className="font-mono truncate">{path || '~/.config/opencode/opencode.jsonc'}</span>
            {rawDirty && <span className="ml-auto text-mc-text-secondary">未保存</span>}
          </div>
          <textarea
            value={rawText}
            onChange={(e) => {
              setRawText(e.target.value)
              setRawDirty(true)
            }}
            spellCheck={false}
            className="w-full h-72 rounded-lg bg-mc-fill border border-mc-separator px-3 py-2 font-mono text-2xs leading-relaxed text-mc-text focus:outline-none focus:border-mc-accent resize-y"
          />
        </div>
      </section>

      {/* Agent 弹窗 */}
      <Modal open={agentModal} onClose={() => setAgentModal(false)} title={agentEditing ? `编辑 Agent ${agentForm.name}` : '添加 Agent'}>
        <div className="space-y-3">
          <Input
            variant="box"
            label="名称"
            value={agentForm.name}
            disabled={agentEditing}
            onChange={(e) => setAgentForm({ ...agentForm, name: e.target.value })}
            placeholder="reviewer"
          />
          {agentEditing && (
            <p className="text-2xs text-mc-text-muted">改名请先删除再新建 —— 内核按 agents 下的键名识别 Agent。</p>
          )}
          <Input
            variant="box"
            label="描述"
            value={agentForm.description ?? ''}
            onChange={(e) => setAgentForm({ ...agentForm, description: e.target.value })}
            placeholder="给主 Agent 看的用途说明"
          />
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-mc-text-secondary">模式</label>
            <div className="mc-segment-track inline-flex items-center p-[2px] rounded-lg">
              {AGENT_MODES.map((m) => (
                <button
                  key={m.id || 'none'}
                  onClick={() => setAgentForm({ ...agentForm, mode: m.id })}
                  className={`mc-press px-2.5 h-7 rounded-[6px] text-xs cursor-pointer ${
                    (agentForm.mode ?? '') === m.id ? 'mc-segment-thumb text-mc-text font-medium' : 'text-mc-text-muted hover:text-mc-text'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <p className="text-2xs text-mc-text-muted">primary 能在会话里直接切换，subagent 只能被主 Agent 派发。</p>
          </div>
          <Input
            variant="box"
            label="模型（可选）"
            value={agentForm.model ?? ''}
            onChange={(e) => setAgentForm({ ...agentForm, model: e.target.value })}
            placeholder="provider/model，留空跟随会话模型"
          />
          <div className="space-y-1">
            <label className="block text-xs font-medium text-mc-text-secondary">系统提示（可选）</label>
            <textarea
              value={agentForm.system ?? ''}
              onChange={(e) => setAgentForm({ ...agentForm, system: e.target.value })}
              rows={4}
              spellCheck={false}
              className="w-full rounded-lg bg-mc-fill border border-mc-separator px-3 py-2 text-xs leading-relaxed text-mc-text focus:outline-none focus:border-mc-accent resize-y"
            />
          </div>
          <Input
            variant="box"
            label="步数上限（可选）"
            type="number"
            min={1}
            value={agentForm.steps === '' || agentForm.steps === null ? '' : agentForm.steps}
            onChange={(e) => setAgentForm({ ...agentForm, steps: e.target.value === '' ? '' : Number(e.target.value) })}
            placeholder="留空用内核默认"
          />
          <div className="flex items-center gap-4 pt-1">
            <Switch
              checked={agentForm.hidden === true}
              onChange={() => setAgentForm({ ...agentForm, hidden: !agentForm.hidden })}
              label="在列表里隐藏"
            />
            <Switch
              checked={agentForm.disabled === true}
              onChange={() => setAgentForm({ ...agentForm, disabled: !agentForm.disabled })}
              label="停用"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" size="sm" onClick={() => setAgentModal(false)}>
              取消
            </Button>
            <Button variant="brand" size="sm" onClick={saveAgent} disabled={busy || !agentForm.name.trim()}>
              保存
            </Button>
          </div>
        </div>
      </Modal>

      {/* 命令弹窗 */}
      <Modal open={commandModal} onClose={() => setCommandModal(false)} title={commandEditing ? `编辑命令 /${commandForm.name}` : '添加命令'}>
        <div className="space-y-3">
          <Input
            variant="box"
            label="名称"
            value={commandForm.name}
            disabled={commandEditing}
            onChange={(e) => setCommandForm({ ...commandForm, name: e.target.value })}
            placeholder="review"
          />
          {commandEditing && (
            <p className="text-2xs text-mc-text-muted">改名请先删除再新建 —— 内核按 commands 下的键名识别命令。</p>
          )}
          <Input
            variant="box"
            label="描述"
            value={commandForm.description ?? ''}
            onChange={(e) => setCommandForm({ ...commandForm, description: e.target.value })}
            placeholder="在命令列表里显示的说明"
          />
          <div className="space-y-1">
            <label className="block text-xs font-medium text-mc-text-secondary">模板（必填）</label>
            <textarea
              value={commandForm.template ?? ''}
              onChange={(e) => setCommandForm({ ...commandForm, template: e.target.value })}
              rows={5}
              spellCheck={false}
              placeholder="发给模型的正文，可用 $ARGUMENTS 带入命令后的参数"
              className="w-full rounded-lg bg-mc-fill border border-mc-separator px-3 py-2 text-xs leading-relaxed text-mc-text focus:outline-none focus:border-mc-accent resize-y"
            />
          </div>
          <Input
            variant="box"
            label="指定 Agent（可选）"
            value={commandForm.agent ?? ''}
            onChange={(e) => setCommandForm({ ...commandForm, agent: e.target.value })}
            placeholder="留空用当前会话的 Agent"
          />
          <Input
            variant="box"
            label="模型（可选）"
            value={commandForm.model ?? ''}
            onChange={(e) => setCommandForm({ ...commandForm, model: e.target.value })}
            placeholder="provider/model"
          />
          <div className="flex items-center gap-4 pt-1">
            <Switch
              checked={commandForm.subagent === true}
              onChange={() => setCommandForm({ ...commandForm, subagent: !commandForm.subagent })}
              label="作为子 Agent 运行"
            />
            <Switch
              checked={commandForm.subtask === true}
              onChange={() => setCommandForm({ ...commandForm, subtask: !commandForm.subtask })}
              label="作为子任务运行"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" size="sm" onClick={() => setCommandModal(false)}>
              取消
            </Button>
            <Button
              variant="brand"
              size="sm"
              onClick={saveCommand}
              disabled={busy || !commandForm.name.trim() || !(commandForm.template ?? '').trim()}
            >
              保存
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
