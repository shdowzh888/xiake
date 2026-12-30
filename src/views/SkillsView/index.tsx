// 技能视图 — 三栏：左侧分类（底材层）+ 中间列表（内容面）+ 右侧详情（底材层）
//
// 选中态只靠一层淡色填充 + 文字加重表达，不画左侧色条；颜色只留给状态与主操作。

import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useChatStore, selectors } from '@/stores/chatStore'
import { useUIStore } from '@/stores/uiStore'
import { isElectron, getAPI } from '@/lib/ipc'
import { getEngine } from '@/lib/engine'
import { Sparkles, Plus, Trash2, BookOpen, Edit, EyeOff, Download, Package, User, Layers, ExternalLink } from 'lucide-react'
import Button from '@/components/ui/Button'
import Modal from '@/components/ui/Modal'
import Input from '@/components/ui/Input'
import StatusDot from '@/components/ui/StatusDot'
import EmptyHint from '@/components/ui/EmptyHint'
import Spinner from '@/components/ui/Spinner'
import ViewHeader from '@/components/ui/ViewHeader'
import type { SkillInfo } from '@/lib/xiakeTypes'

type CategoryId = 'all' | 'compose' | 'user' | 'store'

const CATEGORIES: { id: CategoryId; icon: typeof Sparkles; label: string }[] = [
  { id: 'all', icon: Layers, label: '全部' },
  { id: 'compose', icon: Package, label: '内置' },
  { id: 'user', icon: User, label: '用户' },
  { id: 'store', icon: BookOpen, label: '商店' },
]

// 兼容本地 readSkills 的 location 与内核 Skill.Info 的 path 两种路径字段
function skillPathOf(skill: SkillInfo): string {
  return skill.location || (skill as { path?: string }).path || ''
}

function isComposeSkill(skill: SkillInfo): boolean {
  const p = skillPathOf(skill)
  return p.includes('.bundle') || p.includes('compose')
}

