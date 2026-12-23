// 本会话改动（diff）
//
// 内核 session.diff 返回 [{ file, patch, additions, deletions, status, more? }]，
// 应用侧映射成 FileDiff（path / content / type / additions / deletions / truncated）。
// 这里只做展示：不提供回滚 / 写盘之类的动作，改动仍由内核负责。
// 由 ChatView 在打开时才挂载：首次渲染即「读取中」，effect 里只发起异步读取。

import { useEffect, useMemo, useState } from 'react'
import { FileDiff as FileDiffIcon, ChevronDown, ChevronRight, RefreshCw } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import EmptyHint from '@/components/ui/EmptyHint'
import Button from '@/components/ui/Button'
import Spinner from '@/components/ui/Spinner'
import { getEngine } from '@/lib/engine'
import { useChatStore } from '@/stores/chatStore'
import { isEphemeralSessionId } from '@/stores/chatFlow'
import type { FileDiff } from '@/lib/xiakeTypes'

type LineKind = 'add' | 'del' | 'hunk' | 'meta' | 'ctx'

function classify(line: string): LineKind {
  if (line.startsWith('+++') || line.startsWith('---')) return 'meta'
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'ctx'
}

const LINE_CLASS: Record<LineKind, string> = {
  add: 'bg-mc-success/10 text-mc-success',
  del: 'bg-mc-error/10 text-mc-error',
  hunk: 'text-mc-text-muted',
  meta: 'text-mc-text-muted',
  ctx: 'text-mc-text-secondary',
}

const STATUS_LABEL: Record<string, string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export default function SessionDiffModal({ onClose }: { onClose: () => void }) {
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const [diffs, setDiffs] = useState<FileDiff[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})

  const isRealSession = !!currentSessionID && !isEphemeralSessionId(currentSessionID)

  useEffect(() => {
    if (!isRealSession || !currentSessionID) {
      setDiffs([])
      setCollapsed({})
      setError(null)
      setLoading(false)
      return
    }
    let alive = true
    // 切换会话时清空旧 diff 与折叠状态，避免短暂展示上一个会话的文件改动
    setLoading(true)
    setDiffs([])
    setCollapsed({})
    setError(null)
    const run = async () => {
      try {
        const list = await getEngine().getSessionDiff(currentSessionID)
        if (!alive) return
        setDiffs(list)
        setError(null)
      } catch (e) {
        if (!alive) return
        setDiffs([])
        setError(errText(e))
      } finally {
        if (alive) setLoading(false)
      }
    }
    void run()
    return () => {
      alive = false
    }
  }, [currentSessionID, tick])

  const reload = () => {
    setLoading(true)
    setTick((n) => n + 1)
  }

  const totals = useMemo(
    () =>
      diffs.reduce(
        (acc, d) => ({ add: acc.add + (d.additions ?? 0), del: acc.del + (d.deletions ?? 0) }),
        { add: 0, del: 0 },
      ),
    [diffs],
  )

  const toggle = (path: string) => setCollapsed((prev) => ({ ...prev, [path]: !prev[path] }))

  return (
    <Modal open onClose={onClose} title="本会话改动" width="max-w-3xl">
      {!isRealSession ? (
        <div className="py-6">
          <EmptyHint
            icon={FileDiffIcon}
            title={currentSessionID ? '离线临时对话没有改动记录' : '先打开一个会话'}
            description="改动按内核会话统计"
          />
        </div>
      ) : loading ? (
        <div className="flex items-center justify-center gap-2 py-8 text-xs text-mc-text-muted">
          <Spinner size={13} tone="muted" />
          正在读取改动…
        </div>
      ) : error ? (
        <div className="space-y-3 py-4">
          <p className="text-xs text-mc-error">读取失败：{error}</p>
          <Button variant="secondary" size="sm" icon={<RefreshCw size={12} />} onClick={reload}>
            重试
          </Button>
        </div>
      ) : diffs.length === 0 ? (
        <div className="py-6">
          <EmptyHint icon={FileDiffIcon} title="这个会话还没有改动" description="Agent 改过文件后会出现在这里" />
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2 text-xs text-mc-text-muted">
              <span className="tabular-nums">{diffs.length} 个文件</span>
              <span className="tabular-nums text-mc-success">+{totals.add}</span>
              <span className="tabular-nums text-mc-error">-{totals.del}</span>
            </div>
            <Button variant="ghost" size="sm" icon={<RefreshCw size={12} />} onClick={reload}>
              刷新
            </Button>
          </div>

          {diffs.map((d) => {
            const isCollapsed = !!collapsed[d.path]
            const lines = (d.content || '').split('\n')
            return (
              <div key={d.path} className="overflow-hidden rounded-lg border border-mc-separator">
                <button
                  onClick={() => toggle(d.path)}
                  className="mc-press flex w-full items-center gap-2 px-3 h-9 text-left hover:bg-mc-hover cursor-pointer"
                >
                  {isCollapsed ? (
                    <ChevronRight size={12} strokeWidth={1.75} className="shrink-0 text-mc-text-muted" />
                  ) : (
                    <ChevronDown size={12} strokeWidth={1.75} className="shrink-0 text-mc-text-muted" />
                  )}
                  <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap font-mono text-xs text-mc-text">
                    {d.path || '（未知文件）'}
                  </span>
                  {d.type && (
                    <span className="shrink-0 text-2xs text-mc-text-muted">{STATUS_LABEL[d.type] ?? d.type}</span>
                  )}
                  <span className="shrink-0 text-2xs tabular-nums text-mc-success">+{d.additions ?? 0}</span>
                  <span className="shrink-0 text-2xs tabular-nums text-mc-error">-{d.deletions ?? 0}</span>
                </button>

                {!isCollapsed && (
                  <div className="border-t border-mc-separator bg-mc-elevated">
                    {d.content ? (
                      <pre className="max-h-72 overflow-auto py-1 font-mono text-2xs leading-relaxed">
                        {lines.map((line, i) => (
                          <div key={i} className={`whitespace-pre px-3 ${LINE_CLASS[classify(line)]}`}>
                            {line || ' '}
                          </div>
                        ))}
                      </pre>
                    ) : (
                      <div className="px-3 py-2 text-2xs text-mc-text-muted">内核没有返回这个文件的补丁内容</div>
                    )}
                    {d.truncated && (
                      <div className="border-t border-mc-separator px-3 py-1.5 text-2xs text-mc-text-muted">
                        内核只返回了这段补丁的开头
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </Modal>
  )
}
