// 图片生成对话框 —— 聊天工具条「生成图片…」入口
//
// 内核面：experimental.generate.image({ model: { id, providerID }, prompt })，
// 返回 { images: [{ type: 'image', data: '<base64>', mime, name? }] }（主进程已把外层 data 拆掉）。
//
// 模型候选怎么来：内核目录里 capabilities.output 含 'image' 的是明确能出图的；
// 大多数第三方模型目录没写 modalities，判不出来 —— 那就把全部可用模型列出来让人自选，
// 猜错的代价由内核报错兜底：出错时把内核的原话透出来，不做二次转译。
//
// 生成结果不自动发送：转成 data URL 后用自定义事件交给输入框，进附件区等人确认再发。

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ImagePlus, Wand2 } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import Button from '@/components/ui/Button'
import Spinner from '@/components/ui/Spinner'
import { getAPI, isElectron } from '@/lib/ipc'
import { useUIStore } from '@/stores/uiStore'

/** 生成好的图片交给输入框（自定义事件 —— 对话框与输入框是两个组件） */
export const IMAGE_ATTACH_EVENT = 'xiake:image-attach'

export interface ImageAttachDetail {
  dataUrl: string
  mime: string
  filename: string
  sizeBytes: number
}

interface ImageModelOption {
  key: string
  id: string
  providerID: string
  label: string
  providerName: string
  /** 内核目录明确声明能输出图片 */
  confirmed: boolean
  /** 按模型名猜的（目录没写 modalities 时给个提示） */
  likely: boolean
}

// 模型名里带这些词的，多半是出图模型（只作提示，不作过滤）
const IMAGE_MODEL_HINT =
  /(imagen|dall-?e|gpt-image|flux|seedream|kolors|qwen-image|nano-banana|stable-diffusion|sdxl|ideogram|recraft|midjourney)/i

function outputSupportsImage(model: any): boolean {
  const out = model?.capabilities?.output
  if (!Array.isArray(out)) return false
  return out.some((x: unknown) => typeof x === 'string' && x.toLowerCase() === 'image')
}

function mimeToExt(mime: string): string {
  const map: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
  }
  return map[mime.toLowerCase()] ?? 'png'
}

/** 内核返回的图片条目 → data URL（拿不到就返回 null，不静默吞掉） */
function toDataUrl(entry: any): { dataUrl: string; mime: string } | null {
  if (!entry || typeof entry !== 'object') return null
  const raw = typeof entry.data === 'string' ? entry.data : ''
  if (!raw) return null
  const mime = typeof entry.mime === 'string' && entry.mime ? entry.mime : 'image/png'
  // 已经是 data URL 就原样用；否则按 base64 拼
  const dataUrl = /^data:/i.test(raw) ? raw : `data:${mime};base64,${raw}`
  return { dataUrl, mime }
}

/** 内核返回体 → 图片条目数组（形状不认得就返回空数组，由调用方报错） */
function extractImages(data: unknown): any[] {
  if (Array.isArray(data)) return data
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>
    if (Array.isArray(obj.images)) return obj.images
    if (typeof obj.data === 'string') return [obj]
    if (Array.isArray(obj.data)) return obj.data
  }
  return []
}

