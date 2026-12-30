// 消息气泡 — OpenClaw 风
// 双边圆角气泡 + 头像 + 角色名 + 时间戳
// 气泡靠「朝向对方的那一角收小」暗示来向，头像用中性底色，把品牌色留给用户气泡
// 助手消息不套气泡：最终回答直接落在纸上；中间工作（工具 / 思考 / 中间文本）收进一整行活动行

import type { Part, TextPart, FilePart } from '@/lib/xiakeTypes'
import { User, Bot, FileText, Image as ImageIcon, RotateCcw } from 'lucide-react'
import { memo, useMemo } from 'react'
import { useChatStore } from '@/stores/chatStore'
import { isEphemeralSessionId } from '@/stores/chatFlow'
import { formatMessageTime } from '@/lib/formatTime'
import { MessagePartView } from './messageParts'
import { splitTurnParts, isEmptyTurnEnd, isSameTurn, type TurnGroup } from './toolMeta'
import type { ChatErrorInfo } from '@/lib/errorTranslate'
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
  /**
   * 一轮 = 一条或多条连续助手消息（用户消息自己一轮）。
   * v2 内核一轮里每跑一次工具就落一条助手消息，不合成的话一轮会摊成
   * N 个模型头 + N 行活动行 —— 合成后整轮只出一个模型头 + 一行活动行。
   */
  turn: TurnGroup
  /**
   * 自己是不是「最后一轮助手消息」（由父组件一次算好传下来）。
   * 原先每个气泡都自己在 store 里倒序全表扫一遍找它 —— N 条消息就是 O(N²) 次比较，
   * 且每次 store 更新都要重扫。改成父组件扫一次传布尔值后：
   * 只有「新的最后一条」和「原来的最后一条」两个气泡会因 prop 变化而重渲染。
   */
  isLastAssistant: boolean
  /**
   * 属于这一轮的错误（父组件按时间归属后传下来）。
   * 内核失败会留下一条空助手消息，那一轮就是失败现场 —— 引导卡要留在那一轮上，
   * 不能只挂在最后一条助手消息上（后面一发新消息，上一轮的失败提示就没了）。
   */
  turnError: ChatErrorInfo | null
}

function MessageBubbleImpl({ turn, isLastAssistant, turnError }: MessageBubbleProps) {
  // 首条决定这一轮的头（模型名 / 起始时间），末条决定收尾（失败卡 / 空轮）
  const first = turn.messages[0]
  const isUser = first.info.role === 'user'
  // 本轮失败（地区限制 / 额度用完等）时内核会留下一条没有任何 part 的助手消息：
  // 只有会话仍在忙时才显示「工作中」，否则它会永远转下去
  const isBusy = useChatStore((s) => s.sessionStatus[first.info.sessionID]?.type === 'busy')

  // 整轮 parts 拼接：工具 / 思考 / 中间文本一起折进一行活动行
  const parts = turn.parts
  // 这一轮是不是以一条空消息收尾（内核失败时会留一条没有 part 的助手消息）
  const emptyEnd = isEmptyTurnEnd(turn)
  // 只有带工具的一轮才折成活动行：纯文本回答保持原样
  const hasTools = useMemo(() => parts.some((p) => p.type === 'tool'), [parts])
  const { work, final } = useMemo(
    () => (hasTools ? splitTurnParts(parts) : { work: [] as Part[], final: parts }),
    [parts, hasTools],
  )
  // 显示开关：订阅 showActivity / showReasoning / showToolCalls，外观设置切换时实时重渲染
  const showActivity = useAppearanceStore((s) => s.showActivity)
  useAppearanceStore((s) => s.showReasoning)
  useAppearanceStore((s) => s.showToolCalls)
  const timestamp = formatMessageTime(first.info.time.created)
  // 只显示模型名：provider 前缀对用户没有信息量（整轮只出一次）
  const assistantName = first.info.model ? first.info.model.modelID || 'auto' : '暇客'

  if (isUser) {
    const textContent = first.parts
      .filter((p): p is TextPart => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
    const fileParts = first.parts.filter((p): p is FilePart => p.type === 'file')

    return (
      <div className="group/turn flex flex-row-reverse gap-3 mb-5 animate-fade-in">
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
          <div className="mt-1 pr-1 flex items-center gap-2 text-2xs tracking-caption text-mc-text-muted tabular-nums">
            {/* 回滚入口：离线 ephemeral- 会话不在内核库中不显示；懒读 store 保住 memo 比较器，忙时禁掉 */}
            {!isEphemeralSessionId(first.info.sessionID) && (
              <button
                onClick={() => {
                  void useChatStore.getState().stageRevert(first.info.sessionID, first.info.id)
                }}
                disabled={isBusy}
                title={isBusy ? '等这一轮结束后再回滚' : '回滚到这条消息之前'}
                className="mc-press opacity-0 group-hover/turn:opacity-100 flex items-center gap-1 rounded px-1 py-0.5 text-2xs text-mc-text-muted hover:text-mc-text hover:bg-mc-hover disabled:opacity-0 cursor-pointer"
              >
                <RotateCcw size={11} strokeWidth={2} />
                回滚
              </button>
            )}
            <span>你 · {timestamp}</span>
          </div>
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
          {final.map((part) => (
            <MessagePartView key={part.id} part={part} isStreaming={streaming} />
          ))}

          {/* 只有最后一轮才可能「正在跑」（会话忙态是会话级的） */}
          {emptyEnd && isBusy && isLastAssistant && (
            <div className="flex items-center gap-1.5 text-xs text-mc-text-muted">
              <Spinner size={12} tone="muted" />
              <span>Agent 工作中…</span>
            </div>
          )}

          {/* 失败引导卡留在失败的那一轮上：下一轮已经开跑（isBusy）时也不能把它藏起来，
              否则失败后一发新消息，上一轮的引导卡会消失到新回复出现为止 */}
          {turnError && <ModelTroubleCard info={turnError} />}

          {emptyEnd && !isBusy && isLastAssistant && !turnError && (
            <p className="text-xs text-mc-text-muted">本轮没有输出内容</p>
          )}
        </div>
      </div>
    </div>
  )
}

// memo 比较器：分组每次都造新的 TurnGroup 对象，直接比引用会把 memo 全部打掉 ——
// 每拍所有轮次都重渲染，工具卡与 markdown 跟着重解析（陷阱 11 说的就是这件事）。
// 改比消息对象：store 只重建真正变了的那条消息，未变的轮次判为「没变」直接跳过。
export default memo(MessageBubbleImpl, (prev, next) =>
  prev.isLastAssistant === next.isLastAssistant &&
  prev.turnError === next.turnError &&
  isSameTurn(prev.turn, next.turn)
)
