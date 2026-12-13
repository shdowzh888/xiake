// 内核检查点回滚（session.revert）状态的归一化
//
// 内核的 SessionRevert = { messageID, partID?, snapshot?, files?: FileDiffInfo[] }，
// 界面只关心两件事：界限在哪（messageID）、连带动过几个文件（files.length）。
// 没有 messageID 的载荷一律丢弃 —— 没有界限就画不出截断点，也没法 commit。

import type { RevertState } from '../xiakeTypes'

export function normalizeRevert(raw: unknown): RevertState | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, any>
  const messageID = typeof r.messageID === 'string' ? r.messageID : ''
  if (!messageID) return null
  const fileCount = Array.isArray(r.files) ? r.files.length : 0
  return { messageID, fileCount }
}