export default function SkillsView() {
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [category, setCategory] = useState<CategoryId>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingSkill, setEditingSkill] = useState<SkillInfo | null>(null)
  const [editorContent, setEditorContent] = useState('')
  const [serverConnected, setServerConnected] = useState(false)
  const [downloadOpen, setDownloadOpen] = useState(false)
  const [downloadUrl, setDownloadUrl] = useState('')
  const [downloading, setDownloading] = useState(false)
  const loadSeqRef = useRef(0)

  const loadSkills = useCallback(async () => {
    const seq = ++loadSeqRef.current
    setLoading(true)
    try {
      const engine = getEngine()
      const available = await engine.isAvailable()
      if (seq !== loadSeqRef.current) return
      setServerConnected(available)
      if (available) {
        const data = await engine.listSkills()
        if (seq !== loadSeqRef.current) return
        setSkills(data || [])
      } else if (isElectron()) {
        const data = await getAPI().files.readSkills()
        if (seq !== loadSeqRef.current) return
        setSkills(data || [])
      }
    } catch {
      if (seq !== loadSeqRef.current) return
      if (isElectron()) {
        try {
          const data = await getAPI().files.readSkills()
          if (seq === loadSeqRef.current) setSkills(data || [])
        } catch {
          if (seq === loadSeqRef.current) setSkills([])
        }
      }
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const id = window.setTimeout(() => { void loadSkills() }, 0)
    return () => window.clearTimeout(id)
  }, [loadSkills])

  useEffect(() => {
    const unsub = useChatStore.subscribe((state, prev) => {
      if (selectors.serverReady(state) && !selectors.serverReady(prev)) void loadSkills()
    })
    return unsub
  }, [loadSkills])

  const availableSkills = useMemo(() => skills.filter((s) => !s.hidden), [skills])
  const composeSkills = useMemo(() => availableSkills.filter(isComposeSkill), [availableSkills])
  const userSkills = useMemo(() => availableSkills.filter((s) => !isComposeSkill(s)), [availableSkills])

  const filteredSkills = useMemo(() => {
    switch (category) {
      case 'compose': return composeSkills
      case 'user': return userSkills
      case 'store': return [] // 商店不显示本地技能
      default: return availableSkills
    }
  }, [category, availableSkills, composeSkills, userSkills])

  const selectedSkill = useMemo(
    () => availableSkills.find(s => s.name === selectedId) || null,
    [selectedId, availableSkills],
  )

  const handleCreate = () => {
    setEditingSkill(null)
    setEditorContent(getDefaultSkillContent())
    setEditorOpen(true)
  }

  const handleView = (skill: SkillInfo) => {
    setSelectedId(skill.name)
  }

  const handleEdit = (skill: SkillInfo) => {
    setEditingSkill(skill)
    setEditorContent(skill.content || getFallbackContent(skill.name))
    setEditorOpen(true)
  }

  const extractFrontmatterName = (raw: string): string | null => {
    const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
    if (!fm) return null
    const m = fm[1].match(/^name:\s*(.+?)\s*$/m)
    if (!m) return null
    const val = m[1].trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      return val.slice(1, -1).trim() || null
    }
    return val || null
  }

  const handleSave = async () => {
    if (!isElectron()) return
    const frontName = extractFrontmatterName(editorContent) || `skill-${Date.now()}`
    // 编辑既有技能时优先写回原目录名（兼容本地 location 与内核 Skill.Info.path 两种路径字段），防止保存后分裂出两份
    const skillPath = editingSkill?.location || (editingSkill as any)?.path
    let origDirName: string | undefined
    if (typeof skillPath === 'string' && skillPath) {
      const cleaned = skillPath.replace(/[/\\]+$/, '')
      const parts = cleaned.split(/[/\\]/)
      const last = parts.pop()
      origDirName = last?.toLowerCase() === 'skill.md' ? parts.pop() : last
    }
    const targetDir = origDirName || frontName
    try {
      await getAPI().files.writeSkill(targetDir, editorContent)
    } catch (err) {
      useUIStore.getState().addToast(`保存失败: ${err instanceof Error ? err.message : '未知错误'}`, 'error')
      return
    }
    setEditorOpen(false)
    loadSkills()
  }

  const handleDelete = async (name: string) => {
    if (!isElectron()) return
    try {
      await getAPI().files.deleteSkill(name)
    } catch (err) {
      useUIStore.getState().addToast(`删除失败: ${err instanceof Error ? err.message : '未知错误'}`, 'error')
      return
    }
    if (selectedId === name) setSelectedId(null)
    loadSkills()
  }

  const handleDownload = async () => {
    const rawUrl = downloadUrl.trim()
    if (!rawUrl || !isElectron()) return
    // 严格限制协议白名单：webSecurity:false 环境下禁止 fetch file:// / data: 等非网络协议
    let parsedUrl: URL
    try {
      parsedUrl = new URL(rawUrl)
    } catch {
      useUIStore.getState().addToast('请输入有效的 http/https 链接', 'error')
      return
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      useUIStore.getState().addToast('仅支持从 http/https 链接下载技能', 'error')
      return
    }
    setDownloading(true)
    let timeout: ReturnType<typeof setTimeout> | null = null
    try {
      const controller = new AbortController()
      timeout = setTimeout(() => controller.abort(), 15_000)
      const response = await fetch(parsedUrl.toString(), { signal: controller.signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const contentLength = Number(response.headers.get('content-length') || 0)
      if (Number.isFinite(contentLength) && contentLength > 1024 * 1024) {
        throw new Error('技能文件过大（上限 1MB）')
      }
      const content = await response.text()
      if (content.length > 1024 * 1024) throw new Error('技能文件过大（上限 1MB）')
      if (!/^---\r?\n/.test(content)) throw new Error('无效的 SKILL.md：缺少 YAML frontmatter')
      const name = extractFrontmatterName(content) || `skill-${Date.now()}`
      await getAPI().files.writeSkill(name, content)
      setDownloadOpen(false)
      setDownloadUrl('')
      void loadSkills()
      useUIStore.getState().addToast(`技能 "${name}" 安装成功`, 'success')
    } catch (err) {
      useUIStore.getState().addToast(`下载失败: ${err instanceof Error ? err.message : '未知错误'}`, 'error')
    } finally {
      if (timeout) clearTimeout(timeout)
      setDownloading(false)
    }
  }

  const categoryCount = (id: CategoryId) => {
    switch (id) {
      case 'all': return availableSkills.length
      case 'compose': return composeSkills.length
      case 'user': return userSkills.length
      case 'store': return 0
    }
  }

  return (
    <div className="flex flex-col h-full bg-mc-chrome">
      <ViewHeader
        icon={Sparkles}
        tint="amber"
        title="技能"
        sub={
          <span className="flex items-center gap-1.5">
            <span className="tabular-nums">{availableSkills.length} 个可用</span>
            {!serverConnected && !loading && (
              <span className="flex items-center gap-1.5" title="内核未就绪，只显示本地技能目录">
                <StatusDot tone="warning" />
                仅本地
              </span>
            )}
          </span>
        }
        actions={
          <>
            <Button variant="ghost" size="sm" icon={<Download size={12} />} onClick={() => setDownloadOpen(true)}>下载</Button>
            <Button variant="secondary" size="sm" icon={<Plus size={12} />} onClick={handleCreate}>新建</Button>
          </>
        }
      />

      <div className="flex flex-1 min-h-0">
        {/* 左侧分类：底材层 */}
        <aside className="w-40 shrink-0 px-2 py-3 space-y-0.5">
          {CATEGORIES.map(({ id, icon: Icon, label }) => (
            <button
              key={id}
              onClick={() => { setCategory(id); setSelectedId(null) }}
              className={`mc-press w-full flex items-center gap-2 px-2.5 h-8 text-xs rounded-lg cursor-pointer ${
                category === id
                  ? 'bg-mc-bg-active text-mc-text font-medium'
                  : 'text-mc-text-secondary hover:bg-mc-hover hover:text-mc-text'
              }`}
            >
              <Icon size={13} strokeWidth={category === id ? 1.75 : 1.5} className={category === id ? 'text-mc-brand-text' : 'text-mc-text-muted'} />
              <span className="flex-1 text-left">{label}</span>
              <span className="text-2xs text-mc-text-muted tabular-nums">{categoryCount(id)}</span>
            </button>
          ))}
        </aside>

        {/* 中间列表：内容面 */}
        <div className="flex-1 overflow-y-auto min-w-0 bg-mc-surface shadow-[inset_1px_0_0_var(--separator)]">
          {loading ? (
            <div className="flex items-center justify-center h-full"><Spinner size={16} tone="muted" /></div>
          ) : category === 'store' ? (
            <StoreContent onDownload={() => setDownloadOpen(true)} />
          ) : filteredSkills.length === 0 ? (
            <div className="flex h-full">
              <EmptyHint
                icon={Sparkles}
                title="暂无技能"
                description={serverConnected ? '技能将自动从 compose/用户目录/项目目录发现' : '内核未就绪，仅显示本地技能目录'}
              />
            </div>
          ) : (
            <div className="p-2 space-y-0.5 animate-rise">
              {filteredSkills.map((skill) => (
                <SkillRow
                  key={skill.name}
                  skill={skill}
                  isCompose={isComposeSkill(skill)}
                  selected={selectedId === skill.name}
                  onClick={() => handleView(skill)}
                />
              ))}
            </div>
          )}
        </div>

        {/* 右侧详情：底材层上的检查器 */}
        {selectedSkill && (
          <aside className="w-80 shrink-0 overflow-y-auto px-4 py-4 space-y-3 shadow-[inset_1px_0_0_var(--separator)]">
            <SkillDetailPanel
              skill={selectedSkill}
              isCompose={isComposeSkill(selectedSkill)}
              onEdit={() => handleEdit(selectedSkill)}
              onDelete={() => handleDelete(selectedSkill.name)}
            />
          </aside>
        )}
      </div>

      {/* Download modal */}
      <Modal open={downloadOpen} onClose={() => setDownloadOpen(false)} title="下载技能">
        <div className="space-y-4">
          <p className="text-xs text-mc-text-muted leading-relaxed">输入技能 SKILL.md 文件的 URL，系统将自动下载并保存到本地</p>
          <Input
            variant="box"
            type="url"
            value={downloadUrl}
            onChange={(e) => setDownloadUrl(e.target.value)}
            placeholder="https://example.com/SKILL.md"
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setDownloadOpen(false)}>取消</Button>
            <Button variant="brand" size="sm" onClick={handleDownload} disabled={!downloadUrl.trim() || downloading}>{downloading ? '下载中...' : '下载'}</Button>
          </div>
        </div>
      </Modal>

      {/* Editor modal */}
      <Modal open={editorOpen} onClose={() => setEditorOpen(false)} title={editingSkill ? `编辑: ${editingSkill.name}` : '新建技能'} width="max-w-2xl">
        <textarea
          value={editorContent}
          onChange={(e) => setEditorContent(e.target.value)}
          className="mc-field font-mono h-[400px] resize-none leading-relaxed"
          spellCheck={false}
          placeholder="输入技能内容（YAML frontmatter + Markdown）..."
        />
        <div className="flex justify-end gap-2 mt-3">
          <Button variant="ghost" size="sm" onClick={() => setEditorOpen(false)}>关闭</Button>
          {(!editingSkill || !isComposeSkill(editingSkill)) && <Button variant="brand" size="sm" onClick={handleSave}>保存</Button>}
        </div>
      </Modal>
    </div>
  )
}

