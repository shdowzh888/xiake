// 设置视图 — Phase 4 T4.1 改造
// 左侧 tab 列 + 右侧内容区；Provider 折叠卡片；主题预览放大；字号实时预览

import { useState, useEffect } from 'react'
import { isElectron, getAPI } from '@/lib/ipc'
import { safeJsonParse } from '@/lib/safeJson'
import { loadAllApiKeys, setApiKey, deleteApiKey } from '@/lib/secret'
import { Settings as SettingsIcon, Palette, Info, Shield, ShieldCheck, CheckCircle, ChevronDown, ExternalLink, Monitor, Sun, Moon, User, Cpu, Plug, Gauge } from 'lucide-react'
import Logo from '@/components/ui/Logo'
import { useThemeStore, type ThemeId } from '@/stores/themeStore'
import { useUIStore, type SettingsTab as StoreTab } from '@/stores/uiStore'
import { useChatStore, selectors } from '@/stores/chatStore'
import { PROVIDER_TEMPLATES } from '@/config/providerTemplates'
import { loadModelParams, saveModelParams, type ModelParamsMap, type ProviderParams } from '@/lib/modelParams'
import Button from '@/components/ui/Button'
import StatusDot from '@/components/ui/StatusDot'
import Spinner from '@/components/ui/Spinner'
import ViewHeader from '@/components/ui/ViewHeader'
import Disclosure from '@/components/ui/Disclosure'
import Switch from '@/components/ui/Switch'
import KernelTab from './KernelTab'
import PluginsTab from './PluginsTab'
import PermissionsTab from './PermissionsTab'
import UsageTab from './UsageTab'

// 「后台运行」设置键：主进程按下关闭按钮时读同一个键，
// 决定是直接缩到托盘（'true'）还是弹三选一确认框（'false'）
const KEEP_RUNNING_KEY = 'keep-running-in-background'

// 设置页的 tab 联合直接用 uiStore 的（权限 / 用量已并入 store 的 SettingsTab）
type SettingsTab = StoreTab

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

