// 免费模型的可用性记忆 + 默认挑选规则
//
// opencode 官方免费端点是「尽力而为」，实测会撞三种墙：
// 1. FreeUsageLimitError —— 所有免费模型共享的每日额度用完（匿名 public key 额度很小）；
// 2. provider.auth「API key has expired / not available in your country」—— 凭据本身坏了，
//    同一个 Provider 下的免费模型会一起失效；
// 3. provider.invalid-request「Model is unavailable」—— 个别模型上游不可用。
// 缺省模型自动挑选时避开撞过墙的，避免每开一个新会话都失败一次。
//
// 2026-12-06 改：失败记录落盘（settings 键 free-model-failures，带过期时间）—— 之前只记内存，
// 重启就忘，坏模型会被反复重试。默认挑选也不再是「目录里第一个免费的」，改成
// 「能力过滤 + 偏好名单」（见 rankFreeModels）：不支持工具调用的免费模型对 Agent 没用，
// 直接淘汰；剩下的按偏好名单 → 能力分 → 上下文长度排序。

import { isElectron, getAPI } from '@/lib/ipc'
import { translateModelError } from './errorTranslate'

const STORAGE_KEY = 'free-model-failures'
/** 单个模型 / 整个 Provider 的失败记忆保留 24 小时 */
const FAILURE_TTL_MS = 24 * 60 * 60 * 1000
/**
 * 「免费模型整体先别用」的短冷却（默认 1 分钟）。
 *
 * 它**不是**「今日额度用完」闸门：撞了 429 换另一个免费模型一样撞
 * （2026-12-05 实测：切到 hy4-flash-free 仍然 429）—— 免费模型之间换不开。
 * 这个闸门只防「内核还没回放出失败消息、缺省模型又立刻选中同一个刚失败的模型」
 * 这种瞬时重复。
 */
const FREE_GLOBAL_COOLDOWN_MS = 60 * 1000

/**
 * 额度类失败的冷却：2 分钟。
 *
 * 2026-12-13 直连 Zen 实测（各发一条 max_tokens=1 的最小请求）：同一个账号的两份 OAuth
 * 凭据**都被拒**，响应头 `retry-after` ≈ 47523 秒 → 次日 00:00 UTC（北京时间 08:00）。
 * 也就是说内核给的 `retryAfterMs` 是「**整个账号**的免费日额度何时重置」，不是「这个模型
 * 多久能再用」—— 额度是账号级共享的、并且会小幅回补：2026-12-05 报错 18 秒后、12-13
 * 闲客被拒 83 秒后，同一个模型都成功过。
 * 所以只做 2 分钟冷却：够避开瞬时重复，又不至于把还能用的模型拦半小时。
 */
export const QUOTA_FAILURE_TTL_MS = 2 * 60 * 1000

/**
 * 撞到额度 / 限流（429）后，这个模型要避开多久。
 *
 * 固定 2 分钟，**不看** `retryAfterMs`：那个值是账号日额度的重置时间（次日 00:00 UTC），
 * 拿它当模型冷却会把模型拦到第二天。
 */
export function quotaFailureTtl(): number {
  return QUOTA_FAILURE_TTL_MS
}

interface FailureEntry {
  /** 原始报错（截断），设置页里给人看 */
  raw: string
  at: number
  until: number
}

const failedModels = new Map<string, FailureEntry>()
const failedProviders = new Map<string, FailureEntry>()
let freeUnavailableUntil = 0
let hydrated = false
let hydrating: Promise<void> | null = null
// 每次内存写操作递增：若 initFreeModelState 异步读盘期间已发生本地变更（如清除或新记录），不覆盖新状态
let dirtyVersion = 0

/** 过期条目顺手清掉：读 / 写 / 判定前都跑一遍，内存里不会越攒越多 */
function prune(): void {
  const t = Date.now()
  for (const [k, v] of failedModels) if (v.until <= t) failedModels.delete(k)
  for (const [k, v] of failedProviders) if (v.until <= t) failedProviders.delete(k)
  if (freeUnavailableUntil && freeUnavailableUntil <= t) freeUnavailableUntil = 0
}

function persist(): void {
  // 单测 / 无窗口环境下没有 window：直接跳过落盘，别让 isElectron() 抛错
  if (typeof window === 'undefined' || !isElectron()) return
  const payload = {
    v: 1,
    models: Object.fromEntries(failedModels),
    providers: Object.fromEntries(failedProviders),
    freeUnavailableUntil,
  }
  // 记忆丢了只是「再试一次坏模型」，不该拦住任何流程
  void getAPI().settings.set(STORAGE_KEY, JSON.stringify(payload)).catch(() => {})
}

/**
 * 启动时读回落盘的失败记录（幂等，并发调用共用同一个 Promise）。
 * 读不到 / 记录坏了就当没有记忆 —— 绝不能让坏数据拦住启动。
 */
