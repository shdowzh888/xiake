// 回滚条 —— 停靠在输入框正上方（排在队列条之上）
//
// 内核的 revert 分两步：stage 只记回滚点（默认不动文件），commit 才真的删消息。
// 这里把两步的界面补齐：撤销 / 确认删除，并提示「发送新消息会自动确认」——
// 内核在 prompt 前会自动 commit 已标记的回滚点，不说清楚会让人以为消息还在。
//
// 数据来自 chatStore.sessionRevert（首屏从 SessionInfo.revert 恢复，之后由 session.revert.* 事件维护）。

import { useState } from 'react'
import { RotateCcw, Trash2, Undo2 } from 'lucide-react'
import { useChatStore } from '@/stores/chatStore'

export default function RevertBar() {
  const sessionID = useChatStore((s) => s.currentSessionID)
  const revert = useChatStore((s) => (s.currentSessionID ? s.sessionRevert[s.currentSessionID] : undefined))
  const clearRevert = useChatStore((s) => s.clearRevert)
  const commitRevert = useChatStore((s) => s.commitRevert)
  // 两步确认：绑定当前「会话 + 回滚点」键，换会话或换回滚点自动复位，无需 effect 同步清空
  const confirmKey = sessionID && revert ? `${sessionID}:${revert.messageID}` : null
  const [confirmFor, setConfirmFor] = useState<string | null>(null)
  const confirming = confirmKey !== null && confirmFor === confirmKey

  if (!sessionID || !revert) return null

  return (
    <div className="mb-2 rounded-xl border border-mc-border/70 bg-mc-elevated/50 px-2 py-1.5">
      <div className="flex items-center gap-1.5 px-1 pb-1 text-2xs text-mc-text-muted select-none">
        <RotateCcw size={12} strokeWidth={1.75} className="shrink-0" />
        <span className="shrink-0">已标记回滚点</span>
        <span className="opacity-70 truncate">
          · 确认后删除这条及之后的对话{revert.fileCount > 0 ? `，连带恢复 ${revert.fileCount} 个文件` : ''}
        </span>
      </div>
      <div className="flex items-center gap-1.5 px-1">
        <span className="flex-1 min-w-0 truncate text-2xs text-mc-text-muted/80">
          发送新消息会自动确认这次回滚
        </span>
        <button
          onClick={() => clearRevert(sessionID)}
          title="撤销回滚点，对话恢复原样"
          className="mc-press shrink-0 flex items-center gap-1 rounded-md px-2 py-1 text-2xs text-mc-text-secondary hover:bg-mc-hover cursor-pointer"
        >
          <Undo2 size={12} strokeWidth={2} />
          撤销
        </button>
        <button
          onClick={() => {
            if (!confirming) {
              setConfirmFor(confirmKey)
              return
            }
            setConfirmFor(null)
            void commitRevert(sessionID)
          }}
          title="确认删除这条及之后的消息"
          className={`mc-press shrink-0 flex items-center gap-1 rounded-md px-2 py-1 text-2xs cursor-pointer ${
            confirming ? 'bg-mc-error/15 text-mc-error' : 'text-mc-text-secondary hover:bg-mc-hover'
          }`}
        >
          <Trash2 size={12} strokeWidth={2} />
          {confirming ? '再点一次确认' : '确认删除'}
        </button>
      </div>
    </div>
  )
}
