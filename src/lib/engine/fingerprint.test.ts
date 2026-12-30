// 轮询指纹单测
//
// 指纹是「这一拍和上一拍是否一样」的唯一判据：算错会直接表现为
// 界面停在旧内容上（该更新不更新），所以判等方向必须严格：
// 内容变了 → 指纹必须变；内容没变 → 指纹必须不变。

import { describe, it, expect } from 'vitest'
import { fingerprint } from './opencodev2'

describe('fingerprint', () => {
  it('同样的内容算出同样的指纹', () => {
    const a = { type: 'text', id: 'p1', text: 'hello' }
    const b = { type: 'text', id: 'p1', text: 'hello' }
    expect(fingerprint(a)).toBe(fingerprint(b))
  })

  it('文本变了指纹就变', () => {
    expect(fingerprint({ type: 'text', id: 'p1', text: 'hello' })).not.toBe(
      fingerprint({ type: 'text', id: 'p1', text: 'world' }),
    )
  })

  it('等长不同内容也必须判为不同（漏判会让流式停在旧文本上）', () => {
    expect(fingerprint({ type: 'text', id: 'p1', text: 'abcd' })).not.toBe(
      fingerprint({ type: 'text', id: 'p1', text: 'abce' }),
    )
  })

  it('推理文本同样按内容判定', () => {
    expect(fingerprint({ type: 'reasoning', id: 'p1', text: 'thinking' })).not.toBe(
      fingerprint({ type: 'reasoning', id: 'p1', text: 'thinkinh' }),
    )
  })

  it('工具输出变了指纹就变', () => {
    const base = { type: 'tool', id: 't1', state: { status: 'completed', output: 'a.txt', input: {} } }
    const other = { type: 'tool', id: 't1', state: { status: 'completed', output: 'b.txt', input: {} } }
    expect(fingerprint(base)).not.toBe(fingerprint(other))
  })

  it('工具状态变了指纹就变', () => {
    const running = { type: 'tool', id: 't1', state: { status: 'running', output: '', input: {} } }
    const done = { type: 'tool', id: 't1', state: { status: 'completed', output: '', input: {} } }
    expect(fingerprint(running)).not.toBe(fingerprint(done))
  })

  it('工具入参变了指纹就变', () => {
    const a = { type: 'tool', id: 't1', state: { status: 'completed', output: 'x', input: { command: 'ls' } } }
    const b = { type: 'tool', id: 't1', state: { status: 'completed', output: 'x', input: { command: 'rm' } } }
    expect(fingerprint(a)).not.toBe(fingerprint(b))
  })

  it('工具报错信息变了指纹就变', () => {
    const a = { type: 'tool', id: 't1', state: { status: 'error', error: 'ENOENT', input: {} } }
    const b = { type: 'tool', id: 't1', state: { status: 'error', error: 'EACCES', input: {} } }
    expect(fingerprint(a)).not.toBe(fingerprint(b))
  })

  it('未知结构退回 JSON 路径，仍然能分辨变化', () => {
    const a = { type: 'file', id: 'f1', mime: 'image/png', url: 'data:a' }
    const b = { type: 'file', id: 'f1', mime: 'image/png', url: 'data:b' }
    expect(fingerprint(a)).toBe(fingerprint({ ...a }))
    expect(fingerprint(a)).not.toBe(fingerprint(b))
  })

  it('工具 metadata / time 与嵌套数组入参变化都能分辨', () => {
    const a = {
      type: 'tool',
      id: 't1',
      state: { status: 'completed', output: 'ok', input: { files: ['a.ts', 'b.ts'] }, metadata: { exit: 0 }, time: { start: 1, end: 2 } },
    }
    const same = {
      type: 'tool',
      id: 't1',
      state: { status: 'completed', output: 'ok', input: { files: ['a.ts', 'b.ts'] }, metadata: { exit: 0 }, time: { start: 1, end: 2 } },
    }
    const diffTime = {
      type: 'tool',
      id: 't1',
      state: { status: 'completed', output: 'ok', input: { files: ['a.ts', 'b.ts'] }, metadata: { exit: 0 }, time: { start: 1, end: 3 } },
    }
    const diffMeta = {
      type: 'tool',
      id: 't1',
      state: { status: 'completed', output: 'ok', input: { files: ['a.ts', 'b.ts'] }, metadata: { exit: 1 }, time: { start: 1, end: 2 } },
    }
    const diffInput = {
      type: 'tool',
      id: 't1',
      state: { status: 'completed', output: 'ok', input: { files: ['a.ts', 'c.ts'] }, metadata: { exit: 0 }, time: { start: 1, end: 2 } },
    }
    expect(fingerprint(a)).toBe(fingerprint(same))
    expect(fingerprint(a)).not.toBe(fingerprint(diffTime))
    expect(fingerprint(a)).not.toBe(fingerprint(diffMeta))
    expect(fingerprint(a)).not.toBe(fingerprint(diffInput))
  })

  it('非对象输入也能算出稳定指纹', () => {
    expect(fingerprint(null)).toBe(fingerprint(null))
    expect(fingerprint('x')).toBe(fingerprint('x'))
    expect(fingerprint('x')).not.toBe(fingerprint('y'))
  })
})
