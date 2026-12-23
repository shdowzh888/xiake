// 暇客 — API 便捷方法
// 聊天流量经 EngineClient（opencode-v2 进程内宿主，不经 HTTP）；本地设置通过 IPC

import { getEngine } from '@/lib/engine'
import { isElectron, getAPI } from './ipc'
import { loadAllApiKeys } from './secret'
import { log } from './logger'

/**
 * 连接内核（opencode-v2 SDK 宿主，主进程 ensureHost）
 * 连接前先把本地加密存储的全部 Key 同步进内核配置（~/.config/opencode/opencode.jsonc）。
 * 非阻塞语义已收敛：等待宿主就绪（超时 20s），失败返回 false 露出配置引导。
 */
let connectInFlight: Promise<boolean> | null = null

export async function connectToServer(): Promise<boolean> {
  if (!isElectron()) {
    log.info('[API] Not in Electron, skipping server connection')
    return false
  }
  // 单飞复用：启动时 App 与 retryInit / server.connected 可能几乎同时触发，避免重复解密 Key 与双连接
  if (connectInFlight) return connectInFlight

  connectInFlight = (async () => {
    log.info('[API] opencode-v2 engine — ensuring SDK host...')
    try {
      const keys = await loadAllApiKeys()
      const usable: Record<string, string> = {}
      for (const [providerId, apiKey] of Object.entries(keys)) {
        if (!apiKey || !apiKey.trim()) continue
        usable[providerId] = apiKey
      }
      if (Object.keys(usable).length > 0) {
        // 一次 IPC 同步全部 Key：原先逐个 Provider 调 setAuth，
        // 而每次 setAuth 都要在主进程解密「全部」Key 并重写一遍 opencode.jsonc ——
        // Provider 越多，启动时白白重复的解密与磁盘写入就越多。
        await getEngine().syncKeys(usable)
        log.info(`[API] Synced ${Object.keys(usable).length} provider key(s) to opencode config`)
      }
    } catch (e) {
      log.warn('[API] key sync to opencode config failed:', e)
    }

    // 监听本次 connect 结果：宿主明确启动失败时立即结束，不再盲等 20s 超时
    const connected = await connectWithTimeout(20000)
    if (connected && getEngine().isConnected) {
      log.info('[API] opencode-v2 host ready')
      // v2 分支没有轮询健康检查，成功即置 ready —— 否则 store 永远停在 initializing/disconnected
      try {
        const { useChatStore } = await import('@/stores/chatStore')
        useChatStore.getState().setServerState({
          status: 'ready',
          port: 0,
          password: '',
          mode: 'opencode-v2',
        })
      } catch (e) { log.warn('[API] sync serverState ready failed:', e) }
      return true
    }
    log.error('[API] opencode-v2 host failed to start')
    return false
  })().finally(() => {
    connectInFlight = null
  })
  return connectInFlight
}

function connectWithTimeout(timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    let unsub: (() => void) | null = null
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { unsub?.() } catch {}
      resolve(ok)
    }
    const timer = setTimeout(() => finish(getEngine().isConnected), timeoutMs)
    unsub = getEngine().connect({}, (ok) => finish(ok))
    if (getEngine().isConnected) finish(true)
  })
}

// === 本地设置便捷方法 ===

export const settings = {
  get: (key: string) => isElectron() ? getAPI().settings.get(key) : Promise.resolve(null),
  set: (key: string, value: string) => isElectron() ? getAPI().settings.set(key, value) : Promise.resolve(),
}

// 窗口关闭时断开连接（宿主生命周期由主进程 cleanupAll 管理）
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    try { getEngine().disconnect() } catch {}
  })
}
