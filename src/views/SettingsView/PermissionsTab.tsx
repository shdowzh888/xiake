// 设置 · 权限 —— 全局权限规则编辑器
//
// 这里改的是「全局默认策略」：opencode.jsonc 的 permissions 数组，
// 由主进程增量改写后重启内核宿主生效（保存会短暂中断当前会话）。
//
// 与聊天里的「权限与授权」弹窗是两套东西，不要混：
//   那个弹窗 —— 会话级规则 + 「始终允许」的落地产物（可撤销）
//   这个页面 —— 全局规则（改配置）+ 已保存授权（只读展示）
//
// 规则条目：action / resource 由内核定词表，effect 决定放行与否。
// 写错 action 不会报错，但规则不会生效 —— 所以表里把这点说清楚。

import { useCallback, useEffect, useRef, useState } from 'react'
import { Plus, RefreshCw, Save, ShieldCheck, Trash2, Undo2, AlertTriangle } from 'lucide-react'
import Button from '@/components/ui/Button'
import Spinner from '@/components/ui/Spinner'
import StatusDot from '@/components/ui/StatusDot'
import { getAPI, isElectron } from '@/lib/ipc'
import { useUIStore } from '@/stores/uiStore'
import type { PermissionPolicy, PermissionSavedInfo } from '@/lib/xiakeTypes'

/** effect → 中文文案 */
const EFFECT_LABEL: Record<PermissionPolicy['effect'], string> = {
  allow: '允许',
  deny: '拒绝',
  ask: '询问',
}

/** effect → 语义色 */
const EFFECT_TONE: Record<PermissionPolicy['effect'], string> = {
  allow: 'text-mc-success',
  deny: 'text-mc-error',
  ask: 'text-mc-warning',
}

const EFFECT_OPTIONS: PermissionPolicy['effect'][] = ['allow', 'deny', 'ask']

/** effect 下拉：不用 mc-field（它的 w-full 会把下拉撑满整行），单列一列固定宽度 */
const SELECT_CLASS =
  'h-7 shrink-0 rounded-lg border border-mc-separator bg-mc-fill px-2 text-xs text-mc-text focus:outline-none focus:border-mc-accent'

/** action / resource 的常用值提示 —— 只是 datalist 建议，输入框自由可填 */
const ACTION_HINTS = ['bash', 'edit', 'webfetch', 'tool']
const RESOURCE_HINTS = ['*', 'git *', '**/*.ts', '**/*.md']

/** 规整内核返回的规则条目：effect 只认三种，action / resource 缺失的条目直接丢掉 */
function normalizeRules(input: unknown): PermissionPolicy[] {
  if (!Array.isArray(input)) return []
  const out: PermissionPolicy[] = []
  for (const raw of input) {
    const r = raw as Partial<PermissionPolicy> | null
    if (!r || typeof r !== 'object') continue
    const action = typeof r.action === 'string' ? r.action.trim() : ''
    const resource = typeof r.resource === 'string' ? r.resource.trim() : ''
    if (!action || !resource) {
      console.warn('[PermissionsTab] 丢弃不完整的权限规则条目:', raw)
      continue
    }
    const effect = EFFECT_OPTIONS.includes(r.effect as PermissionPolicy['effect'])
      ? (r.effect as PermissionPolicy['effect'])
      : 'ask'
    out.push({ action, resource, effect })
  }
  return out
}

/** 已保存授权：字段缺失时优雅降级，只显示内核真给出来的 */
function savedTitle(s: PermissionSavedInfo): string {
  if (typeof s.resource === 'string' && s.resource) return s.resource
  if (typeof s.action === 'string' && s.action) return s.action
  if (typeof s.id === 'string' && s.id) return s.id
  return '未命名授权'
}

function savedMeta(s: PermissionSavedInfo): string[] {
  // effect 单独用徽标显示，这里不再重复
  const parts: string[] = []
  if (typeof s.action === 'string' && s.action) parts.push(s.action)
  if (typeof s.projectID === 'string' && s.projectID) parts.push(s.projectID)
  if (typeof s.id === 'string' && s.id) parts.push(s.id)
  return parts
}

/** 一个字段都认不出来时，把键值对摊开当兜底展示 */
function savedFallback(s: PermissionSavedInfo): string[] {
  return Object.entries(s)
    .slice(0, 3)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
}

