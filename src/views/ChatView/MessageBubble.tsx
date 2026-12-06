// 消息气泡 — OpenClaw 风
// 双边圆角气泡 + 头像 + 角色名 + 时间戳
// 气泡靠「朝向对方的那一角收小」暗示来向，头像用中性底色，把品牌色留给用户气泡
// 助手消息不套气泡：最终回答直接落在纸上；中间工作（工具 / 思考 / 中间文本）收进一整行活动行

import type { MessageWithParts, Part, TextPart, FilePart } from '@/lib/xiakeTypes'
import { User, Bot, FileText, Image as ImageIcon } from 'lucide-react'
import { memo, useMemo } from 'react'
import { useChatStore } from '@/stores/chatStore'
import { formatMessageTime } from '@/lib/formatTime'
import { renderPart } from './messageParts'
import { splitTurnParts } from './toolMeta'
import TurnActivity from './TurnActivity'
import { useAppearanceStore } from '@/stores/appearanceStore'
import ModelTroubleCard from './ModelTroubleCard'
import Spinner from '@/components/ui/Spinner'

// === 头像 ===
function Avatar({ role }: { role: 'user' | 'assistant' }) {
  return (
    <div
      className={`w-[30px] h-[30px] flex items-center justify-center shrink-0 ${
        role === 'user'
          ? 'rounded-full bg-mc-elevated text-mc-text-secondary'
          : 'rounded-md mc-tile-coral'
      }`}
    >
      {role === 'user' ? <User size={14} strokeWidth={1.75} /> : <Bot size={15} strokeWidth={1.75} />}
    </div>
  )
}

// 用户消息里的文件附件 chip
// data: url（图片）直接 <img>；file:// url 用图标占位（渲染器加载 file:// 受 CORS 限制，不强行加载避免白块）
function UserFileChip({ part }: { part: FilePart }) {
  const isImage = part.mime.startsWith('image/')
  const isDataUrl = part.url.startsWith('data:')
  return (
    <div className="flex items-center gap-1.5 bg-mc-user-bubble-text/10 rounded-lg px-2 py-1 max-w-[220px]">
      {isImage && isDataUrl ? (
        <img src={part.url} alt={part.filename || 'image'} className="w-6 h-6 object-cover rounded shrink-0" />
      ) : isImage ? (
        <ImageIcon size={14} className="shrink-0 opacity-80" />
      ) : (
        <FileText size={14} className="shrink-0 opacity-80" />
      )}
      <span className="text-2xs truncate max-w-[160px]" title={part.filename}>
        {part.filename || 'file'}
      </span>
    </div>
  )
}

// ============================================================
// 主组件
// ============================================================

interface MessageBubbleProps {
  message: MessageWithParts
}

export default memo(function MessageBubble({ message }: MessageBubbleProps) {
  const isUser = message.info.role === 'user'
  // 本轮失败（地区限制 / 额度用完等）时内核会留下一条没有任何 part 的助手消息：
  // 只有会话仍在忙时才显示「工作中」，否则它会永远转下去
  const isBusy = useChatStore((s) => s.sessionStatus[message.info.sessionID]?.type === 'busy')
  // 本轮失败时内核会留下一条没有任何 part 的助手消息：靠会话级错误记录渲染引导卡
  const errorInfo = useChatStore((s) => s.sessionErrors[message.info.sessionID])
  // 只在最后一条助手消息上渲染，避免历史里的空消息全部挂同一张卡
  const isLastAssistant = useChatStore((s) => {
    const list = s.messages[message.info.sessionID]
    if (!list) return false
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].info.role === 'assistant') return list[i].info.id === message.info.id
    }
    return false
  })

  const parts = message.parts
  // 只有带工具的一轮才折成活动行：纯文本回答保持原样
  const hasTools = useMemo(() => parts.some((p) => p.type === 'tool'), [parts])
  const { work, final } = useMemo(
    () => (hasTools ? splitTurnParts(parts) : { work: [] as Part[], final: parts }),
    [parts, hasTools],
  )
  // 显示开关：关掉活动行就只剩最终回答（中间工作整块不渲染）
  const showActivity = useAppearanceStore((s) => s.showActivity)
  const timestamp = formatMessageTime(message.info.time.created)
  // 只显示模型名：provider 前缀对用户没有信息量
  const assistantName = message.info.model ? message.info.model.modelID || 'auto' : '暇客'

  if (isUser) {
    const textContent = parts
      .filter((p): p is TextPart => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
    const fileParts = parts.filter((p): p is FilePart => p.type === 'file')

    return (
      <div className="flex flex-row-reverse gap-3 mb-5 animate-fade-in">
        <Avatar role="user" />
        <div className="flex flex-col items-end max-w-[80%] min-w-0">
          <div className="rounded-xl rounded-br-[4px] bg-mc-user-bubble text-mc-user-bubble-text px-3.5 py-2">
            {fileParts.length > 0 && (
              <div className="flex flex-col gap-1.5 mb-2">
                {fileParts.map((p) => (
                  <UserFileChip key={p.id} part={p} />
                ))}
              </div>
            )}
            {textContent && <p className="text-sm whitespace-pre-wrap leading-relaxed">{textContent}</p>}
          </div>
          <div className="mt-1 pr-1 text-2xs tracking-caption text-mc-text-muted tabular-nums">你 · {timestamp}</div>
        </div>
      </div>
    )
  }

  // 流式中的最后一条助手消息：思考块显示「正在思考…」而不是可展开的折叠条
  const streaming = isBusy && isLastAssistant

  return (
    <div className="flex gap-3 mb-6 animate-fade-in">
      <Avatar role="assistant" />
      <div className="flex flex-col flex-1 min-w-0">
        <div className="mb-1 pl-0.5 text-2xs tracking-caption text-mc-text-muted tabular-nums">
          {assistantName} · {timestamp}
        </div>
        <div className="text-mc-text">
          {work.length > 0 && showActivity && <TurnActivity parts={work} isBusy={streaming} />}
          {final.map((part) => renderPart(part, streaming))}

          {parts.length === 0 && isBusy && (
            <div className="flex items-center gap-1.5 text-xs text-mc-text-muted">
              <Spinner size={12} tone="muted" />
              <span>Agent 工作中…</span>
            </div>
          )}

          {parts.length === 0 && !isBusy && isLastAssistant && errorInfo && <ModelTroubleCard info={errorInfo} />}

          {parts.length === 0 && !isBusy && isLastAssistant && !errorInfo && (
            <p className="text-xs text-mc-text-muted">本轮没有输出内容</p>
          )}
        </div>
      </div>
    </div>
  )
})
