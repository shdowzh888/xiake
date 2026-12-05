// 消息输入框 — 浮在内容面上的卡片
// 顶部 context usage 条 + 中间 textarea + 附件 chip 行 + 底部工具栏（附件/mention/设置 + 模型选择器 + 发送）
//
// 三条加附件路径，统一走 buildAttachmentsBatch → addAttachments：
//   1. 点 paperclip — 走系统文件选择器（单文件）
//   2. 拖入卡片  — DataTransfer.files：本地文件取 webUtils.getPathForFile 走 path 分支；
//                                      无路径源（网页图片）走 File 分支（dataUrl 内联）
//   3. Ctrl+V    — ClipboardEvent.items 里 kind === 'file' 的部分走 File 分支（截图直走）
//
// 拖放视觉：用 dragDepth 计数器（boolean 在子元素冒泡时会闪烁），> 0 才显示 overlay。

import { useState, useRef, useEffect } from 'react'
import { useChatStore, selectors } from '@/stores/chatStore'
import { useUIStore } from '@/stores/uiStore'
import { isElectron, getAPI } from '@/lib/ipc'
import {
  attachmentFromPath,
  buildAttachmentsBatch,
  FILE_PICKER_FILTERS,
  type AttachmentSource,
} from '@/lib/attachments'
import { modelSupports } from '@/lib/modelCapabilities'
import type { DraftAttachment, SkillInfo } from '@/lib/xiakeTypes'
import { Send, Square, Paperclip, AtSign, X } from 'lucide-react'
import ContextUsageBar from './ContextUsageBar'
import ModelPicker from './ModelPicker'
import AttachmentChip from './AttachmentChip'
import ChatToolsMenu from './ChatToolsMenu'
import SkillMentionMenu from './SkillMentionMenu'

// 空数组常量：zustand selector 返回值需保持引用稳定，否则每次渲染返回新 [] 触发无限重渲染
const EMPTY_ATTACHMENTS: readonly never[] = []
// 无 session 时的草稿键：允许首次进聊天框（尚未发消息、无 currentSessionID）就添加附件，
// 发送时 sendViaAgent 会自动创建 session。避免"必须先新开对话才能加附件"的限制。
const DRAFT_KEY = '__draft__'

// 工具栏图标按钮
function ToolButton({ title, onClick, disabled, children }: {
  title: string
  onClick?: () => void
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="mc-press w-7 h-7 flex items-center justify-center rounded-lg text-mc-text-muted hover:text-mc-text hover:bg-mc-hover disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
    >
      {children}
    </button>
  )
}

// 把 DataTransfer / Clipboard 的 FileList 拆成"有路径走 path 分支 / 无路径走 file 分支"
// Electron 32+ webUtils.getPathForFile：本地文件返回绝对路径；剪贴板截图、网页拖出图片返回 ''
function classifyFiles(files: FileList | File[]): AttachmentSource[] {
  const api = isElectron() ? getAPI() : null
  const arr: AttachmentSource[] = []
  for (const file of Array.from(files)) {
    const path = api ? api.native.getPathForFile(file) : ''
    if (path) {
      arr.push({ kind: 'path', path })
    } else {
      arr.push({ kind: 'file', file })
    }
  }
  return arr
}

