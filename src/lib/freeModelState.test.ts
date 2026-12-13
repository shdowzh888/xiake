import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  isFreeTierModel,
  isFreeCost,
  rankFreeModels,
  noteModelFailure,
  noteProviderFailure,
  hasModelFailed,
  markFreeModelsUnavailable,
  freeModelsAvailable,
  listFreeFailures,
  clearFreeFailures,
  isQuotaFailure,
  quotaFailureTtl,
  QUOTA_FAILURE_TTL_MS,
} from './freeModelState'

const zero = [{ input: 0, output: 0, cache: { read: 0, write: 0 } }]
const paid = [{ input: 2, output: 10, cache: { read: 0.1, write: 2.5 } }]

// 失败记忆是模块级单例：每个用例结束都清干净，互不串味
afterEach(() => {
  clearFreeFailures()
})

describe('isFreeCost', () => {
  it('opencode 官方端点、花费为 0 的消息算免费', () => {
    expect(isFreeCost('opencode', 0)).toBe(true)
  })

  it('订阅套餐 / 自 Key 的零花费消息不算免费 —— 内核对它们同样报 0', () => {
    expect(isFreeCost('minimax-cn-coding-plan', 0)).toBe(false)
    expect(isFreeCost('zhipuai', 0)).toBe(false)
    expect(isFreeCost('deepseek', 0)).toBe(false)
  })

  it('有花费就不算免费', () => {
    expect(isFreeCost('opencode', 0.0004)).toBe(false)
  })

  it('花费缺失 / provider 缺失一律不算免费', () => {
    expect(isFreeCost('opencode', undefined)).toBe(false)
    expect(isFreeCost('opencode', null)).toBe(false)
    expect(isFreeCost(undefined, 0)).toBe(false)
    expect(isFreeCost('', 0)).toBe(false)
  })
})

describe('isFreeTierModel', () => {
  it('opencode 官方端点的零价模型算免费（开箱即用）', () => {
    expect(isFreeTierModel('opencode', zero)).toBe(true)
  })

  it('订阅套餐的零价模型不算免费 —— 套餐按订阅计费，内核同样报 0', () => {
    expect(isFreeTierModel('minimax-cn-coding-plan', zero)).toBe(false)
    expect(isFreeTierModel('volces_coding_plan', zero)).toBe(false)
  })

  it('用户自己 Key 下的零价模型不算免费 —— 要有 Key 才能用，不是开箱即用', () => {
    expect(isFreeTierModel('zhipuai', zero)).toBe(false)
    expect(isFreeTierModel('deepseek', zero)).toBe(false)
  })

  it('有价模型不算免费', () => {
    expect(isFreeTierModel('opencode', paid)).toBe(false)
  })

  it('任何一档计价非 0 就不算免费（分档计价）', () => {
    expect(isFreeTierModel('opencode', [{ input: 0, output: 0 }, { input: 1, output: 2 }])).toBe(false)
  })

  it('内核没给计价（空数组 / 缺失 / 非数组）一律不算免费', () => {
    expect(isFreeTierModel('opencode', [])).toBe(false)
    expect(isFreeTierModel('opencode', undefined)).toBe(false)
    expect(isFreeTierModel('opencode', null)).toBe(false)
    expect(isFreeTierModel('opencode', 'free')).toBe(false)
  })

  it('provider 缺失不算免费', () => {
    expect(isFreeTierModel(undefined, zero)).toBe(false)
    expect(isFreeTierModel('', zero)).toBe(false)
  })
})