// === 技能行（紧凑列表项）===
function SkillRow({ skill, isCompose, selected, onClick }: {
  skill: SkillInfo; isCompose: boolean; selected: boolean; onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      className={`mc-press w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left cursor-pointer ${
        selected
          ? 'bg-mc-bg-active text-mc-text'
          : 'text-mc-text-secondary hover:bg-mc-hover hover:text-mc-text'
      }`}
    >
      <span className={`mc-tile ${isCompose ? 'mc-tile-indigo' : 'mc-tile-coral'}`}>
        {isCompose ? <Package size={14} strokeWidth={1.75} /> : <User size={14} strokeWidth={1.75} />}
      </span>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <span className={`text-sm truncate ${selected ? 'font-medium' : ''}`}>{skill.name}</span>
          {isCompose && <span className="text-2xs text-mc-text-secondary bg-mc-fill px-1.5 py-0.5 rounded">内置</span>}
          {skill.hidden && <EyeOff size={9} className="text-mc-text-muted" />}
        </div>
        {skill.description && <p className="text-2xs text-mc-text-muted truncate">{skill.description}</p>}
      </div>
    </button>
  )
}

// === 技能详情面板 ===
function SkillDetailPanel({ skill, isCompose, onEdit, onDelete }: {
  skill: SkillInfo; isCompose: boolean; onEdit: () => void; onDelete: () => void
}) {
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold tracking-heading text-mc-text break-words">{skill.name}</h3>
          <div className="flex items-center gap-1.5 mt-1.5">
            <span className="text-2xs text-mc-text-secondary bg-mc-fill px-1.5 py-0.5 rounded">
              {isCompose ? '内置' : '用户'}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <Button variant="ghost" size="sm" icon={<Edit size={11} />} onClick={onEdit}>编辑</Button>
          {!isCompose && <Button variant="danger" size="sm" icon={<Trash2 size={11} />} onClick={onDelete}>删除</Button>}
        </div>
      </div>

      {skill.description && (
        <p className="text-xs text-mc-text-secondary leading-relaxed">{skill.description}</p>
      )}

      {(skill.location || (skill as { path?: string }).path) && (
        <div
          className="text-2xs text-mc-text-muted font-mono truncate bg-mc-fill px-2 py-1 rounded"
          title={skill.location || (skill as { path?: string }).path}
        >
          {skill.location || (skill as { path?: string }).path}
        </div>
      )}

      {/* 内容预览 */}
      {skill.content && (
        <div className="pt-1">
          <div className="mc-label mb-1.5 text-mc-text-muted">内容预览</div>
          <pre className="text-2xs text-mc-text-secondary bg-mc-fill rounded-lg p-3 max-h-[300px] overflow-y-auto font-mono leading-relaxed whitespace-pre-wrap">
            {skill.content.slice(0, 2000)}{skill.content.length > 2000 ? '\n...' : ''}
          </pre>
        </div>
      )}
    </>
  )
}