export default function PermissionsTab() {
  const addToast = useUIStore((s) => s.addToast)
  const [rules, setRules] = useState<PermissionPolicy[]>([])
  const [draft, setDraft] = useState<PermissionPolicy[]>([])
  const [saved, setSaved] = useState<PermissionSavedInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const loadSeqRef = useRef(0)

  const load = useCallback(async (silent = false) => {
    if (!isElectron()) {
      setLoading(false)
      return
    }
    const seq = ++loadSeqRef.current
    if (!silent) setLoading(true)
    try {
      const r = await getAPI().engine.permissionRules()
      if (seq !== loadSeqRef.current) return
      if (!r.ok) {
        setError(r.error ?? '读取权限规则失败')
        return
      }
      setError(null)
      const loaded = normalizeRules(r.rules)
      setRules(loaded)
      setDraft(loaded)
      setSaved(Array.isArray(r.saved) ? r.saved : [])
    } catch (e) {
      if (seq !== loadSeqRef.current) return
      setError(e instanceof Error ? e.message : '读取权限规则失败')
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const id = window.setTimeout(() => { void load() }, 0)
    return () => window.clearTimeout(id)
  }, [load])

  // 加载完成前不算「有改动」：加载期间 draft 还是空、rules 已到，
  // 这时若把保存按钮点亮，用户手快点一下就会把自己的规则清空
  const dirty = !loading && JSON.stringify(draft) !== JSON.stringify(rules)

  const updateRule = (index: number, patch: Partial<PermissionPolicy>) => {
    setDraft((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)))
  }

  const addRule = () => {
    setDraft((prev) => [...prev, { action: '', resource: '', effect: 'ask' }])
  }

  const removeRule = (index: number) => {
    setDraft((prev) => prev.filter((_, i) => i !== index))
  }

  const resetDraft = () => {
    setDraft(rules.map((r) => ({ ...r })))
  }

  const save = async () => {
    if (!isElectron()) return
    // 主进程只收 action / resource 都是字符串的条目，这里先把空行拦下来
    const payload: PermissionPolicy[] = []
    for (let i = 0; i < draft.length; i++) {
      const action = draft[i].action.trim()
      const resource = draft[i].resource.trim()
      if (!action || !resource) {
        addToast(`第 ${i + 1} 条规则的 action 与 resource 都要填`, 'error')
        return
      }
      payload.push({ action, resource, effect: draft[i].effect })
    }
    setBusy(true)
    try {
      const r = await getAPI().engine.permissionRuleSave(payload)
      if (!r.ok) {
        const msg = r.error ?? '保存权限规则失败'
        setError(msg)
        addToast(msg, 'error')
        return
      }
      setError(null)
      if (!r.changed) addToast('内容无变化，未写盘', 'info')
      else if (r.restarted) addToast('权限规则已保存，内核已重启生效', 'success')
      else addToast('权限规则已保存', 'success')
    } catch (e) {
      const msg = e instanceof Error ? e.message : '保存权限规则失败'
      setError(msg)
      addToast(msg, 'error')
    } finally {
      setBusy(false)
      // 无论成败都回读：写入已落盘但宿主重启失败时列表不能停在旧状态
      await load(true)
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
      {/* 全局规则 */}
      <section>
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-sm font-semibold text-mc-text">全局权限规则</h3>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              icon={<RefreshCw size={12} />}
              onClick={() => void load()}
              disabled={busy}
            >
              刷新
            </Button>
            <Button variant="secondary" size="sm" icon={<Plus size={12} />} onClick={addRule} disabled={busy}>
              新增规则
            </Button>
          </div>
        </div>
        <p className="text-xs text-mc-text-muted mb-3 leading-relaxed">
          规则写进 opencode.jsonc 的 permissions 数组，<span className="text-mc-warning">保存后会重启内核宿主生效</span>
          ，当前会话会短暂中断。action 与 resource 由内核定词表（常见：bash / edit / webfetch /
          tool），写错不会报错但规则不生效。
        </p>

        {error && (
          <div className="mc-card p-2.5 flex items-start gap-2 mb-3">
            <StatusDot tone="error" className="mt-1" />
            <p className="text-2xs text-mc-error leading-relaxed break-words">{error}</p>
          </div>
        )}

        {draft.length === 0 ? (
          <div className="mc-card p-4 text-2xs text-mc-text-muted leading-relaxed">
            {dirty ? '已删除全部规则，保存后生效。' : '没有额外规则，所有工具操作都会按默认策略询问。'}
          </div>
        ) : (
          <div className="mc-group">
              {draft.map((rule, i) => (
                <div key={i} className="mc-group-row gap-2">
                  <input
                    value={rule.action}
                    onChange={(e) => updateRule(i, { action: e.target.value })}
                    placeholder="action"
                    list="xiake-perm-action-hint"
                    spellCheck={false}
                    disabled={busy}
                    aria-label={`第 ${i + 1} 条规则的 action`}
                    className="mc-field font-mono flex-1 min-w-0"
                  />
                  <input
                    value={rule.resource}
                    onChange={(e) => updateRule(i, { resource: e.target.value })}
                    placeholder="resource"
                    list="xiake-perm-resource-hint"
                    spellCheck={false}
                    disabled={busy}
                    aria-label={`第 ${i + 1} 条规则的 resource`}
                    className="mc-field font-mono flex-1 min-w-0"
                  />
                  <select
                    value={rule.effect}
                    onChange={(e) => updateRule(i, { effect: e.target.value as PermissionPolicy['effect'] })}
                    disabled={busy}
                    aria-label={`第 ${i + 1} 条规则的效果`}
                    className={SELECT_CLASS}
                  >
                    {EFFECT_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {EFFECT_LABEL[opt]}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={() => removeRule(i)}
                    disabled={busy}
                    title="删除这条规则"
                    aria-label={`删除第 ${i + 1} 条规则`}
                    className="mc-press w-7 h-7 shrink-0 flex items-center justify-center rounded-lg text-mc-text-muted hover:text-mc-error hover:bg-mc-error/10 cursor-pointer disabled:opacity-40"
                  >
                    <Trash2 size={13} strokeWidth={1.75} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <datalist id="xiake-perm-action-hint">
              {ACTION_HINTS.map((a) => (
                <option key={a} value={a} />
              ))}
            </datalist>
            <datalist id="xiake-perm-resource-hint">
              {RESOURCE_HINTS.map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>

          {dirty && (
            <div className="mt-3 flex items-center justify-end gap-2">
              <Button variant="ghost" size="sm" icon={<Undo2 size={12} />} onClick={resetDraft} disabled={busy}>
                还原
              </Button>
              <Button
                variant="brand"
                size="sm"
                icon={busy ? <Spinner size={11} /> : <Save size={12} />}
                onClick={save}
                disabled={busy}
              >
                {busy ? '保存中…' : '保存并重启内核'}
              </Button>
            </div>
          )}
      </section>

      {/* 已保存授权（只读） */}
      <section>
        <div className="flex items-center gap-2 mb-1">
          <h3 className="text-sm font-semibold text-mc-text">已保存授权</h3>
          <span className="text-2xs text-mc-text-muted tabular-nums">{saved.length} 条</span>
        </div>
        <p className="text-xs text-mc-text-muted mb-3 leading-relaxed">
          聊天里勾过「始终允许」的记录，内核落地在 permission.saved。这里只读展示，撤销请到聊天里的「权限与授权」弹窗。
        </p>

        {saved.length === 0 ? (
          <div className="mc-card p-4 flex items-start gap-2">
            <AlertTriangle size={13} strokeWidth={1.75} className="text-mc-text-muted mt-0.5 shrink-0" />
            <p className="text-2xs text-mc-text-muted leading-relaxed">
              没有已保存授权。内核宿主未运行时读不到这份列表 —— 启动宿主后再刷新。
            </p>
          </div>
        ) : (
          <div className="mc-group">
            {saved.map((s, i) => {
              const meta = savedMeta(s)
              const fallback = meta.length === 0 ? savedFallback(s) : []
              return (
                <div key={typeof s.id === 'string' && s.id ? s.id : i} className="mc-group-row gap-2">
                  <span className="mc-tile mc-tile-teal shrink-0">
                    <ShieldCheck size={14} strokeWidth={1.75} />
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium text-mc-text truncate font-mono">{savedTitle(s)}</p>
                    {(meta.length > 0 || fallback.length > 0) && (
                      <p className="mt-0.5 text-2xs text-mc-text-muted truncate font-mono">
                        {(meta.length > 0 ? meta : fallback).join(' · ')}
                      </p>
                    )}
                  </div>
                  {typeof s.effect === 'string' && s.effect in EFFECT_TONE && (
                    <span className={`shrink-0 text-2xs ${EFFECT_TONE[s.effect as PermissionPolicy['effect']]}`}>
                      {EFFECT_LABEL[s.effect as PermissionPolicy['effect']]}
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
