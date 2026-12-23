// Direct Chat — 直连 Provider API (内核不可用时的 Fallback)
// 支持 OpenAI 兼容 API 和 Anthropic API 的流式调用
// 无 Agent 能力（无工具调用/权限/文件Diff），但保证基础聊天可用

import { isElectron, getAPI } from './ipc'
import { loadAllApiKeys } from './secret'
import { safeJsonParse } from './safeJson'
import { PROVIDER_TEMPLATES } from '@/config/providerTemplates'
import { loadModelParams } from './modelParams'
import type { MessageWithParts, TextPart, StepFinishPart } from './xiakeTypes'

interface ProviderEntry {
  id: string
  name: string
  type: 'openai-compatible' | 'anthropic'
  endpoint: string
  models: { id: string; name: string }[]
  enabled: boolean
}

interface StreamCallbacks {
  onTextDelta: (text: string) => void
  onDone: (final: MessageWithParts) => void
  onError: (error: string) => void
}

function generateId(): string {
  return crypto.randomUUID()
}

/**
 * 从本地设置加载 Provider 和 API Key
 */
async function loadProviders(): Promise<ProviderEntry[]> {
  if (!isElectron()) return []
  const raw = await getAPI().settings.get('customProviders')
  return safeJsonParse<ProviderEntry[]>(raw, [])
}

async function loadApiKeys(): Promise<Record<string, string>> {
  return loadAllApiKeys()
}

/**
 * 获取默认 Provider（优先级：openai > anthropic > 已配 Key 的内置模板 > 第一个启用且有 Key 的自定义）
 */
export async function getDefaultProvider(): Promise<{ providerId: string; modelId: string } | null> {
  const keys = await loadApiKeys()

  // 内置模板的首选模型（OpenAI / Anthropic 排最前，模型 ID 与 PROVIDER_TEMPLATES 保持单一事实源）
  for (const preferredId of ['openai', 'anthropic']) {
    if (!keys[preferredId]) continue
    const tpl = PROVIDER_TEMPLATES.find((p) => p.id === preferredId)
    if (tpl && tpl.models.length > 0) {
      return { providerId: tpl.id, modelId: tpl.models[0].id }
    }
  }
  // 尝试其余内置模板（DeepSeek / 智谱 / 阿里百炼 / 硅基流动 / Groq 等）
  for (const tpl of PROVIDER_TEMPLATES) {
    if (tpl.id === 'openai' || tpl.id === 'anthropic') continue
    if (keys[tpl.id] && tpl.models.length > 0) {
      return { providerId: tpl.id, modelId: tpl.models[0].id }
    }
  }
  // 尝试自定义（兼容未显式写 enabled 的历史条目：只要不是明确 false 且有模型与 Key 即视为可用）
  const providers = await loadProviders()
  const first = providers.find((p) => p.enabled !== false && p.models.length > 0 && !!keys[p.id])
  if (first) {
    return { providerId: first.id, modelId: first.models[0].id }
  }
  return null
}

function parseSseDataLine(rawLine: string): string | null {
  const line = rawLine.replace(/\r$/, '')
  if (!line.startsWith('data:')) return null
  return line.slice(5).trim()
}

/**
 * 流式调用 OpenAI 兼容 API
 */
async function streamOpenAI(
  providerId: string,
  endpoint: string,
  apiKey: string,
  model: string,
  messages: { role: string; content: string }[],
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
) {
  const url = `${endpoint.replace(/\/$/, '')}/chat/completions`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
    }),
    signal,
  })

  if (!response.ok) {
    const errText = await response.text().catch(() => '')
    throw new Error(`OpenAI API error (${response.status}): ${errText.slice(0, 300)}`)
  }
  if (!response.body) {
    throw new Error('OpenAI API error: 响应体为空')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let fullText = ''
  let usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined

  const processLine = (line: string) => {
    const data = parseSseDataLine(line)
    if (!data || data === '[DONE]') return
    try {
      const json = JSON.parse(data)
      const delta = json.choices?.[0]?.delta?.content || ''
      if (delta) {
        fullText += delta
        callbacks.onTextDelta(delta)
      }
      if (json.usage) usage = json.usage
    } catch {
      // 忽略解析错误
    }
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        buffer += decoder.decode()
        if (buffer) {
          for (const line of buffer.split('\n')) processLine(line)
        }
        break
      }

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''
      for (const line of lines) processLine(line)
    }
  } finally {
    reader.releaseLock()
  }

  // 构造最终消息
  const partId = generateId()
  const msgId = generateId()
  const textPart: TextPart = {
    type: 'text',
    id: partId,
    sessionID: '',
    messageID: msgId,
    text: fullText,
  }

  const finishPart: StepFinishPart = {
    type: 'step-finish',
    id: generateId(),
    sessionID: '',
    messageID: msgId,
    reason: 'stop',
    cost: 0,
    tokens: {
      input: usage?.prompt_tokens || 0,
      output: usage?.completion_tokens || 0,
      reasoning: 0,
      total: usage?.total_tokens || 0,
      cache: { read: 0, write: 0 },
    },
  }

  const result: MessageWithParts = {
    info: {
      id: msgId,
      sessionID: '',
      role: 'assistant',
      time: { created: Date.now(), completed: Date.now() },
      agent: 'direct',
      model: { providerID: providerId, modelID: model },
    },
    parts: [textPart, finishPart],
  }

  callbacks.onDone(result)
}

