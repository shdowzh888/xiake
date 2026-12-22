import { create } from 'zustand'
import type { ViewId } from '@/lib/types'

export type SettingsTab = 'appearance' | 'providers' | 'plugins' | 'permissions' | 'usage' | 'kernel' | 'about'

interface UIState {
  // Navigation
  currentView: ViewId
  setCurrentView: (view: ViewId) => void

  // Settings sub-tab
  settingsTab: SettingsTab
  setSettingsTab: (tab: SettingsTab) => void

  // Sidebar
  sidebarPinned: boolean
  sidebarGroups: Record<string, boolean>
  setSidebarPinned: (pinned: boolean) => void
  setSidebarGroup: (key: string, open: boolean) => void

  // Chat sub-panel
  conversationListOpen: boolean
  toggleConversationList: () => void
  // 消息区是否已滚动（离开顶部）— 聊天顶栏据此决定要不要画底边线
  chatScrolled: boolean
  setChatScrolled: (scrolled: boolean) => void

  // Modals
  activeModal: string | null
  modalData: unknown
  openModal: (modal: string, data?: unknown) => void
  closeModal: () => void

  // 跨视图触发「新建对话」项目选择器：从非聊天页点侧栏 + 时先置位，ConversationList 挂载后消费
  pendingNewChatPicker: boolean
  requestNewChatPicker: () => void
  consumeNewChatPicker: () => void

  // Toast notifications
  toasts: Array<{ id: string; message: string; type: 'success' | 'error' | 'info' }>
  addToast: (message: string, type?: 'success' | 'error' | 'info') => void
  removeToast: (id: string) => void
}

const toastTimers = new Map<string, ReturnType<typeof setTimeout>>()

export const useUIStore = create<UIState>()((set, get) => ({
  currentView: 'chat',
  setCurrentView: (view) => set({ currentView: view }),

  settingsTab: 'appearance',
  setSettingsTab: (tab) => set({ settingsTab: tab }),

  sidebarPinned: false,
  sidebarGroups: { 最近: true, 聊天: true, 控制: true },
  setSidebarPinned: (pinned) => set({ sidebarPinned: pinned }),
  setSidebarGroup: (key, open) => set((s) => ({
    sidebarGroups: { ...s.sidebarGroups, [key]: open },
  })),

  conversationListOpen: true,
  toggleConversationList: () => set((s) => ({ conversationListOpen: !s.conversationListOpen })),

  chatScrolled: false,
  setChatScrolled: (scrolled) => { if (get().chatScrolled !== scrolled) set({ chatScrolled: scrolled }) },

  activeModal: null,
  modalData: null,
  openModal: (modal, data) => set({ activeModal: modal, modalData: data }),
  closeModal: () => set({ activeModal: null, modalData: null }),

  pendingNewChatPicker: false,
  requestNewChatPicker: () => set({ pendingNewChatPicker: true }),
  consumeNewChatPicker: () => set({ pendingNewChatPicker: false }),

  toasts: [],
  addToast: (message, type = 'info') => {
    const id = Math.random().toString(36).slice(2)
    set((s) => ({ toasts: [...s.toasts, { id, message, type }] }))
    const timer = setTimeout(() => {
      toastTimers.delete(id)
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
    }, 4000)
    toastTimers.set(id, timer)
  },
  removeToast: (id) => {
    const timer = toastTimers.get(id)
    if (timer) {
      clearTimeout(timer)
      toastTimers.delete(id)
    }
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
  },
}))
