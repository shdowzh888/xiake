// 设置视图 — Phase 4 T4.1 改造
// 左侧 tab 列 + 右侧内容区；Provider 折叠卡片；主题预览放大；字号实时预览

import { useState, useEffect, useCallback } from 'react'
import { isElectron, getAPI } from '@/lib/ipc'
import { safeJsonParse } from '@/lib/safeJson'
import { loadAllApiKeys, setApiKey, deleteApiKey } from '@/lib/secret'
import { Settings as SettingsIcon, Palette, Info, Shield, ShieldCheck, CheckCircle, ChevronDown, ExternalLink, User, Cpu, Plug, Gauge, Trash2 } from 'lucide-react'
import Logo from '@/components/ui/Logo'
import { useUIStore, type SettingsTab as StoreTab } from '@/stores/uiStore'
import { useChatStore, selectors } from '@/stores/chatStore'
import { PROVIDER_TEMPLATES } from '@/config/providerTemplates'
import { loadModelParams, saveModelParams, type ModelParamsMap, type ProviderParams } from '@/lib/modelParams'
import Button from '@/components/ui/Button'
import StatusDot from '@/components/ui/StatusDot'
import Spinner from '@/components/ui/Spinner'
import ViewHeader from '@/components/ui/ViewHeader'
import Disclosure from '@/components/ui/Disclosure'
import KernelTab from './KernelTab'
import AppearanceTab from './AppearanceTab'
import FreeModelsPanel from './FreeModelsPanel'
import PluginsTab from './PluginsTab'
import PermissionsTab from './PermissionsTab'
import UsageTab from './UsageTab'

// 设置页的 tab 联合直接用 uiStore 的（权限 / 用量已并入 store 的 SettingsTab）
type SettingsTab = StoreTab

interface CustomProviderEntry {
  id: string
  name: string
  endpoint: string
  type: 'openai-compatible' | 'anthropic'
  enabled?: boolean
  models: { id: string; name: string }[]
}

export default function SettingsView() {
  const settingsTab = useUIStore((s) => s.settingsTab)
  const setSettingsTab = useUIStore((s) => s.setSettingsTab)
  const [tab, setTab] = useState<SettingsTab>(settingsTab)

  useEffect(() => { setTab(settingsTab) }, [settingsTab])

  const tabs: { id: SettingsTab; icon: typeof SettingsIcon; label: string; tint: string }[] = [
    { id: 'appearance', icon: Palette, label: '外观', tint: 'mc-tile-amber' },
    { id: 'providers', icon: Shield, label: 'Provider', tint: 'mc-tile-indigo' },
    { id: 'kernel', icon: Cpu, label: '内核', tint: 'mc-tile-violet' },
    { id: 'plugins', icon: Plug, label: '插件', tint: 'mc-tile-sky' },
    { id: 'permissions', icon: ShieldCheck, label: '权限', tint: 'mc-tile-coral' },
    { id: 'usage', icon: Gauge, label: '用量', tint: 'mc-tile-sky' },
    { id: 'about', icon: Info, label: '关于', tint: 'mc-tile-teal' },
  ]

  return (
    <div className="flex flex-col h-full bg-mc-chrome">
      <ViewHeader
        icon={SettingsIcon}
        tint="coral"
        title="设置"
        sub="外观 · Provider · 内核 · 插件 · 权限 · 用量 · 关于"
      />
      <div className="flex flex-1 min-h-0">
        {/* 左侧 tab 列：底材层，色块只标识「这是哪一类」 */}
        <aside className="w-44 shrink-0 px-3 pt-1 pb-3 space-y-1">
          {tabs.map(({ id, icon: Icon, label, tint }) => (
            <button
              key={id}
              onClick={() => { setTab(id); setSettingsTab(id) }}
              className={`mc-press w-full flex items-center gap-2.5 px-2 h-9 text-sm rounded-lg cursor-pointer ${
                tab === id
                  ? 'bg-mc-bg-active text-mc-text font-medium'
                  : 'text-mc-text-secondary hover:bg-mc-hover hover:text-mc-text'
              }`}
            >
              <span className={`mc-tile ${tint}`}>
                <Icon size={14} strokeWidth={1.75} />
              </span>
              {label}
            </button>
          ))}
        </aside>
        {/* 右侧内容区：内容面 */}
        <div className="flex-1 overflow-y-auto bg-mc-surface shadow-[inset_1px_0_0_var(--separator)]">
          <div className="mx-auto w-full max-w-2xl px-6 py-6">
            {tab === 'appearance' && <AppearanceTab />}
            {tab === 'providers' && <ProvidersTab />}
            {tab === 'kernel' && <KernelTab />}
            {tab === 'plugins' && <PluginsTab />}
            {tab === 'permissions' && <PermissionsTab />}
            {tab === 'usage' && <UsageTab />}
            {tab === 'about' && <AboutTab />}
          </div>
        </div>
      </div>
    </div>
  )
}

