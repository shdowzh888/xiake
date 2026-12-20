// opencodeEvents 单测：样本全部取自 2026-12-05 真机抓包（@opencode/sdk 2.4.2）与 @opencode/schema 定义
import { describe, it, expect } from 'vitest'
const { translateEvent } = require('./opencodeEvents.cjs')

const S = 'ses_dbb2d0498ffe1Wst92UFwLlHfb'

describe('信封：载荷在 data 下', () => {
  it('v2 信封的 permission.asked 能翻译出来（历史版本按 properties 取，取不到就整条丢弃）', () => {
    // 真机样本：权限规则 "git clean *": ask 命中
    const ev = {
      id: 'evt_2456a706e0027z7Ia3CaZ6WOT4',
      created: 1796460933230,
      type: 'permission.asked',
      location: { directory: 'D:\\Projects\\xiake' },
      data: {
        id: 'per_2456a706e001LcZ98mqGHf0b6Q',
        sessionID: S,
        action: 'shell',
        resources: ['git clean -n -e xk-e2e-placeholder'],
        save: ['git clean *'],
        source: { type: 'tool', messageID: 'msg_2456a6bcf0011QwC7PpX8wGR2Q', id: 'call_00_4MzMxMMjSvNlpwULymf35410' },
      },
    }
    expect(translateEvent(ev)).toEqual([
      {
        type: 'permission.asked',
        properties: {
          id: 'per_2456a706e001LcZ98mqGHf0b6Q',
          sessionID: S,
          permission: 'shell',
          patterns: ['git clean -n -e xk-e2e-placeholder'],
          metadata: {},
          always: ['git clean *'],
          tool: { messageID: 'msg_2456a6bcf0011QwC7PpX8wGR2Q', callID: 'call_00_4MzMxMMjSvNlpwULymf35410' },
        },
      },
    ])
  })

  it('兼容旧写法 properties.data / properties', () => {
    const inner = { sessionID: S, requestID: 'per_1', reply: 'reject' }
    expect(translateEvent({ type: 'permission.replied', properties: { data: inner } })).toEqual([
      { type: 'permission.replied', properties: { sessionID: S, requestID: 'per_1' } },
    ])
    expect(translateEvent({ type: 'permission.replied', properties: inner })).toEqual([
      { type: 'permission.replied', properties: { sessionID: S, requestID: 'per_1' } },
    ])
  })
})

describe('连接与就绪', () => {
  it('server.connected 原样透传（驱动 pollUntilReady）', () => {
    expect(translateEvent({ id: 'evt_1', type: 'server.connected', data: {} })).toEqual([
      { type: 'server.connected', properties: {} },
    ])
  })
})

describe('忙态', () => {
  it('execution.started → session.status busy（界面出停止按钮、禁用发送）', () => {
    // 真机样本
    const ev = { id: 'evt_2456a6bbd001qqCOcTMoc5m4mv', created: 1796460932029, type: 'session.execution.started', data: { sessionID: S } }
    expect(translateEvent(ev)).toEqual([
      { type: 'session.status', properties: { sessionID: S, status: { type: 'busy' } } },
    ])
  })
})

describe('收尾与失败', () => {
  it('execution.succeeded → 只发内部收尾信号，不直接给界面发 session.idle', () => {
    expect(translateEvent({ type: 'session.execution.succeeded', data: { sessionID: S } })).toEqual([
      { type: 'session.turn.done', properties: { sessionID: S } },
    ])
  })

  it('execution.interrupted（权限被拒后内核发的那条）→ 收尾信号', () => {
    const ev = {
      type: 'session.execution.interrupted',
      data: { sessionID: S, reason: 'shutdown' },
    }
    expect(translateEvent(ev)).toEqual([{ type: 'session.turn.done', properties: { sessionID: S } }])
  })

  it('execution.failed → 收尾信号 + session.error（v2 错误的 type / message 归一化）', () => {
    // 真机样本：模型不可用
    const ev = {
      id: 'evt_244d0698b0001ggo7AZiopxckBk',
      created: 1796450838923,
      type: 'session.execution.failed',
      data: {
        sessionID: S,
        error: { type: 'provider.invalid-request', message: 'Upstream request failed: Model is unavailable.', status: 400 },
      },
    }
    expect(translateEvent(ev)).toEqual([
      { type: 'session.turn.done', properties: { sessionID: S } },
      {
        type: 'session.error',
        properties: {
          sessionID: S,
          error: {
            name: 'provider.invalid-request',
            message: 'Upstream request failed: Model is unavailable.',
            data: { type: 'provider.invalid-request', message: 'Upstream request failed: Model is unavailable.', status: 400 },
          },
        },
      },
    ])
  })

  it('没有载荷的收尾事件不产出（缺 sessionID 无从归属）', () => {
    expect(translateEvent({ type: 'session.execution.succeeded' })).toEqual([])
  })
})

