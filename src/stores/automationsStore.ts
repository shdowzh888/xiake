// 定时任务（内核自动化）全局状态 — AutomationsView 专用
//
// 内核没有 automation.* 事件（客户端事件面里没有这一族），自动化状态只能靠轮询：
// 视图挂载期间定时拉一次 list，窗口重新拿到焦点时立刻补一次。

import { create } from 'zustand'
import { getAPI, isElectron } from '@/lib/ipc'
import { useChatStore } from '@/stores/chatStore'
import { isEphemeralSessionId } from '@/stores/chatFlow'
import { useUIStore } from '@/stores/uiStore'
import type { AutomationCreateInput, AutomationInfo } from '@/lib/xiakeTypes'

export interface AutomationsState {
  automations: AutomationInfo[]
  loading: boolean
  error: string | null
  /** 正在执行操作的自动化 id（同一时刻只允许一个） */
  busy: string | null
  /** silent：轮询 / 静默刷新；force：操作后强制发起（不被在途轮询吞掉） */
  load: (silent?: boolean, force?: boolean) => Promise<boolean>
  create: (input: AutomationCreateInput) => Promise<boolean>
  pause: (id: string) => Promise<boolean>
  resume: (id: string) => Promise<boolean>
  run: (id: string) => Promise<boolean>
  remove: (id: string) => Promise<boolean>
  startPolling: (intervalMs?: number) => void
  stopPolling: () => void
}

// 轮询句柄放模块作用域：定时器与监听器不是 UI 状态，进 store 会引起无谓重渲染
let pollTimer: ReturnType<typeof setInterval> | null = null
let focusListener: (() => void) | null = null
// list 请求序号 + 在途标记：序号保证后到的响应覆盖先到的，在途标记防止轮询堆积请求
let loadSeq = 0
let listInFlight = false

