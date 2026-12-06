// 用量与额度 —— 设置页「用量」tab 的数据源
//
// 两个数据源并行取，任一失败都能单独看到错误：
//   stats  —— 内核 session.stats：token / 成本 / 工具调用 / 模型分布
//   limits —— 内核 usage.limits：Go 额度 meter + 预算
//
// stats 支持按 sessionID 取单个会话（会话级用量），不传就是全局统计。

import { create } from 'zustand'
import { getAPI, isElectron } from '@/lib/ipc'
import { useUIStore } from '@/stores/uiStore'
import type { SessionStatsInfo, UsageLimitsInfo } from '@/lib/xiakeTypes'

export interface UsageState {
  stats: SessionStatsInfo | null
  limits: UsageLimitsInfo | null
  loading: boolean
  /** 两个数据源的失败信息合并后的提示 */
  error: string | null
  /** stats 的单独失败原因（用于分区块空态区分「没数据」与「取失败」） */
  statsError: string | null
  /** limits 的单独失败原因 */
  limitsError: string | null
  /** 当前统计的范围：null = 全局 */
  sessionID: string | null
  /** 拉数据；silent 用于写盘/刷新后的回读，不闪「加载中」 */
  load: (silent?: boolean, sessionID?: string | null) => Promise<boolean>
}

export const useUsageStore = create<UsageState>()((set, get) => ({
  stats: null,
  limits: null,
  loading: false,
  error: null,
  statsError: null,
  limitsError: null,
  sessionID: null,

  load: async (silent = false, sessionID = undefined) => {
    if (!isElectron()) {
      if (!silent) set({ loading: false })
      return false
    }
    const scope = sessionID === undefined ? get().sessionID : sessionID
    if (!silent) set({ loading: true })
    try {
      const api = getAPI().engine
      const [statsRes, limitsRes] = await Promise.all([api.sessionStats(scope ?? undefined), api.usageLimits()])

      const statsError = statsRes.ok ? null : (statsRes.error ?? '读取用量统计失败')
      const limitsError = limitsRes.ok ? null : (limitsRes.error ?? '读取额度失败')

      // 一个失败不该把另一个的成功数据一起抹掉：各自独立落地
      set({
        stats: statsRes.ok ? (statsRes.data ?? null) : get().stats,
        limits: limitsRes.ok ? (limitsRes.data ?? null) : get().limits,
        statsError,
        limitsError,
        error: statsError && limitsError ? `${statsError}；${limitsError}` : (statsError ?? limitsError),
        sessionID: scope,
      })

      if (statsError || limitsError) {
        useUIStore.getState().addToast(statsError ?? limitsError ?? '读取用量数据失败', 'error')
        return false
      }
      return true
    } catch (e) {
      const msg = e instanceof Error ? e.message : '读取用量数据失败'
      set({ error: msg, statsError: msg, limitsError: msg })
      useUIStore.getState().addToast(msg, 'error')
      return false
    } finally {
      if (!silent) set({ loading: false })
    }
  },
}))
