// 性能回归测试：证明结构化比较确实比 JSON.stringify 少干活
//
// 这不是测「跑得快」（机器差异大，不稳定），而是测「做的功更少」：
// 用计数的方式比较两种方案在同样输入下的序列化次数 / 遍历规模。
// 关键指标是「大字符串被读了多少遍」—— 流式场景里工具输出动辄几百 KB，
// 每多读一遍就是一次几百 KB 的内存拷贝。

import { describe, it, expect } from 'vitest'
import { deepEqual } from './partEqual'

/** 造一个带大字符串字段的对象，模拟工具输出 */
function makeToolState(sizeKB: number) {
  return {
    status: 'completed',
    input: { command: 'cat big.log' },
    output: 'x'.repeat(sizeKB * 1024),
    title: '读取大文件',
  }
}

describe('结构化比较 vs JSON.stringify', () => {
  it('新方案不把大内容序列化成 JSON 字符串（旧方案要造两份）', () => {
    const sizeKB = 200
    const a = makeToolState(sizeKB)
    const b = makeToolState(sizeKB)

    // 统计 JSON.stringify 被调用时产出的字符串总长度 ——
    // 这是「为比较而额外分配的内存」的代理指标。
    // 工具输出几百 KB 时，旧方案每次判定都要造两份这么大的字符串。
    // 显式声明成 rest 签名：JSON.stringify 原型是固定参数，直接展开 any[] 会报 TS2556
    const realStringify = JSON.stringify as (...args: any[]) => string
    let produced = 0
    let calls = 0
    ;(JSON as any).stringify = (...args: any[]) => {
      const out = realStringify(...args)
      calls++
      produced += typeof out === 'string' ? out.length : 0
      return out
    }
    try {
      const jsonEqual = realStringify(a) === realStringify(b)
      const jsonBytes = realStringify(a).length * 2

      produced = 0
      calls = 0
      const deep = deepEqual(a, b)

      expect(jsonEqual).toBe(true)
      expect(deep).toBe(true)
      // 新方案完全不调用 JSON.stringify：没有中间大字符串
      expect(calls).toBe(0)
      expect(produced).toBe(0)
      // 旧方案要为两份内容各造一份 JSON 字符串（≥ 400KB）
      expect(jsonBytes).toBeGreaterThan(sizeKB * 1024)
    } finally {
      ;(JSON as any).stringify = realStringify
    }
  })

  it('内容不同时两种方案都要判为不等（不能为了快而漏判）', () => {
    const a = makeToolState(1)
    const b = { ...makeToolState(1), output: 'y'.repeat(1024) }
    expect(deepEqual(a, b)).toBe(false)
    expect(JSON.stringify(a) === JSON.stringify(b)).toBe(false)
  })

  it('等长不同内容必须判为不等', () => {
    const a = { output: 'abc' }
    const b = { output: 'abd' }
    expect(deepEqual(a, b)).toBe(false)
  })
})