describe('rankFreeModels', () => {
  it('偏好名单优先：DeepSeek V4.1 Flash → MiMo V2.6 Flash → 其它', () => {
    const picked = rankFreeModels([
      { providerId: 'opencode', modelId: 'big-pickle' },
      { providerId: 'opencode', modelId: 'mimo-v2.6-flash-free' },
      { providerId: 'opencode', modelId: 'deepseek-v4.1-flash-free' },
    ])
    expect(picked.map((o) => o.modelId)).toEqual([
      'deepseek-v4.1-flash-free',
      'mimo-v2.6-flash-free',
      'big-pickle',
    ])
  })

  it('版本号轮换后仍认得家族：deepseek-v5-flash-free 排在其它前面', () => {
    const picked = rankFreeModels([
      { providerId: 'opencode', modelId: 'big-pickle' },
      { providerId: 'opencode', modelId: 'deepseek-v5-flash-free' },
    ])
    expect(picked[0].modelId).toBe('deepseek-v5-flash-free')
  })

  it('不支持工具调用的免费模型被淘汰；能力未知的不冤枉', () => {
    const picked = rankFreeModels([
      { providerId: 'opencode', modelId: 'jev-1.13-free', caps: { tools: false } },
      { providerId: 'opencode', modelId: 'unknown-free' },
    ])
    expect(picked.map((o) => o.modelId)).toEqual(['unknown-free'])
  })

  it('偏好名单之外按能力分排序，其次上下文长度', () => {
    const picked = rankFreeModels([
      { providerId: 'opencode', modelId: 'a-free', caps: { tools: true, reasoning: false, context: 100 } },
      { providerId: 'opencode', modelId: 'b-free', caps: { tools: true, reasoning: true, vision: true, context: 50 } },
    ])
    expect(picked[0].modelId).toBe('b-free')
  })

  it('失败过的模型被剔除', () => {
    noteModelFailure('opencode', 'deepseek-v4.1-flash-free', 'boom')
    const picked = rankFreeModels([
      { providerId: 'opencode', modelId: 'deepseek-v4.1-flash-free' },
      { providerId: 'opencode', modelId: 'mimo-v2.6-flash-free' },
    ])
    expect(picked.map((o) => o.modelId)).toEqual(['mimo-v2.6-flash-free'])
  })

  it('不改动入参数组', () => {
    const input = [
      { providerId: 'opencode', modelId: 'big-pickle' },
      { providerId: 'opencode', modelId: 'deepseek-v4.1-flash-free' },
    ]
    rankFreeModels(input)
    expect(input.map((o) => o.modelId)).toEqual(['big-pickle', 'deepseek-v4.1-flash-free'])
  })
})

// 老版本把额度用完也记 24 小时：读回时按报错纠正成 1 小时（过期即丢弃）
describe('启动时读回落盘的失败记录', () => {
  const stubWindow = (payload: string) => {
    const g = globalThis as unknown as { window?: { electronAPI?: unknown } }
    g.window = { electronAPI: { settings: { get: async () => payload, set: async () => {} } } }
  }
  const clearWindow = () => {
    delete (globalThis as unknown as { window?: unknown }).window
  }

  it('额度类记录按 1 小时纠正', async () => {
    vi.resetModules()
    const at = Date.now() - 30 * 60 * 1000
    stubWindow(
      JSON.stringify({
        v: 1,
        models: {
          'opencode/deepseek-v4.1-flash-free': {
            raw: '[provider.free-limit] Free usage limit reached.',
            at,
            until: at + 24 * 60 * 60 * 1000,
          },
        },
        providers: {},
        freeUnavailableUntil: 0,
      }),
    )
    const mod = await import('./freeModelState')
    await mod.initFreeModelState()
    const rec = mod.listFreeFailures().find((r) => r.kind === 'model')
    expect(rec).toBeTruthy()
    expect(rec!.until - rec!.at).toBe(QUOTA_FAILURE_TTL_MS)
    clearWindow()
  })

  it('早就过期 1 小时的额度记录直接丢弃（额度重置了就不该再拉黑）', async () => {
    vi.resetModules()
    const at = Date.now() - 2 * 60 * 60 * 1000
    stubWindow(
      JSON.stringify({
        v: 1,
        models: {
          'opencode/deepseek-v4.1-flash-free': {
            raw: '[provider.free-limit] Free usage limit reached.',
            at,
            until: at + 24 * 60 * 60 * 1000,
          },
        },
        providers: {},
        freeUnavailableUntil: 0,
      }),
    )
    const mod = await import('./freeModelState')
    await mod.initFreeModelState()
    expect(mod.listFreeFailures().find((r) => r.kind === 'model')).toBeUndefined()
    clearWindow()
  })
})

