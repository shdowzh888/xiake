import { describe, it, expect } from 'vitest'
import { isFreeTierModel, isFreeCost } from './freeModelState'

const zero = [{ input: 0, output: 0, cache: { read: 0, write: 0 } }]
const paid = [{ input: 2, output: 10, cache: { read: 0.1, write: 2.5 } }]

describe('isFreeCost', () => {
  it('opencode 官方端点、花费为 0 的消息算免费', () => {
    expect(isFreeCost('opencode', 0)).toBe(true)
  })

  it('订阅套餐 / 自 Key 的零花费消息不算免费 —— 内核对它们同样报 0', () => {
    expect(isFreeCost('minimax-cn-coding-plan', 0)).toBe(false)
    expect(isFreeCost('zhipuai', 0)).toBe(false)
    expect(isFreeCost('deepseek', 0)).toBe(false)
  })

  it('有花费就不算免费', () => {
    expect(isFreeCost('opencode', 0.0004)).toBe(false)
  })

  it('花费缺失 / provider 缺失一律不算免费', () => {
    expect(isFreeCost('opencode', undefined)).toBe(false)
    expect(isFreeCost('opencode', null)).toBe(false)
    expect(isFreeCost(undefined, 0)).toBe(false)
    expect(isFreeCost('', 0)).toBe(false)
  })
})

describe('isFreeTierModel', () => {
  it('opencode 官方端点的零价模型算免费（开箱即用）', () => {
    expect(isFreeTierModel('opencode', zero)).toBe(true)
  })

  it('订阅套餐的零价模型不算免费 —— 套餐按订阅计费，内核同样报 0', () => {
    expect(isFreeTierModel('minimax-cn-coding-plan', zero)).toBe(false)
    expect(isFreeTierModel('volces_coding_plan', zero)).toBe(false)
  })

  it('用户自己 Key 下的零价模型不算免费 —— 要有 Key 才能用，不是开箱即用', () => {
    expect(isFreeTierModel('zhipuai', zero)).toBe(false)
    expect(isFreeTierModel('deepseek', zero)).toBe(false)
  })

  it('有价模型不算免费', () => {
    expect(isFreeTierModel('opencode', paid)).toBe(false)
  })

  it('任何一档计价非 0 就不算免费（分档计价）', () => {
    expect(isFreeTierModel('opencode', [{ input: 0, output: 0 }, { input: 1, output: 2 }])).toBe(false)
  })

  it('内核没给计价（空数组 / 缺失 / 非数组）一律不算免费', () => {
    expect(isFreeTierModel('opencode', [])).toBe(false)
    expect(isFreeTierModel('opencode', undefined)).toBe(false)
    expect(isFreeTierModel('opencode', null)).toBe(false)
    expect(isFreeTierModel('opencode', 'free')).toBe(false)
  })

  it('provider 缺失不算免费', () => {
    expect(isFreeTierModel(undefined, zero)).toBe(false)
    expect(isFreeTierModel('', zero)).toBe(false)
  })
})
