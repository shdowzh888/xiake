// opencode-v2 消息 → 应用归一化消息（纯函数，可单测）
//
// v2 message 形状 = { id, type: 'user' | 'assistant' | 'idle' | 'model-switched' | ..., time, agent,
//   model: {id, providerID}, content: [...] } —— 注意是 content 而不是 v1 的 parts；
//   user 消息的文本直接挂在 m.text（没有 content）。
// assistant 的 content[] 条目：
//   text      → { type: 'text', text }
//   reasoning → { type: 'reasoning', text }（旧版写作 thinking）
//   tool      → { type: 'tool', id, name, time, state: { status, input, content, metadata, error } }
// 附件不在 content 里，而在消息的 files[] 上（v2 Session.Message.files）：
//   { data, mime, source: { type:'inline' } | { type:'uri', uri }, name?, description? }
//   experimental-media-uri 变体没有 data，只有 { mime, source, name }，靠 source.uri 引用

import type {
  MessageWithParts,
  Part,
  ToolPart,
  ToolStateCompleted,
  ToolStateError,
  ToolStateRunning,
} from '../xiakeTypes'

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

// 工具输出在 v2 里是输出块数组（state.content），卡片需要的是一段文本
function flattenToolOutput(output: unknown): string {
  if (typeof output === 'string') return output
  if (!Array.isArray(output)) return ''
  return output
    .map((block) => {
      if (typeof block === 'string') return block
      if (isRecord(block) && typeof block.text === 'string') return block.text
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function errorText(error: unknown): string {
  if (typeof error === 'string') return error
  if (isRecord(error)) {
    const head = typeof error.name === 'string' ? error.name : ''
    const body = typeof error.message === 'string' ? error.message : JSON.stringify(error)
    return [head, body].filter(Boolean).join(': ')
  }
  return String(error)
}

function toolTime(t: unknown): { start: number; end: number } | undefined {
  if (!isRecord(t) || typeof t.start !== 'number' || typeof t.end !== 'number') return undefined
  return { start: t.start, end: t.end }
}

// v2 的工具条目 → 应用 ToolPart；形状不认识时返回 null（宁可不显示，也不往卡片里塞垃圾）
export function mapV2Tool(c: any, fallbackID: string, sessionID: string, messageID: string): ToolPart | null {
  const state = isRecord(c?.state) ? c.state : {}
  const status = state.status
  if (status !== 'completed' && status !== 'error' && status !== 'running' && status !== 'pending') return null
  const callID = typeof c.id === 'string' && c.id ? c.id : fallbackID
  const base = {
    type: 'tool' as const,
    // 与历史回填共用同一套 id 形式（轮询与重开会话回填的都是同一条消息，id 必须一致才不会重复出卡）
    id: `tool-${callID}`,
    callID,
    sessionID,
    messageID,
    tool: typeof c.name === 'string' ? c.name : typeof c.tool === 'string' ? c.tool : '',
  }
  const input = isRecord(state.input) ? state.input : {}
  const metadata = isRecord(state.metadata) ? state.metadata : undefined
  const time = toolTime(c?.time) ?? toolTime(state.time)
  // 内核没给时间 / 元数据时就不带：卡片对缺失字段都有兜底（不显示耗时）
  if (status === 'completed') {
    const s = { status, input, output: flattenToolOutput(state.output ?? state.content) } as ToolStateCompleted
    if (typeof state.title === 'string' && state.title) s.title = state.title
    if (metadata) s.metadata = metadata
    if (time) s.time = time
    return { ...base, state: s }
  }
  if (status === 'error') {
    const s = { status, input, error: errorText(state.error) } as ToolStateError
    if (metadata) s.metadata = metadata
    if (time) s.time = time
    return { ...base, state: s }
  }
  const s = { status: 'running', input } as ToolStateRunning
  return { ...base, state: s }
}

export function mapV2Message(m: any, sessionID: string): MessageWithParts | null {
  if (!m || (m.type !== 'user' && m.type !== 'assistant')) return null
  const content = (m.content ?? []).length
    ? m.content
    : m.type === 'user' && m.text
      ? [{ type: 'text', text: m.text }]
      : []
  const parts = content
    .map((c: any, i: number) => {
      if (c?.type === 'text') return { type: 'text', text: c.text ?? '' }
      if (c?.type === 'reasoning' || c?.type === 'thinking')
        return { type: 'reasoning', text: c.text ?? c.thinking ?? '' }
      if (c?.type === 'tool') return mapV2Tool(c, `${m.id}-${i}`, sessionID, m.id)
      return null
    })
    .filter(Boolean)
    .map((p: any, i: number) => ({ ...p, id: p.id ?? `${m.id}-${i}`, messageID: m.id })) as Part[]

  const fileParts = (Array.isArray(m.files) ? m.files : [])
    .map((f: any, i: number) => {
      const mime = typeof f?.mime === 'string' ? f.mime : 'application/octet-stream'
      const data = typeof f?.data === 'string' ? f.data : ''
      const srcUri = typeof f?.source?.uri === 'string' ? f.source.uri : ''
      // data 承载 URI（data: / file: / media: ref）；裸 base64 补 data URL 前缀
      const url = data ? (/^(data|file|media):/i.test(data) ? data : `data:${mime};base64,${data}`) : srcUri
      if (!url) return null
      return {
        type: 'file',
        mime,
        url,
        filename: typeof f?.name === 'string' ? f.name : undefined,
        id: `${m.id}-file-${i}`,
        messageID: m.id,
      }
    })
    .filter(Boolean) as Part[]
  return {
    info: {
      id: m.id,
      sessionID,
      role: m.type,
      time: {
        // 缺省时间戳用稳定 0 而非 Date.now()，否则每拍轮询都算出新指纹、打掉 MessageBubble memo
        created: m.time?.created ?? 0,
        ...(m.time?.completed ? { completed: m.time.completed } : {}),
      },
      agent: m.agent ?? 'build',
      model: m.model
        ? { providerID: m.model.providerID ?? '', modelID: m.model.id ?? '' }
        : { providerID: '', modelID: '' },
      tokens: m.tokens,
      cost: m.cost,
      // 失败消息自带 error：带上来才知道「这一轮是哪个模型失败的」。
      // v2 的形状是 { type, message, status, retryAfterMs }，归一成 MessageError。
      error: m.error
        ? {
            name: typeof m.error.type === 'string' ? m.error.type : 'Error',
            message: typeof m.error.message === 'string' ? m.error.message : '',
            data: {
              ...(typeof m.error.status === 'number' ? { status: m.error.status } : {}),
              ...(typeof m.error.retryAfterMs === 'number' ? { retryAfterMs: m.error.retryAfterMs } : {}),
            },
          }
        : undefined,
    },
    parts: [...fileParts, ...parts],
  } as unknown as MessageWithParts
}

// 内核列表按新→旧返回，UI 需要旧→新
export function sortAscending(msgs: unknown[]): any[] {
  return (Array.isArray(msgs) ? msgs : [])
    .slice()
    .sort((a: any, b: any) => (a.time?.created ?? 0) - (b.time?.created ?? 0))
}

// 本轮执行的 idle 行。
// 内核每轮执行结束都会追加一条 idle 行（succeeded / failed / interrupted 各一条），且不清理旧行 ——
// 所以不能「见到 idle 就收尾」，只能认「本次发送之后创建」的那条
export function findTurnIdle(list: any[], sentAt: number): any | undefined {
  return list.find((m) => m?.type === 'idle' && typeof m?.time?.created === 'number' && m.time.created >= sentAt)
}
