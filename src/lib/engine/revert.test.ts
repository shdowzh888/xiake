import { describe, it, expect } from 'vitest'
import { normalizeRevert } from './revert'

describe('normalizeRevert', () => {
  it('取 messageID 与文件数', () => {
    expect(normalizeRevert({ messageID: 'msg_1', files: [{ file: 'a.ts' }, { file: 'b.ts' }] })).toEqual({
      messageID: 'msg_1',
      fileCount: 2,
    })
  })

  it('没有 files 时文件数为 0（只回滚对话）', () => {
    expect(normalizeRevert({ messageID: 'msg_1', snapshot: 'snap_1' })).toEqual({ messageID: 'msg_1', fileCount: 0 })
  })

  it('缺 messageID / 非对象一律丢弃（画不出截断点，也 commit 不了）', () => {
    expect(normalizeRevert(null)).toBeNull()
    expect(normalizeRevert('garbage')).toBeNull()
    expect(normalizeRevert({ files: [{ file: 'a.ts' }] })).toBeNull()
  })
})