export async function initFreeModelState(): Promise<void> {
  if (hydrated) return
  if (hydrating) return hydrating
  const startVersion = dirtyVersion
  hydrating = (async () => {
    try {
      if (typeof window !== 'undefined' && isElectron()) {
        const raw = await getAPI().settings.get(STORAGE_KEY)
        if (raw && dirtyVersion === startVersion) {
          const parsed = JSON.parse(raw) as any
          const now = Date.now()
          for (const [k, v] of Object.entries(parsed?.models ?? {})) {
            const e = v as FailureEntry
            if (e && typeof e.until === 'number') {
              const rawMsg = String(e.raw ?? '').slice(0, 200)
              const at = Number(e.at) || 0
              // 老版本一律记 24 小时：额度用完的按 2 分钟纠正（额度早重置了也不该再拉黑）
              const until = isQuotaFailure(rawMsg) ? Math.min(e.until, at + QUOTA_FAILURE_TTL_MS) : e.until
              failedModels.set(k, { raw: rawMsg, at, until })
            }
          }
          for (const [k, v] of Object.entries(parsed?.providers ?? {})) {
            const e = v as FailureEntry
            if (e && typeof e.until === 'number') {
              failedProviders.set(k, { raw: String(e.raw ?? '').slice(0, 200), at: Number(e.at) || 0, until: e.until })
            }
          }
          if (typeof parsed?.freeUnavailableUntil === 'number') {
            // 纠偏老版本可能写入的长冷却，全局闸门最多只冷却 FREE_GLOBAL_COOLDOWN_MS
            freeUnavailableUntil = Math.min(parsed.freeUnavailableUntil, now + FREE_GLOBAL_COOLDOWN_MS)
          }
          prune()
        }
      }
    } catch {
      // 记录坏了：当作没有记忆
    }
    hydrated = true
  })()
  return hydrating
}

export function markFreeModelsUnavailable(ttlMs: number = FREE_GLOBAL_COOLDOWN_MS): void {
  dirtyVersion++
  freeUnavailableUntil = Date.now() + ttlMs
  persist()
}

export function freeModelsAvailable(): boolean {
  prune()
  return Date.now() >= freeUnavailableUntil
}

// ───────────────────────── 目录判定 ─────────────────────────

/** opencode 官方端点的 provider id —— 只有它下面的零价模型才是「开箱即用」的免费模型 */
const OPENCODE_PROVIDER = 'opencode'

/**
 * 是不是「免费 · 开箱即用」的模型。
 *
 * 不能只看 cost 全 0：订阅套餐（MiniMax Coding Plan、火山方舟 Plan 等）按订阅计费、
 * 不按 token 计价，内核对它们同样报 0；用户自己 Key 下也有一批 0 价模型（GLM-*-Flash）。
 * 把它们算成免费会连带三处错：被分进「开箱即用」组、被当成缺省模型首选、
 * 免费额度撞墙时被当成免费模型一起换掉。所以只有 opencode 官方端点
 * （不需要任何凭据就能用）下的零价模型才算免费。
 */
export function isFreeTierModel(providerID: string | undefined, cost: unknown): boolean {
  if (providerID !== OPENCODE_PROVIDER) return false
  if (!Array.isArray(cost) || cost.length === 0) return false
  return cost.every((c: any) => !c?.input && !c?.output)
}

/**
 * 消息级判定：这条消息是不是「免费」产生的。
 *
 * 与目录判定同源：只有 opencode 官方端点下、且本次实际花费为 0 才算免费。
 * 订阅套餐与自 Key 的零价模型内核同样报 0，但它们不是「开箱即用的免费模型」，
 * 在气泡上标「免费」会让人以为没花钱。
 */
export function isFreeCost(providerID: string | undefined, cost: unknown): boolean {
  return providerID === OPENCODE_PROVIDER && cost === 0
}

// ───────────────────────── 失败记忆 ─────────────────────────

/**
 * 记一次失败（原始错误一并留着，便于排查）。
 *
 * ttlMs 默认 24 小时；额度用完要传 QUOTA_FAILURE_TTL_MS（2 分钟）——
 * 额度是共享的，模型没坏，不该按「模型坏了」记一整天。
 */
export function noteModelFailure(providerID: string, modelID: string, raw = '', ttlMs: number = FAILURE_TTL_MS): void {
  if (!providerID || !modelID) return
  dirtyVersion++
  const now = Date.now()
  failedModels.set(`${providerID}/${modelID}`, { raw: raw.slice(0, 200), at: now, until: now + ttlMs })
  persist()
}

/** 这条失败是不是「额度用完」：模型没坏，只是共享额度见底 → 不该按 24 小时拉黑 */
export function isQuotaFailure(raw: string): boolean {
  return translateModelError(raw || '').category === 'quota-exhausted'
}