describe('权限', () => {
  it('permission.asked 缺 source / save / metadata 时给安全默认值', () => {
    const out = translateEvent({ type: 'permission.asked', data: { id: 'per_2', sessionID: S, action: 'edit', resources: ['/a.txt'] } })
    expect(out).toEqual([
      {
        type: 'permission.asked',
        properties: { id: 'per_2', sessionID: S, permission: 'edit', patterns: ['/a.txt'], metadata: {}, always: [] },
      },
    ])
    // 界面的 PermissionCard 直接读 patterns.length / tool.callID，字段类型错了会白屏
    expect(out[0].properties.patterns).toBeInstanceOf(Array)
    expect(out[0].properties).not.toHaveProperty('tool')
  })

  it('permission.asked 缺 id 时丢弃（没有 id 无法答复）', () => {
    expect(translateEvent({ type: 'permission.asked', data: { sessionID: S, action: 'shell', resources: ['ls'] } })).toEqual([])
  })

  it('permission.replied → { sessionID, requestID }', () => {
    const ev = {
      type: 'permission.replied',
      data: { sessionID: S, requestID: 'per_2456a706e001LcZ98mqGHf0b6Q', reply: 'reject' },
    }
    expect(translateEvent(ev)).toEqual([
      { type: 'permission.replied', properties: { sessionID: S, requestID: 'per_2456a706e001LcZ98mqGHf0b6Q' } },
    ])
  })
})

describe('会话元信息', () => {
  it('session.renamed → session.updated，只带 id 与 title（不编造 time）', () => {
    const out = translateEvent({ type: 'session.renamed', data: { sessionID: S, title: '新标题' } })
    expect(out).toEqual([{ type: 'session.updated', properties: { info: { id: S, title: '新标题' } } }])
    expect(out[0].properties.info).not.toHaveProperty('time')
  })

  it('session.deleted → session.deleted', () => {
    expect(translateEvent({ type: 'session.deleted', data: { sessionID: S } })).toEqual([
      { type: 'session.deleted', properties: { sessionID: S } },
    ])
  })
})

describe('内容类事件不转发（由渲染层轮询 message.list）', () => {
  it('文本 / 推理 / 工具 / 用量 / 单步失败 / 模块级更新都返回空数组', () => {
    const types = [
      'session.text.started',
      'session.text.delta',
      'session.text.ended',
      'session.reasoning.delta',
      'session.tool.input.started',
      'session.tool.called',
      'session.tool.success',
      'session.tool.failed',
      'session.step.started',
      'session.step.failed',
      'session.created',
      'provider.updated',
      // session.usage.updated / session.inbox.enqueued / mcp.status.changed
      // 在 Phase 0 白名单扩容后改为转发，见下方「白名单信号」用例
    ]
    for (const type of types) {
      expect(translateEvent({ type, data: { sessionID: S, delta: 'x' } }), type).toEqual([])
    }
  })

  it('畸形事件不抛错', () => {
    expect(translateEvent(null)).toEqual([])
    expect(translateEvent(undefined)).toEqual([])
    expect(translateEvent('server.connected')).toEqual([])
    expect(translateEvent({ type: 42 })).toEqual([])
    expect(translateEvent({ type: 'permission.asked', data: 'garbage' })).toEqual([])
  })
})