export default function MessageInput() {
  const [text, setText] = useState('')
  const [attaching, setAttaching] = useState(false)
  const [dragDepth, setDragDepth] = useState(0)
  // @ 提及的技能：正文里插入 @name，这里记下条目，发送时带 id 的会作为内核 PromptInput.skills 提交
  const [mentions, setMentions] = useState<SkillInfo[]>([])
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const sendMessage = useChatStore((s) => s.sendMessage)
  const abortSession = useChatStore((s) => s.abortSession)
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  // 草稿键：有 session 用 sessionID，无 session 用 DRAFT_KEY（附件存取都走这个键）
  const draftKey = currentSessionID ?? DRAFT_KEY
  const attachments = useChatStore((s) => s.draftAttachments[draftKey] ?? EMPTY_ATTACHMENTS)
  const addAttachment = useChatStore((s) => s.addAttachment)
  const addAttachments = useChatStore((s) => s.addAttachments)
  const removeAttachment = useChatStore((s) => s.removeAttachment)
  const clearAttachments = useChatStore((s) => s.clearAttachments)
  const addToast = useUIStore((s) => s.addToast)
  const sessionStatus = useChatStore((s) => (currentSessionID ? s.sessionStatus[currentSessionID] : undefined))
  const isAgentMode = useChatStore(selectors.isAgentMode)
  const currentProvider = useChatStore((s) => s.currentProvider)
  const currentModel = useChatStore((s) => s.currentModel)
  const isBusy = sessionStatus?.type === 'busy'
  const isDragOver = dragDepth > 0

  // 当前模型是否明确"不支持视觉"——image chip 据此显示 ⚠️ 角标
  const visionUnsupported = modelSupports(currentProvider, currentModel, 'vision') === 'no'

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 160)}px`
    }
  }, [text])

  // 共用：把分类后的 sources 批量构造附件 → 部分成功语义
  // fallback 模式下 binary 路径附件无意义（模型只看到一行路径字符串，没工具读），事前拦截
  const ingestSources = async (sources: AttachmentSource[]) => {
    if (sources.length === 0) return
    const { ok, errors } = await buildAttachmentsBatch(sources)
    const filtered: DraftAttachment[] = []
    for (const att of ok) {
      if (!isAgentMode && att.kind === 'binary') {
        errors.push(
          `当前为离线模式，无法附加文件「${att.filename}」 —— AI 无法读取本地路径。请重启应用以重连内核 或仅附加图片`,
        )
        continue
      }
      filtered.push(att)
    }
    if (filtered.length > 0) addAttachments(draftKey, filtered)
    for (const msg of errors) addToast(msg, 'error')
  }

  // 点附件按钮：走系统对话框（单文件）
  // Windows 上 main.cjs 会忽略 filters（extensions:['*'] 不会成为默认选中项），
  // macOS / Linux 上 filters 正常生效，用户可切换"所有文件/文本/图片"
  const handleAttach = async () => {
    if (!isElectron() || isBusy || attaching) return
    setAttaching(true)
    try {
      const filePath = await getAPI().native.openFile(FILE_PICKER_FILTERS)
      if (!filePath) return // 用户取消
      const att = await attachmentFromPath(filePath)
      if (!isAgentMode && att.kind === 'binary') {
        addToast(
          `当前为离线模式，无法附加文件「${att.filename}」 —— AI 无法读取本地路径。请重启应用以重连内核 或仅附加图片`,
          'error',
        )
        return
      }
      addAttachment(draftKey, att)
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error')
    } finally {
      setAttaching(false)
    }
  }

  // === @ 提及技能 ===
  // 正文插入 @name，同时记下技能；光标落在插入内容之后
  const pickSkill = (skill: SkillInfo) => {
    const token = '@' + skill.name + ' '
    const el = textareaRef.current
    const start = el?.selectionStart ?? text.length
    const end = el?.selectionEnd ?? text.length
    setText(text.slice(0, start) + token + text.slice(end))
    setMentions((prev) => (prev.some((m) => m.name === skill.name) ? prev : [...prev, skill]))
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      const pos = start + token.length
      el.setSelectionRange(pos, pos)
    })
  }

  // 取消提及：连正文里的 @name 一起摘掉，避免文本与附带项对不上
  const dropMention = (name: string) => {
    setMentions((prev) => prev.filter((m) => m.name !== name))
    setText((t) => t.split('@' + name).join(''))
  }

  const handleSubmit = () => {
    const hasText = text.trim().length > 0
    const hasAtt = attachments.length > 0
    if ((!hasText && !hasAtt) || isBusy) return
    // 只附带正文里还留着 @name 的技能：用户手删了文本就不该再附上
    const skills = mentions
      .filter((m) => m.id && text.includes('@' + m.name))
      .map((m) => ({ id: m.id as string }))
    sendMessage(text, attachments, skills.length > 0 ? skills : undefined)
    setText('')
    setMentions([])
    clearAttachments(draftKey)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSubmit()
    }
  }

  // === 拖放 ===
  // dragenter / dragleave 在子元素间冒泡会反复触发，所以用 depth 计数器而非 boolean
  const handleDragEnter = (e: React.DragEvent) => {
    if (isBusy) return
    // 必须有 Files 类型才显示 overlay，避免选中文本拖拽误触
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    setDragDepth((d) => d + 1)
  }

  const handleDragOver = (e: React.DragEvent) => {
    if (isBusy) return
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }

  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    setDragDepth((d) => Math.max(0, d - 1))
  }

  const handleDrop = (e: React.DragEvent) => {
    if (isBusy) return
    e.preventDefault()
    setDragDepth(0)
    const files = e.dataTransfer.files
    if (!files || files.length === 0) return
    ingestSources(classifyFiles(files))
  }

  // === 粘贴 ===
  // ClipboardEvent.clipboardData.items: kind === 'file' 的条目走附件分支；
  // 必须在至少一个文件被识别时 preventDefault —— 否则浏览器会把文件名作为字符串塞进 textarea
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (isBusy) return
    const items = e.clipboardData?.items
    if (!items) return
    const files: File[] = []
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile()
        if (f) files.push(f)
      }
    }
    if (files.length === 0) return // 纯文本粘贴：交给 textarea 默认行为
    e.preventDefault()
    ingestSources(classifyFiles(files))
  }

  const canSend = !!text.trim() || attachments.length > 0

  return (
    <div className="shrink-0 px-4 pb-4 pt-1">
      <div className="mc-reading-col">
        <div
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`relative mc-composer ${isDragOver ? 'ring-[3px] ring-mc-accent/30' : ''}`}
        >
          <ContextUsageBar />

          <div className="px-4">
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder="发消息…"
              disabled={isBusy}
              className="w-full bg-transparent text-sm text-mc-text placeholder:text-mc-text-muted/80 resize-none outline-none no-scrollbar min-h-[24px] max-h-[160px] leading-[1.65] py-1"
              rows={1}
            />
          </div>

          {mentions.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-3.5 pt-2">
              {mentions.map((m) => (
                <span
                  key={m.name}
                  className="inline-flex items-center gap-1 text-2xs px-1.5 py-0.5 rounded bg-mc-fill text-mc-text-secondary"
                >
                  <AtSign size={10} strokeWidth={1.75} />
                  {m.name}
                  {!m.id && <span className="text-mc-text-muted">仅文本</span>}
                  <button
                    onClick={() => dropMention(m.name)}
                    className="text-mc-text-muted hover:text-mc-error cursor-pointer"
                    aria-label={`移除 ${m.name}`}
                  >
                    <X size={10} strokeWidth={2} />
                  </button>
                </span>
              ))}
            </div>
          )}

          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-3.5 pt-2">
              {attachments.map((a) => (
                <AttachmentChip
                  key={a.id}
                  att={a}
                  onRemove={() => removeAttachment(draftKey, a.id)}
                  warning={
                    a.kind === 'image' && visionUnsupported
                      ? '当前模型可能不支持图片输入，发送可能失败 — 建议切换到支持视觉的模型'
                      : undefined
                  }
                />
              ))}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 px-2.5 pb-2.5 pt-1">
            <div className="flex items-center gap-0.5 shrink-0">
              <ToolButton
                onClick={handleAttach}
                disabled={isBusy || attaching}
                title="附加文件（也可把文件拖进来，或直接粘贴图片）"
              >
                <Paperclip size={16} strokeWidth={1.5} />
              </ToolButton>
              <SkillMentionMenu onPick={pickSkill} disabled={isBusy} />
              <ChatToolsMenu />
            </div>

            {/* 快捷键提示从占位文字挪到这里：有内容时不消失，也不把占位文字拉得老长 */}
            <div className="flex-1 min-w-0 px-2 text-2xs text-mc-text-muted/80 truncate text-center select-none">
              Enter 发送 · Shift + Enter 换行
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <ModelPicker variant="compact" />
              {isBusy ? (
                <button
                  onClick={abortSession}
                  className="mc-press w-8 h-8 flex items-center justify-center rounded-full bg-mc-elevated text-mc-text hover:bg-mc-border cursor-pointer"
                  title="停止生成"
                >
                  <Square size={11} className="fill-current" />
                </button>
              ) : (
                <button
                  onClick={handleSubmit}
                  disabled={!canSend}
                  className={`mc-press w-8 h-8 flex items-center justify-center rounded-full cursor-pointer disabled:cursor-default ${
                    canSend ? 'mc-cta' : 'bg-mc-elevated text-mc-text-muted/50'
                  }`}
                  title="发送"
                >
                  <Send size={15} strokeWidth={2.25} />
                </button>
              )}
            </div>
          </div>

          {/* 拖放 overlay：覆盖整张卡片，提示当前接收区。pointer-events-none 让事件继续冒泡到外层卡片的 onDrop */}
          {isDragOver && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none rounded-xl bg-mc-overlay-scrim backdrop-blur-sm animate-fade-in">
              <span className="text-sm text-mc-brand-text font-medium">松开以添加为附件</span>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