// === 商店内容 ===
function StoreContent({ onDownload }: { onDownload: () => void }) {
  return (
    <div className="mx-auto w-full max-w-2xl px-6 py-5 space-y-4 animate-rise">
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <h3 className="mc-label text-mc-text-muted">魔搭社区 (ModelScope)</h3>
          <a href="https://modelscope.cn/skills" target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-2xs text-mc-text-secondary hover:text-mc-text-accent underline underline-offset-2">
            打开官网 <ExternalLink size={9} />
          </a>
        </div>
        <p className="text-xs text-mc-text-muted leading-relaxed">阿里魔搭社区 Skills 广场，涵盖开发工具、前端、代码质量等类别。</p>
        <div className="grid grid-cols-2 gap-2 mt-3 mb-3">
          {MODELSCOPE_FEATURED.map((item) => (
            <div key={item.name} className="mc-card p-3 space-y-1.5">
              <div className="flex items-center gap-1.5">
                <span className="text-2xs">{item.icon}</span>
                <span className="text-xs font-medium text-mc-text">{item.name}</span>
              </div>
              <p className="text-2xs text-mc-text-muted line-clamp-2 leading-relaxed">{item.desc}</p>
            </div>
          ))}
        </div>
        <Button variant="secondary" size="sm" icon={<Download size={12} />} onClick={onDownload} className="w-full">
          从 URL 下载技能
        </Button>
      </div>
    </div>
  )
}

const MODELSCOPE_FEATURED = [
  { name: '代码审查', icon: '🔍', desc: '系统性代码审查：安全/性能/可维护性' },
  { name: 'API 设计', icon: '🔌', desc: 'RESTful API 设计规范：命名/版本/错误码' },
  { name: 'Bug 分析', icon: '🐛', desc: '结构化 Bug 定位：复现→定位→根因→修复' },
  { name: '前端组件', icon: '🎨', desc: 'React/Vue 组件开发最佳实践' },
]

function getFallbackContent(name: string): string {
  return `---\nname: ${name}\ndescription: ""\n---\n\n# ${name}\n\n技能内容不可用（服务端返回时未包含完整内容）\n`
}

function getDefaultSkillContent(): string {
  return `---\nname: my-skill\ndescription: "技能描述"\n---\n\n# 技能标题\n\n在这里编写技能的具体指令和规则...\n`
}
