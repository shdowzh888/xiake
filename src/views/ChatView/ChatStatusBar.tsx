// 聊天状态条 — 把初始化/错误/离线/最近错误合并为单条带优先级的条
// 优先级：lastError > initError > initializing > 无可用模型 > offline (非 agent 且已开始对话)
// 正常 Agent 模式不显示，避免占用主界面纵向空间
//
// 「没额度 / 没配模型」不再是一句纯文字：按错误类别给出可点的下一步（去配置、换模型）

import { AlertTriangle, RefreshCw, X, WifiOff, Loader2, Settings, Cpu } from 'lucide-react'
import { useChatStore, selectors } from '@/stores/chatStore'
import { isEphemeralSessionId } from '@/stores/chatFlow'
import { needsModelSetup } from '@/lib/errorTranslate'
import { goProviderSettings, openModelPicker } from '@/lib/guides'

type Tone = 'error' | 'warning' | 'info'

interface BarAction {
  label: string
  onClick: () => void
  icon: React.ReactNode
}

interface BarConfig {
  tone: Tone
  icon: React.ReactNode
  text: string
  actions?: BarAction[]
  onDismiss?: () => void
}

const TONE_CLASS: Record<Tone, string> = {
  error: 'bg-mc-error/10 border-mc-error/25 text-mc-error',
  warning: 'bg-mc-warning/10 border-mc-warning/25 text-mc-warning',
  info: 'bg-mc-accent/10 border-mc-accent/25 text-mc-accent',
}

// 条内按钮的底色：文字色是 currentColor，而 Tailwind 给不了 currentColor 套透明度，按色调显式写
const TONE_ACTION: Record<Tone, string> = {
  error: 'bg-mc-error/10 hover:bg-mc-error/20',
  warning: 'bg-mc-warning/10 hover:bg-mc-warning/20',
  info: 'bg-mc-accent/10 hover:bg-mc-accent/20',
}

interface ChatStatusBarProps {
  /** 当前会话是否已经有消息 — 用于决定是否显示"离线模式"提示 */
  hasMessages: boolean
}

export default function ChatStatusBar({ hasMessages }: ChatStatusBarProps) {
  const isAgentMode = useChatStore(selectors.isAgentMode)
  const isInitializing = useChatStore(selectors.isInitializing)
  const initError = useChatStore(selectors.initError)
  const currentProvider = useChatStore((s) => s.currentProvider)
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const lastError = useChatStore((s) => s.lastError)
  const lastErrorInfo = useChatStore((s) => s.lastErrorInfo)
  const availableModelCount = useChatStore((s) => s.availableModelCount)
  const setLastError = useChatStore((s) => s.setLastError)
  const retryInit = useChatStore((s) => s.retryInit)

  // 优先级筛选：只显示一条
  const config: BarConfig | null = (() => {
    if (lastError) {
      // 额度用完 / 凭据无效 / 限流：只说「失败了」没用，给出能点的下一步
      const actions: BarAction[] = []
      if (lastErrorInfo && needsModelSetup(lastErrorInfo.category)) {
        actions.push({ label: '去配置 / 登录', onClick: goProviderSettings, icon: <Settings size={9} /> })
        actions.push({ label: '换个模型', onClick: openModelPicker, icon: <Cpu size={9} /> })
      }
      return {
        tone: 'error',
        icon: <AlertTriangle size={12} strokeWidth={1.75} />,
        text: lastError,
        actions: actions.length > 0 ? actions : undefined,
        onDismiss: () => setLastError(null),
      }
    }
    if (initError) {
      return {
        tone: 'error',
        icon: <AlertTriangle size={12} strokeWidth={1.75} />,
        text: initError,
        actions: [{ label: '重试', onClick: retryInit, icon: <RefreshCw size={9} /> }],
      }
    }
    if (isInitializing) {
      return {
        tone: 'info',
        icon: <Loader2 size={12} className="animate-spin" />,
        text: '正在初始化内核…',
      }
    }
    // 一个可用模型都没有：用户还没配置模型，直接引导去配
    if (isAgentMode && availableModelCount === 0) {
      return {
        tone: 'warning',
        icon: <AlertTriangle size={12} strokeWidth={1.75} />,
        text: '还没有可用的模型 — 配置 API Key 或登录 OpenCode 账号后即可对话',
        actions: [{ label: '去配置 / 登录', onClick: goProviderSettings, icon: <Settings size={9} /> }],
      }
    }
    // 离线模式：只在已开始对话时提示一次
    if (!isAgentMode && hasMessages) {
      const ephemeralNote = currentSessionID && isEphemeralSessionId(currentSessionID) ? ' · 会话不会保存' : ''
      const providerNote = currentProvider ? `，直连 ${currentProvider}` : ''
      return {
        tone: 'warning',
        icon: <WifiOff size={12} strokeWidth={1.75} />,
        text: `离线模式 — Agent 内核未连接，纯文本（无 Agent 能力）${providerNote}${ephemeralNote}`,
      }
    }
    return null
  })()

  if (!config) return null

  return (
    <div
      className={`shrink-0 flex items-center gap-2 px-4 py-1.5 border-b text-2xs animate-fade-in ${TONE_CLASS[config.tone]}`}
    >
      <span className="shrink-0 flex items-center">{config.icon}</span>
      <span className="flex-1 min-w-0 truncate">{config.text}</span>
      {config.actions?.map((a) => (
        <button
          key={a.label}
          onClick={a.onClick}
          className={`mc-press shrink-0 inline-flex items-center gap-1 px-2 h-5 rounded-md transition-colors text-2xs font-medium cursor-pointer ${TONE_ACTION[config.tone]}`}
        >
          {a.icon}
          {a.label}
        </button>
      ))}
      {config.onDismiss && (
        <button
          onClick={config.onDismiss}
          className="shrink-0 p-0.5 rounded hover:bg-mc-hover transition-colors cursor-pointer"
          aria-label="关闭"
        >
          <X size={11} />
        </button>
      )}
    </div>
  )
}
