import { useEffect, useState, lazy, Suspense } from 'react'
import AppLayout from '@/components/Layout/AppLayout'
import Toast from '@/components/ui/Toast'
import Onboarding from '@/components/Onboarding'
import { useUIStore } from '@/stores/uiStore'
import { useThemeStore } from '@/stores/themeStore'
import { useAppearanceStore } from '@/stores/appearanceStore'
import { initFreeModelState } from '@/lib/freeModelState'
import { preloadMarkdown } from '@/lib/markdown'
import { isElectron, getAPI } from '@/lib/ipc'
import { getEngine } from '@/lib/engine'
import { useChatStore } from '@/stores/chatStore'
import { connectToServer } from '@/lib/api'
import ChatView from '@/views/ChatView'
import type { ViewId } from '@/lib/types'

// 非默认视图懒加载，减少首屏 JS 解析量
const AutomationsView = lazy(() => import('@/views/AutomationsView'))
const MemoryView = lazy(() => import('@/views/MemoryView'))
const SkillsView = lazy(() => import('@/views/SkillsView'))
const McpView = lazy(() => import('@/views/McpView'))
const SettingsView = lazy(() => import('@/views/SettingsView'))

const viewMap: Record<ViewId, React.ComponentType> = {
  chat: ChatView,
  automations: AutomationsView,
  memory: MemoryView,
  skills: SkillsView,
  mcp: McpView,
  settings: SettingsView,
}

// 连接标记：连接内核 + 同步 Key 有副作用，整个应用生命周期只做一次
let _appInitialized = false

function App() {
  const { currentView } = useUIStore()
  const { loadTheme } = useThemeStore()
  const CurrentView = viewMap[currentView]
  const [showOnboarding, setShowOnboarding] = useState(false)

  // 注册引擎连接状态 → zustand store 的同步
  useEffect(() => {
    const unsub = getEngine().onConnectionChange((connected) => {
      const state = useChatStore.getState()
      if (connected) {
        const prev = state.serverState
        if (prev.status === 'disconnected') {
          useChatStore.getState().setServerState({ status: 'initializing', port: 0, password: '', mode: 'unknown' })
          // 直接开始 checkReady 轮询（不依赖 server.connected SSE 事件）
          const retryInit = useChatStore.getState().retryInit
          retryInit()
        }
      } else {
        useChatStore.getState().setServerState({ status: 'disconnected' })
      }
    })
    return () => { unsub() }
  }, [])

  // 加载保存的主题
  useEffect(() => {
    loadTheme()
  }, [loadTheme])

  // 外观设置（字号 / 缩放 / 侧边栏 / 聊天显示开关）与免费模型失败记录：启动时读回并应用
  useEffect(() => {
    void useAppearanceStore.getState().load()
    void initFreeModelState()
  }, [])

  // 预热 markdown 解析器（marked + DOMPurify 走动态导入）。
  // 不预热的话：用户打开一个有历史的会话，第一屏会先显示带 ** 标记的原文，
  // 等解析器加载完才变成排好版的 markdown —— 那一下闪动很明显。
  // 这里不用 requestIdleCallback：窗口未获得焦点时 rIC 会被节流甚至迟迟不触发，
  // 预热就失去了意义；而动态 import 的取文件是异步的，不跟首屏渲染抢主线程。
  useEffect(() => {
    preloadMarkdown()
  }, [])

  // 加载保存的侧边栏锁定状态
  useEffect(() => {
    if (!isElectron()) return
    getAPI().settings.get('sidebar-pinned').then((v) => {
      if (v === 'true') {
        useUIStore.getState().setSidebarPinned(true)
      }
    })
  }, [])

  // 全局初始化：事件订阅 + 连接内核（切换视图不会重复）
  // 事件订阅每次挂载都重新建立：React StrictMode（仅开发态）会挂载 → 清理 → 再挂载，
  // 若靠标记跳过，清理时解除的订阅就再也回不来，轮询回放与权限问答全部收不到
  useEffect(() => {
    if (!isElectron()) return

    const unsubSSE = useChatStore.getState().initSSE()

    if (!_appInitialized) {
      _appInitialized = true
      connectToServer().then(connected => {
        if (connected) useChatStore.getState().loadSessions()
      })
    }

    return () => { unsubSSE() }
  }, [])

  // 检查是否首次启动
  useEffect(() => {
    if (!isElectron()) return
    const check = async () => {
      try {
        const isFirst = await getAPI().settings.get('first-launch')
        if (isFirst === 'true' || isFirst === null) {
          setShowOnboarding(true)
        }
      } catch {
        // 如果出错，不显示引导
      }
    }
    check()
  }, [])

  return (
    <>
      <AppLayout>
        <Suspense fallback={<div className="flex-1 flex items-center justify-center text-xs text-mc-text-muted">加载中...</div>}>
          <CurrentView />
        </Suspense>
      </AppLayout>
      <Toast />
      {showOnboarding && (
        <Onboarding onComplete={() => setShowOnboarding(false)} />
      )}
    </>
  )
}

export default App
