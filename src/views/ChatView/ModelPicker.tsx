// 模型选择器 — 从 ChatHeader 抽出来，供 MessageInput 底部工具栏使用
//
// 目录来自内核 model.list：opencode 官方端点的免费模型只在那边能读到（配置流里没有），
// 没有 Key 时内核会自动启用它并把收费模型置为 disabled —— 所以这里只列 enabled 的条目。
// 「免费 · 开箱即用」只收 opencode 官方端点下的零价模型（见 isFreeTierModel）：
// 套餐模型和自己 Key 下的零价模型同样报 cost 0，但它们不是开箱即用，不能混进来。

import { useState, useEffect, useRef, useMemo } from 'react'
import { ChevronDown, Settings, Key, Check, Circle } from 'lucide-react'
import { useChatStore } from '@/stores/chatStore'
import { useUIStore } from '@/stores/uiStore'
import { getEngine } from '@/lib/engine'
import { fetchDynamicModels } from '@/lib/providerModels'
import {
  freeModelsAvailable,
  hasModelFailed,
  initFreeModelState,
  isFreeTierModel,
  rankFreeModels,
} from '@/lib/freeModelState'
import { isElectron, getAPI } from '@/lib/ipc'
import type { ZenCatalogEntry } from '@/lib/xiakeTypes'
import { OPEN_MODEL_PICKER_EVENT, goProviderSettings } from '@/lib/guides'
import Spinner from '@/components/ui/Spinner'
import { pickAppliedOptions } from './modelOptions'

interface ModelOption {
  providerId: string
  modelId: string
  label: string
  providerName: string
  free: boolean
  source: 'kernel' | 'dynamic' | 'template'
  /** 来自 OpenCode Zen 实时目录的能力；拿不到目录时为空（按未知处理，不冤枉模型） */
  caps?: { tools?: boolean; reasoning?: boolean; vision?: boolean; context?: number | null }
  /** 目录拉到了却没有它 —— 已被下架（只对 opencode 官方端点判） */
  gone?: boolean
}

interface ModelPickerProps {
  variant?: 'default' | 'compact'
}

