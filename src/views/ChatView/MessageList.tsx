// 消息列表 — 居中阅读列 + 底部滚动边缘渐隐

import { useEffect, useMemo, useRef } from 'react'
import { useChatStore } from '@/stores/chatStore'
import { useUIStore } from '@/stores/uiStore'
import MessageBubble from './MessageBubble'
import type { MessageWithParts } from '@/lib/xiakeTypes'

// 空数组常量：selector 返回值必须保持引用稳定，否则每次渲染都会造新数组
const EMPTY_MESSAGES: MessageWithParts[] = []

export default function MessageList() {
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  // 只订阅当前会话的消息数组：store 里 messages 是「会话ID → 消息数组」的映射，
  // 订阅整张表会让「别的会话有更新」也把本视图拖着重渲染。
  // 这里取到的引用只在当前会话的消息真的变了时才换新，zustand 的引用比较即可判定。
  const sessionMessages = useChatStore((s) => (s.currentSessionID ? s.messages[s.currentSessionID] : undefined))
  const messages = sessionMessages ?? EMPTY_MESSAGES
  const sessionStatus = useChatStore((s) => s.currentSessionID ? s.sessionStatus[s.currentSessionID] : undefined)
  const setChatScrolled = useUIStore((s) => s.setChatScrolled)
  const scrollRef = useRef<HTMLDivElement>(null)
  // 用户是否本来就贴着底部：只有贴着才自动跟随，否则每次内容变化都把人强行拽到底
  const stickRef = useRef(true)

  const isBusy = sessionStatus && sessionStatus.type === 'busy'

  // 切换会话 / 卸载时先复位：新会话内容不足一屏时不会有滚动事件来纠正
  useEffect(() => {
    setChatScrolled(false)
    stickRef.current = true
  }, [currentSessionID, setChatScrolled])

  // 内容变化时跟随到底：写滚动位置放到 rAF 里，不再每拍同步布局
  useEffect(() => {
    if (!stickRef.current) return
    const id = requestAnimationFrame(() => {
      const el = scrollRef.current
      if (el) el.scrollTop = el.scrollHeight
    })
    return () => cancelAnimationFrame(id)
  }, [messages, isBusy])

  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    // 距底 48px 内算「贴着底部」
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
    setChatScrolled(el.scrollTop > 4)
  }

  // 最后一条助手消息的 id：整轮只扫一次，交给每个气泡当 prop。
  // 原先每个气泡各自订阅 store 并倒序扫全表 —— N 条消息时是 O(N²) 次比较，
  // 且每次流式更新都要重扫一遍。
  const lastAssistantID = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].info.role === 'assistant') return messages[i].info.id
    }
    return null
  }, [messages])

  return (
    <div className="relative flex-1 overflow-hidden" style={{ minHeight: 0 }}>
      {/* pt-11 给浮在上面的顶栏让位：滚到顶时第一条消息正好贴着顶栏下沿 */}
      <div ref={scrollRef} onScroll={handleScroll} className="h-full overflow-y-auto">
        <div className="mc-reading-col px-5 pt-11 pb-6">
          {messages.map((msg) => (
            <MessageBubble
              key={msg.info.id}
              message={msg}
              isLastAssistant={msg.info.id === lastAssistantID}
            />
          ))}

          {isBusy && messages.length > 0 && (
            <div className="flex items-center gap-2 pl-[42px] py-1 text-2xs text-mc-text-muted animate-fade-in">
              <span className="flex gap-[3px]">
                <span className="w-1 h-1 bg-mc-text-muted rounded-full animate-pulse" style={{ animationDelay: '0ms' }} />
                <span className="w-1 h-1 bg-mc-text-muted rounded-full animate-pulse" style={{ animationDelay: '150ms' }} />
                <span className="w-1 h-1 bg-mc-text-muted rounded-full animate-pulse" style={{ animationDelay: '300ms' }} />
              </span>
              <span>Agent 执行中…</span>
            </div>
          )}
        </div>
      </div>

      {/* 滚动边缘：内容滑向输入框时渐隐，代替生硬的分隔线 */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-b from-transparent to-mc-surface" />
    </div>
  )
}