describe('白名单信号（Phase 0 扩容）', () => {
  it('plugin.updated 原样带出载荷（不编造字段）', () => {
    const out = translateEvent({
      type: 'plugin.updated',
      data: { id: 'acme', state: { status: 'active' }, features: { server: true } },
    })
    expect(out).toEqual([
      {
        type: 'plugin.updated',
        properties: { id: 'acme', state: { status: 'active' }, features: { server: true } },
      },
    ])
  })

  it('experimental.* 去掉前缀做归一化（job / mcp / space）', () => {
    expect(translateEvent({ type: 'experimental.job.updated', data: { id: 'job_1', kind: 'shell' } })).toEqual([
      { type: 'job.updated', properties: { id: 'job_1', kind: 'shell' } },
    ])
    expect(translateEvent({ type: 'experimental.mcp.event', data: { server: 'notion' } })).toEqual([
      { type: 'mcp.event', properties: { server: 'notion' } },
    ])
    expect(translateEvent({ type: 'experimental.space.updated', data: { id: 'sp_1' } })).toEqual([
      { type: 'space.updated', properties: { id: 'sp_1' } },
    ])
  })

  it('消息排队 / 回滚 / 用量 / MCP 状态都转发（Phase 1 的消费方依赖这些信号）', () => {
    // 真机形状：队列条目 id 叫 inboxID，正文在 item.payload 里（InboxEnqueued 的 data 结构）
    expect(
      translateEvent({
        type: 'session.inbox.enqueued',
        data: { sessionID: S, inboxID: 'ibx_1', item: { type: 'user', payload: { text: '排队' } } },
      }),
    ).toEqual([
      {
        type: 'session.inbox.enqueued',
        properties: { sessionID: S, inboxID: 'ibx_1', item: { type: 'user', payload: { text: '排队' } } },
      },
    ])
    expect(translateEvent({ type: 'session.revert.staged', data: { sessionID: S, messageID: 'msg_1' } })).toEqual([
      { type: 'session.revert.staged', properties: { sessionID: S, messageID: 'msg_1' } },
    ])
    expect(translateEvent({ type: 'session.usage.updated', data: { sessionID: S, tokens: { input: 10 } } })).toEqual([
      { type: 'session.usage.updated', properties: { sessionID: S, tokens: { input: 10 } } },
    ])
    expect(translateEvent({ type: 'mcp.status.changed', data: { name: 'notion', status: 'connected' } })).toEqual([
      { type: 'mcp.status.changed', properties: { name: 'notion', status: 'connected' } },
    ])
  })

  it('提问表单三条事件原样转发（form.created 带 form；replied / cancelled 带 id 与 sessionID）', () => {
    const form = { id: 'frm_1', sessionID: S, title: 'Questions', fields: [{ key: 'q0', type: 'string' }] }
    expect(translateEvent({ type: 'form.created', data: { form } })).toEqual([
      { type: 'form.created', properties: { form } },
    ])
    expect(translateEvent({ type: 'form.replied', data: { id: 'frm_1', sessionID: S, answer: { q0: 'A' } } })).toEqual([
      { type: 'form.replied', properties: { id: 'frm_1', sessionID: S, answer: { q0: 'A' } } },
    ])
    expect(translateEvent({ type: 'form.cancelled', data: { id: 'frm_1', sessionID: S } })).toEqual([
      { type: 'form.cancelled', properties: { id: 'frm_1', sessionID: S } },
    ])
  })

  it('内核自己的 session.status 事件归一化成界面认识的形状', () => {
    expect(translateEvent({ type: 'session.status', data: { sessionID: S, status: { type: 'busy' } } })).toEqual([
      { type: 'session.status', properties: { sessionID: S, status: { type: 'busy' } } },
    ])
    // 缺 status 对象时不产出（界面读 properties.status 会白屏）
    expect(translateEvent({ type: 'session.status', data: { sessionID: S } })).toEqual([])
  })

  it('内容类事件仍然不转发（白名单不含它们，防止与轮询重复出文）', () => {
    for (const type of ['session.text.delta', 'session.reasoning.delta', 'session.tool.called', 'session.step.started']) {
      expect(translateEvent({ type, data: { sessionID: S, delta: 'x' } }), type).toEqual([])
    }
  })

  it('白名单外的未知事件不产出，载荷不是对象时不产出', () => {
    expect(translateEvent({ type: 'something.unknown', data: { a: 1 } })).toEqual([])
    expect(translateEvent({ type: 'plugin.updated', data: 'garbage' })).toEqual([])
    // 白名单事件即使没有载荷也是信号：照样转发，只是 properties 为空
    expect(translateEvent({ type: 'plugin.updated' })).toEqual([{ type: 'plugin.updated', properties: {} }])
  })
})
