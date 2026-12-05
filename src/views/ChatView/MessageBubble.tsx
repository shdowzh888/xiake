// 消息气泡 — OpenClaw 风
// 双边圆角气泡 + 头像 + 角色名 + 时间戳
// 气泡靠「朝向对方的那一角收小」暗示来向，头像用中性底色，把品牌色留给用户气泡

import { marked } from 'marked'
import DOMPurify from 'dompurify'
import type { MessageWithParts, Part, TextPart, FilePart, ReasoningPart, ToolPart, StepStartPart, StepFinishPart } from '@/lib/xiakeTypes'
import { Brain, Wrench, User, Bot, ChevronDown, ChevronRight, CheckCircle2, Paperclip, Cog, FileText, Image as ImageIcon } from 'lucide-react'
import { useState, useMemo, memo } from 'react'
import ToolCallCard from './ToolCallCard'
import ModelTroubleCard from './ModelTroubleCard'
import Spinner from '@/components/ui/Spinner'
import Disclosure from '@/components/ui/Disclosure'
import { formatMessageTime } from '@/lib/formatTime'
import { useChatStore } from '@/stores/chatStore'
import { isFreeCost } from '@/lib/freeModelState'

marked.setOptions({ gfm: true, breaks: true })

function parseMarkdown(content: string): string {
  const html = marked.parse(content) as string
  return DOMPurify.sanitize(html)
}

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

// === Reasoning Block ===
function ReasoningBlock({ text, isStreaming }: { text: string; isStreaming?: boolean }) {
  const [show, setShow] = useState(false)

  if (isStreaming) {
    return (
      <div className="flex items-center gap-1.5 text-2xs text-mc-text-muted mb-1.5">
        <Spinner size={10} tone="muted" />
        正在思考…
      </div>
    )
  }

  return (
    <div className="mb-1.5">
      <button
        onClick={() => setShow(!show)}
        className="flex items-center gap-1.5 px-1 -ml-1 py-0.5 text-2xs text-mc-text-muted hover:text-mc-text rounded transition-colors cursor-pointer"
      >
        <Brain size={11} strokeWidth={1.75} />
        思考过程 · <span className="tabular-nums">{text.length}</span> 字
        <ChevronRight size={10} className={`transition-transform duration-200 ${show ? 'rotate-90' : ''}`} />
      </button>
      <Disclosure open={show}>
        <div className="mt-1 ml-1 pl-3 border-l border-mc-separator text-2xs text-mc-text-muted leading-relaxed max-h-[200px] overflow-y-auto whitespace-pre-wrap">
          {text}
        </div>
      </Disclosure>
    </div>
  )
}

// === Step Block ===
function StepBlock({ children, stepIndex, finish, totalSteps, isLastStep, providerID }: {
  children: React.ReactNode
  stepIndex: number
  finish?: StepFinishPart
  totalSteps: number
  isLastStep: boolean
  providerID?: string
}) {
  const isCompleted = !!finish
  const [collapsed, setCollapsed] = useState(isCompleted && !isLastStep)

  const summary = useMemo(() => {
    if (!finish) return null
    const childrenArray = Array.isArray(children) ? children : [children]
    const toolCount = childrenArray.filter((c: any) => c?.props?.part?.type === 'tool').length
    const tokens = finish.tokens?.total
    const cost = finish.cost
    return [
      toolCount > 0 ? `${toolCount} 个工具` : null,
      tokens ? `${tokens} tokens` : null,
      cost > 0 ? `$${cost.toFixed(4)}` : isFreeCost(providerID, cost) ? '免费' : null,
    ].filter(Boolean).join(' · ')
  }, [children, finish, providerID])

  return (
    <div className="my-2">
      <button
        onClick={() => setCollapsed(!collapsed)}
        className="flex items-center gap-1.5 px-1 -ml-1 py-0.5 text-2xs text-mc-text-muted hover:text-mc-text rounded transition-colors cursor-pointer"
      >
        <ChevronRight size={10} className={`transition-transform duration-200 ${collapsed ? '' : 'rotate-90'}`} />
        {isCompleted ? <CheckCircle2 size={11} strokeWidth={1.75} className="text-mc-success" /> : <Spinner size={10} />}
        <span className="font-medium">Step {stepIndex + 1}/{totalSteps}</span>
        {summary && collapsed && <span className="tabular-nums opacity-80">· {summary}</span>}
      </button>
      <Disclosure open={!collapsed}>
        <div className="mt-1 ml-1 pl-3 border-l border-mc-separator space-y-1">
          {children}
          {finish && <MetaInfo part={finish} providerID={providerID} />}
        </div>
      </Disclosure>
    </div>
  )
}

