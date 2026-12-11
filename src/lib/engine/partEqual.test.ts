// 内容相等判定单测
//
// 关注两件事：
//   1. 判等结果与原先的 JSON.stringify 方案一致（不能把「变了」判成「没变」）；
//   2. 结构化比较比 JSON.stringify 少干活（不序列化整段内容）。

import { describe, it, expect } from 'vitest'
import { deepEqual, partsEqual } from './partEqual'
import type { Part, TextPart, ToolPart } from '../xiakeTypes'

function textPart(id: string, text: string): TextPart {
  return { type: 'text', id, messageID: 'm1', sessionID: 's1', text }
}

function toolPart(id: string, output: string, status: 'running' | 'completed' = 'completed'): ToolPart {
  return {
    type: 'tool',
    id,
    messageID: 'm1',
    sessionID: 's1',
    callID: id,
    tool: 'bash',
    state: { status, input: { command: 'ls' }, output } as any,
  }
}

describe('deepEqual', () => {
  it('基本类型按值比较', () => {
    expect(deepEqual(1, 1)).toBe(true)
    expect(deepEqual('a', 'a')).toBe(true)
    expect(deepEqual(1, 2)).toBe(false)
    expect(deepEqual(null, null)).toBe(true)
    expect(deepEqual(null, undefined)).toBe(false)
  })

  it('NaN 与 NaN 视为相等', () => {
    expect(deepEqual(NaN, NaN)).toBe(true)
  })

  it('对象按键比较，与键序无关', () => {
    expect(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true)
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false)
    expect(deepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false)
  })

  it('值为 undefined 的键视作不存在（与 JSON.stringify 语义一致）', () => {
    expect(deepEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true)
    expect(deepEqual({ a: undefined }, {})).toBe(true)
    expect(deepEqual({ a: undefined }, { a: 1 })).toBe(false)
  })

  it('数组按序比较，长度不同即不等', () => {
    expect(deepEqual([1, 2], [1, 2])).toBe(true)
    expect(deepEqual([1, 2], [2, 1])).toBe(false)
    expect(deepEqual([1], [1, 2])).toBe(false)
    expect(deepEqual([1], { 0: 1 })).toBe(false)
  })

  it('嵌套结构逐层比较', () => {
    expect(deepEqual({ a: { b: [1, { c: 'x' }] } }, { a: { b: [1, { c: 'x' }] } })).toBe(true)
    expect(deepEqual({ a: { b: [1, { c: 'x' }] } }, { a: { b: [1, { c: 'y' }] } })).toBe(false)
  })

  it('等长不同内容必须判为不等（漏判会让界面停在旧内容上）', () => {
    const big = 'x'.repeat(1000)
    expect(deepEqual({ out: big }, { out: big })).toBe(true)
    expect(deepEqual({ out: big }, { out: 'x'.repeat(999) + 'y' })).toBe(false)
  })
})

describe('partsEqual', () => {
  it('同一个引用直接相等', () => {
    const p = textPart('p1', 'hello')
    expect(partsEqual(p, p)).toBe(true)
  })

  it('文本：内容相同即相等，不同即不等', () => {
    expect(partsEqual(textPart('p1', 'hello'), textPart('p1', 'hello'))).toBe(true)
    expect(partsEqual(textPart('p1', 'hello'), textPart('p1', 'world'))).toBe(false)
  })

  it('文本：等长不同内容判为不等', () => {
    expect(partsEqual(textPart('p1', 'abcd'), textPart('p1', 'abce'))).toBe(false)
  })

  it('id 或 type 不同即不等', () => {
    expect(partsEqual(textPart('p1', 'a'), textPart('p2', 'a'))).toBe(false)
  })

  it('工具：output 变化判为不等（工具卡片要跟着更新）', () => {
    expect(partsEqual(toolPart('t1', 'a.txt'), toolPart('t1', 'a.txt'))).toBe(true)
    expect(partsEqual(toolPart('t1', 'a.txt'), toolPart('t1', 'b.txt'))).toBe(false)
  })

  it('工具：status 变化判为不等', () => {
    const running = toolPart('t1', '', 'running')
    const completed = toolPart('t1', '', 'completed')
    expect(partsEqual(running, completed)).toBe(false)
  })

  it('工具：input 变化判为不等', () => {
    const a = { ...toolPart('t1', 'x'), state: { status: 'completed', input: { command: 'ls' }, output: 'x' } as any }
    const b = { ...toolPart('t1', 'x'), state: { status: 'completed', input: { command: 'rm' }, output: 'x' } as any }
    expect(partsEqual(a, b)).toBe(false)
  })

  it('其他类型的 part 也能比较', () => {
    const a: Part = { type: 'file', id: 'f1', messageID: 'm1', sessionID: 's1', mime: 'image/png', url: 'data:x' }
    const b: Part = { type: 'file', id: 'f1', messageID: 'm1', sessionID: 's1', mime: 'image/png', url: 'data:y' }
    expect(partsEqual(a, a)).toBe(true)
    expect(partsEqual(a, b)).toBe(false)
  })
})
