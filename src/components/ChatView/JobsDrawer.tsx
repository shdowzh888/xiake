// 后台任务抽屉 —— 从聊天工具条进入，右侧滑出
//
// 内核五类后台任务：shell / subagent / image / video / codemode，
// 状态 running / completed / error / cancelled，带起止时间（time.started → time.completed）。
// 数据来自 jobsStore（列表 + job.updated 实时刷新），本组件只负责呈现。
//
// 用 portal 挂到 body：抽屉是 fixed 定位，挂在输入框那棵子树里会被祖先的
// overflow / backdrop-filter 改掉定位基准。

import { useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { Terminal, Bot, Image as ImageIcon, Video, Code, X, RefreshCw, Inbox } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import StatusDot from '@/components/ui/StatusDot'
import Spinner from '@/components/ui/Spinner'
import EmptyHint from '@/components/ui/EmptyHint'
import { useJobsStore, JOB_KIND_LABEL, JOB_STATUS_LABEL, jobDurationMs, formatDuration } from '@/stores/jobsStore'
import type { JobInfo, JobStatus } from '@/lib/xiakeTypes'

const KIND_ICON: Record<string, LucideIcon> = {
  shell: Terminal,
  subagent: Bot,
  image: ImageIcon,
  video: Video,
  codemode: Code,
}

// 色块只标识「这是哪一类」，状态一律用状态点 + 文字表示
const KIND_TINT: Record<string, string> = {
  shell: 'mc-tile-sky',
  subagent: 'mc-tile-violet',
  image: 'mc-tile-amber',
  video: 'mc-tile-coral',
  codemode: 'mc-tile-teal',
}

const STATUS_TONE: Record<JobStatus, 'success' | 'warning' | 'error' | 'brand' | 'muted'> = {
  running: 'brand',
  completed: 'success',
  error: 'error',
  cancelled: 'muted',
}

// 进行中的排前面，其余按开始时间倒序
function sortJobs(jobs: JobInfo[]): JobInfo[] {
  return [...jobs].sort((a, b) => {
    const ar = a.status === 'running' ? 0 : 1
    const br = b.status === 'running' ? 0 : 1
    if (ar !== br) return ar - br
    return (b.time?.started ?? 0) - (a.time?.started ?? 0)
  })
}

function jobLine(job: JobInfo): string {
  if (job.title) return job.title
  if (job.kind === 'shell' && job.command) return job.command
  if (job.kind === 'subagent' && job.agent) return job.agent
  if (job.kind === 'subagent' && job.description) return job.description
  if (job.kind === 'image' && job.model) return job.model
  return job.id
}

export default function JobsDrawer({ onClose }: { onClose: () => void }) {
  const jobs = useJobsStore((s) => s.jobs)
  const loading = useJobsStore((s) => s.loading)
  const error = useJobsStore((s) => s.error)
  const load = useJobsStore((s) => s.load)

  // 打开时刷一次；store 里已挂着 job.updated 订阅，列表会实时更新
  useEffect(() => {
    void load()
  }, [load])

  const sorted = useMemo(() => sortJobs(jobs), [jobs])
  const runningCount = useMemo(() => jobs.filter((j) => j.status === 'running').length, [jobs])

  const content = (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="absolute inset-0 bg-black/30 animate-fade-in" onClick={onClose} />
      <aside className="relative h-full w-[360px] max-w-[86vw] bg-mc-surface border-l border-mc-separator shadow-mc-popover flex flex-col">
        <header className="shrink-0 flex items-center gap-2 px-4 py-3 border-b border-mc-separator">
          <Inbox size={14} strokeWidth={1.75} className="text-mc-text-muted shrink-0" />
          <h2 className="text-sm font-semibold tracking-heading text-mc-text">后台任务</h2>
          <span className="text-2xs text-mc-text-muted tabular-nums">
            {runningCount > 0 ? `${runningCount} 个进行中 · 共 ${jobs.length}` : `共 ${jobs.length} 个`}
          </span>
          <div className="ml-auto flex items-center gap-0.5">
            <button
              onClick={() => void load()}
              title="刷新"
              className="mc-press w-6 h-6 flex items-center justify-center rounded-md text-mc-text-muted hover:text-mc-text hover:bg-mc-hover cursor-pointer"
            >
              {loading ? <Spinner size={12} tone="muted" /> : <RefreshCw size={12} strokeWidth={1.75} />}
            </button>
            <button
              onClick={onClose}
              title="关闭"
              className="mc-press w-6 h-6 flex items-center justify-center rounded-md text-mc-text-muted hover:text-mc-text hover:bg-mc-hover cursor-pointer"
            >
              <X size={13} strokeWidth={1.75} />
            </button>
          </div>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto">
          {error && (
            <div className="mx-3 mt-3 rounded-lg bg-mc-error/10 px-3 py-2">
              <p className="text-2xs leading-relaxed text-mc-error">{error}</p>
              <button
                onClick={() => void load()}
                className="mt-1 text-2xs text-mc-error hover:underline cursor-pointer"
              >
                重试 →
              </button>
            </div>
          )}

          {!error && sorted.length === 0 && !loading && (
            <EmptyHint
              icon={Inbox}
              title="没有后台任务"
              description="Agent 派的后台命令 / 子代理会出现在这里。"
              className="min-h-[14rem]"
            />
          )}

          {sorted.length === 0 && loading && (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-mc-text-muted">
              <Spinner size={12} tone="muted" />
              正在读取后台任务…
            </div>
          )}

          {sorted.length > 0 && (
            <div className="mc-group m-3 border border-mc-separator">
              {sorted.map((job) => {
                const Icon = KIND_ICON[job.kind] ?? Terminal
                const tint = KIND_TINT[job.kind] ?? 'mc-tile-sky'
                const duration = formatDuration(jobDurationMs(job))
                return (
                  <div key={job.id} className="mc-group-row items-start min-h-0 py-2">
                    <span className={`mc-tile ${tint} mt-0.5`}>
                      <Icon size={13} strokeWidth={1.75} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm text-mc-text truncate" title={jobLine(job)}>
                        {jobLine(job)}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-2xs text-mc-text-muted">
                        <span>{JOB_KIND_LABEL[job.kind] ?? job.kind}</span>
                        <span>·</span>
                        <span className="tabular-nums">{duration}</span>
                      </div>
                    </div>
                    <span className="shrink-0 flex items-center gap-1 mt-0.5">
                      <StatusDot tone={STATUS_TONE[job.status] ?? 'muted'} pulse={job.status === 'running'} />
                      <span
                        className={`text-2xs ${
                          job.status === 'error'
                            ? 'text-mc-error'
                            : job.status === 'running'
                              ? 'text-mc-accent'
                              : job.status === 'completed'
                                ? 'text-mc-success'
                                : 'text-mc-text-muted'
                        }`}
                      >
                        {JOB_STATUS_LABEL[job.status] ?? job.status}
                      </span>
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </aside>
    </div>
  )

  return createPortal(content, document.body)
}
