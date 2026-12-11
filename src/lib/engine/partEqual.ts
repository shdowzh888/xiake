// 内容相等判定（引擎轮询与 store 两道防线共用）
//
// 为什么不用 JSON.stringify：
//   1. 工具输出动辄几百 KB（读文件、跑构建），JSON.stringify(a) === JSON.stringify(b)
//      每次判定都要序列化两遍整段内容，纯属浪费；
//   2. 对象键顺序不同会被判为「不等」—— 内核两次回放同一份内容时键序不保证一致，
//      于是内容没变也照样重建 store、打掉 MessageBubble 的 memo、markdown 重解析。
//
// 这里改成结构化比较：字符串走原生 ===（快，且不会因为「同长度不同内容」漏判），
// 其余对象按键逐个比。语义上比 JSON.stringify 更严格（键序无关），也更快。

import type { Part, TextPart, ToolPart, MessageInfo } from '../xiakeTypes'

/**
 * 深度相等：undefined 视作「不存在」。
 * 与 JSON.stringify 的语义对齐 —— JSON 会丢掉值为 undefined 的键，
 * 所以 {a: undefined} 与 {} 在旧实现里相等，这里也必须相等，
 * 否则内核多回放一次就会误判成「内容变了」。
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  if (typeof a !== 'object' || typeof b !== 'object') {
    // NaN === NaN 为 false，但两者确实等价
    return a !== a && b !== b
  }
  const aIsArr = Array.isArray(a)
  if (aIsArr !== Array.isArray(b)) return false
  if (aIsArr) {
    const x = a as unknown[]
    const y = b as unknown[]
    if (x.length !== y.length) return false
    for (let i = 0; i < x.length; i++) {
      if (!deepEqual(x[i], y[i])) return false
    }
    return true
  }
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  // 只比「有值」的键：值为 undefined 的键在 JSON 里不存在
  const xKeys = definedKeys(x)
  const yKeys = definedKeys(y)
  if (xKeys.length !== yKeys.length) return false
  for (let i = 0; i < xKeys.length; i++) {
    const k = xKeys[i]
    if (k !== yKeys[i]) return false
    if (!deepEqual(x[k], y[k])) return false
  }
  return true
}

function definedKeys(obj: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const k of Object.keys(obj)) {
    if (obj[k] !== undefined) out.push(k)
  }
  out.sort()
  return out
}

/** 两个 part 是否等价（内容没变就不重建 store） */
export function partsEqual(a: Part, b: Part): boolean {
  if (a === b) return true
  if (a.type !== b.type || a.id !== b.id) return false
  if (a.type === 'text' || a.type === 'reasoning') {
    // 文本是流式主力：原生字符串比较最快，
    // 且不会因「同长度不同内容」漏判（=== 比的是内容本身，不是长度）
    const ta = (a as TextPart).text
    const tb = (b as TextPart).text
    return ta === tb
  }
  if (a.type === 'tool') return deepEqual((a as ToolPart).state, (b as ToolPart).state)
  return deepEqual(a, b)
}

/** 两条消息的 info 是否等价 */
export function infosEqual(a: MessageInfo, b: MessageInfo): boolean {
  if (a === b) return true
  return deepEqual(a, b)
}
