// 排队消息条 —— 停靠在输入框正上方
//
// 忙碌时按发送不再被丢掉：消息进内核的 session.inbox 排队，当前这一轮结束后由内核自动发出。
// 这里只负责显示队列与取消单条；队列数据来自 chatStore.sessionInbox
// （首屏/切换会话走 listInbox，之后由 session.inbox.* 事件增量维护）。
// 没有排队消息时整个组件不渲染，不占空间。

import { ListOrdered, X } from 'lucide-react'
import { useChatStore } from '@/stores/chatStore'

export default function QueuedMessages() {
  const sessionID = useChatStore((s) => s.currentSessionID)
  const items = useChatStore((s) => (s.currentSessionID ? s.sessionInbox[s.currentSessionID] : undefined))
  const cancelInboxItem = useChatStore((s) => s.cancelInboxItem)
  // 本轮被用户停止过：这批消息不会立刻发出，文案要说清楚（否则写着「当前回答结束后发送」但在骗人）
  const paused = useChatStore((s) => (s.currentSessionID ? s.inboxPaused[s.currentSessionID] : false))

  if (!sessionID || !items || items.length === 0) return null

  return (
    <div className="mb-2 rounded-xl border border-mc-border/70 bg-mc-elevated/50 px-2 py-1.5">
      <div className="flex items-center gap-1.5 px-1 pb-1 text-2xs text-mc-text-muted select-none">
        <ListOrdered size={12} strokeWidth={1.75} className="shrink-0" />
        <span className="shrink-0">排队中 {items.length} 条</span>
        <span className="opacity-70 truncate">{paused ? '· 本轮已停止，下一次回答结束后发送' : '· 当前回答结束后自动发送'}</span>
      </div>
      <ul className="flex flex-col gap-1">
        {items.map((it) => (
          <li key={it.id} className="flex items-center gap-2 rounded-lg bg-mc-surface/70 px-2 py-1 min-w-0">
            <span className="flex-1 min-w-0 truncate text-xs text-mc-text-secondary" title={it.text}>
              {it.text || '（无正文）'}
            </span>
            {it.fileCount > 0 && (
              <span className="shrink-0 text-2xs text-mc-text-muted">+{it.fileCount} 附件</span>
            )}
            <button
              onClick={() => cancelInboxItem(sessionID, it.id)}
              title="取消这条排队消息"
              className="mc-press shrink-0 w-5 h-5 flex items-center justify-center rounded-md text-mc-text-muted hover:text-mc-text hover:bg-mc-hover cursor-pointer"
            >
              <X size={12} strokeWidth={2} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
