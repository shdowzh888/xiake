// 设置 · 插件 —— 安装 / 启用 / 更新 / 移除内核插件
//
// 内核没有插件管理 API：安装、移除、启用都靠改 opencode.jsonc 的 plugins 数组，
// 由主进程改写后重启内核生效。插件的 server 部分在宿主进程内执行任意代码，
// 所以安装前必须有一次明确的「来源可信」确认。

import { useEffect, useState } from 'react'
import { Download, Plug, Puzzle, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react'
import Button from '@/components/ui/Button'
import Modal from '@/components/ui/Modal'
import Spinner from '@/components/ui/Spinner'
import StatusDot from '@/components/ui/StatusDot'
import Switch from '@/components/ui/Switch'
import EmptyHint from '@/components/ui/EmptyHint'
import { PLUGIN_INSTALL_BUSY, usePluginsStore } from '@/stores/pluginsStore'
import type { PluginConfigEntry, PluginInfo } from '@/lib/xiakeTypes'

/** 特性徽标：内核声明了哪个才显示哪个 */
const FEATURES: { key: 'server' | 'tui' | 'rpc' | 'gui'; label: string }[] = [
  { key: 'server', label: 'server' },
  { key: 'tui', label: 'tui' },
  { key: 'rpc', label: 'rpc' },
  { key: 'gui', label: 'gui' },
]

/** 插件身份：id 缺失时退回来源标识（npm 包名 / 本地目录） */
function pluginKey(p: PluginInfo): string {
  if (p.id) return p.id
  if (p.source?.type === 'local') return p.source.path ?? ''
  return p.source?.target ?? ''
}

/** 展示名：id 缺失时用来源标识兜底 */
function pluginLabel(p: PluginInfo): string {
  if (p.id) return p.id
  if (p.source?.type === 'local') return p.source.path ?? '本地插件'
  if (p.source?.type === 'package') return p.source.target ?? '未命名插件'
  if (p.source?.type === 'builtin') return '内置插件'
  if (p.source?.type === 'sdk') return 'SDK 插件'
  return '未命名插件'
}

/** 来源说明 */
function sourceLabel(p: PluginInfo): string {
  const s = p.source
  if (!s) return '未知来源'
  if (s.type === 'package') return s.version ? `${s.target ?? '未知包'}@${s.version}` : (s.target ?? '未知包')
  if (s.type === 'local') return s.path ?? '本地目录'
  if (s.type === 'builtin') return '内置'
  if (s.type === 'sdk') return 'SDK'
  return '未知来源'
}

/**
 * 禁用状态：opencode.jsonc 的 plugins 数组里 `-${id}` 表示禁用，
 * 后面的同 id 条目可以再启用 —— 所以以最后一条匹配为准。
 */
function isDisabled(id: string, entries: PluginConfigEntry[]): boolean {
  if (!id) return false
  let disabled = false
  for (const entry of entries) {
    const pkg = typeof entry === 'string' ? entry : entry?.package
    if (!pkg) continue
    if (pkg === `-${id}`) disabled = true
    else if (pkg === id) disabled = false
  }
  return disabled
}

/** 输入类型识别：只用于确认框里说明来源 */
function describeTarget(input: string): string {
  if (/^(file:\/\/|\.|[a-zA-Z]:[\\/]|\/)/.test(input)) return '本地目录'
  if (/^(github:|git\+|git:|https?:|ssh:)/.test(input)) return 'Git 仓库'
  if (input.startsWith('@')) return 'npm 包（scoped）'
  return 'npm 包'
}

interface PluginRowProps {
  plugin: PluginInfo
  entries: PluginConfigEntry[]
  busy: string | null
  onUpdate: (id: string, target?: string) => void
  onToggle: (id: string, enabled: boolean) => void
  onRemove: (id: string, target?: string) => void
}

function PluginRow({ plugin, entries, busy, onUpdate, onToggle, onRemove }: PluginRowProps) {
  const key = pluginKey(plugin)
  const name = pluginLabel(plugin)
  const disabled = isDisabled(key, entries)
  const failed = plugin.state?.status === 'failed'
  const outdated = plugin.source?.outdated === true
  // 内置 / SDK 插件不在 plugins 数组里，没有「禁用」这回事
  const canToggle = plugin.source?.type === 'package' || plugin.source?.type === 'local'
  const busyHere = busy === key

  const dotTone = failed ? 'error' : disabled ? 'muted' : 'success'
  const statusText = failed ? '加载失败' : disabled ? '已禁用' : '正常'

  return (
    <div className="mc-group-row gap-2">
      <span className="mc-tile mc-tile-lg mc-tile-teal">
        <Puzzle size={15} strokeWidth={1.75} />
      </span>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <h4 className="text-sm font-medium text-mc-text truncate max-w-full">{name}</h4>
          {FEATURES.filter((f) => plugin.features?.[f.key]).map((f) => (
            <span key={f.key} className="text-2xs text-mc-text-secondary bg-mc-fill px-1.5 py-0.5 rounded">
              {f.label}
            </span>
          ))}
          {outdated && (
            <span className="text-2xs text-mc-warning bg-mc-warning/10 px-1.5 py-0.5 rounded">有新版本</span>
          )}
          {disabled && <span className="text-2xs text-mc-text-muted bg-mc-fill px-1.5 py-0.5 rounded">已禁用</span>}
          {!key && <span className="text-2xs text-mc-text-muted bg-mc-fill px-1.5 py-0.5 rounded">无 id</span>}
        </div>

        <div className="mt-0.5 flex items-center gap-1.5 text-2xs text-mc-text-muted min-w-0">
          <StatusDot tone={dotTone} />
          <span className="truncate">{sourceLabel(plugin)}</span>
          <span className="shrink-0">· {statusText}</span>
        </div>

        {failed && plugin.state?.error && (
          <p className="mt-0.5 text-2xs text-mc-error leading-relaxed break-words">{plugin.state.error}</p>
        )}
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {canToggle ? (
          <Switch
            checked={!disabled}
            onChange={(next) => onToggle(key, next)}
            disabled={busyHere || !key}
            label={disabled ? `启用 ${name}` : `禁用 ${name}`}
          />
        ) : (
          <span className="text-2xs text-mc-text-muted px-1">{plugin.source?.type === 'builtin' ? '内置' : 'SDK'}</span>
        )}

        {/* 内核的 check 是全局的：检查按钮放在区块头部，不在每行重复 */}
        {outdated && (
          <button
            onClick={() => onUpdate(key, plugin.source?.type === 'package' ? plugin.source.target : undefined)}
            disabled={busyHere || !key}
            title="更新到新版本"
            className="mc-press h-7 px-2 rounded-lg text-2xs text-mc-text-accent hover:bg-mc-hover cursor-pointer disabled:opacity-50 inline-flex items-center gap-1"
          >
            <Download size={11} strokeWidth={1.75} />
            更新
          </button>
        )}

        {/* 内置 / SDK 插件不在 plugins 数组里，移除它们没有意义 */}
        {canToggle && (
          <button
            onClick={() => onRemove(key, plugin.source?.target)}
            disabled={busyHere || !key}
            title="移除插件"
            aria-label={`移除 ${name}`}
            className="mc-press w-7 h-7 flex items-center justify-center rounded-lg text-mc-text-muted hover:text-mc-error hover:bg-mc-error/10 cursor-pointer disabled:opacity-50"
          >
            <Trash2 size={13} strokeWidth={1.75} />
          </button>
        )}
      </div>
    </div>
  )
}

export default function PluginsTab() {
  const { plugins, entries, loading, error, checking, busy, load, check, update, install, remove, setEnabled } =
    usePluginsStore()

  const [input, setInput] = useState('')
  const [installOpen, setInstallOpen] = useState(false)
  const [removeTarget, setRemoveTarget] = useState<{ id: string; target?: string } | null>(null)

  useEffect(() => {
    void load()
  }, [load])

  const target = input.trim()
  const busyAny = busy !== null
  const installing = busy === PLUGIN_INSTALL_BUSY
  const removing = removeTarget !== null && busy === removeTarget.id

  // 弹窗在操作完成前不关：确认按钮转圈，成败由 toast 报
  const doInstall = async () => {
    const done = await install(target)
    if (done) {
      setInstallOpen(false)
      setInput('')
    }
  }

  const doRemove = async () => {
    if (!removeTarget) return
    const done = await remove(removeTarget.id, removeTarget.target)
    if (done) setRemoveTarget(null)
  }

  if (loading && plugins.length === 0) {
    return (
      <div className="flex items-center justify-center h-64">
        <Spinner size={16} tone="muted" />
      </div>
    )
  }

  return (
    <div className="max-w-2xl space-y-5">
      {/* 安全边界：插件代码等同于本机代码 */}
      <div className="mc-card p-3 flex items-start gap-2">
        <ShieldAlert size={13} strokeWidth={1.75} className="text-mc-warning mt-0.5 shrink-0" />
        <p className="text-sm text-mc-text-secondary leading-relaxed">
          插件在内核宿主进程内运行，可以加工具、命令、Agent 与界面扩展。插件代码等同于本机代码 ——
          仅安装你信任来源的插件。
        </p>
      </div>

      {/* 失败提示：store 的 error 与 toast 双通道 */}
      {error && (
        <div className="mc-card p-2.5 flex items-start gap-2">
          <StatusDot tone="error" className="mt-1" />
          <p className="text-2xs text-mc-error leading-relaxed break-words">{error}</p>
        </div>
      )}

      {/* 安装 */}
      <section>
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-sm font-semibold text-mc-text">安装插件</h3>
          <Button variant="ghost" size="sm" icon={<RefreshCw size={12} />} onClick={() => load()} disabled={busyAny}>
            刷新
          </Button>
        </div>
        <p className="text-xs text-mc-text-muted mb-2 leading-relaxed">
          支持 npm 包名（<span className="font-mono">opencode-acme-plugin</span>）、带版本（
          <span className="font-mono">name@1.2.0</span>）、scoped 包（
          <span className="font-mono">@acme/opencode-plugin</span>）、git 规格（
          <span className="font-mono">github:owner/repo</span>）与本地目录（
          <span className="font-mono">./plugins/local</span>）。
        </p>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' && target && !busyAny) {
                e.preventDefault()
                setInstallOpen(true)
              }
            }}
            placeholder="npm 包名 / git 规格 / 本地目录"
            spellCheck={false}
            disabled={busyAny}
            className="mc-field flex-1 font-mono"
          />
          <Button
            variant="brand"
            size="sm"
            icon={<Plug size={12} />}
            onClick={() => setInstallOpen(true)}
            disabled={busyAny || !target}
          >
            安装
          </Button>
        </div>
      </section>

      {/* 已装插件 */}
      <section>
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-mc-text">已装插件</h3>
            <span className="text-2xs text-mc-text-muted tabular-nums">{plugins.length} 个</span>
          </div>
          {/* 内核的 plugin.check 是全局检查：只放一个入口，不在每行重复 */}
          <button
            onClick={() => void check()}
            disabled={checking || busy !== null}
            title="检查全部已装插件的更新"
            className="mc-press h-7 px-2 rounded-lg text-2xs text-mc-text-secondary hover:bg-mc-hover hover:text-mc-text cursor-pointer disabled:opacity-50"
          >
            {checking ? '检查中…' : '检查更新'}
          </button>
        </div>
        {plugins.length === 0 ? (
          <div className="flex h-56">
            <EmptyHint
              icon={Puzzle}
              title="还没有安装插件"
              description="在上面填一个 npm 包名、git 规格或本地目录，插件会写进 opencode.jsonc 的 plugins 字段"
            />
          </div>
        ) : (
          <div className="mc-group animate-rise">
            {plugins.map((p, i) => (
              <PluginRow
                key={`${pluginKey(p) || 'plugin'}-${i}`}
                plugin={p}
                entries={entries}
                busy={busy}
                onUpdate={(id, target) => void update(id, target)}
                onToggle={(id, enabled) => void setEnabled(id, enabled)}
                onRemove={(id, target) => setRemoveTarget({ id, target })}
              />
            ))}
          </div>
        )}
      </section>

      {/* 安装确认 —— 插件在宿主进程内跑任意代码，必须过一次人工确认 */}
      <Modal open={installOpen} onClose={() => setInstallOpen(false)} title="安装插件">
        <div className="space-y-3">
          <div className="mc-card p-3 space-y-1">
            <p className="text-sm text-mc-text leading-relaxed">
              即将安装 <span className="font-mono break-all">{target}</span>
            </p>
            <p className="text-2xs text-mc-text-muted">来源类型：{describeTarget(target)}</p>
          </div>
          <p className="text-xs text-mc-warning leading-relaxed">
            插件会在宿主进程内执行任意代码，仅安装你信任来源的插件。
          </p>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" size="sm" onClick={() => setInstallOpen(false)} disabled={installing}>
              取消
            </Button>
            <Button variant="brand" size="sm" onClick={doInstall} disabled={busyAny}>
              {installing ? <Spinner size={11} /> : null}
              我信任，继续安装
            </Button>
          </div>
        </div>
      </Modal>

      {/* 移除确认 */}
      <Modal open={removeTarget !== null} onClose={() => setRemoveTarget(null)} title="移除插件">
        <div className="space-y-3">
          <p className="text-sm text-mc-text leading-relaxed">
            将从 opencode.jsonc 的 plugins 里移除 <span className="font-mono break-all">{removeTarget?.id}</span>
            ，它的工具与命令也会随之失效。此操作不可撤销。
          </p>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" size="sm" onClick={() => setRemoveTarget(null)} disabled={removing}>
              取消
            </Button>
            <Button
              variant="danger"
              size="sm"
              icon={removing ? <Spinner size={11} /> : <Trash2 size={12} />}
              onClick={doRemove}
              disabled={busyAny}
            >
              移除
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
