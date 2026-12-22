// 模型参数 — per-provider 参数存 settings 表，经 engine:sync-config 写进内核配置
//
// 内核侧落点（OpenCode v2 config schema）：
// - baseURL → provider.{id}.options.baseURL
// - temperature / maxTokens / topP → provider.{id}.models.{modelId}.options.*（自由对象，透传 AI SDK）
// - limit → provider.{id}.models.{modelId}.limit（模型元数据，context/output 必须成对）
// - customModels → provider.{id}.models.{modelId} = { name }（用户手填的模型条目）
// 参数对该 Provider 的全部已知模型生效；清除参数会从配置里摘除对应字段。

import { isElectron, getAPI } from './ipc'
import { getEngine } from './engine'

export interface CustomModel {
  id: string
  name?: string
}

export interface ModelLimit {
  context?: number
  output?: number
}

export interface ProviderParams {
  /** 覆盖该 Provider 的 API 端点（留空用模板默认） */
  baseURL?: string
  /** 采样温度 0–2；不下发则用模型默认 */
  temperature?: number
  /** 单次回复最大输出 tokens */
  maxTokens?: number
  /** 核采样 0–1；不下发则用模型默认 */
  topP?: number
  /** 模型上下文/输出上限（元数据，写入 limit） */
  limit?: ModelLimit
  /** 手工添加的模型条目（内核目录里没有的新模型） */
  customModels?: CustomModel[]
}

export type ModelParamsMap = Record<string, ProviderParams>

export async function loadModelParams(): Promise<ModelParamsMap> {
  if (!isElectron()) return {}
  try {
    const raw = await getAPI().settings.get('modelParams')
    return raw ? (JSON.parse(raw) as ModelParamsMap) : {}
  } catch {
    return {}
  }
}

export async function saveModelParams(map: ModelParamsMap, modelsByProvider?: Record<string, string[]>): Promise<void> {
  if (!isElectron()) return
  // 先同步进 opencode.jsonc，确认落盘成功再持久化本地 settings，避免配置文件损坏时两边状态分裂
  const r = await getAPI().engine.syncConfig({ params: map, modelsByProvider })
  if (!r.ok) throw new Error(r.error || '内核配置同步失败')
  await getAPI().settings.set('modelParams', JSON.stringify(map))
  // 宿主重启完成后重标连接状态（connect 复用已运行的宿主，不会再次重启）
  try { getEngine().connect({}) } catch {}
}
