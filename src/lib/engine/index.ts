// Engine 工厂 — 内核客户端入口（opencode-v2 单内核）
//
// v1.7 起产品只走 opencode-v2（上游 OpenCode v2，@opencode/sdk 进程内宿主）。
// 旧 fork 内核已从产品面移除：小米免费模型停服后 fork 无独立价值，
// PTY 终端等 fork 特性随之下线；历史 settings 里的 'engine' 键一律忽略。
//
// v2 宿主由主进程持有（electron/services/opencodeHost.cjs），渲染层经 IPC 桥接。

import type { EngineClient } from './types'
import { OpencodeV2Engine } from './opencodev2'

let v2Instance: OpencodeV2Engine | null = null

/** 获取当前内核客户端（opencode-v2 单内核，应用级单例） */
export function getEngine(): EngineClient {
  if (!v2Instance) v2Instance = new OpencodeV2Engine()
  return v2Instance
}
