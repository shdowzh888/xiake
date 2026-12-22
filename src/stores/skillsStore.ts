// 技能全局状态 — SkillsView 与全局搜索共享
import { create } from 'zustand'
import { getEngine } from '@/lib/engine'
import { isElectron, getAPI } from '@/lib/ipc'
import type { SkillInfo } from '@/lib/xiakeTypes'

export interface SkillsState {
  skills: SkillInfo[]
  loading: boolean
  serverConnected: boolean
  loadSkills: () => Promise<void>
  setServerConnected: (connected: boolean) => void
}

let pendingReload = false

export const useSkillsStore = create<SkillsState>()((set, get) => ({
  skills: [],
  loading: false,
  serverConnected: false,

  setServerConnected: (connected) => {
    const prev = get().serverConnected
    set({ serverConnected: connected })
    if (connected && !prev) {
      void get().loadSkills()
    }
  },

  loadSkills: async () => {
    if (get().loading) {
      // 上一轮正在跑（可能是离线降级读盘）期间收到上线通知：记一笔，跑完立刻补拉内核全量
      pendingReload = true
      return
    }
    set({ loading: true })
    try {
      const available = await getEngine().isAvailable()
      set({ serverConnected: available })
      let data: SkillInfo[] = []
      if (available) {
        data = await getEngine().listSkills()
      } else if (isElectron()) {
        data = await getAPI().files.readSkills()
      }
      set({ skills: data || [] })
    } catch {
      if (isElectron()) {
        try {
          const data = await getAPI().files.readSkills()
          set({ skills: data || [] })
        } catch {
          set({ skills: [] })
        }
      } else {
        set({ skills: [] })
      }
    } finally {
      set({ loading: false })
      if (pendingReload) {
        pendingReload = false
        void get().loadSkills()
      }
    }
  },
}))
