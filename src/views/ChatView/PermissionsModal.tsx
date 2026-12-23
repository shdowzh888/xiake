// 权限与授权
//
// 两类规则，action / resource 的词表归内核所有，界面上原样显示、不在这里编造：
// 1. 本会话规则 — session.get().permissions（会话级预设）：可新增、单条删除、整体清空
// 2. 已保存授权 — permission.saved.list()（「始终允许」落地的规则）：可逐条撤销
//
// 内核只校验 effect（非法值报 Expected Permission.Effect），action 不校验：
// 写错 action 能落库但规则不会生效，所以表单里把这件事说清楚。
//
// 实测（2026-12-06）：deny 生效 —— 把 shell / execute / bash 一起 deny 后，模型直接报告
// 「本会话没有 shell / bash 类工具可用」，工具被内核从工具集里摘掉。
// ask 有问题 —— 会话级 ask 规则下工具卡在 running、界面不弹权限确认框，所以表单不提供「询问」。
//
// 由 ChatView 在打开时才挂载：首次渲染即「读取中」，effect 里只发起异步读取。

import { useEffect, useMemo, useState } from 'react'
import { Shield, ShieldCheck, Trash2, RefreshCw, Plus } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import Button from '@/components/ui/Button'
import Spinner from '@/components/ui/Spinner'
import { getEngine } from '@/lib/engine'
import { useChatStore } from '@/stores/chatStore'
import { isEphemeralSessionId } from '@/stores/chatFlow'
import { useUIStore } from '@/stores/uiStore'
import type { KernelPermissionRule, SavedPermission } from '@/lib/xiakeTypes'

const EFFECT_LABEL: Record<string, string> = {
  allow: '放行',
  deny: '拒绝',
  ask: '询问',
}

const EFFECT_CLASS: Record<string, string> = {
  allow: 'text-mc-success',
  deny: 'text-mc-error',
  ask: 'text-mc-warning',
}

const FIELD_CLASS =
  'h-8 px-2 text-xs bg-mc-fill border border-transparent focus:bg-mc-surface focus:border-mc-border-subtle rounded-lg text-mc-text placeholder:text-mc-text-muted outline-none'

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

interface DraftRule {
  action: string
  resource: string
  effect: 'allow' | 'deny'
}