export const useAutomationsStore = create<AutomationsState>()((set, get) => {
  const toast = (message: string, type: 'success' | 'error' | 'info') => {
    useUIStore.getState().addToast(message, type)
  }

  // 失败统一入口：写 error 状态 + 给用户一个可见提示
  const fail = (message: string, silent: boolean) => {
    const prev = get().error
    set({ error: message })
    // 轮询失败不刷屏：同一条错误只在内容变化时提示一次
    if (!silent || prev !== message) toast(message, 'error')
  }

  const load = async (silent = false, force = false): Promise<boolean> => {
    if (!isElectron()) {
      const message = '定时任务需要桌面端环境'
      set({ loading: false, error: message })
      if (!silent) toast(message, 'error')
      return false
    }
    // 普通轮询这一拍已经在途就跳过；手动刷新与写后强制回读照常发起
    if (silent && !force && listInFlight) return false
    const seq = ++loadSeq
    listInFlight = true
    if (!silent) set({ loading: true })
    try {
      const r = await getAPI().engine.automation.list()
      // 有更新的请求在途，丢弃这次结果，避免旧数据覆盖新数据
      if (seq !== loadSeq) return false
      if (!r.ok) {
        fail(r.error || '读取定时任务失败', silent)
        return false
      }
      set({ automations: r.data || [], error: null })
      return true
    } catch (e) {
      if (seq !== loadSeq) return false
      fail(e instanceof Error ? e.message : '读取定时任务失败', silent)
      return false
    } finally {
      if (seq === loadSeq) {
        listInFlight = false
        if (get().loading) set({ loading: false })
      }
    }
  }

  // 改状态类操作（暂停 / 恢复 / 立即运行）的公共流程
  const mutate = async (
    id: string,
    label: string,
    fn: (automationID: string) => Promise<{ ok: boolean; data?: AutomationInfo | null; error?: string }>,
  ): Promise<boolean> => {
    if (!isElectron()) {
      toast('定时任务需要桌面端环境', 'error')
      return false
    }
    if (get().busy) return false
    set({ busy: id })
    try {
      const r = await fn(id)
      if (!r.ok) {
        fail(r.error || `${label}失败`, false)
        return false
      }
      toast(`${label}成功`, 'success')
      await load(true, true)
      return true
    } catch (e) {
      fail(e instanceof Error ? e.message : `${label}失败`, false)
      return false
    } finally {
      set({ busy: null })
    }
  }

  // prompt 动作必须有会话落点 —— 内核对这两种情况会直接拒绝（实测报错）：
  //   A prompt action needs `to` when there is no session
  //   A prompt to a subagent needs a session to be its parent
  // 当前没打开会话（或仅为离线 ephemeral 会话）时按需新建一个真实的内核会话。
  const ensureSession = async (): Promise<string | null> => {
    const current = useChatStore.getState().currentSessionID
    if (current && !isEphemeralSessionId(current)) return current
    try {
      const r = await getAPI().engine.sessionCreate({})
      const info = r?.data ?? r
      const id = typeof info?.id === 'string' ? info.id : ''
      if (!id) return null
      toast('已新建一个会话作为定时任务的运行容器', 'info')
      void useChatStore.getState().loadSessions()
      return id
    } catch (e) {
      fail(e instanceof Error ? e.message : '创建会话失败', false)
      return null
    }
  }

  const create = async (input: AutomationCreateInput): Promise<boolean> => {
    if (!isElectron()) {
      toast('定时任务需要桌面端环境', 'error')
      return false
    }
    // 剥离离线 ephemeral- 假会话 ID：不能把临时 ID 透传给内核，否则所有动作类型都会报 Session not found
    let payload: AutomationCreateInput = { ...input }
    if (payload.sessionID && isEphemeralSessionId(payload.sessionID)) {
      delete payload.sessionID
    }
    if (payload.action?.type === 'prompt') {
      const explicitSession =
        (payload.action.to?.session && !isEphemeralSessionId(payload.action.to.session)
          ? payload.action.to.session
          : null) ||
        (payload.sessionID && !isEphemeralSessionId(payload.sessionID) ? payload.sessionID : null)
      const sessionID = explicitSession || (await ensureSession())
      if (!sessionID) {
        fail('提示类定时任务需要一个会话作为落点', false)
        return false
      }
      payload = { ...payload, sessionID }
      // 没指定有效落点（或原落点为 ephemeral-）时默认发到刚准备好的真实会话；指定了 subagent 就保留它
      if (!payload.action.to?.subagent) {
        payload.action = { ...payload.action, to: { session: sessionID } }
      }
    }
    try {
      const r = await getAPI().engine.automation.create(payload)
      if (!r.ok) {
        fail(r.error || '创建定时任务失败', false)
        return false
      }
      toast('定时任务已创建', 'success')
      await load(true, true)
      return true
    } catch (e) {
      fail(e instanceof Error ? e.message : '创建定时任务失败', false)
      return false
    }
  }

  const remove = async (id: string): Promise<boolean> => {
    if (!isElectron()) {
      toast('定时任务需要桌面端环境', 'error')
      return false
    }
    if (get().busy) return false
    set({ busy: id })
    try {
      const r = await getAPI().engine.automation.delete(id)
      if (!r.ok) {
        fail(r.error || '删除定时任务失败', false)
        return false
      }
      toast('定时任务已删除', 'success')
      await load(true, true)
      return true
    } catch (e) {
      fail(e instanceof Error ? e.message : '删除定时任务失败', false)
      return false
    } finally {
      set({ busy: null })
    }
  }

  const stopPolling = () => {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    if (focusListener) {
      window.removeEventListener('focus', focusListener)
      focusListener = null
    }
  }

  const startPolling = (intervalMs = 5000) => {
    stopPolling()
    pollTimer = setInterval(() => {
      void get().load(true)
    }, intervalMs)
    // 窗口回到前台时内核可能已经跑过一轮，立刻补一次拉取
    focusListener = () => {
      void get().load(true)
    }
    window.addEventListener('focus', focusListener)
  }

  return {
    automations: [],
    loading: false,
    error: null,
    busy: null,

    load,
    create,
    pause: (id) => mutate(id, '暂停', (automationID) => getAPI().engine.automation.pause(automationID)),
    resume: (id) => mutate(id, '恢复', (automationID) => getAPI().engine.automation.resume(automationID)),
    run: (id) => mutate(id, '立即运行', (automationID) => getAPI().engine.automation.run(automationID)),
    remove,
    startPolling,
    stopPolling,
  }
})