/** 凭据层面的失败（Key 过期 / 地区限制 / 不允许）：整个 Provider 的免费模型一起避开 */
export function noteProviderFailure(providerID: string, raw = ''): void {
  if (!providerID) return
  dirtyVersion++
  const now = Date.now()
  failedProviders.set(providerID, { raw: raw.slice(0, 200), at: now, until: now + FAILURE_TTL_MS })
  persist()
}

/** 这个模型本次运行里失败过 —— 只对免费模型生效（付费模型失败往往是网络问题，不该拉黑） */
export function hasModelFailed(providerID: string, modelID: string): boolean {
  prune()
  return failedModels.has(`${providerID}/${modelID}`) || failedProviders.has(providerID)
}

export interface FreeFailureRecord {
  kind: 'model' | 'provider' | 'quota'
  /** model / provider 失败是 id；quota 是固定文案键 */
  key: string
  raw: string
  at: number
  until: number
}

/** 设置页「免费模型」面板用：当前还没过期的失败记录 */
export function listFreeFailures(): FreeFailureRecord[] {
  prune()
  const out: FreeFailureRecord[] = []
  for (const [key, e] of failedModels) out.push({ kind: 'model', key, raw: e.raw, at: e.at, until: e.until })
  for (const [key, e] of failedProviders) out.push({ kind: 'provider', key, raw: e.raw, at: e.at, until: e.until })
  if (freeUnavailableUntil > Date.now()) {
    out.push({ kind: 'quota', key: '免费额度', raw: '刚有免费模型撞上限流 / 额度，先换个模型', at: 0, until: freeUnavailableUntil })
  }
  return out.sort((a, b) => a.until - b.until)
}

/** 一键重置：清掉全部失败记忆（设置页按钮 / 排障用） */
export function clearFreeFailures(): void {
  dirtyVersion++
  failedModels.clear()
  failedProviders.clear()
  freeUnavailableUntil = 0
  persist()
}

// ───────────────────────── 默认挑选 ─────────────────────────

/**
 * 默认免费模型的偏好名单。
 * 目录会轮换（版本号会变），所以精确 ID 之外再给一条家族正则兜底。
 */
export const FREE_MODEL_PREFERENCE: { id: string; family: RegExp; label: string }[] = [
  // 家族正则不绑版本号：目录轮换到 v5 / v3 时仍然认得，只是排在精确 ID 之后
  { id: 'deepseek-v4.1-flash-free', family: /deepseek.*flash/i, label: 'DeepSeek V4.1 Flash' },
  { id: 'mimo-v2.6-flash-free', family: /mimo.*flash/i, label: 'MiMo V2.6 Flash' },
]

/** 来自 OpenCode Zen 实时目录的能力（内核 model.list 不带这些字段） */
export interface FreeModelCaps {
  tools?: boolean
  reasoning?: boolean
  vision?: boolean
  context?: number | null
}

export interface FreeCandidate {
  providerId: string
  modelId: string
  caps?: FreeModelCaps
}

function preferenceRank(modelId: string): number {
  const exact = FREE_MODEL_PREFERENCE.findIndex((p) => p.id === modelId)
  if (exact >= 0) return exact
  const family = FREE_MODEL_PREFERENCE.findIndex((p) => p.family.test(modelId))
  // 家族命中排在精确命中之后、其它模型之前
  return family >= 0 ? family + FREE_MODEL_PREFERENCE.length : Number.POSITIVE_INFINITY
}

/** 不支持工具调用的免费模型对 Agent 没用：能力已知为 false 直接淘汰；未知不冤枉 */
function usable(c: FreeCandidate): boolean {
  if (hasModelFailed(c.providerId, c.modelId)) return false
  if (c.caps?.tools === false) return false
  return true
}

function capabilityScore(c: FreeCandidate): number {
  const caps = c.caps
  if (!caps) return 0
  return (caps.tools ? 1 : 0) + (caps.reasoning ? 1 : 0) + (caps.vision ? 1 : 0)
}

/**
 * 排好序的可用免费模型：偏好名单 → 能力分（工具 + 推理 + 视觉）→ 上下文长度 → id。
 * 已经失败过 / 不支持工具调用的会被剔除；入参不被修改。
 */
export function rankFreeModels<T extends FreeCandidate>(candidates: T[]): T[] {
  return candidates
    .filter(usable)
    .slice()
    .sort((a, b) => {
      const pa = preferenceRank(a.modelId)
      const pb = preferenceRank(b.modelId)
      if (pa !== pb) return pa - pb
      const sa = capabilityScore(a)
      const sb = capabilityScore(b)
      if (sa !== sb) return sb - sa
      const ca = a.caps?.context ?? 0
      const cb = b.caps?.context ?? 0
      if (ca !== cb) return cb - ca
      return a.modelId.localeCompare(b.modelId)
    })
}