// === Providers ===
function ProvidersTab() {
  const [apiKeys, setApiKeys] = useState<Record<string, string>>({})
  const [customProviders, setCustomProviders] = useState<CustomProviderEntry[]>([])
  const [saving, setSaving] = useState<string | null>(null)
  const [dynamicModels, setDynamicModels] = useState<Record<string, { id: string; name: string }[]>>({})
  const [fetchingModels, setFetchingModels] = useState<Record<string, boolean>>({})

  const serverConnected = useChatStore(selectors.serverConnected)
  const serverReady = useChatStore(selectors.serverReady)
  const serverOk = serverConnected || serverReady

  // 参数面板：per-provider 参数 + 内核侧已知模型（写入配置时按模型条目落点）
  const [paramsMap, setParamsMap] = useState<ModelParamsMap>({})
  const [kernelModels, setKernelModels] = useState<Record<string, string[]>>({})
  // Key 与参数都读回后才渲染卡片：ProviderCard / ParamsEditor 是用 props 初始化本地 state 的，
  // 挂载时拿到空值就再也同步不进来（已保存的 Endpoint / 参数 / 自定义模型显示为空，
  // 点「+ 添加模型」还会用空列表覆盖掉已保存的自定义模型）
  const [loaded, setLoaded] = useState(false)

  const refreshAllModels = useCallback(async (keys: Record<string, string>) => {
    const { fetchModelsForProvider } = await import('@/lib/providerModels')
    const newModels: Record<string, { id: string; name: string }[]> = {}
    for (const pid of Object.keys(keys)) {
      if (!keys[pid]) continue
      setFetchingModels(prev => ({ ...prev, [pid]: true }))
      try {
        const result = await fetchModelsForProvider(pid, keys[pid])
        if (result && result.fetched) {
          newModels[pid] = result.models.map(m => ({ id: m.id, name: m.name || m.id }))
        }
      } catch (e) { console.warn('[SettingsView] refresh dyn models failed:', e) }
      setFetchingModels(prev => ({ ...prev, [pid]: false }))
    }
    setDynamicModels(prev => ({ ...prev, ...newModels }))
  }, [])

  const loadKeys = useCallback(async () => {
    try {
      if (isElectron()) {
        try {
          const [keys, rawCustom] = await Promise.all([
            loadAllApiKeys(),
            getAPI().settings.get('customProviders').catch(() => null),
          ])
          setApiKeys(keys)
          setCustomProviders(safeJsonParse<CustomProviderEntry[]>(rawCustom, []))
          void refreshAllModels(keys)
        } catch (e) {
          console.warn('[SettingsView] load api keys failed:', e)
        }
      }
      const params = await loadModelParams().catch(() => ({}))
      setParamsMap(params)
    } finally {
      setLoaded(true)
    }
  }, [refreshAllModels])

  useEffect(() => { void loadKeys() }, [loadKeys])

  useEffect(() => {
    if (!serverOk) return
    import('@/lib/engine').then(({ getEngine }) =>
      getEngine().listProviders()
        .then(ps => setKernelModels(Object.fromEntries((ps || []).map((p: any) => [p.id, (p.models || []).map((m: any) => m.id)]))))
        .catch(() => {}))
  }, [serverOk])

  const saveKey = async (id: string, key: string) => {
    if (!isElectron()) return
    setSaving(id)
    const trimmed = key.trim()
    if (trimmed) { await setApiKey(id, trimmed) } else { await deleteApiKey(id) }
    setApiKeys(prev => {
      const next = { ...prev }
      if (trimmed) next[id] = trimmed; else delete next[id]
      return next
    })
    // 内核配置同步不再看 serverOk：删凭据是纯文件操作（摘掉 opencode.jsonc 里的 apiKey），
    // 宿主没起来也该立刻生效；失败必须让用户看见，不能再静默吞掉
    try {
      const { getEngine } = await import('@/lib/engine')
      if (trimmed) { await getEngine().setAuth(id, trimmed) } else { await getEngine().removeAuth(id) }
    } catch (e) {
      console.warn('[SettingsView] sync key to kernel config failed:', e)
      const msg = e instanceof Error ? e.message : String(e)
      useUIStore.getState().addToast(
        trimmed ? `API Key 未能同步到内核配置：${msg}` : `凭据未能从内核配置中删除：${msg}`,
        'error',
      )
    }
    setSaving(null)
    if (trimmed) {
      const { fetchModelsForProvider } = await import('@/lib/providerModels')
      setFetchingModels(prev => ({ ...prev, [id]: true }))
      try {
        const result = await fetchModelsForProvider(id, trimmed)
        if (result && result.fetched) {
          setDynamicModels(prev => ({ ...prev, [id]: result.models.map(m => ({ id: m.id, name: m.name || m.id })) }))
        }
      } catch (e) { console.warn('[SettingsView] fetch models failed:', e) }
      setFetchingModels(prev => ({ ...prev, [id]: false }))
    } else {
      setDynamicModels(prev => { const next = { ...prev }; delete next[id]; return next })
    }
  }

  // 汇总所有已知模型 ID（内核目录 + 模板 + 动态拉取 + 自定义）—— 参数按模型条目写入内核配置
  const collectModelsByProvider = (sourceParams: ModelParamsMap = paramsMap): Record<string, string[]> => {
    const map: Record<string, string[]> = {}
    const add = (id: string, ids: string[]) => {
      if (!ids?.length) return
      map[id] = [...new Set([...(map[id] || []), ...ids])]
    }
    for (const tpl of PROVIDER_TEMPLATES) add(tpl.id, tpl.models.map(m => m.id))
    for (const [pid, models] of Object.entries(dynamicModels)) add(pid, models.map(m => m.id))
    for (const [pid, ids] of Object.entries(kernelModels)) add(pid, ids)
    for (const [pid, pp] of Object.entries(sourceParams)) {
      add(pid, (pp.customModels ?? []).map(m => m.id.trim()).filter(Boolean))
    }
    return map
  }

  const saveParams = async (id: string, patch: Partial<ProviderParams>) => {
    const next = { ...paramsMap, [id]: { ...paramsMap[id], ...patch } }
    setParamsMap(next)
    try {
      // 必须传最新 next，否则刚新增的 customModels 不会进入 modelsByProvider 而漏写参数
      await saveModelParams(next, collectModelsByProvider(next))
    } catch (e) {
      console.warn('[SettingsView] save params failed:', e)
      useUIStore.getState().addToast(`模型参数未能同步到内核配置：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  const removeCustomProvider = async (id: string) => {
    if (!isElectron() || saving !== null) return
    setSaving(id)
    try {
      const existingRaw = await getAPI().settings.get('customProviders')
      const existing = safeJsonParse<CustomProviderEntry[]>(existingRaw, [])
      const nextList = existing.filter((p) => p.id !== id)
      await getAPI().settings.set('customProviders', JSON.stringify(nextList))
      await deleteApiKey(id)
      setCustomProviders(nextList)
      setApiKeys((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
      try {
        const { getEngine } = await import('@/lib/engine')
        await getEngine().removeAuth(id)
      } catch (e) {
        useUIStore.getState().addToast(
          `已从列表移除，但清理内核配置凭据失败：${e instanceof Error ? e.message : String(e)}`,
          'error',
        )
        return
      }
      useUIStore.getState().addToast('已删除自定义 Provider', 'success')
    } catch (e) {
      useUIStore.getState().addToast(`删除失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setSaving(null)
    }
  }

  if (!loaded) {
    return (
      <div className="flex items-center justify-center h-64">
        <Spinner size={16} tone="muted" />
      </div>
    )
  }

  return (
    <div className="max-w-2xl space-y-6">
      {/* OpenCode 账号 */}
      <div>
        <h3 className="text-sm font-semibold text-mc-text mb-1">OpenCode 账号</h3>
        <p className="text-xs text-mc-text-muted mb-3">登录后免费模型按账号额度计费；未登录只能匿名使用，额度极小。</p>
        <OpencodeAccountCard />
      </div>

      {/* 免费模型：默认挑选规则 + 失效记录 */}
      <FreeModelsPanel />

      {/* 外部 Provider */}
      <div>
        <h3 className="text-sm font-semibold text-mc-text mb-1">外部 Provider</h3>
        <p className="text-xs text-mc-text-muted mb-3">填入 API Key 后自动获取可用模型列表。Key 安全存储于本地。</p>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {PROVIDER_TEMPLATES.map((tpl) => (
            <ProviderCard
              key={tpl.id}
              template={tpl}
              apiKey={apiKeys[tpl.id] || ''}
              isConfigured={!!apiKeys[tpl.id]}
              dynModels={dynamicModels[tpl.id]}
              isFetching={fetchingModels[tpl.id]}
              isSaving={saving === tpl.id}
              params={paramsMap[tpl.id] || {}}
              onParams={(patch) => saveParams(tpl.id, patch)}
              onSave={(key) => saveKey(tpl.id, key)}
            />
          ))}
          {customProviders.map((cp) => (
            <SavedCustomProviderCard
              key={cp.id}
              provider={cp}
              apiKey={apiKeys[cp.id] || ''}
              isSaving={saving === cp.id}
              onSaveKey={(key) => saveKey(cp.id, key)}
              onRemove={() => void removeCustomProvider(cp.id)}
            />
          ))}
          <CustomProviderCard
            apiKeys={apiKeys}
            onKeysUpdate={setApiKeys}
            onListUpdate={setCustomProviders}
          />
        </div>
      </div>
    </div>
  )
}

// === OpenCode 账号（device 登录）===
// 凭据落在应用自己的内核库（~/.xiake/opencode/opencode.db），与官方桌面端 / CLI 互不相干。
function OpencodeAccountCard() {
  const [status, setStatus] = useState<'loading' | 'connected' | 'disconnected'>('loading')
  const [credType, setCredType] = useState<'oauth' | 'key' | null>(null)
  const [credLabel, setCredLabel] = useState<string | null>(null)
  const [attempt, setAttempt] = useState<{ attemptID: string; url: string; code: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = async () => {
    if (!isElectron()) {
      setStatus('disconnected')
      return
    }
    try {
      const r = await getAPI().engine.accountStatus()
      if (!r.ok) {
        setError(r.error ?? '读取账号状态失败')
        setStatus('disconnected')
        return
      }
      setError(null)
      setStatus(r.connected ? 'connected' : 'disconnected')
      setCredType(r.type ?? null)
      setCredLabel(r.label ?? null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setStatus('disconnected')
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  // 授权中：内核自己轮询上游，这里只查 attempt 状态
  useEffect(() => {
    if (!attempt) return
    let cancelled = false
    const timer = setInterval(async () => {
      if (cancelled) return
      try {
        const r = await getAPI().engine.accountLoginStatus(attempt.attemptID)
        if (cancelled) return
        if (!r.ok) {
          setAttempt(null)
          setError(r.error ?? '查询授权状态失败')
          return
        }
        if (r.status === 'complete') {
          setAttempt(null)
          useUIStore.getState().addToast('OpenCode 账号已连接', 'success')
          refresh()
        } else if (r.status === 'failed' || r.status === 'expired') {
          setAttempt(null)
          setError(r.status === 'expired' ? '授权码已过期，请重新登录' : (r.message ?? '授权失败'))
        }
      } catch (e) {
        if (cancelled) return
        setAttempt(null)
        setError(e instanceof Error ? e.message : String(e))
      }
    }, 2000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [attempt])

  const start = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await getAPI().engine.accountLoginStart()
      if (!r.ok || !r.attemptID || !r.url) {
        setError(r.error ?? '无法发起登录')
        return
      }
      // instructions 形如 "Enter code: XXXX-XXXX"
      const code = (r.instructions ?? '').replace(/^.*?:\s*/, '').trim()
      setAttempt({ attemptID: r.attemptID, url: r.url, code })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const cancel = async () => {
    if (!attempt) return
    const id = attempt.attemptID
    setAttempt(null)
    try {
      await getAPI().engine.accountLoginCancel(id)
    } catch {}
  }

  const logout = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await getAPI().engine.accountLogout()
      if (!r.ok) {
        setError(r.error ?? '退出失败')
        return
      }
      useUIStore.getState().addToast('已退出 OpenCode 账号', 'success')
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mc-card p-4">
      <div className="flex items-start gap-3">
        <span className="mc-tile mc-tile-lg mc-tile-coral">
          <User size={16} strokeWidth={1.75} />
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-mc-text">账号连接</span>
            {status === 'loading' && <Spinner size={10} tone="muted" />}
            {status === 'connected' && <StatusDot tone="success" />}
          </div>
          <p className="text-2xs text-mc-text-muted mt-0.5">
            {status === 'connected'
              ? `已连接${credType === 'oauth' ? '（账号登录）' : '（API key）'}${credLabel ? ` · ${credLabel}` : ''}`
              : '未连接。免费模型此时走匿名额度，用完即 429。'}
          </p>
          {error && <p className="text-2xs text-mc-error mt-1">{error}</p>}

          {attempt ? (
            <div className="mt-2.5 space-y-2">
              <p className="text-2xs text-mc-text-secondary">
                在浏览器打开授权页，输入代码{' '}
                <span className="font-mono text-mc-text select-all">{attempt.code || '—'}</span>
              </p>
              <div className="flex items-center gap-2">
                <a
                  href={attempt.url}
                  target="_blank"
                  rel="noopener"
                  className="inline-flex items-center gap-1 text-2xs text-mc-text-secondary hover:text-mc-text-accent underline underline-offset-2"
                >
                  打开授权页 <ExternalLink size={9} />
                </a>
                <Button size="sm" variant="ghost" onClick={cancel}>
                  取消
                </Button>
                <Spinner size={10} tone="muted" />
              </div>
            </div>
          ) : (
            <div className="mt-2.5 flex items-center gap-2">
              {status === 'connected' ? (
                <Button size="sm" variant="danger" onClick={logout} disabled={busy}>
                  退出登录
                </Button>
              ) : (
                <Button size="sm" variant="brand" onClick={start} disabled={busy || status === 'loading'}>
                  登录 OpenCode 账号
                </Button>
              )}
              {busy && <Spinner size={10} tone="muted" />}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// === Provider 折叠卡片 ===
function ProviderCard({ template, apiKey, isConfigured, dynModels, isFetching, isSaving, params, onParams, onSave }: {
  template: typeof PROVIDER_TEMPLATES[number]
  apiKey: string
  isConfigured: boolean
  dynModels?: { id: string; name: string }[]
  isFetching?: boolean
  isSaving?: boolean
  params: ProviderParams
  onParams: (patch: Partial<ProviderParams>) => void
  onSave: (key: string) => void
}) {
  const [expanded, setExpanded] = useState(!isConfigured)
  // 本地 draft：只在失焦 / 回车时提交。原先 onChange 每敲一个字符就 saveKey ——
  // 每次都会写 opencode.jsonc、重启内核宿主、发一次模型列表请求，
  // 而且受控输入框还会被异步回写的旧值吞字
  const [draft, setDraft] = useState(apiKey)
  const commit = () => {
    const next = draft.trim()
    if (next === apiKey.trim()) return
    onSave(next)
  }
  const displayModels = dynModels || template.models

  return (
    <div className="mc-card overflow-hidden">
      {/* 折叠 header */}
      <button
        onClick={() => setExpanded(!expanded)}
        className="mc-press w-full flex items-center gap-3 px-4 py-3 hover:bg-mc-hover transition-colors text-left cursor-pointer"
        aria-expanded={expanded}
      >
        <span className="mc-tile mc-tile-lg mc-tile-indigo">
          <Shield size={16} strokeWidth={1.75} />
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-mc-text">{template.name}</span>
            {isConfigured && <StatusDot tone="success" />}
            {isFetching && <Spinner size={10} tone="muted" />}
          </div>
          <p className="text-2xs text-mc-text-muted truncate">{template.endpoint}</p>
        </div>
        <ChevronDown size={12} className={`text-mc-text-muted transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`} />
      </button>

      {/* 展开内容：弹簧高度，收起时不是硬切，中途再点会带着速度反向 */}
      <Disclosure open={expanded}>
          <div className="px-4 pb-4 pt-3 border-t border-mc-separator space-y-2.5">
          {/* 模型 chips */}
          <div className="flex flex-wrap gap-1">
            {displayModels.map(m => (
              <span key={m.id} className={`text-2xs px-1.5 py-0.5 rounded bg-mc-fill ${dynModels ? 'text-mc-text-secondary' : 'text-mc-text-muted'}`}>{m.name}</span>
            ))}
          </div>
          {/* API Key 输入 */}
          <div className="flex items-center gap-2">
            <input
              type="password"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
              }}
              placeholder={apiKey ? '••••••••（已配置）' : `输入 ${template.envKey || template.name} API Key...`}
              className="mc-field flex-1"
            />
            {isSaving && <Spinner size={12} tone="muted" />}
          </div>
          {isConfigured && (
            <button
              onClick={() => {
                setDraft('')
                onSave('')
              }}
              disabled={isSaving}
              className="mc-press text-2xs text-mc-text-muted hover:text-mc-error transition-colors cursor-pointer disabled:opacity-50"
              title="从本地加密存储与内核配置（opencode.jsonc）里一起删除该 Provider 的凭据"
            >
              移除凭据
            </button>
          )}
          {template.website && (
            <a href={template.website} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-2xs text-mc-text-secondary hover:text-mc-text-accent underline underline-offset-2">
              获取 Key <ExternalLink size={9} />
            </a>
          )}
            {/* per-provider 参数（baseURL / 温度 / 最大输出） */}
            <ParamsEditor params={params} onParams={onParams} />
          </div>
      </Disclosure>
    </div>
  )
}

// === 参数编辑器（per-provider，写入内核配置） ===
function ParamsEditor({ params, onParams }: {
  params: ProviderParams
  onParams: (patch: Partial<ProviderParams>) => void
}) {
  const [open, setOpen] = useState(false)
  const [baseURL, setBaseURL] = useState(params.baseURL || '')
  const [maxTokens, setMaxTokens] = useState(params.maxTokens ? String(params.maxTokens) : '')
  const [temp, setTemp] = useState<number | undefined>(params.temperature)
  const [topP, setTopP] = useState<number | undefined>(params.topP)
  const [limitContext, setLimitContext] = useState(params.limit?.context ? String(params.limit.context) : '')
  const [limitOutput, setLimitOutput] = useState(params.limit?.output ? String(params.limit.output) : '')
  const [models, setModels] = useState<{ id: string; name?: string }[]>(params.customModels ?? [])

  const saveLimit = (ctx: string, out: string) => {
    const lc = parseInt(ctx, 10), lo = parseInt(out, 10)
    const ok = Number.isFinite(lc) && Number.isFinite(lo) && lc > 0 && lo > 0
    onParams({ limit: ok ? { context: lc, output: lo } : undefined })
  }

  return (
    <div className="pt-1">
      <button
        onClick={() => setOpen(!open)}
        className="mc-press flex items-center gap-1 text-2xs text-mc-text-muted hover:text-mc-text transition-colors cursor-pointer"
        aria-expanded={open}
      >
        <ChevronDown size={10} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
        高级配置（Endpoint / 模型 / 参数）
      </button>
      <Disclosure open={open}>
          <div className="mt-2 space-y-2">
          <div className="flex items-center gap-2">
            <span className="text-2xs text-mc-text-muted w-14 shrink-0">Endpoint</span>
            <input
              type="text"
              value={baseURL}
              onChange={(e) => setBaseURL(e.target.value)}
              onBlur={() => onParams({ baseURL: baseURL.trim() || undefined })}
              placeholder="自定义 API 端点（留空用默认）"
              className="mc-field mc-field-dense flex-1 font-mono"
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-2xs text-mc-text-muted w-14 shrink-0">温度</span>
            <input
              type="range" min={0} max={2} step={0.1}
              value={temp ?? 0.7}
              onChange={(e) => setTemp(parseFloat(e.target.value))}
              onPointerUp={() => onParams({ temperature: temp })}
              onKeyUp={() => onParams({ temperature: temp })}
              className="flex-1 accent-mc-accent"
            />
            <span className="text-2xs text-mc-text w-9 text-right font-mono">{temp ?? '默认'}</span>
            {temp !== undefined && (
              <button
                onClick={() => { setTemp(undefined); onParams({ temperature: undefined }) }}
                className="text-2xs text-mc-text-muted hover:text-mc-text shrink-0"
              >
                重置
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-2xs text-mc-text-muted w-14 shrink-0">topP</span>
            <input
              type="range" min={0} max={1} step={0.05}
              value={topP ?? 0.95}
              onChange={(e) => setTopP(parseFloat(e.target.value))}
              onPointerUp={() => onParams({ topP: topP })}
              onKeyUp={() => onParams({ topP: topP })}
              className="flex-1 accent-mc-accent"
            />
            <span className="text-2xs text-mc-text w-9 text-right font-mono">{topP ?? '默认'}</span>
            {topP !== undefined && (
              <button
                onClick={() => { setTopP(undefined); onParams({ topP: undefined }) }}
                className="text-2xs text-mc-text-muted hover:text-mc-text shrink-0"
              >
                重置
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-2xs text-mc-text-muted w-14 shrink-0">最大输出</span>
            <input
              type="number" min={128} step={128}
              value={maxTokens}
              onChange={(e) => setMaxTokens(e.target.value)}
              onBlur={() => {
                const n = parseInt(maxTokens, 10)
                onParams({ maxTokens: Number.isFinite(n) && n > 0 ? n : undefined })
              }}
              placeholder="模型默认"
              className="mc-field mc-field-dense w-28 tabular-nums"
            />
            <span className="text-2xs text-mc-text-muted">tokens</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-2xs text-mc-text-muted w-14 shrink-0">上下文</span>
            <input
              type="number" min={1024} step={1024}
              value={limitContext}
              onChange={(e) => setLimitContext(e.target.value)}
              onBlur={(e) => { saveLimit(e.target.value, limitOutput); }}
              placeholder="模型默认"
              className="mc-field mc-field-dense w-28 tabular-nums"
            />
            <span className="text-2xs text-mc-text-muted">tokens（与输出成对生效）</span>
          </div>
          <input
            type="number" min={128} step={128}
            value={limitOutput}
            onChange={(e) => setLimitOutput(e.target.value)}
            onBlur={(e) => { saveLimit(limitContext, e.target.value); }}
            placeholder="输出上限（留空用模型默认）"
            className="mc-field mc-field-dense tabular-nums"
          />

          {/* 自定义模型：内核目录里没有的新模型，手工添加 id + 显示名 */}
          <div className="pt-2 border-t border-mc-separator">
            <div className="flex items-center justify-between pt-1">
              <span className="text-2xs text-mc-text-secondary font-medium">自定义模型</span>
              <button
                onClick={() => { const next = [...models, { id: '', name: '' }]; setModels(next); onParams({ customModels: next.filter(m => m.id.trim()) }) }}
                className="mc-press text-2xs text-mc-text-secondary hover:text-mc-text-accent cursor-pointer"
              >
                + 添加模型
              </button>
            </div>
            {(params.customModels ?? []).length === 0 && models.length === 0 && (
              <p className="text-2xs text-mc-text-muted mt-1">内核目录里没有的模型（如刚发布的版本）可在此手工登记</p>
            )}
            {models.map((m, idx) => (
              <div key={idx} className="flex items-center gap-1.5 mt-1.5">
                <input
                  type="text"
                  value={m.id}
                  onChange={(e) => {
                    const next = models.map((x, i) => i === idx ? { ...x, id: e.target.value } : x)
                    setModels(next)
                  }}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                  onBlur={() => {
                    // 失焦只把非空条目同步给内核，不从本地草稿里把正在编辑的空行误删（比如先点显示名再填 ID）
                    const trimmed = models.map(x => ({ ...x, id: x.id.trim() })).filter(x => x.id)
                    onParams({ customModels: trimmed })
                  }}
                  placeholder="模型 ID（如 deepseek-v4.2）"
                  className="mc-field mc-field-dense flex-1 min-w-0 font-mono"
                />
                <input
                  type="text"
                  value={m.name || ''}
                  onChange={(e) => {
                    const next = models.map((x, i) => i === idx ? { ...x, name: e.target.value } : x)
                    setModels(next)
                  }}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                  onBlur={() => onParams({ customModels: models.filter(x => x.id.trim()) })}
                  placeholder="显示名（可选）"
                  className="mc-field mc-field-dense flex-1 min-w-0"
                />
                <button
                  onClick={() => {
                    const next = models.filter((_, i) => i !== idx).filter(x => x.id.trim())
                    setModels(next)
                    onParams({ customModels: next })
                  }}
                  className="mc-press text-2xs text-mc-error hover:underline shrink-0 px-1 cursor-pointer"
                >
                  删
                </button>
              </div>
            ))}
          </div>

            <p className="text-2xs text-mc-text-muted">写入内核配置并对该 Provider 全部模型生效，保存后内核自动重连</p>
          </div>
      </Disclosure>
    </div>
  )
}

// === 已保存的自定义 Provider 卡片（支持查看、改 Key 与删除）===
function SavedCustomProviderCard({
  provider,
  apiKey,
  isSaving,
  onSaveKey,
  onRemove,
}: {
  provider: CustomProviderEntry
  apiKey: string
  isSaving: boolean
  onSaveKey: (key: string) => void
  onRemove: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState(apiKey)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const commit = () => {
    const next = draft.trim() || 'none'
    setDraft(next)
    if (next === apiKey.trim()) return
    onSaveKey(next)
  }

  return (
    <div className="mc-card overflow-hidden">
      <button
        onClick={() => setExpanded(!expanded)}
        className="mc-press w-full flex items-center gap-3 px-4 py-3 hover:bg-mc-hover transition-colors text-left cursor-pointer"
        aria-expanded={expanded}
      >
        <span className="mc-tile mc-tile-lg mc-tile-teal">
          <Shield size={16} strokeWidth={1.75} />
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-mc-text truncate">{provider.name}</span>
            <span className="text-2xs text-mc-text-muted bg-mc-fill px-1.5 py-0.5 rounded shrink-0">自定义</span>
            {apiKey && <StatusDot tone="success" />}
          </div>
          <p className="text-2xs text-mc-text-muted truncate">{provider.endpoint}</p>
        </div>
        <ChevronDown size={12} className={`text-mc-text-muted transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`} />
      </button>

      <Disclosure open={expanded}>
        <div className="px-4 pb-4 pt-3 border-t border-mc-separator space-y-2.5">
          {provider.models.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {provider.models.map((m) => (
                <span key={m.id} className="text-2xs px-1.5 py-0.5 rounded bg-mc-fill text-mc-text-secondary font-mono">
                  {m.name || m.id}
                </span>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2">
            <input
              type="password"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
              }}
              placeholder="API Key（留空为 none）"
              className="mc-field flex-1"
            />
            {isSaving && <Spinner size={12} tone="muted" />}
          </div>
          <div className="flex items-center justify-between pt-1">
            <span className="text-2xs text-mc-text-muted font-mono truncate">{provider.id}</span>
            {confirmDelete ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={onRemove}
                  disabled={isSaving}
                  className="mc-press text-2xs text-mc-error hover:underline cursor-pointer disabled:opacity-50"
                >
                  确认删除
                </button>
                <button
                  onClick={() => setConfirmDelete(false)}
                  className="mc-press text-2xs text-mc-text-muted hover:text-mc-text cursor-pointer"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                onClick={() => setConfirmDelete(true)}
                disabled={isSaving}
                className="mc-press inline-flex items-center gap-1 text-2xs text-mc-text-muted hover:text-mc-error transition-colors cursor-pointer disabled:opacity-50"
              >
                <Trash2 size={11} />
                删除
              </button>
            )}
          </div>
        </div>
      </Disclosure>
    </div>
  )
}

// === 自定义 Provider 卡片 ===
function CustomProviderCard({ apiKeys, onKeysUpdate, onListUpdate }: {
  apiKeys: Record<string, string>
  onKeysUpdate: (keys: Record<string, string>) => void
  onListUpdate: (list: CustomProviderEntry[]) => void
}) {
  const [name, setName] = useState('')
  const [endpoint, setEndpoint] = useState('')
  const [apiKey, setApiKeyInput] = useState('')
  const [modelsInput, setModelsInput] = useState('')
  const [saved, setSaved] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const addToast = useUIStore((s) => s.addToast)

  const handleAdd = async () => {
    if (!isElectron() || submitting) return
    setSubmitting(true)
    try {
      const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
      // 纯中文或符号名会退化为空 slug：补随机短串避免多个中文自定义 Provider ID 碰撞互相覆盖
      const customId = slug
        ? `custom_${slug}`
        : `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
      const keyValue = apiKey.trim() || 'none'
      const modelIds = modelsInput
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      await setApiKey(customId, keyValue)
      const keys = { ...apiKeys, [customId]: keyValue }
      const existingRaw = await getAPI().settings.get('customProviders')
      const existing = safeJsonParse<CustomProviderEntry[]>(existingRaw, [])
      const updated: CustomProviderEntry[] = [
        ...existing.filter((p) => p.id !== customId),
        {
          id: customId,
          name: name.trim(),
          endpoint: endpoint.trim(),
          type: 'openai-compatible' as const,
          enabled: true,
          models: modelIds.map((id) => ({ id, name: id })),
        },
      ]
      await getAPI().settings.set('customProviders', JSON.stringify(updated))
      // 内核（Agent 模式）只认 opencode.jsonc 里的 provider 配置：把 endpoint 与模型条目同步进去。
      // syncConfig 在主进程内若配置有变更已自动重启宿主，无需再额外调 connect()
      try {
        const r = await getAPI().engine.syncConfig({
          params: {
            [customId]: {
              baseURL: endpoint.trim(),
              customModels: modelIds.map((id) => ({ id })),
            },
          },
          modelsByProvider: { [customId]: modelIds },
        })
        if (!r.ok) {
          addToast(`已保存到本地，但同步内核配置失败：${r.error || '未知错误'}`, 'error')
        }
      } catch (e) {
        addToast(`已保存到本地，但同步内核配置失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      }
      onKeysUpdate(keys)
      onListUpdate(updated)
      setSaved(true)
    } finally {
      setSubmitting(false)
    }
  }

  if (saved) {
    return (
      <div className="mc-card p-4 border-dashed flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs text-mc-success">
          <CheckCircle size={13} />自定义 Provider 已添加
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setName('')
            setEndpoint('')
            setApiKeyInput('')
            setModelsInput('')
            setSaved(false)
          }}
        >
          继续添加
        </Button>
      </div>
    )
  }

  return (
    <div className="mc-card p-4 border-dashed">
      <div className="space-y-2.5">
        <div className="flex items-center gap-2">
          <Shield size={13} strokeWidth={1.5} className="text-mc-text-muted" />
          <h4 className="text-xs font-medium text-mc-text">自定义 Provider</h4>
          <span className="text-2xs text-mc-text-secondary bg-mc-fill px-1.5 py-0.5 rounded">OpenAI 兼容</span>
        </div>
        <p className="text-2xs text-mc-text-muted">支持 Ollama、vLLM、LocalAI 等</p>
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="显示名称" className="mc-field" />
        <input type="text" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="Endpoint URL" className="mc-field" />
        <input
          type="text"
          value={modelsInput}
          onChange={(e) => setModelsInput(e.target.value)}
          placeholder="模型 ID（逗号分隔，可选；如 gpt-4o, my-model）"
          className="mc-field"
        />
        <div className="flex items-center gap-2">
          <input type="password" value={apiKey} onChange={(e) => setApiKeyInput(e.target.value)} placeholder="API Key（可选）" className="flex-1 bg-mc-bg border border-mc-border rounded-md px-3 py-1.5 text-xs text-mc-text focus:outline-none focus:border-mc-accent" />
          <Button variant="brand" size="sm" disabled={submitting || !name.trim() || !endpoint.trim()} onClick={() => void handleAdd()}>添加</Button>
        </div>
      </div>
    </div>
  )
}

// === About ===
function AboutTab() {
  const [updateStatus, setUpdateStatus] = useState<'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'up-to-date' | 'error'>('idle')
  const [updateVersion, setUpdateVersion] = useState<string | null>(null)
  const [updateProgress, setUpdateProgress] = useState(0)

  useEffect(() => {
    if (!isElectron()) return
    let alive = true
    const api = getAPI()
    // 同步启动后后台已完成/进行中的更新状态，避免切进「关于」页前就错过 available / downloaded 事件
    api.updater
      .status?.()
      .then((s) => {
        if (!alive || !s || s.status === 'idle') return
        setUpdateStatus(s.status)
        if (s.version) setUpdateVersion(s.version)
        if (typeof s.percent === 'number') setUpdateProgress(Math.round(s.percent))
      })
      .catch(() => {})
    const unsub1 = api.updater.onAvailable((data) => { setUpdateStatus('available'); setUpdateVersion(data.version) })
    const unsub2 = api.updater.onProgress((data) => { setUpdateStatus('downloading'); setUpdateProgress(Math.round(data.percent)) })
    const unsub3 = api.updater.onDownloaded((data) => { setUpdateStatus('downloaded'); setUpdateVersion(data.version) })
    return () => { alive = false; unsub1(); unsub2(); unsub3() }
  }, [])

  const handleCheckUpdate = async () => {
    if (!isElectron()) return
    setUpdateStatus('checking')
    try {
      const result = await getAPI().updater.check()
      if (result.error) setUpdateStatus('error')
      else if (result.available) { setUpdateStatus('available'); setUpdateVersion(result.version || null) }
      else setUpdateStatus('up-to-date')
    } catch { setUpdateStatus('error') }
  }

  return (
    <div className="max-w-lg space-y-4">
      <div className="text-center py-2">
        <div className="mc-brand-tile w-16 h-16 rounded-xl mx-auto flex items-center justify-center">
          <Logo size={32} />
        </div>
        <h2 className="mt-4 text-2xl font-semibold tracking-heading text-mc-text">暇客</h2>
        <p className="mt-0.5 text-xs text-mc-text-muted tabular-nums">v{__APP_VERSION__}</p>
        <p className="mt-1 text-2xs text-mc-text-muted">基于 OpenCode 开源内核 · AI Agent 编码工作站</p>
      </div>

      {/* 规格行：分组内嵌列表，行间发丝线，不套卡片 */}
      <div className="mc-group">
        <div className="mc-group-row justify-between">
          <span className="text-sm text-mc-text-secondary">Electron</span>
          <span className="text-sm text-mc-text tabular-nums">45.x</span>
        </div>
        <div className="mc-group-row justify-between">
          <span className="text-sm text-mc-text-secondary">React</span>
          <span className="text-sm text-mc-text tabular-nums">19.x</span>
        </div>
        <div className="mc-group-row justify-between">
          <span className="text-sm text-mc-text-secondary">数据目录</span>
          <span className="text-mc-text font-mono text-2xs">~/.xiake/</span>
        </div>
        <div className="mc-group-row justify-between">
          <span className="text-sm text-mc-text-secondary">版本更新</span>
        <div className="flex items-center gap-2">
          {updateStatus === 'idle' && <Button variant="secondary" size="sm" onClick={handleCheckUpdate}>检查更新</Button>}
          {updateStatus === 'checking' && <Spinner size={12} tone="muted" />}
          {updateStatus === 'up-to-date' && (
            <span className="flex items-center gap-1.5 text-2xs text-mc-text-secondary">
              <StatusDot tone="success" />
              已是最新版本
            </span>
          )}
          {updateStatus === 'available' && (
            <span className="flex items-center gap-1.5 text-2xs text-mc-text">
              <StatusDot tone="brand" />
              发现新版本 v{updateVersion}
            </span>
          )}
          {updateStatus === 'downloading' && (
            <span className="flex items-center gap-1.5 text-2xs text-mc-text tabular-nums">
              <Spinner size={10} />
              下载中 {updateProgress}%
            </span>
          )}
          {updateStatus === 'downloaded' && <Button variant="brand" size="sm" onClick={() => getAPI().updater.install()}>重启安装 v{updateVersion}</Button>}
          {updateStatus === 'error' && <Button variant="ghost" size="sm" onClick={handleCheckUpdate}>重试</Button>}
        </div>
        </div>
      </div>
    </div>
  )
}
