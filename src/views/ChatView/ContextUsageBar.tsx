// 上下文用量提示 — 仅显示当前会话累计 tokens，不伪造进度条
// 兼容 v2 内核 TokenUsageInfo（无 total，需分项求和）与旧版/直连带 total 的结构，并排除已标记回滚截断的消息

import { useChatStore } from '@/stores/chatStore'
import { sumTokenInfo } from './toolMeta'

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

export default function ContextUsageBar() {
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const used = useChatStore((s) => {
    if (!currentSessionID || !s.messages[currentSessionID]) return 0
    const raw = s.messages[currentSessionID]
    const revert = s.sessionRevert[currentSessionID]
    const idx = revert ? raw.findIndex((m) => m.info.id === revert.messageID) : -1
    const msgs = idx >= 0 ? raw.slice(0, idx) : raw
    return msgs.reduce((sum, m) => sum + sumTokenInfo(m.info.tokens), 0)
  })

  if (used <= 0) return null

  return (
    <div className="flex items-center justify-end px-4 pt-2">
      <span className="text-2xs tracking-caption text-mc-text-muted tabular-nums">
        {formatNumber(used)} tokens used
      </span>
    </div>
  )
}