describe('失败记忆', () => {
  it('模型级失败只拉黑那一个模型', () => {
    noteModelFailure('opencode', 'big-pickle', 'Model is unavailable')
    expect(hasModelFailed('opencode', 'big-pickle')).toBe(true)
    expect(hasModelFailed('opencode', 'mimo-v2.6-flash-free')).toBe(false)
  })

  it('Provider 级失败连带整个 Provider 下的免费模型', () => {
    noteProviderFailure('opencode', 'API key has expired')
    expect(hasModelFailed('opencode', 'big-pickle')).toBe(true)
    expect(hasModelFailed('opencode', 'deepseek-v4.1-flash-free')).toBe(true)
    expect(hasModelFailed('deepseek', 'deepseek-v4-flash')).toBe(false)
  })

  it('额度用完 → 全部免费模型暂不可用；清除后恢复', () => {
    expect(freeModelsAvailable()).toBe(true)
    markFreeModelsUnavailable()
    expect(freeModelsAvailable()).toBe(false)
    clearFreeFailures()
    expect(freeModelsAvailable()).toBe(true)
  })

  // 额度用完不等于「模型坏了」：模型没坏，记 24 小时等于当天剩下的时间全拉黑
  it('额度用完只记 1 小时，不按 24 小时拉黑', () => {
    noteModelFailure('opencode', 'deepseek-v4.1-flash-free', 'Free usage limit reached', QUOTA_FAILURE_TTL_MS)
    const rec = listFreeFailures().find((r) => r.kind === 'model')
    expect(rec).toBeTruthy()
    expect(rec!.until - rec!.at).toBe(QUOTA_FAILURE_TTL_MS)
  })

  it('模型真的坏了仍按 24 小时记', () => {
    noteModelFailure('opencode', 'big-pickle', 'Model is unavailable')
    const rec = listFreeFailures().find((r) => r.kind === 'model')
    expect(rec!.until - rec!.at).toBe(24 * 60 * 60 * 1000)
  })

  it('isQuotaFailure 认得出额度类报错', () => {
    expect(isQuotaFailure('[provider.free-limit] Free usage limit reached. Connect a provider to keep going.')).toBe(true)
    expect(isQuotaFailure('[Error] Model is unavailable')).toBe(false)
    expect(isQuotaFailure('')).toBe(false)
  })

  it('quotaFailureTtl 用内核给的 retryAfterMs（17.8 小时）', () => {
    expect(quotaFailureTtl(64020000)).toBe(64020000)
  })

  it('quotaFailureTtl 裁剪到 [5 分钟, 24 小时]', () => {
    expect(quotaFailureTtl(1000)).toBe(5 * 60 * 1000)
    expect(quotaFailureTtl(48 * 3600 * 1000)).toBe(24 * 3600 * 1000)
  })

  it('quotaFailureTtl 取不到 retryAfterMs 时兜底 1 小时', () => {
    expect(quotaFailureTtl(undefined)).toBe(QUOTA_FAILURE_TTL_MS)
    expect(quotaFailureTtl(0)).toBe(QUOTA_FAILURE_TTL_MS)
    expect(quotaFailureTtl(Number.NaN)).toBe(QUOTA_FAILURE_TTL_MS)
  })

  it('listFreeFailures 列出记录（带原因与过期时间），清除后为空', () => {
    noteModelFailure('opencode', 'big-pickle', 'Model is unavailable')
    noteProviderFailure('opencode', 'API key has expired')
    markFreeModelsUnavailable()
    const records = listFreeFailures()
    expect(records.map((r) => r.kind).sort()).toEqual(['model', 'provider', 'quota'])
    expect(records.find((r) => r.kind === 'model')?.raw).toBe('Model is unavailable')
    expect(records.every((r) => r.until > Date.now())).toBe(true)
    clearFreeFailures()
    expect(listFreeFailures()).toEqual([])
  })
})