export default function ModelPicker({ variant = 'default' }: ModelPickerProps) {
  const serverStatus = useChatStore((s) => s.serverState.status)
  const serverConnected = serverStatus !== 'disconnected'
  const currentProvider = useChatStore((s) => s.currentProvider)
  const currentModel = useChatStore((s) => s.currentModel)
  const setModel = useChatStore((s) => s.setModel)
  const addToast = useUIStore((s) => s.addToast)
  const applyDefaultModel = useChatStore((s) => s.applyDefaultModel)
  const setAvailableModelCount = useChatStore((s) => s.setAvailableModelCount)
  const modelPickedByUser = useChatStore((s) => s.modelPickedByUser)
  // 出错后也要重跑一次：额度 / 地区墙是在失败时才知道的，得给机会换掉刚撞墙的免费模型
  const lastError = useChatStore((s) => s.lastError)

  const [pickerOpen, setPickerOpen] = useState(false)
  const [options, setOptions] = useState<ModelOption[]>([])
  const [modelsLoading, setModelsLoading] = useState(true)
  // 宿主起得比页面慢时，6 次重试都拿不到目录就先认兜底模板；挂一个延迟重试，别让「未选择」粘住
  const [reloadTick, setReloadTick] = useState(0)
  const retryRef = useRef(0)
  // 并发加载守卫：serverStatus / lastError 变化会重跑 loadModels，旧请求可能比新请求晚完成
  //（兜底目录要发网络请求），晚到的旧结果不许覆盖新结果 —— 真机实测：启动后模型已自动选好，
  // 界面却显示「选择模型」、弹层里只剩模板模型
  const loadSeqRef = useRef(0)
  // 上一次拿到的内核目录：兜底目录（模板 / 动态拉取）不许把它盖掉
  const kernelOptionsRef = useRef<ModelOption[]>([])
  const aliveRef = useRef(true)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    // React StrictMode 会挂载 → 清理 → 再挂载，必须在 setup 里复位为 true
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current)
        retryTimerRef.current = null
      }
    }
  }, [])
  const [freeNote, setFreeNote] = useState('')
  const pickerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    async function load() {
      setModelsLoading(true)
      await loadModels()
      if (!cancelled) setModelsLoading(false)
    }
    load()
    return () => { cancelled = true }
    // 按状态字符串重跑：initializing → ready 时宿主才真正起好，
    // 只认「非 disconnected」的话首次加载会赶上宿主未就绪、目录拿到空
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverStatus, lastError, reloadTick])

  // 状态条 / 失败卡片里的「换个模型」走这个事件，省得把弹层开关提到 store
  useEffect(() => {
    const h = () => setPickerOpen(true)
    window.addEventListener(OPEN_MODEL_PICKER_EVENT, h)
    return () => window.removeEventListener(OPEN_MODEL_PICKER_EVENT, h)
  }, [])

  useEffect(() => {
    if (!pickerOpen) return
    const h = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) setPickerOpen(false)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [pickerOpen])

  const loadModels = async () => {
    // 每次加载领一个序号：只有最后一次加载有资格写状态 / 挑缺省
    const seq = ++loadSeqRef.current
    const stale = () => seq !== loadSeqRef.current
    // 失败记忆先读回来（重启后不再重试已知坏模型），再挑缺省
    await initFreeModelState()
    if (stale()) return
    // OpenCode Zen 实时目录：免费模型的能力（工具 / 推理 / 视觉）与「是否已下架」都靠它。
    // 拿不到就按未知处理 —— 退回「不按能力过滤」，绝不能因为一次网络失败把模型全判死。
    const zen = new Map<string, ZenCatalogEntry>()
    try {
      if (isElectron()) {
        const r = await getAPI().native.zenCatalog()
        if (r.ok && r.data) for (const m of r.data) zen.set(m.id, m)
      }
    } catch { }
    if (stale()) return
    let list: ModelOption[] = []

    if (serverConnected) {
      // 宿主可能还没起好，或正处在 setAuth 的重启窗口（目录短暂返回空），重试几次拿全
      for (let attempt = 0; attempt < 6; attempt++) {
        if (stale()) return
        try {
          const [models, providers] = await Promise.all([
            getEngine().listModels(),
            getEngine().listProviders().catch(() => [] as any[]),
          ])
          const names = new Map<string, string>()
          for (const p of providers as any[]) {
            if (p?.id) names.set(p.id, p.name || p.id)
          }
          for (const m of models) {
            // 内核在无 Key 时会把收费模型标成 enabled: false —— 选了也发不出去，不列
            if (!m?.id || m.enabled === false) continue
            const z = zen.get(m.id)
            list.push({
              providerId: m.providerID,
              modelId: m.id,
              label: m.name || m.id,
              providerName: names.get(m.providerID) || m.providerID,
              free: isFreeTierModel(m.providerID, m.cost),
              source: 'kernel',
              caps: z
                ? { tools: z.tools, reasoning: z.reasoning, vision: z.vision, context: z.context }
                : undefined,
              gone: m.providerID === 'opencode' && zen.size > 0 && !z,
            })
          }
          if (list.length > 0) break
        } catch { }
        if (attempt < 5) await new Promise(r => setTimeout(r, 1500))
      }
      if (list.length > 0) {
        retryRef.current = 0
      } else if (retryRef.current < 40) {
        // 兜底目录只是临时的：前 5 次每 3 秒再要一次内核目录，之后放慢到 15 秒，合计约 9 分钟 ——
        // 宿主挂着一堆 MCP 启动时目录可能来得慢，不能试几次就永久停在兜底目录
        retryRef.current += 1
        const delay = retryRef.current <= 5 ? 3000 : 15000
        if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
        retryTimerRef.current = setTimeout(() => {
          retryTimerRef.current = null
          if (aliveRef.current) setReloadTick((t) => t + 1)
        }, delay)
      }
    }

    // 内核目录拿不到（离线 / 宿主未起）时退回模板与动态拉取，仅文本可用
    if (list.length === 0) {
      if (stale()) return
      try {
        const dynamicProviders = await fetchDynamicModels()
        for (const dp of dynamicProviders) {
          const source = dp.fetched ? 'dynamic' as const : 'template' as const
          for (const m of dp.models) {
            list.push({
              providerId: dp.providerId,
              modelId: m.id,
              label: m.name || m.id,
              providerName: dp.providerName,
              free: false,
              source,
            })
          }
        }
      } catch { }
    }

    if (stale()) return

    // 内核目录优先：兜底目录不许盖掉已经拿到的内核目录（见 modelOptions.pickAppliedOptions）
    list = pickAppliedOptions(list, kernelOptionsRef.current)
    if (list.some((o) => o.source === 'kernel')) kernelOptionsRef.current = list

    setOptions(list)
    // 上报内核目录里的可用模型数：0 表示用户还没配置任何能用的模型，状态条据此出引导
    setAvailableModelCount(serverConnected ? list.filter((o) => o.source === 'kernel').length : null)
    // 免费额度状态与「用户是否手动选过模型」无关：弹层顶部的提示要一直准确
    setFreeNote(freeModelsAvailable() ? '' : '今日额度已用完')

    if (stale()) return
    // ── 缺省模型：能力过滤 + 偏好名单（见 freeModelState.rankFreeModels）──
    // 免费模型优先（开箱即用）；官方免费端点会因每日额度 / 地区限制 / 下架而失效，
    // 失败过就记住（落盘，重启不重试），下次自动退到下一个可用免费模型，再退到已配置 Key 的 Provider。
    // 从 store 读最新状态而非闭包捕获的旧值：加载可能持续数秒，期间用户可能已手动换了模型
    const latest = useChatStore.getState()
    const curOpt = list.find(o => o.providerId === latest.currentProvider && o.modelId === latest.currentModel)
    // 当前这个免费模型是不是已经站不住了：额度用完 / 失败过 / 已被下架
    const curDead =
      !!curOpt?.free &&
      (!freeModelsAvailable() || hasModelFailed(curOpt.providerId, curOpt.modelId) || curOpt.gone === true)
    // 用户显式选过就不碰 —— 例外：选的那个免费模型已经死了，自动换下一个并提示
    if (latest.modelPickedByUser && !curDead) return
    // 已经有一个站得住的选择就别再动它：目录会随连接抖动反复刷新，每次都重算缺省会让模型来回跳
    if (curOpt && curOpt.source === 'kernel' && !curDead) return
    let defOpt: ModelOption | undefined
    try {
      const def = await getEngine().getDefaultModel()
      if (def?.id && def.enabled !== false) {
        defOpt = list.find(o => o.providerId === def.providerID && o.modelId === def.id)
      }
    } catch { }
    // 只有内核目录里的免费模型才配做缺省；离线模板目录一律不自动选 ——
    // 内核连接会短暂掉线，掉线时若拿模板里的收费模型顶上，恢复后就再也回不到免费模型
    const kernelOpts = list.filter(o => o.source === 'kernel')
    // 内核目录还没到（宿主启动中 / 掉线）就先不自动选：离线模板目录里的模型不可靠，
    // 抢在前面定下的缺省会一直粘住（它在内核目录里往往也存在，会被当成有效选择）
    if (kernelOpts.length === 0) return
    // 退路先认真正存了 Key 的 Provider；配置里声明过但没 Key 的（比如只在 opencode.jsonc 里写了）
    // 发出去会是 auth 错误，只能当最后的备选
    let keyed: ModelOption | undefined
    try {
      const { loadAllApiKeys } = await import('@/lib/secret')
      const withKey = new Set(Object.keys(await loadAllApiKeys()))
      keyed = list.find(o => !o.free && withKey.has(o.providerId))
      if (!keyed) {
        const declared = new Set<string>()
        try {
          for (const p of await getEngine().listProviders()) if (p?.id) declared.add(p.id)
        } catch { }
        keyed = list.find(o => !o.free && declared.has(o.providerId))
      }
    } catch { }
    const freeOk = freeModelsAvailable()
    // 能力过滤 + 偏好名单：不支持工具调用的免费模型直接淘汰，
    // 剩下按 DeepSeek V4.1 Flash → MiMo V2.6 Flash → 能力分 → 上下文长度排
    const freeOpt = freeOk ? rankFreeModels(list.filter(o => o.free))[0] : undefined
    // 免费全军覆没时，先认内核自己的默认（用户在 opencode.jsonc 里配的 model，比如 Go 计划），再退到有 Key 的
    const kernelDefault = defOpt && !hasModelFailed(defOpt.providerId, defOpt.modelId) ? defOpt : undefined
    const latestAfter = useChatStore.getState()
    const picked = freeOpt ?? kernelDefault ?? keyed ?? (latestAfter.currentModel ? undefined : kernelOpts[0])
    if (!picked) return
    if (stale()) return
    // 若 await 期间用户已手动切到了其他模型，或显式确认了当前模型，不再覆盖用户选择
    if (
      latestAfter.currentProvider !== latest.currentProvider ||
      latestAfter.currentModel !== latest.currentModel ||
      (!latest.modelPickedByUser && latestAfter.modelPickedByUser)
    ) {
      return
    }
    if (picked.providerId === latestAfter.currentProvider && picked.modelId === latestAfter.currentModel) return
    if (curDead && latestAfter.currentModel) {
      const why = !freeModelsAvailable() ? '免费额度已用完' : curOpt?.gone ? '已从官方目录下架' : '刚才请求失败'
      addToast(`${latestAfter.currentModel} ${why}，已自动切换到 ${picked.label}`, 'info')
    }
    // 用户手动选过的模型被换掉：走 setModel（保持「用户显式选过」），否则走自动缺省
    if (latestAfter.modelPickedByUser) setModel(picked.providerId, picked.modelId)
    else applyDefaultModel(picked.providerId, picked.modelId)
  }

  const handleSelect = (opt: ModelOption) => {
    setModel(opt.providerId, opt.modelId)
    setPickerOpen(false)
  }

  // 免费的一组置顶，其余按 Provider 分组
  const groups = useMemo(() => {
    const free = options.filter(o => o.free)
    const byProvider = new Map<string, ModelOption[]>()
    for (const o of options) {
      if (o.free) continue
      const arr = byProvider.get(o.providerName) || []
      arr.push(o)
      byProvider.set(o.providerName, arr)
    }
    const out: { label: string; items: ModelOption[] }[] = []
    if (free.length > 0) out.push({ label: freeNote ? `免费 · 开箱即用（${freeNote}）` : '免费 · 开箱即用', items: free })
    for (const [name, items] of byProvider) out.push({ label: name, items })
    return out
  }, [options, freeNote])

  const isActive = (opt: ModelOption) => currentProvider === opt.providerId && currentModel === opt.modelId

  const activeOption = options.find(isActive)
  // 目录里没找到当前模型（目录还在路上 / 目录抖动）时别显示「选择模型」：
  // 模型其实已经选好了，退回显示原始 id 才不会让人以为没选
  const displayName = activeOption?.label || (currentModel || '选择模型')

  const isCompact = variant === 'compact'

  return (
    <div className="relative" ref={pickerRef}>
      <button
        onClick={() => setPickerOpen(!pickerOpen)}
        className={
          'mc-press flex items-center gap-1.5 rounded-lg cursor-pointer ' +
          (isCompact
            ? 'h-7 px-2 text-xs hover:bg-mc-hover'
            : 'px-2.5 py-1.5 text-xs border border-mc-border-subtle hover:border-mc-border')
        }
        title={`当前: ${activeOption ? `${activeOption.providerId}/${activeOption.modelId}` : currentModel ? `${currentProvider}/${currentModel}` : '未选择'}`}
      >
        <Circle
          size={isCompact ? 7 : 9}
          className={serverConnected ? 'text-mc-success fill-mc-success shrink-0' : options.length > 0 ? 'text-mc-accent fill-mc-accent shrink-0' : 'text-mc-error fill-mc-error shrink-0'}
        />
        <span className={`truncate text-mc-text ${isCompact ? 'max-w-[150px]' : 'max-w-[200px]'}`}>{displayName}</span>
        {activeOption?.free && (
          <span className="shrink-0 text-2xs px-1 rounded bg-mc-fill text-mc-text-muted">免费</span>
        )}
        <ChevronDown size={11} className={`text-mc-text-muted shrink-0 transition-transform duration-200 ${pickerOpen ? 'rotate-180' : ''}`} />
      </button>

      {pickerOpen && (
        // 弹层右缘与按钮右缘对齐，从按钮这一侧放大出来；离窗口上沿近时靠 max-h 收缩
        <div className="mc-popover origin-bottom-right absolute bottom-full right-0 mb-2 w-80 rounded-xl bg-mc-surface border border-mc-border-subtle shadow-mc-popover z-50 py-1.5 max-h-[min(28rem,60vh)] overflow-y-auto">
          {freeNote && (
            <div className="mx-1.5 mb-1 rounded-lg bg-mc-warning/10 px-2.5 py-2">
              <p className="text-2xs leading-relaxed text-mc-text-secondary">
                今日免费额度已用完 — 下面的免费模型现在都会失败。换一个有 Key 的 Provider，或登录 OpenCode 账号继续。
              </p>
              <button
                onClick={() => { setPickerOpen(false); goProviderSettings() }}
                className="mt-1 text-2xs text-mc-accent hover:underline cursor-pointer"
              >
                去配置 / 登录 →
              </button>
            </div>
          )}
          {groups.map((group) => (
            <div key={group.label}>
              <div className="mc-label px-3.5 pt-2.5 pb-1 text-mc-text-muted">
                {group.label}
              </div>
              {group.items.map((opt) => (
                <button
                  key={opt.providerId + '/' + opt.modelId}
                  onClick={() => handleSelect(opt)}
                  className={`mx-1.5 w-[calc(100%-0.75rem)] flex items-center gap-2 px-2 h-8 rounded-lg text-sm transition-colors cursor-pointer ${
                    isActive(opt)
                      ? 'bg-mc-bg-active text-mc-text font-medium'
                      : 'text-mc-text-secondary hover:bg-mc-hover hover:text-mc-text'
                  }`}
                >
                  <span className="w-4 shrink-0 flex justify-center">
                    {isActive(opt) ? <Check size={12} strokeWidth={2.25} className="text-mc-accent" /> : null}
                  </span>
                  <span className="flex-1 text-left truncate">{opt.label}</span>
                  {opt.free && <span className="text-2xs px-1 rounded bg-mc-fill text-mc-text-muted shrink-0">免费</span>}
                  {opt.source === 'template' && <Key size={9} className="text-mc-text-muted shrink-0" />}
                </button>
              ))}
            </div>
          ))}

          {groups.length === 0 && (
            <div className="px-3 py-5 text-center text-xs text-mc-text-muted">
              {modelsLoading ? (
                <p className="flex items-center justify-center gap-2">
                  <Spinner size={10} tone="muted" />加载模型列表…
                </p>
              ) : (
                <>
                  <p>暂无可用模型</p>
                  <button
                    onClick={() => { setPickerOpen(false); useUIStore.getState().setCurrentView('settings'); useUIStore.getState().setSettingsTab('providers') }}
                    className="mt-1.5 text-mc-accent hover:underline cursor-pointer"
                  >
                    去设置配置 API Key →
                  </button>
                </>
              )}
            </div>
          )}

          <div className="border-t border-mc-separator mt-1 pt-1">
            <button
              onClick={() => { setPickerOpen(false); useUIStore.getState().setCurrentView('settings'); useUIStore.getState().setSettingsTab('providers') }}
              className="mx-1.5 w-[calc(100%-0.75rem)] flex items-center gap-2 px-2 h-9 rounded-lg text-xs text-mc-text-muted hover:text-mc-text hover:bg-mc-hover transition-colors cursor-pointer"
            >
              <span className="w-4 shrink-0 flex justify-center"><Settings size={11} /></span>管理 Provider 配置
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
