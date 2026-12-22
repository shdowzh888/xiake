// 后台任务（内核 job）全局状态 —— 聊天区抽屉 + 桌面通知的数据源
//
// 内核面：experimental.job.list 拿全量，experimental.job.updated 推增量；
// 主进程把后者归一化成 job.updated 经 engine:event 桥接过来（见 opencodeEvents.cjs）。
//
// 通知为什么挂在模块上而不是抽屉里：抽屉关着、应用缩到托盘时才是通知最该弹的时候，
// 所以订阅是应用级单例，不随组件挂载 / 卸载。
//
// 状态缓存 statusCache 记每个 job 上次见到的状态，用来识别「running → 完成 / 失败」的跃迁；
// 首次拉取只建立基线（primed）不弹通知 —— 否则启动应用会把历史任务全通知一遍。

import { create } from 'zustand'
import { getAPI, isElectron } from '@/lib/ipc'
import { getEngine } from '@/lib/engine'
import { useUIStore } from '@/stores/uiStore'
import type { JobInfo, JobStatus } from '@/lib/xiakeTypes'

export interface JobsState {
  jobs: JobInfo[]
  loading: boolean
  error: string | null
  /** silent：静默刷新（事件驱动的实时更新），不切 loading，避免列表闪烁 */
  load: (silent?: boolean) => Promise<boolean>
}

/** 任务类型的中文名（通知与列表共用一份） */
export const JOB_KIND_LABEL: Record<string, string> = {
  shell: '命令',
  subagent: '子代理',
  image: '图片',
  video: '视频',
  codemode: '代码模式',
}

/** 状态的中文名 */
export const JOB_STATUS_LABEL: Record<string, string> = {
  running: '进行中',
  completed: '已完成',
  error: '失败',
  cancelled: '已取消',
}

/**
 * 任务耗时（毫秒）。
 * time.started / time.completed 的单位按内核给的来：两者相减即为耗时（epoch 毫秒与相对毫秒都成立）。
 * 还在跑的任务只有 started：started 像 epoch 毫秒（> 1e12）时才能算出已跑多久，
 * 否则拿不到基准，返回 null（界面显示「—」，不编一个假数字）。
 */
export function jobDurationMs(job: JobInfo): number | null {
  const started = job?.time?.started
  if (typeof started !== 'number' || !Number.isFinite(started)) return null
  const completed = job.time?.completed
  if (typeof completed === 'number' && Number.isFinite(completed)) {
    const diff = completed - started
    return diff >= 0 ? diff : null
  }
  if (job.status === 'running' && started > 1e12) {
    return Math.max(0, Date.now() - started)
  }
  return null
}

/** 毫秒 → 人类可读（1.2s / 3m 20s / 1h 05m） */
export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const totalSec = ms / 1000
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`
  const min = Math.floor(totalSec / 60)
  const sec = Math.round(totalSec % 60)
  if (min < 60) return `${min}m ${String(sec).padStart(2, '0')}s`
  const hour = Math.floor(min / 60)
  return `${hour}h ${String(min % 60).padStart(2, '0')}m`
}

/** 任务的简短摘要：标题 / 命令 / 子代理名 / 描述 / 模型，取第一个有的 */
export function jobSummary(job: JobInfo): string {
  const raw = job?.title || job?.command || job?.agent || job?.description || job?.model || job?.id || ''
  const flat = String(raw).replace(/\s+/g, ' ').trim()
  return flat.length > 60 ? `${flat.slice(0, 60)}…` : flat
}

// 系统通知发不出去时只提示一次：同一台机器上失败原因基本固定，重复弹 toast 是噪音
let notifyErrorShown = false

function reportNotifyFailure(message: string) {
  if (notifyErrorShown) return
  notifyErrorShown = true
  useUIStore.getState().addToast(`桌面通知发送失败：${message}`, 'error')
}

async function notifyJobFinished(job: JobInfo) {
  const label = JOB_KIND_LABEL[job.kind] ?? '任务'
  const summary = jobSummary(job)
  const title = job.status === 'error' ? '后台任务失败' : '后台任务完成'
  try {
    const r = await getAPI().engine.notify(title, `${label} · ${summary}`)
    if (!r.ok) reportNotifyFailure(r.error || '系统未接受通知')
  } catch (e) {
    reportNotifyFailure(e instanceof Error ? e.message : String(e))
  }
}

// 状态缓存：每个 job 上次见到的状态
const statusCache = new Map<string, JobStatus>()
// 是否已建立基线（首次拉取只记状态不通知）
let primed = false
// 请求序守卫：高频 job.updated 并发刷新时丢弃过期快照，防止状态回退重复弹通知
let jobsLoadSeq = 0

/**
 * 比对新旧状态，识别「跑完了」的 job 并发桌面通知。
 * 判定为完成：上次是 running（标准跃迁），或上次压根没见过（两次刷新之间就跑完了）。
 * 同一个 job 只通知一次 —— 通知后状态缓存里它已是终态，不会再命中。
 */
function detectFinished(jobs: JobInfo[]) {
  const next = new Map<string, JobStatus>()
  const finished: JobInfo[] = []
  for (const job of jobs) {
    const before = statusCache.get(job.id)
    next.set(job.id, job.status)
    if (!primed) continue
    if (job.status !== 'completed' && job.status !== 'error') continue
    if (before === 'running' || before === undefined) finished.push(job)
  }
  statusCache.clear()
  for (const [id, status] of next) statusCache.set(id, status)
  primed = true
  for (const job of finished) void notifyJobFinished(job)
}

export const useJobsStore = create<JobsState>()((set, get) => ({
  jobs: [],
  loading: false,
  error: null,

  load: async (silent = false) => {
    if (!isElectron()) {
      if (!silent) {
        set({ loading: false, error: '后台任务需要桌面端环境' })
        useUIStore.getState().addToast('后台任务需要桌面端环境', 'error')
      }
      return false
    }
    const seq = ++jobsLoadSeq
    if (!silent) set({ loading: true })
    try {
      const r = await getAPI().engine.job.list()
      if (seq !== jobsLoadSeq) return false
      if (!r.ok) {
        const message = r.error || '读取后台任务失败'
        set({ error: message })
        if (!silent) useUIStore.getState().addToast(message, 'error')
        return false
      }
      const jobs = Array.isArray(r.data) ? r.data : []
      set({ jobs, error: null })
      detectFinished(jobs)
      return true
    } catch (e) {
      if (seq !== jobsLoadSeq) return false
      const message = e instanceof Error ? e.message : '读取后台任务失败'
      set({ error: message })
      if (!silent) useUIStore.getState().addToast(message, 'error')
      return false
    } finally {
      if (seq === jobsLoadSeq && get().loading) set({ loading: false })
    }
  },
}))

// 应用级单例订阅：模块首次加载即开始监听内核的 job.updated。
// 事件只当信号 —— 不带任务内容，内容一律重新拉 job.list 拿准的。
let watcherStarted = false

export function startJobsWatcher() {
  if (watcherStarted || !isElectron()) return
  watcherStarted = true
  getEngine().on('job.updated', () => {
    void useJobsStore.getState().load(true)
  })
  // 宿主冷启动就绪后补一次静默基线拉取，避免首个完成的后台任务因未 primed 被吞通知
  getEngine().on('server.connected', () => {
    if (!primed) void useJobsStore.getState().load(true)
  })
}

startJobsWatcher()
