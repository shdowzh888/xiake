// 空状态 — 根据连接和配置状态给出引导
//
// 这里是全站唯一敢用大字号的地方：品牌块 + 24px 标题 + 四张带类别色块的提示卡。
// 提示卡的色块只标识「这是哪一类问题」，不表示状态。

import { useState, useEffect } from 'react'
import { useChatStore, selectors } from '@/stores/chatStore'
import { isElectron } from '@/lib/ipc'
import { listApiKeyProviders } from '@/lib/secret'
import { goProviderSettings } from '@/lib/guides'
import { Settings, Code, BookOpen, Boxes, Search, User } from 'lucide-react'
import Logo from '@/components/ui/Logo'

// 每条提示配一个类别色块：四张卡片高度一致，靠色块区分而不是靠文字长短
const QUICK_PROMPTS = [
  { icon: Code, tint: 'mc-tile-indigo', text: '帮我写一个 Python 快速排序' },
  { icon: BookOpen, tint: 'mc-tile-amber', text: '解释一下 React hooks 的工作原理' },
  { icon: Boxes, tint: 'mc-tile-teal', text: '用 TypeScript 实现一个 LRU Cache' },
  { icon: Search, tint: 'mc-tile-sky', text: '在当前项目中找出所有 TODO' },
]

export default function EmptyState() {
  const sendMessage = useChatStore((s) => s.sendMessage)
  const isInitializing = useChatStore(selectors.isInitializing)
  const serverReady = useChatStore(selectors.serverReady)
  const initError = useChatStore(selectors.initError)
  const retryInit = useChatStore((s) => s.retryInit)
  const [hasApiKeys, setHasApiKeys] = useState(false)
  const [checking, setChecking] = useState(() => isElectron())
  const availableModelCount = useChatStore((s) => s.availableModelCount)

  useEffect(() => {
    if (!isElectron()) return
    let alive = true
    listApiKeyProviders().then(providers => {
      if (!alive) return
      setHasApiKeys(providers.length > 0)
      setChecking(false)
    }).catch(() => { if (alive) setChecking(false) })
    return () => { alive = false }
  }, [])

  // 内核（opencode-v2）开箱即用但不自带任何 Key：无 Key 且目录里没有可用模型时才走配置引导。
  // 登录了 OpenCode 账号 / 有免费模型可用时不拦人，直接进正常空态。
  const modelListPending = serverReady && availableModelCount === null
  const canChat = hasApiKeys || (serverReady && (availableModelCount ?? 0) > 0)

  // 需要用户操作的状态
  if (!checking && !modelListPending && !canChat) {
    return (
      <div className="flex-1 flex items-center justify-center overflow-y-auto pt-11">
        <div className="mc-reading-col px-6">
          <div className="mx-auto w-full max-w-sm animate-rise">
            <div className="mc-brand-tile w-14 h-14 rounded-lg mx-auto flex items-center justify-center">
              <Logo size={28} />
            </div>
            <h1 className="mt-5 text-2xl font-semibold tracking-heading text-mc-text text-center">欢迎使用暇客</h1>
            <p className="mt-1.5 text-sm text-mc-text-secondary text-center">开始前，先完成一项配置</p>

            {initError && (
              <div className="mt-5 rounded-xl border border-mc-error/25 bg-mc-error/10 px-3.5 py-3">
                <p className="text-xs text-mc-error leading-relaxed">{initError}</p>
                <button
                  onClick={retryInit}
                  className="mc-press mt-2 px-3 h-7 rounded-lg bg-mc-error/10 hover:bg-mc-error/20 text-xs font-medium text-mc-error cursor-pointer"
                >
                  重试连接
                </button>
              </div>
            )}

            <button
              onClick={goProviderSettings}
              className="mc-press group mt-5 w-full flex items-center gap-3 p-3.5 mc-card text-left cursor-pointer"
            >
              <span className="mc-tile mc-tile-lg mc-tile-coral">
                <Settings size={17} strokeWidth={1.75} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-mc-text">配置模型 API Key（推荐）</span>
                <span className="block mt-0.5 text-xs text-mc-text-muted">OpenAI / DeepSeek / 智谱等任一 Provider，填 Key 即用</span>
              </span>
            </button>

            <button
              onClick={goProviderSettings}
              className="mc-press group mt-2.5 w-full flex items-center gap-3 p-3.5 mc-card text-left cursor-pointer"
            >
              <span className="mc-tile mc-tile-lg mc-tile-indigo">
                <User size={17} strokeWidth={1.75} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-mc-text">登录 OpenCode 账号（免费模型）</span>
                <span className="block mt-0.5 text-xs text-mc-text-muted">授权后直接用官方免费模型，无需 API Key</span>
              </span>
            </button>

            <div className="mt-4 text-center">
              <button
                onClick={async () => {
                  const { connectToServer } = await import('@/lib/api')
                  await connectToServer()
                }}
                className="mc-link text-xs cursor-pointer"
              >
                重试连接
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  // 正常空状态：可用时显示快捷提示
  const subtitle = initError
    ? `⚠️ ${initError}`
    : serverReady
      ? 'AI 编码助手 · Agent 自动执行任务'
      : isInitializing
        ? '正在初始化 Agent 内核…'
        : hasApiKeys
          ? '离线模式 — 纯文本聊天（无 Agent 能力）'
          : '正在连接 Agent 内核…'

  return (
    <div className="flex-1 flex items-center justify-center overflow-y-auto pt-11">
      <div className="mc-reading-col px-6">
        <div className="animate-rise">
          {/* 品牌块：全站只有两处用品牌渐变（这里是其中一处，另一处是侧栏的「新建对话」） */}
          <div className="text-center">
            <div className="mc-brand-tile w-16 h-16 rounded-xl mx-auto flex items-center justify-center">
              <Logo size={32} />
            </div>
            <h1 className="mt-5 text-2xl font-semibold tracking-heading text-mc-text">暇客</h1>
            <p className="mt-2 text-sm text-mc-text-secondary">{subtitle}</p>
          </div>

          {/* 快捷提示 */}
          <div className="mt-9">
            <p className="mc-label text-center text-mc-text-muted">试试这些</p>
            <div className="mt-3 grid grid-cols-2 gap-2.5">
              {QUICK_PROMPTS.map(({ icon: Icon, tint, text }) => (
                <button
                  key={text}
                  onClick={() => sendMessage(text)}
                  className="mc-press mc-card group flex items-start gap-3 px-3.5 py-3 text-left cursor-pointer"
                >
                  <span className={`mc-tile ${tint}`}>
                    <Icon size={15} strokeWidth={1.75} />
                  </span>
                  <span className="text-sm leading-[1.5] text-mc-text-secondary group-hover:text-mc-text transition-colors">{text}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
