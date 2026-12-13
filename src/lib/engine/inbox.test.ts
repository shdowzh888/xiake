// 内核 inbox 条目归一化：界面只认 InboxItem，union 的其它分支必须给出可读文案而不是空串

import { describe, it, expect } from 'vitest'
import { normalizeInboxItem, normalizeInboxList, mergeInboxItem, removeInboxItem } from '@/lib/engine/inbox'
import type { InboxItem } from '@/lib/xiakeTypes'

const item = (over: Partial<InboxItem> = {}): InboxItem => ({
  id: 'i1',
  sessionID: 's1',
  text: 'hi',
  delivery: 'queue',
  fileCount: 0,
  createdAt: 1,
  ...over,
})

describe('normalizeInboxItem', () => {
  it('user 条目取 payload.text，并数出附件数', () => {
    const r = normalizeInboxItem({
      id: 'i1',
      sessionID: 's1',
      type: 'user',
      delivery: 'queue',
      time: { created: 42 },
      payload: { text: '排队的话', files: [{ uri: 'file://a' }, { uri: 'file://b' }] },
    })
    expect(r).toEqual({ id: 'i1', sessionID: 's1', text: '排队的话', delivery: 'queue', fileCount: 2, createdAt: 42 })
  })

  it('合成类条目给固定文案，不当空串丢掉', () => {
    const compact = normalizeInboxItem({ id: 'i2', sessionID: 's1', type: 'compaction', delivery: 'queue' })
    expect(compact?.text).toBe('压缩会话上下文')
    const other = normalizeInboxItem({ id: 'i3', sessionID: 's1', type: 'mystery' })
    expect(other?.text).toBe('等待发送')
  })

  it('没有 id 的条目直接丢弃（取消不了，留着是空壳）', () => {
    expect(normalizeInboxItem({ type: 'user', payload: { text: 'x' } })).toBeNull()
    expect(normalizeInboxItem(null)).toBeNull()
  })

  it('delivery 缺省按 queue 处理', () => {
    expect(normalizeInboxItem({ id: 'i4', type: 'user' })?.delivery).toBe('queue')
    expect(normalizeInboxItem({ id: 'i5', type: 'user', delivery: 'steer' })?.delivery).toBe('steer')
  })

  it('列表过滤掉坏条目而不是整体失败', () => {
    const list = normalizeInboxList([{ id: 'a', type: 'user' }, null, { type: 'user' }])
    expect(list.map((i) => i.id)).toEqual(['a'])
    expect(normalizeInboxList('nope')).toEqual([])
  })
})

describe('mergeInboxItem / removeInboxItem', () => {
  it('同 id 覆盖而不重复', () => {
    const list = [item({ id: 'a' }), item({ id: 'b' })]
    const merged = mergeInboxItem(list, item({ id: 'a', text: '改过' }))
    expect(merged).toHaveLength(2)
    expect(merged[0].text).toBe('改过')
  })

  it('删除不存在的 id 时返回原数组（引用不变，避免无谓重渲染）', () => {
    const list = [item({ id: 'a' })]
    expect(removeInboxItem(list, 'zzz')).toBe(list)
    expect(removeInboxItem(list, 'a')).toEqual([])
  })
})