export default function PermissionsModal({ onClose }: { onClose: () => void }) {
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const permissionRequests = useChatStore((s) => s.permissionRequests)
  const addToast = useUIStore((s) => s.addToast)
  const [rules, setRules] = useState<KernelPermissionRule[]>([])
  const [saved, setSaved] = useState<SavedPermission[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [draft, setDraft] = useState<DraftRule | null>(null)

  const realSessionID = currentSessionID && !isEphemeralSessionId(currentSessionID) ? currentSessionID : null

  useEffect(() => {
    let alive = true
    const run = async () => {
      try {
        const [session, savedRes] = await Promise.all([
          realSessionID ? getEngine().getSession(realSessionID) : Promise.resolve(null),
          getEngine().listSavedPermissions(),
        ])
        if (!alive) return
        setRules(Array.isArray(session?.permissions) ? session.permissions : [])
        setSaved(savedRes.ok ? savedRes.data ?? [] : [])
        setError(savedRes.ok ? null : savedRes.error || '读取已保存授权失败')
      } catch (e) {
        if (!alive) return
        setError(errText(e))
      } finally {
        if (alive) setLoading(false)
      }
    }
    void run()
    return () => {
      alive = false
    }
  }, [realSessionID, tick])

  const reload = () => {
    setLoading(true)
    setTick((n) => n + 1)
  }

  // 动作候选：只来自本机真实出现过的东西（现有规则 + 待处理的权限请求），不凭空列词表
  const knownActions = useMemo(() => {
    const set = new Set<string>()
    for (const r of rules) if (r.action) set.add(r.action)
    for (const list of Object.values(permissionRequests)) {
      for (const req of list) if (req?.permission) set.add(req.permission)
    }
    return [...set]
  }, [rules, permissionRequests])

  // 写规则统一走这里：内核 session.update 无返回值，写完回读一次
  const writeRules = async (next: KernelPermissionRule[], okMsg: string) => {
    const targetSessionID = realSessionID
    if (!targetSessionID) return false
    setBusy('rules')
    try {
      await getEngine().updateSession(targetSessionID, { permissions: next })
      const fresh = await getEngine().getSession(targetSessionID)
      // 等待期间用户切了会话，不把旧会话规则写进当前弹窗
      if (useChatStore.getState().currentSessionID === targetSessionID) {
        setRules(Array.isArray(fresh?.permissions) ? fresh.permissions : [])
      }
      addToast(okMsg, 'success')
      return true
    } catch (e) {
      addToast(`写入失败：${errText(e)}`, 'error')
      return false
    } finally {
      setBusy(null)
    }
  }

  const addRule = async () => {
    if (!draft) return
    const action = draft.action.trim()
    const resource = draft.resource.trim()
    if (!action || !resource) return
    const ok = await writeRules([...rules, { action, resource, effect: draft.effect }], '已添加规则')
    if (ok) setDraft(null)
  }

  const removeRule = (index: number) =>
    writeRules(
      rules.filter((_, i) => i !== index),
      '已删除这条规则',
    )

  const clearRules = () => writeRules([], '已清空本会话规则')

  const revoke = async (id: string) => {
    setBusy(id)
    try {
      const r = await getEngine().removeSavedPermission(id)
      if (r.ok) {
        setSaved((prev) => prev.filter((p) => p.id !== id))
        addToast('已撤销这条授权', 'success')
      } else {
        addToast(`撤销失败：${r.error || '未知错误'}`, 'error')
      }
    } catch (e) {
      addToast(`撤销失败：${errText(e)}`, 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <Modal open onClose={onClose} title="权限与授权" width="max-w-lg">
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-8 text-xs text-mc-text-muted">
          <Spinner size={13} tone="muted" />
          正在读取权限规则…
        </div>
      ) : (
        <div className="space-y-5">
          {error && <p className="text-xs text-mc-error">{error}</p>}

          {/* 本会话规则 */}
          <section>
            <div className="mb-2 flex items-center justify-between">
              <div className="mc-label flex items-center gap-1.5 text-mc-text-muted">
                <Shield size={12} strokeWidth={1.75} />
                本会话规则
              </div>
              {realSessionID && (
                <div className="flex items-center gap-1">
                  {rules.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<Trash2 size={12} />}
                      disabled={busy === 'rules'}
                      onClick={() => void clearRules()}
                    >
                      清空
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Plus size={12} />}
                    disabled={busy === 'rules'}
                    onClick={() => setDraft({ action: '', resource: '', effect: 'allow' })}
                  >
                    新增规则
                  </Button>
                </div>
              )}
            </div>

            {!realSessionID ? (
              <p className="text-xs text-mc-text-muted">
                {currentSessionID ? '离线临时对话没有会话级权限规则。' : '先打开一个会话，才能查看它的会话级规则。'}
              </p>
            ) : (
              <>
                {rules.length === 0 ? (
                  <p className="text-xs text-mc-text-muted">这个会话没有预设规则，权限按默认策略逐次询问。</p>
                ) : (
                  <div className="space-y-1">
                    {rules.map((r, i) => (
                      <div
                        key={`${r.action}-${r.resource}-${i}`}
                        className="flex items-center gap-2 rounded-lg border border-mc-separator px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-mono text-xs text-mc-text">{r.action}</div>
                          <div className="mt-0.5 overflow-hidden text-ellipsis whitespace-nowrap font-mono text-2xs text-mc-text-muted">
                            {r.resource}
                          </div>
                        </div>
                        <span className={`shrink-0 text-2xs ${EFFECT_CLASS[r.effect] ?? 'text-mc-text-muted'}`}>
                          {EFFECT_LABEL[r.effect] ?? r.effect}
                        </span>
                        <button
                          onClick={() => void removeRule(i)}
                          disabled={busy === 'rules'}
                          title="删除这条规则"
                          className="mc-press shrink-0 p-1 text-mc-text-muted hover:text-mc-error rounded-md cursor-pointer disabled:opacity-40"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {draft && (
                  <div className="mt-2 space-y-2 rounded-lg border border-mc-separator p-3">
                    <div className="flex gap-2">
                      <input
                        list="xiake-perm-actions"
                        value={draft.action}
                        onChange={(e) => setDraft({ ...draft, action: e.target.value })}
                        placeholder="动作（如 shell）"
                        className={`min-w-0 flex-1 ${FIELD_CLASS}`}
                      />
                      <input
                        value={draft.resource}
                        onChange={(e) => setDraft({ ...draft, resource: e.target.value })}
                        placeholder="资源（如 * 或 src/**）"
                        className={`min-w-0 flex-1 ${FIELD_CLASS}`}
                      />
                      <select
                        value={draft.effect}
                        onChange={(e) => setDraft({ ...draft, effect: e.target.value as DraftRule['effect'] })}
                        className={`shrink-0 ${FIELD_CLASS}`}
                      >
                        <option value="allow">放行</option>
                        <option value="deny">拒绝</option>
                      </select>
                    </div>
                    <datalist id="xiake-perm-actions">
                      {knownActions.map((a) => (
                        <option key={a} value={a} />
                      ))}
                    </datalist>
                    <p className="text-2xs leading-relaxed text-mc-text-muted">
                      动作名由内核决定（实测常见：shell / execute / bash），写错不会报错，但这条规则也不会生效。
                      效果只给「放行 / 拒绝」：「询问」实测会让这一轮卡住、界面也不弹确认框，查清前先不提供。
                    </p>
                    <div className="flex items-center justify-end gap-1.5">
                      <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
                        取消
                      </Button>
                      <Button
                        variant="brand"
                        size="sm"
                        disabled={busy === 'rules' || !draft.action.trim() || !draft.resource.trim()}
                        onClick={() => void addRule()}
                      >
                        添加
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>

          {/* 已保存授权 */}
          <section>
            <div className="mb-2 flex items-center justify-between">
              <div className="mc-label flex items-center gap-1.5 text-mc-text-muted">
                <ShieldCheck size={12} strokeWidth={1.75} />
                已保存授权
              </div>
              <Button variant="ghost" size="sm" icon={<RefreshCw size={12} />} onClick={reload}>
                刷新
              </Button>
            </div>
            {saved.length === 0 ? (
              <p className="text-xs text-mc-text-muted">
                还没有「始终允许」留下的授权。在权限确认里选「始终」后会出现在这里，可以随时撤销。
              </p>
            ) : (
              <div className="space-y-1">
                {saved.map((p) => (
                  <div key={p.id} className="flex items-center gap-2 rounded-lg border border-mc-separator px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-xs text-mc-text">{p.action}</div>
                      <div className="mt-0.5 overflow-hidden text-ellipsis whitespace-nowrap font-mono text-2xs text-mc-text-muted">
                        {p.resource}
                      </div>
                    </div>
                    <Button
                      variant="danger"
                      size="sm"
                      icon={<Trash2 size={12} />}
                      disabled={busy === p.id}
                      onClick={() => void revoke(p.id)}
                    >
                      撤销
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </Modal>
  )
}
