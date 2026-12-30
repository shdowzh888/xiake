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

import { useState, useRef, useEffect, useMemo, useCallback } from 'react'
import { useChatStore, selectors, findProjectForSession, normalizeDir } from '@/stores/chatStore'
import { isEphemeralSessionId } from '@/stores/chatFlow'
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
import { Send, Square, Paperclip, AtSign, X, Folder, ChevronDown } from 'lucide-react'
import ContextUsageBar from './ContextUsageBar'
import ModelPicker from './ModelPicker'
import AttachmentChip from './AttachmentChip'
import ChatToolsMenu from './ChatToolsMenu'
import SkillMentionMenu from './SkillMentionMenu'
import ProjectPicker from '@/components/ui/ProjectPicker'
import TodoPanel from '@/components/ChatView/TodoPanel'
import QueuedMessages from './QueuedMessages'
import RevertBar from './RevertBar'
import FormPanel from './FormPanel'
import { IMAGE_ATTACH_EVENT, type ImageAttachDetail } from '@/components/ChatView/ImageGenDialog'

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
  const [projectMenu, setProjectMenu] = useState<{ x: number; y: number } | null>(null)
  // @ 提及的技能：绑定当前会话 ID，切会话自动归零，无需 effect 同步清空
  const [mentionsState, setMentionsState] = useState<{ sid: string | null; list: SkillInfo[] }>({
    sid: null,
    list: [],
  })
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const sendMessage = useChatStore((s) => s.sendMessage)
  const abortSession = useChatStore((s) => s.abortSession)
  const currentSessionID = useChatStore((s) => s.currentSessionID)
  const sessions = useChatStore((s) => s.sessions)
  const projects = useChatStore((s) => s.projects)
  const lastProjectDirectory = useChatStore((s) => s.lastProjectDirectory)
  const setDefaultDirectory = useChatStore((s) => s.setDefaultDirectory)
  const moveSessionToProject = useChatStore((s) => s.moveSessionToProject)
  const addProject = useChatStore((s) => s.addProject)
  // 草稿键：有 session 用 sessionID，无 session 用 DRAFT_KEY（附件存取都走这个键）
  const draftKey = currentSessionID ?? DRAFT_KEY
  const mentions = useMemo(
    () => (mentionsState.sid === currentSessionID ? mentionsState.list : []),
    [mentionsState, currentSessionID],
  )
  const setMentions = useCallback(
    (updater: SkillInfo[] | ((prev: SkillInfo[]) => SkillInfo[])) => {
      setMentionsState((prev) => {
        const base = prev.sid === currentSessionID ? prev.list : []
        const next = typeof updater === 'function' ? updater(base) : updater
        return { sid: currentSessionID, list: next }
      })
    },
    [currentSessionID],
  )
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

  // 图片生成结果 → 输入框附件：对话框挂在聊天工具条里，与输入框是两个组件，用自定义事件交接。
  // 只进附件区，不自动发送 —— 发不发由人决定。（成功 Toast 由 ImageGenDialog 统一发一次，不重复提示）
  useEffect(() => {
    const onImage = (e: Event) => {
      const detail = (e as CustomEvent)?.detail as Partial<ImageAttachDetail> | undefined
      if (!detail?.dataUrl) return
      const att: DraftAttachment = {
        id: crypto.randomUUID(),
        filename: detail.filename || 'generated.png',
        mime: detail.mime || 'image/png',
        kind: 'image',
        dataUrl: detail.dataUrl,
        sizeBytes: detail.sizeBytes ?? Math.round((detail.dataUrl.length * 3) / 4),
      }
      const targetKey = useChatStore.getState().currentSessionID ?? DRAFT_KEY
      addAttachments(targetKey, [att])
    }
    window.addEventListener(IMAGE_ATTACH_EVENT, onImage)
    return () => window.removeEventListener(IMAGE_ATTACH_EVENT, onImage)
  }, [addAttachments])

  // 共用：把分类后的 sources 批量构造附件 → 部分成功语义
  // fallback 模式下 binary 路径附件无意义（模型只看到一行路径字符串，没工具读），事前拦截
  const ingestSources = async (sources: AttachmentSource[]) => {
    if (sources.length === 0) return
    const targetKey = useChatStore.getState().currentSessionID ?? DRAFT_KEY
    const { ok, errors } = await buildAttachmentsBatch(sources)
    const latestAgentMode = selectors.isAgentMode(useChatStore.getState())
    const filtered: DraftAttachment[] = []
    for (const att of ok) {
      if (!latestAgentMode && att.kind === 'binary') {
        errors.push(
          `当前为离线模式，无法附加文件「${att.filename}」 —— AI 无法读取本地路径。请重启应用以重连内核 或仅附加图片`,
        )
        continue
      }
      filtered.push(att)
    }
    if (filtered.length > 0) addAttachments(targetKey, filtered)
    for (const msg of errors) addToast(msg, 'error')
  }

  // 点附件按钮：走系统对话框（单文件）
  // Windows 上 main.cjs 会忽略 filters（extensions:['*'] 不会成为默认选中项），
  // macOS / Linux 上 filters 正常生效，用户可切换"所有文件/文本/图片"
  const handleAttach = async () => {
    if (!isElectron() || isBusy || attaching) return
    const targetKey = useChatStore.getState().currentSessionID ?? DRAFT_KEY
    setAttaching(true)
    try {
      const filePath = await getAPI().native.openFile(FILE_PICKER_FILTERS)
      if (!filePath) return // 用户取消
      const att = await attachmentFromPath(filePath)
      const latestAgentMode = selectors.isAgentMode(useChatStore.getState())
      if (!latestAgentMode && att.kind === 'binary') {
        addToast(
          `当前为离线模式，无法附加文件「${att.filename}」 —— AI 无法读取本地路径。请重启应用以重连内核 或仅附加图片`,
          'error',
        )
        return
      }
      addAttachment(targetKey, att)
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

  // 取消提及：按词边界摘掉正文里的 @name，避免移除 @git 时把 @git-commit 破坏成 -commit
  const dropMention = (name: string) => {
    setMentions((prev) => prev.filter((m) => m.name !== name))
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`@${escaped}(?=$|\\s|[，。！？、,.!?;:：])\\s?`, 'g')
    setText((t) => t.replace(re, ''))
  }

  const handleSubmit = () => {
    const hasText = text.trim().length > 0
    const hasAtt = attachments.length > 0
    // 忙碌时也允许发送：走内核队列，等这一轮结束自动发出（chatFlow.sendViaAgent 按忙态加 delivery）
    if (!hasText && !hasAtt) return
    // Agent 模式必须有工作目录：没有就先把项目选出来，别把会话悄悄建在应用安装目录
    if (isAgentMode && !currentSessionID && !activeProject && !lastProjectDirectory) {
      addToast('先选择项目目录，再发送消息', 'info')
      const rect = textareaRef.current?.getBoundingClientRect()
      setProjectMenu({ x: rect ? rect.left : 120, y: rect ? rect.top - 8 : 80 })
      return
    }
    // 只附带正文里还留着 @name 的技能（按词边界校验，与 dropMention 口径一致，避免 @git-commit 误匹配 @git）
    const hasMention = (name: string) => {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return new RegExp(`@${escaped}(?=$|\\s|[，。！？、,.!?;:：])`).test(text)
    }
    const skills = mentions
      .filter((m) => m.id && hasMention(m.name))
      .map((m) => ({ id: m.id as string }))
    sendMessage(text, attachments, skills.length > 0 ? skills : undefined)
    setText('')
    setMentions([])
    clearAttachments(draftKey)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // 中文/日文/韩文输入法组字期间按 Enter 是上屏，不能直接触发发送
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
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
    e.preventDefault()
    // 即使拖入中途会话切换为 isBusy，也必须把 dragDepth 归零并阻断默认导航，避免遮罩永久锁死输入框
    setDragDepth(0)
    if (isBusy) return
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

  // 当前会话的项目；还没有会话时看「新会话默认目录」——输入框上方始终显示消息会落到哪个目录
  const currentSession = currentSessionID ? sessions.find((s) => s.id === currentSessionID) : undefined
  const activeProject = currentSession
    ? findProjectForSession(currentSession, projects)
    : projects.find((p) => normalizeDir(p.directory) === normalizeDir(lastProjectDirectory || ''))
  const projectLabel =
    activeProject?.name ||
    (lastProjectDirectory ? lastProjectDirectory.split(/[\\/]/).pop() : '选择项目')

  const chooseProject = async (dir: string) => {
    if (currentSessionID && !isEphemeralSessionId(currentSessionID)) {
      if (activeProject && normalizeDir(activeProject.directory) === normalizeDir(dir)) return
      // 已有真实内核会话：切换项目 = 内核 session.move，之后工具调用用新 cwd
      const r = await moveSessionToProject(currentSessionID, dir)
      addToast(r.ok ? '已切换项目目录' : `切换失败：${r.error || '未知错误'}`, r.ok ? 'success' : 'error')
    } else {
      // 还没有会话或为离线 ephemeral- 会话：只定新会话的默认目录，发下一条消息建真会话时生效
      await setDefaultDirectory(dir)
    }
  }

  const pickProjectDir = async () => {
    if (!isElectron()) return
    const dir = await getAPI().native.openDirectory()
    if (dir) await addProject(dir)
  }

  return (
    <div className="shrink-0 px-4 pb-4 pt-1">
      <div className="mc-reading-col">
        {/* todo 清单：停靠在输入框正上方（没有 todo 时组件自身不渲染）*/}
        <TodoPanel />
        {/* 提问表单：模型用 question 工具提问时停靠在这里等回答（没有待答表单时不渲染）*/}
        <FormPanel />
        {/* 回滚点：标记后这里给出撤销 / 确认（没有回滚点时不渲染）*/}
        <RevertBar />
        {/* 排队消息：忙碌时发出的消息在这里等这一轮结束（没有排队时不渲染）*/}
        <QueuedMessages />
        <div
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`relative mc-composer ${isDragOver ? 'ring-[3px] ring-mc-accent/30' : ''}`}
        >
          <ContextUsageBar />

          {/* 项目 = 工作目录：贴着消息写「这条消息会在哪个目录执行」，可切换 */}
          <div className="flex items-center gap-2 px-3 pt-2">
            <button
              onClick={() => setProjectMenu({ x: 0, y: 0 })}
              disabled={isBusy}
              title={activeProject?.directory || lastProjectDirectory || '选择项目目录'}
              className="mc-press flex items-center gap-1.5 h-6 px-2 rounded-md text-2xs text-mc-text-secondary hover:text-mc-text hover:bg-mc-fill disabled:opacity-50 disabled:pointer-events-none cursor-pointer"
            >
              <Folder size={12} strokeWidth={1.75} className="text-mc-text-muted" />
              <span className="max-w-[220px] truncate">{projectLabel}</span>
              <ChevronDown size={12} strokeWidth={1.75} className="opacity-60" />
            </button>
            {activeProject?.exists === false && (
              <span className="text-2xs text-mc-warning">目录缺失</span>
            )}
          </div>

          <div className="px-4">
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder="发消息…"
              // 忙碌时不禁用：允许先打字，回车进内核队列（见 handleSubmit / chatFlow）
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
              {isBusy ? 'Enter 排队发送 · Shift + Enter 换行' : 'Enter 发送 · Shift + Enter 换行'}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <ModelPicker variant="compact" />
              {isBusy && (
                <button
                  onClick={abortSession}
                  className="mc-press w-8 h-8 flex items-center justify-center rounded-full bg-mc-elevated text-mc-text hover:bg-mc-border cursor-pointer"
                  title="停止生成"
                >
                  <Square size={11} className="fill-current" />
                </button>
              )}
              <button
                onClick={handleSubmit}
                disabled={!canSend}
                className={`mc-press w-8 h-8 flex items-center justify-center rounded-full cursor-pointer disabled:cursor-default ${
                  canSend ? 'mc-cta' : 'bg-mc-elevated text-mc-text-muted/50'
                }`}
                title={isBusy ? '排队发送：当前回答结束后自动发出' : '发送'}
              >
                <Send size={15} strokeWidth={2.25} />
              </button>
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

      {projectMenu && (
        <ProjectPicker
          title={currentSessionID ? '切换项目' : '选择项目'}
          projects={projects}
          currentDirectory={activeProject?.directory}
          onPick={(dir) => void chooseProject(dir)}
          onAddProject={pickProjectDir}
          onClose={() => setProjectMenu(null)}
        />
      )}
    </div>
  )
}