// === Appearance ===
function AppearanceTab() {
  const { theme, resolvedTheme, setTheme } = useThemeStore()
  const [fontSize, setFontSize] = useState(14)
  const [keepRunning, setKeepRunning] = useState(false)

  useEffect(() => {
    if (!isElectron()) return
    getAPI().settings.get('fontSize').then((val) => {
      if (val) setFontSize(parseInt(val, 10) || 14)
    })
  }, [])

  // 读「后台运行」开关；值是字符串，脏值（'true ' 之类）按 trim 后再比
  useEffect(() => {
    if (!isElectron()) return
    getAPI().settings.get(KEEP_RUNNING_KEY).then((val) => {
      setKeepRunning((val ?? '').trim() === 'true')
    })
  }, [])

  const handleFontSizeChange = async (size: number) => {
    setFontSize(size)
    if (isElectron()) await getAPI().settings.set('fontSize', String(size))
    document.documentElement.style.fontSize = `${size}px`
  }

  const handleKeepRunningChange = async (next: boolean) => {
    setKeepRunning(next)
    if (!isElectron()) return
    try {
      await getAPI().settings.set(KEEP_RUNNING_KEY, next ? 'true' : 'false')
      useUIStore.getState().addToast(
        next ? '关闭窗口时将最小化到托盘' : '关闭窗口时将弹出退出确认框',
        'success',
      )
    } catch (e) {
      console.warn('[SettingsView] save keep-running setting failed:', e)
      setKeepRunning(!next)
      useUIStore.getState().addToast('设置保存失败', 'error')
    }
  }

  const themeOptions: { id: ThemeId; label: string; icon: typeof Monitor }[] = [
    { id: 'system', label: '跟随系统', icon: Monitor },
    { id: 'light', label: '浅色', icon: Sun },
    { id: 'dark', label: '深色', icon: Moon },
  ]

  return (
    <div className="max-w-xl space-y-7">
      {/* 主题 */}
      <section>
        <h3 className="text-sm font-semibold text-mc-text mb-1">主题</h3>
        <p className="text-xs text-mc-text-muted mb-3">
          当前应用：{resolvedTheme === 'dark' ? '深色' : '浅色'}
          {theme === 'system' && '（跟随系统）'}
        </p>
        <div className="mc-segment-track inline-flex items-center p-[2px] rounded-lg">
          {themeOptions.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTheme(id)}
              className={`mc-press flex items-center gap-1.5 px-3 h-7 rounded-[6px] text-xs cursor-pointer ${
                theme === id
                  ? 'mc-segment-thumb text-mc-text font-medium'
                  : 'text-mc-text-muted hover:text-mc-text'
              }`}
              aria-pressed={theme === id}
              aria-label={label}
            >
              <Icon size={13} strokeWidth={1.5} />
              {label}
            </button>
          ))}
        </div>

        {/* 外观预览：一块按当前主题实时渲染的迷你窗口，切主题时立刻看得到差别 */}
        <div className="mt-4 mc-card p-3">
          <div className="flex gap-2 h-28">
            <div className="w-16 shrink-0 rounded-lg bg-mc-chrome p-1.5 space-y-1.5">
              <div className="h-2 w-8 rounded-full bg-mc-accent" />
              <div className="h-1.5 w-full rounded-full bg-mc-fill" />
              <div className="h-1.5 w-4/5 rounded-full bg-mc-fill" />
              <div className="h-1.5 w-3/5 rounded-full bg-mc-fill" />
            </div>
            <div className="flex-1 min-w-0 rounded-lg bg-mc-surface p-2 flex flex-col justify-between shadow-[inset_0_0_0_1px_var(--separator)]">
              <div className="space-y-1.5">
                <div className="h-1.5 w-3/4 rounded-full bg-mc-fill" />
                <div className="h-1.5 w-1/2 rounded-full bg-mc-fill" />
              </div>
              <div className="ml-auto h-4 w-24 rounded-full bg-mc-user-bubble" />
              <div className="h-6 rounded-[10px] bg-mc-chrome" />
            </div>
          </div>
        </div>
      </section>

      {/* 字体大小 */}
      <section>
        <h3 className="text-sm font-semibold text-mc-text mb-3">字体大小</h3>
        <div className="mc-group">
          <div className="mc-group-row">
            <span className="text-sm text-mc-text flex-1">界面字号</span>
            <span className="text-xs text-mc-text bg-mc-fill px-2 py-0.5 rounded font-medium tabular-nums">{fontSize}px</span>
          </div>
          <div className="mc-group-row block">
            <input
              type="range"
              min={12}
              max={18}
              step={1}
              value={fontSize}
              onChange={(e) => handleFontSizeChange(parseInt(e.target.value, 10))}
              className="mc-range"
              aria-label="界面字号"
            />
            <div className="mt-1 flex justify-between text-2xs text-mc-text-muted tabular-nums">
              <span>12px</span><span>14px</span><span>16px</span><span>18px</span>
            </div>
          </div>
          <div className="mc-group-row block">
            <p className="text-mc-text-secondary leading-relaxed" style={{ fontSize: `${fontSize}px` }}>
              这是当前字号 {fontSize}px 的预览文字。The quick brown fox jumps over the lazy dog.
            </p>
          </div>
        </div>
      </section>

      {/* 后台运行 */}
      <section>
        <h3 className="text-sm font-semibold text-mc-text mb-1">后台运行</h3>
        <p className="text-xs text-mc-text-muted mb-3">关掉窗口不等于退出，应用可以在系统托盘里继续跑。</p>
        <div className="mc-group">
          <div className="mc-group-row justify-between">
            <div className="min-w-0 pr-3">
              <div className="text-sm text-mc-text">关闭窗口时最小化到托盘</div>
              <div className="text-2xs text-mc-text-muted mt-0.5 leading-relaxed">
                开启后应用在后台继续运行，内核定时任务与终端不会中断；可在系统托盘图标上右键退出应用
              </div>
            </div>
            <Switch
              checked={keepRunning}
              onChange={handleKeepRunningChange}
              label="关闭窗口时最小化到托盘"
            />
          </div>
        </div>
      </section>
    </div>
  )
}