/**
 * 流式调用 Anthropic API
 */
async function streamAnthropic(
  providerId: string,
  endpoint: string,
  apiKey: string,
  model: string,
  messages: { role: string; content: string }[],
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
) {
  // 分离 system 消息（Anthropic 需要单独的 system 字段）
  const systemMsgs = messages.filter(m => m.role === 'system')
  const chatMsgs = messages.filter(m => m.role !== 'system')

  const url = `${endpoint.replace(/\/$/, '')}/messages`
  const body: any = {
    model,
    max_tokens: 4096,
    messages: chatMsgs.map(m => ({ role: m.role, content: m.content })),
    stream: true,
  }
  if (systemMsgs.length > 0) {
    body.system = systemMsgs.map(m => m.content).join('\n\n')
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
    signal,
  })

  if (!response.ok) {
    const errText = await response.text().catch(() => '')
    throw new Error(`Anthropic API error (${response.status}): ${errText.slice(0, 300)}`)
  }
  if (!response.body) {
    throw new Error('Anthropic API error: 响应体为空')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let fullText = ''
  let inputTokens = 0
  let outputTokens = 0

  const processLine = (line: string) => {
    const data = parseSseDataLine(line)
    if (!data) return
    try {
      const json = JSON.parse(data)
      if (json.type === 'content_block_delta') {
        const text = json.delta?.text || ''
        if (text) {
          fullText += text
          callbacks.onTextDelta(text)
        }
      } else if (json.type === 'message_start') {
        inputTokens = json.message?.usage?.input_tokens || 0
      } else if (json.type === 'message_delta') {
        outputTokens = json.usage?.output_tokens || 0
      }
    } catch {
      // 忽略解析错误
    }
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        buffer += decoder.decode()
        if (buffer) {
          for (const line of buffer.split('\n')) processLine(line)
        }
        break
      }

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''
      for (const line of lines) processLine(line)
    }
  } finally {
    reader.releaseLock()
  }

  // 构造最终消息
  const partId = generateId()
  const msgId = generateId()
  const textPart: TextPart = {
    type: 'text',
    id: partId,
    sessionID: '',
    messageID: msgId,
    text: fullText,
  }

  const finishPart: StepFinishPart = {
    type: 'step-finish',
    id: generateId(),
    sessionID: '',
    messageID: msgId,
    reason: 'stop',
    cost: 0,
    tokens: {
      input: inputTokens,
      output: outputTokens,
      reasoning: 0,
      total: inputTokens + outputTokens,
      cache: { read: 0, write: 0 },
    },
  }

  const result: MessageWithParts = {
    info: {
      id: msgId,
      sessionID: '',
      role: 'assistant',
      time: { created: Date.now(), completed: Date.now() },
      agent: 'direct',
      model: { providerID: providerId, modelID: model },
    },
    parts: [textPart, finishPart],
  }

  callbacks.onDone(result)
}

/**
 * 直连聊天入口
 */
export async function directChat(
  providerId: string,
  modelId: string,
  messages: { role: string; content: string }[],
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
) {
  const keys = await loadApiKeys()
  let apiKey: string | undefined
  let endpoint: string
  let type: 'openai-compatible' | 'anthropic'

  // 先尝试模板
  const tpl = PROVIDER_TEMPLATES.find(p => p.id === providerId)
  if (tpl) {
    apiKey = keys[providerId]
    endpoint = tpl.endpoint
    type = tpl.type
  } else if (providerId === 'openai') {
    apiKey = keys['openai']
    endpoint = 'https://api.openai.com/v1'
    type = 'openai-compatible'
  } else if (providerId === 'anthropic') {
    apiKey = keys['anthropic']
    endpoint = 'https://api.anthropic.com/v1'
    type = 'anthropic'
  } else {
    // 自定义 provider
    const providers = await loadProviders()
    const provider = providers.find(p => p.id === providerId)
    if (provider) {
      apiKey = keys[providerId]
      endpoint = provider.endpoint
      type = provider.type
    } else {
      throw new Error(`Provider ${providerId} not found`)
    }
  }

  if (!apiKey) throw new Error(`No API key configured for ${providerId}`)

  // 尊重用户在设置页「高级配置」中填写的自定义 Endpoint（baseURL），离线降级时同样生效
  try {
    const paramsMap = await loadModelParams()
    const customBase = paramsMap[providerId]?.baseURL?.trim()
    if (customBase) endpoint = customBase
  } catch {}

  if (type === 'anthropic') {
    await streamAnthropic(providerId, endpoint, apiKey, modelId, messages, callbacks, signal)
  } else {
    await streamOpenAI(providerId, endpoint, apiKey, modelId, messages, callbacks, signal)
  }
}
