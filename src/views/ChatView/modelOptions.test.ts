import { describe, it, expect } from 'vitest'
import { pickAppliedOptions } from './modelOptions'

type Opt = { source: 'kernel' | 'dynamic' | 'template'; id: string }

const kernel: Opt = { source: 'kernel', id: 'k' }
const dynamic: Opt = { source: 'dynamic', id: 'd' }
const template: Opt = { source: 'template', id: 't' }

describe('pickAppliedOptions', () => {
  it('新结果里有内核条目：直接用新结果', () => {
    expect(pickAppliedOptions([kernel], [template])).toEqual([kernel])
  })

  it('兜底目录不许盖掉已经拿到的内核目录', () => {
    expect(pickAppliedOptions([dynamic, template], [kernel])).toEqual([kernel])
  })

  it('从未拿到内核目录：用兜底目录', () => {
    expect(pickAppliedOptions([dynamic], [])).toEqual([dynamic])
  })

  it('两边都空：返回空', () => {
    expect(pickAppliedOptions([], [])).toEqual([])
  })

  it('不修改入参', () => {
    const next = [dynamic]
    const last = [kernel]
    pickAppliedOptions(next, last)
    expect(next).toEqual([dynamic])
    expect(last).toEqual([kernel])
  })
})
