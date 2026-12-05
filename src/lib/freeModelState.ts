// 免费模型的可用性记忆（仅本进程，不落盘）
//
// opencode 官方免费端点是「尽力而为」，实测会撞三种墙：
// 1. FreeUsageLimitError —— 所有免费模型共享的每日额度用完（匿名 public key 额度很小）；
// 2. provider.auth「API key has expired / not available in your country」—— 凭据本身坏了，
//    同一个 Provider 下的免费模型会一起失效；
// 3. provider.invalid-request「Model is unavailable」—— 个别模型上游不可用。
// 缺省模型自动挑选时避开撞过墙的，避免每开一个新会话都失败一次。

const failedModels = new Map<string, string>()
const failedProviders = new Map<string, string>()
let freeUnavailableUntil = 0

/** 额度用完是所有免费模型共享的：接下来一段时间内不再自动挑免费模型（1 小时后重新试探，跨天自然恢复） */
const FREE_RETRY_MS = 60 * 60 * 1000

export function markFreeModelsUnavailable(): void {
  freeUnavailableUntil = Date.now() + FREE_RETRY_MS
}

export function freeModelsAvailable(): boolean {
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
 * 订阅套餐与自 Key 的零价模型内核同样报 cost 0，但它们不是「开箱即用的免费模型」，
 * 在气泡上标「免费」会让人以为没花钱。
 */
export function isFreeCost(providerID: string | undefined, cost: unknown): boolean {
  return providerID === OPENCODE_PROVIDER && cost === 0
}

/** 记一次失败（原始错误一并留着，便于排查） */
export function noteModelFailure(providerID: string, modelID: string, raw = ''): void {
  if (!providerID || !modelID) return
  failedModels.set(`${providerID}/${modelID}`, raw.slice(0, 200))
}

/** 凭据层面的失败（Key 过期 / 地区限制 / 不允许）：整个 Provider 的免费模型一起避开 */
export function noteProviderFailure(providerID: string, raw = ''): void {
  if (!providerID) return
  failedProviders.set(providerID, raw.slice(0, 200))
}

/** 这个模型本次运行里失败过 —— 只对免费模型生效（付费模型失败往往是网络问题，不该拉黑） */
export function hasModelFailed(providerID: string, modelID: string): boolean {
  return failedModels.has(`${providerID}/${modelID}`) || failedProviders.has(providerID)
}