function MetaInfo({ part, providerID }: { part: StepFinishPart; providerID?: string }) {
  return (
    <div className="flex items-center gap-3 text-2xs text-mc-text-muted mt-1 px-1 tabular-nums">
      {part.tokens && (
        <>
          {part.tokens.input > 0 && <span>输入: {part.tokens.input}</span>}
          {part.tokens.output > 0 && <span>输出: {part.tokens.output}</span>}
          {part.tokens.total !== undefined && part.tokens.total > 0 && <span>共: {part.tokens.total} tokens</span>}
        </>
      )}
      {part.cost > 0 && <span>${part.cost.toFixed(4)}</span>}
      {isFreeCost(providerID, part.cost) && <span className="text-mc-success">免费</span>}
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
  const { steps, preStep, postStep } = groupPartsBySteps(message.parts)
  const timestamp = formatMessageTime(message.info.time.created)
  // 只显示模型名：provider 前缀对用户没有信息量
  const assistantName = message.info.model
    ? message.info.model.modelID || 'auto'
    : '暇客'

  if (isUser) {
    const textContent = message.parts
      .filter((p): p is TextPart => p.type === 'text')
      .map(p => p.text)
      .join('\n')
    const fileParts = message.parts.filter((p): p is FilePart => p.type === 'file')

    return (
      <div className="flex flex-row-reverse gap-3 mb-5 animate-fade-in">
        <Avatar role="user" />
        <div className="flex flex-col items-end max-w-[80%] min-w-0">
          <div className="rounded-xl rounded-br-[4px] bg-mc-user-bubble text-mc-user-bubble-text px-3.5 py-2">
            {fileParts.length > 0 && (
              <div className="flex flex-col gap-1.5 mb-2">
                {fileParts.map(p => <UserFileChip key={p.id} part={p} />)}
              </div>
            )}
            {textContent && <p className="text-sm whitespace-pre-wrap leading-relaxed">{textContent}</p>}
          </div>
          <div className="mt-1 pr-1 text-2xs tracking-caption text-mc-text-muted tabular-nums">
            你 · {timestamp}
          </div>
        </div>
      </div>
    )
  }

  // 助手消息不套气泡：正文直接落在纸上，读起来像一份文档而不是一串对话气泡
  return (
    <div className="flex gap-3 mb-6 animate-fade-in">
      <Avatar role="assistant" />
      <div className="flex flex-col flex-1 min-w-0">
        <div className="mb-1 pl-0.5 text-2xs tracking-caption text-mc-text-muted tabular-nums">
          {assistantName} · {timestamp}
        </div>
        <div className="text-mc-text">
          {preStep.map(part => renderPart(part, false))}
          {steps.map((step, i) => (
            <StepBlock
              key={i}
              stepIndex={i}
              finish={step.finish}
              totalSteps={steps.length}
              isLastStep={i === steps.length - 1}
              providerID={message.info.model?.providerID}
            >
              {step.parts.map(part => renderPart(part, false))}
            </StepBlock>
          ))}
          {postStep.map(part => renderPart(part, steps.length === 0))}

          {message.parts.length === 0 && isBusy && (
            <div className="flex items-center gap-1.5 text-xs text-mc-text-muted">
              <Spinner size={12} tone="muted" />
              <span>Agent 工作中…</span>
            </div>
          )}

          {message.parts.length === 0 && !isBusy && isLastAssistant && errorInfo && (
            <ModelTroubleCard info={errorInfo} />
          )}

          {message.parts.length === 0 && !isBusy && isLastAssistant && !errorInfo && (
            <p className="text-xs text-mc-text-muted">本轮没有输出内容</p>
          )}
        </div>
      </div>
    </div>
  )
})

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

const TextPartView = memo(function TextPartView({ part }: { part: { id: string; text: string } }) {
  const html = useMemo(() => parseMarkdown(part.text), [part.text])
  if (!part.text) return null
  return (
    <div className="markdown-content text-sm leading-relaxed" dangerouslySetInnerHTML={{ __html: html }} />
  )
})

function renderPart(part: Part, isStreaming: boolean): React.ReactNode {
  switch (part.type) {
    case 'text': return <TextPartView key={part.id} part={part} />
    case 'reasoning': return part.text ? <ReasoningBlock key={part.id} text={part.text} isStreaming={isStreaming} /> : null
    case 'tool': return <ToolCallCard key={part.id} part={part} />
    case 'step-start': case 'step-finish': case 'snapshot': case 'patch': return null
    case 'file': return <div key={part.id} className="flex items-center gap-1.5 text-2xs text-mc-text-muted"><Paperclip size={10} />{part.filename || 'file'}</div>
    case 'agent': return <div key={part.id} className="flex items-center gap-1.5 text-2xs text-mc-text-muted"><Bot size={10} />{part.name}</div>
    case 'subtask': return <div key={part.id} className="flex items-center gap-1.5 text-2xs text-mc-text-muted"><Cog size={10} />{part.description}</div>
    default: return null
  }
}

interface StepGroup { parts: Part[]; finish?: StepFinishPart }

function groupPartsBySteps(parts: Part[]) {
  const preStep: Part[] = []
  const steps: StepGroup[] = []
  const postStep: Part[] = []
  let currentStep: StepGroup | null = null
  let inStep = false

  for (const part of parts) {
    if (part.type === 'step-start') { inStep = true; currentStep = { parts: [] }; continue }
    if (part.type === 'step-finish') { if (currentStep) { currentStep.finish = part; steps.push(currentStep) }; currentStep = null; inStep = false; continue }
    if (inStep && currentStep) { currentStep.parts.push(part) }
    else if (steps.length === 0) preStep.push(part)
    else postStep.push(part)
  }
  return { preStep, steps, postStep }
}
