// 内核消息队列（session.inbox）条目的归一化
//
// 内核给的条目是 union：user（正常提示词）/ synthetic / compaction / move。
// 界面只需要「显示什么、什么时候发、能不能取消」四件事，所以统一成 InboxItem：
// - user 取 payload.text；
// - 其余合成类给固定文案 —— 不能当空串丢掉，否则队列里会留一条点不动的空壳；
// - id 缺失的条目直接丢弃（没有 id 就取消不了）。

import type { InboxItem } from '../xiakeTypes'

const SYNTHETIC_TEXT: Record<string, string> = {
  compaction: '压缩会话上下文',
  move: '切换会话目录',
  synthetic: '等待发送',
}

export function normalizeInboxItem(raw: unknown): InboxItem | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, any>
  const id = typeof item.id === 'string' ? item.id : ''
  if (!id) return null
  const sessionID = typeof item.sessionID === 'string' ? item.sessionID : ''
  const type = typeof item.type === 'string' ? item.type : ''
  const delivery = item.delivery === 'steer' ? 'steer' : 'queue'
  const created = item.time && typeof item.time.created === 'number' ? item.time.created : 0
  const payload = item.payload && typeof item.payload === 'object' ? item.payload : {}
  const text =
    type === 'user'
      ? typeof payload.text === 'string'
        ? payload.text
        : ''
      : (SYNTHETIC_TEXT[type] ?? SYNTHETIC_TEXT.synthetic)
  const files = Array.isArray(payload.files) ? payload.files.length : 0
  return { id, sessionID, text, delivery, fileCount: files, createdAt: created }
}

export function normalizeInboxList(raw: unknown): InboxItem[] {
  if (!Array.isArray(raw)) return []
  const out: InboxItem[] = []
  for (const item of raw) {
    const norm = normalizeInboxItem(item)
    if (norm) out.push(norm)
  }
  return out
}

/** 按 id 覆盖式合并：事件先行、列表后到时不重复，也不打乱已有顺序 */
export function mergeInboxItem(list: InboxItem[], item: InboxItem): InboxItem[] {
  const idx = list.findIndex((i) => i.id === item.id)
  if (idx === -1) return [...list, item]
  const next = list.slice()
  next[idx] = item
  return next
}

export function removeInboxItem(list: InboxItem[], inboxID: string): InboxItem[] {
  const next = list.filter((i) => i.id !== inboxID)
  return next.length === list.length ? list : next
}
