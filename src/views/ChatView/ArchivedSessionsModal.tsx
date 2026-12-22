// 已归档会话视图
//
// 内核 list() 默认返回全部会话，只有显式 { archived: true } 才只给归档，
// 所以这个视图必须自己拉一次，不能靠主列表过滤。
// 由 ChatView 在打开时才挂载：首次渲染即「读取中」，不需要在 effect 里同步改状态。

import { useEffect, useState } from 'react'
import { Archive, ArchiveRestore, Trash2, RefreshCw } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import EmptyHint from '@/components/ui/EmptyHint'
import Button from '@/components/ui/Button'
import Spinner from '@/components/ui/Spinner'
import { useChatStore } from '@/stores/chatStore'
import { useUIStore } from '@/stores/uiStore'

export default function ArchivedSessionsModal({ onClose }: { onClose: () => void }) {
  const archivedSessions = useChatStore((s) => s.archivedSessions)
  const loadArchivedSessions = useChatStore((s) => s.loadArchivedSessions)
  const setSessionArchived = useChatStore((s) => s.setSessionArchived)
  const deleteSession = useChatStore((s) => s.deleteSession)
  const addToast = useUIStore((s) => s.addToast)
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  const [busyID, setBusyID] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void loadArchivedSessions().finally(() => {
      if (alive) setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [loadArchivedSessions, tick])

  const reload = () => {
    setLoading(true)
    setTick((n) => n + 1)
  }

  const unarchive = async (id: string) => {
    setBusyID(id)
    try {
      const ok = await setSessionArchived(id, false)
      addToast(ok ? '已取消归档' : '取消归档失败', ok ? 'success' : 'error')
    } finally {
      setBusyID(null)
    }
  }

  const remove = async (id: string) => {
    setBusyID(id)
    try {
      await deleteSession(id)
    } finally {
      setBusyID(null)
    }
  }

  return (
    <Modal open onClose={onClose} title="已归档的对话" width="max-w-lg">
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-8 text-xs text-mc-text-muted">
          <Spinner size={13} tone="muted" />
          正在读取归档会话…
        </div>
      ) : archivedSessions.length === 0 ? (
        <div className="py-6">
          <EmptyHint icon={Archive} title="没有归档的对话" description="在对话列表里右键任意对话，选「归档」" />
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between px-1">
            <span className="text-xs text-mc-text-muted tabular-nums">{archivedSessions.length} 个会话</span>
            <Button variant="ghost" size="sm" icon={<RefreshCw size={12} />} onClick={reload}>
              刷新
            </Button>
          </div>
          {archivedSessions.map((s) => (
            <div key={s.id} className="flex items-center gap-2 rounded-lg border border-mc-separator px-3 py-2">
              <div className="min-w-0 flex-1">
                {/* 不用 truncate：会话标题的 .truncate 是回归脚本的选择器，避免多命中 */}
                <div className="overflow-hidden text-ellipsis whitespace-nowrap text-sm text-mc-text">
                  {s.title || '无标题'}
                </div>
                <div className="mt-0.5 text-2xs text-mc-text-muted tabular-nums">
                  归档于 {formatTime(s.time.archived ?? s.time.updated)}
                </div>
              </div>
              <Button
                variant="ghost"
                size="sm"
                icon={<ArchiveRestore size={12} />}
                disabled={busyID === s.id}
                onClick={() => void unarchive(s.id)}
              >
                取消归档
              </Button>
              <Button
                variant="danger"
                size="sm"
                icon={<Trash2 size={12} />}
                disabled={busyID === s.id}
                onClick={() => void remove(s.id)}
              >
                删除
              </Button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  )
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp)
  const diffMins = Math.floor((Date.now() - date.getTime()) / 60000)
  if (diffMins < 1) return '刚刚'
  if (diffMins < 60) return `${diffMins} 分钟前`
  const diffHours = Math.floor(diffMins / 60)
  if (diffHours < 24) return `${diffHours} 小时前`
  return date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
}