export default function ImageGenDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const addToast = useUIStore((s) => s.addToast)
  const [options, setOptions] = useState<ImageModelOption[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelError, setModelError] = useState<string | null>(null)
  const [selected, setSelected] = useState('')
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  // 打开时拉一次模型目录
  useEffect(() => {
    if (!open) return
    let alive = true
    const run = async () => {
      // 延迟一微任务避免在 effect 顶层同步 setState
      await Promise.resolve()
      if (!alive) return
      // 上次失败留下的错误不该跟着弹层一起活到下一次
      setError(null)
      if (!isElectron()) {
        setModelError('图片生成需要桌面端环境')
        return
      }
      setModelsLoading(true)
      try {
        const api = getAPI().engine
        const [models, providers] = await Promise.all([api.models(), api.providers().catch(() => [] as any[])])
        if (!alive) return
        const names = new Map<string, string>()
        for (const p of providers as any[]) {
          if (p?.id) names.set(p.id, p.name || p.id)
        }
        const list: ImageModelOption[] = []
        for (const m of models as any[]) {
          if (!m?.id || !m?.providerID) continue
          // 内核在没配 Key 时会把收费模型标成 disabled —— 选了也发不出去
          if (m.enabled === false) continue
          const id = m.id
          const confirmed = outputSupportsImage(m)
          list.push({
            key: `${m.providerID}/${id}`,
            id,
            providerID: m.providerID,
            label: m.name || id,
            providerName: names.get(m.providerID) || m.providerID,
            confirmed,
            likely: !confirmed && IMAGE_MODEL_HINT.test(id),
          })
        }
        // 明确的能出图的排前面，其次是名字像出图模型的，其余按 Provider 分组
        list.sort((a, b) => {
          const rank = (o: ImageModelOption) => (o.confirmed ? 0 : o.likely ? 1 : 2)
          const d = rank(a) - rank(b)
          if (d !== 0) return d
          if (a.providerName !== b.providerName) return a.providerName.localeCompare(b.providerName)
          return a.label.localeCompare(b.label)
        })
        setOptions(list)
        setModelError(list.length === 0 ? '内核没有返回任何可用模型' : null)
      } catch (e) {
        if (!alive) return
        setModelError(e instanceof Error ? e.message : String(e))
      } finally {
        if (alive) setModelsLoading(false)
      }
    }
    void run()
    return () => {
      alive = false
    }
  }, [open])

  // 默认选中：有效选中项优先，否则取列表第一项（纯派生，无需 effect 同步 setState）
  const effectiveSelected =
    selected && options.some((o) => o.key === selected) ? selected : (options[0]?.key ?? '')

  // 按 Provider 分组渲染
  const groups = useMemo(() => {
    const map = new Map<string, ImageModelOption[]>()
    for (const o of options) {
      const arr = map.get(o.providerName) || []
      arr.push(o)
      map.set(o.providerName, arr)
    }
    return [...map.entries()]
  }, [options])

  const current = options.find((o) => o.key === effectiveSelected)
  const canGenerate = !!current && prompt.trim().length > 0 && !busy

  const generate = async () => {
    if (!current) {
      setError('没有可用的生成模型')
      return
    }
    const text = prompt.trim()
    if (!text) {
      setError('请先填写提示词')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const r = await getAPI().engine.generateImage({
        model: { id: current.id, providerID: current.providerID },
        prompt: text,
      })
      if (!r.ok) {
        // 内核的原话直接透出
        if (aliveRef.current) setError(r.error || '生成失败（内核没有给出原因）')
        return
      }
      const images = extractImages(r.data)
      const details: ImageAttachDetail[] = []
      images.forEach((entry, i) => {
        const conv = toDataUrl(entry)
        if (!conv) return
        const name =
          typeof entry?.name === 'string' && entry.name ? entry.name : `generated-${i + 1}.${mimeToExt(conv.mime)}`
        details.push({
          dataUrl: conv.dataUrl,
          mime: conv.mime,
          filename: name,
          sizeBytes: Math.round((conv.dataUrl.length * 3) / 4),
        })
      })
      if (details.length === 0) {
        if (aliveRef.current) setError('内核没有返回图片数据（返回结构无法识别）')
        return
      }
      for (const d of details) {
        window.dispatchEvent(new CustomEvent(IMAGE_ATTACH_EVENT, { detail: d }))
      }
      addToast(`已插入 ${details.length} 张生成的图片，确认后发送`, 'success')
      if (aliveRef.current) {
        setPrompt('')
        onClose()
      }
    } catch (e) {
      if (aliveRef.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (aliveRef.current) setBusy(false)
    }
  }

  if (!open) return null

  const safeClose = () => {
    if (!busy) onClose()
  }

  const content = (
    <Modal open onClose={safeClose} title="生成图片" width="max-w-lg">
      <div className="space-y-3">
        {modelError && <p className="text-xs text-mc-error">{modelError}</p>}

        <div className="space-y-1">
          <label className="block text-xs font-medium text-mc-text-secondary">模型</label>
          {modelsLoading ? (
            <div className="flex items-center gap-2 py-2 text-xs text-mc-text-muted">
              <Spinner size={12} tone="muted" />
              正在读取模型列表…
            </div>
          ) : options.length === 0 ? (
            <p className="text-xs text-mc-text-muted">暂无可用模型 —— 先去设置里配置 Provider 的 API Key。</p>
          ) : (
            <select value={effectiveSelected} onChange={(e) => setSelected(e.target.value)} className="mc-field">
              {groups.map(([name, items]) => (
                <optgroup key={name} label={name}>
                  {items.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                      {o.confirmed ? '（支持图片输出）' : o.likely ? '（可能是出图模型）' : ''}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          )}
          {current && !current.confirmed && (
            <p className="text-2xs leading-relaxed text-mc-text-muted">
              内核目录没有声明这个模型能出图 —— 可以试，但失败是内核报错为准。
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label className="block text-xs font-medium text-mc-text-secondary">提示词</label>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="描述你想要的画面…"
            rows={4}
            className="mc-field h-24 resize-none leading-[1.5]"
          />
        </div>

        {error && (
          <div className="rounded-lg bg-mc-error/10 px-3 py-2">
            <p className="text-xs leading-relaxed text-mc-error break-words">{error}</p>
          </div>
        )}

        <div className="flex items-center justify-end gap-1.5">
          <Button variant="ghost" size="sm" disabled={busy} onClick={safeClose}>
            取消
          </Button>
          <Button
            variant="brand"
            size="sm"
            icon={busy ? <Spinner size={12} /> : <Wand2 size={12} />}
            disabled={!canGenerate}
            onClick={() => void generate()}
          >
            {busy ? '生成中…' : '生成'}
          </Button>
        </div>

        <p className="text-2xs leading-relaxed text-mc-text-muted flex items-start gap-1.5">
          <ImagePlus size={11} className="mt-[2px] shrink-0" />
          生成结果会作为附件插进输入框，不会自动发送 —— 确认后再发。
        </p>
      </div>
    </Modal>
  )

  return createPortal(content, document.body)
}
