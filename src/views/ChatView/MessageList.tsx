// 消息列表 — 居中阅读列 + 底部滚动边缘渐隐

import { useEffect, useMemo, useRef } from 'react'
import { useChatStore } from '@/stores/chatStore'
import { useUIStore } from '@/stores/uiStore'
import MessageBubble from './MessageBubble'
import PermissionDialog from './PermissionDialog'

export default function MessageList() {
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const allMessages = useChatStore((s) => s.messages)
  const messages = useMemo(
    () => currentSessionID ? allMessages[currentSessionID] || [] : [],
    [currentSessionID, allMessages],
  )
  const sessionStatus = useChatStore((s) => s.currentSessionID ? s.sessionStatus[s.currentSessionID] : undefined)
  const setChatScrolled = useUIStore((s) => s.setChatScrolled)
  const scrollRef = useRef<HTMLDivElement>(null)

  const isBusy = sessionStatus && sessionStatus.type === 'busy'

  // 切换会话 / 卸载时先复位：新会话内容不足一屏时不会有滚动事件来纠正
  useEffect(() => {
    setChatScrolled(false)
  }, [currentSessionID, setChatScrolled])

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages.length, messages[messages.length - 1]?.parts?.length, isBusy])

  const handleScroll = () => {
    setChatScrolled((scrollRef.current?.scrollTop ?? 0) > 4)
  }

  return (
    <div className="relative flex-1 overflow-hidden" style={{ minHeight: 0 }}>
      {/* pt-11 给浮在上面的顶栏让位：滚到顶时第一条消息正好贴着顶栏下沿 */}
      <div ref={scrollRef} onScroll={handleScroll} className="h-full overflow-y-auto">
        <div className="mc-reading-col px-5 pt-11 pb-6">
          {messages.map((msg) => (
            <MessageBubble key={msg.info.id} message={msg} />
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

      <PermissionDialog />
    </div>
  )
}