// === Providers ===
function ProvidersTab() {
  const [apiKeys, setApiKeys] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState<string | null>(null)
  const [dynamicModels, setDynamicModels] = useState<Record<string, { id: string; name: string }[]>>({})
  const [fetchingModels, setFetchingModels] = useState<Record<string, boolean>>({})

  const serverConnected = useChatStore(selectors.serverConnected)
  const serverReady = useChatStore(selectors.serverReady)
  const serverOk = serverConnected || serverReady

  useEffect(() => { loadKeys() }, [])

  // 参数面板：per-provider 参数 + 内核侧已知模型（写入配置时按模型条目落点）
  const [paramsMap, setParamsMap] = useState<ModelParamsMap>({})
  const [kernelModels, setKernelModels] = useState<Record<string, string[]>>({})
  useEffect(() => { loadModelParams().then(setParamsMap).catch(() => {}) }, [])
  useEffect(() => {
    if (!serverOk) return
    import('@/lib/engine').then(({ getEngine }) =>
      getEngine().listProviders()
        .then(ps => setKernelModels(Object.fromEntries((ps || []).map((p: any) => [p.id, (p.models || []).map((m: any) => m.id)]))))
        .catch(() => {}))
  }, [serverOk])

  const loadKeys = async () => {
    if (!isElectron()) return
    const keys = await loadAllApiKeys()
    setApiKeys(keys)
    refreshAllModels(keys)
  }

  const refreshAllModels = async (keys: Record<string, string>) => {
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
  }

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
  const collectModelsByProvider = (): Record<string, string[]> => {
    const map: Record<string, string[]> = {}
    const add = (id: string, ids: string[]) => {
      if (!ids?.length) return
      map[id] = [...new Set([...(map[id] || []), ...ids])]
    }
    for (const tpl of PROVIDER_TEMPLATES) add(tpl.id, tpl.models.map(m => m.id))
    for (const [pid, models] of Object.entries(dynamicModels)) add(pid, models.map(m => m.id))
    for (const [pid, ids] of Object.entries(kernelModels)) add(pid, ids)
    for (const [pid, pp] of Object.entries(paramsMap)) add(pid, (pp.customModels ?? []).map(m => m.id))
    return map
  }

  const saveParams = async (id: string, patch: Partial<ProviderParams>) => {
    const next = { ...paramsMap, [id]: { ...paramsMap[id], ...patch } }
    setParamsMap(next)
    try {
      await saveModelParams(next, collectModelsByProvider())
    } catch (e) {
      console.warn('[SettingsView] save params failed:', e)
      useUIStore.getState().addToast(`模型参数未能同步到内核配置：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  return (
    <div className="max-w-2xl space-y-6">
      {/* OpenCode 账号 */}
      <div>
        <h3 className="text-sm font-semibold text-mc-text mb-1">OpenCode 账号</h3>
        <p className="text-xs text-mc-text-muted mb-3">登录后免费模型按账号额度计费；未登录只能匿名使用，额度极小。</p>
        <OpencodeAccountCard />
      </div>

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
          <CustomProviderCard apiKeys={apiKeys} serverOk={serverOk} onKeysUpdate={setApiKeys} />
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
              value={apiKey}
              onChange={(e) => onSave(e.target.value)}
              placeholder={apiKey ? '••••••••（已配置）' : `输入 ${template.envKey || template.name} API Key...`}
              className="mc-field flex-1"
            />
            {isSaving && <Spinner size={12} tone="muted" />}
          </div>
          {isConfigured && (
            <button
              onClick={() => onSave('')}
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
                    const trimmed = models.map(x => ({ ...x, id: x.id.trim() })).filter(x => x.id)
                    setModels(trimmed)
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

// === 自定义 Provider 卡片 ===
function CustomProviderCard({ apiKeys, serverOk, onKeysUpdate }: {
  apiKeys: Record<string, string>
  serverOk: boolean
  onKeysUpdate: (keys: Record<string, string>) => void
}) {
  const [name, setName] = useState('')
  const [endpoint, setEndpoint] = useState('')
  const [apiKey, setApiKeyInput] = useState('')
  const [saved, setSaved] = useState(false)

  if (saved) {
    return (
      <div className="mc-card p-4 border-dashed">
        <div className="flex items-center gap-2 text-xs text-mc-success">
          <CheckCircle size={13} />自定义 Provider 已添加
        </div>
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
        <div className="flex items-center gap-2">
          <input type="password" value={apiKey} onChange={(e) => setApiKeyInput(e.target.value)} placeholder="API Key（可选）" className="flex-1 bg-mc-bg border border-mc-border rounded-md px-3 py-1.5 text-xs text-mc-text focus:outline-none focus:border-mc-accent" />
          <Button variant="brand" size="sm" disabled={!name.trim() || !endpoint.trim()} onClick={async () => {
            const customId = 'custom_' + name.trim().toLowerCase().replace(/[^a-z0-9]/g, '_')
            const keyValue = apiKey.trim() || 'none'
            await setApiKey(customId, keyValue)
            const keys = { ...apiKeys, [customId]: keyValue }
            const existingRaw = await getAPI().settings.get('customProviders')
            const existing = safeJsonParse<any[]>(existingRaw, [])
            const updated = [...existing.filter((p: any) => p.id !== customId), { id: customId, name: name.trim(), endpoint: endpoint.trim(), type: 'openai-compatible' as const, models: [] }]
            await getAPI().settings.set('customProviders', JSON.stringify(updated))
            if (serverOk && apiKey.trim()) {
              const { getEngine } = await import('@/lib/engine')
              getEngine().setAuth(customId, apiKey.trim()).catch(() => {})
            }
            onKeysUpdate(keys)
            setSaved(true)
          }}>添加</Button>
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
    const api = getAPI()
    const unsub1 = api.updater.onAvailable((data) => { setUpdateStatus('available'); setUpdateVersion(data.version) })
    const unsub2 = api.updater.onProgress((data) => { setUpdateStatus('downloading'); setUpdateProgress(Math.round(data.percent)) })
    const unsub3 = api.updater.onDownloaded((data) => { setUpdateStatus('downloaded'); setUpdateVersion(data.version) })
    return () => { unsub1(); unsub2(); unsub3() }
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
