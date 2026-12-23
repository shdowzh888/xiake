// 提问表单卡 —— 停靠在输入框正上方（排在回滚条 / 排队条之上）
//
// 模型调内核的 question 工具后，这一轮在答案提交前一直是忙态（内核 forms.ask 在等 Deferred）：
// 表单没答完，模型不会继续。卡片从 chatStore.sessionForms 读（首屏 / 切会话走 form.list 补齐，
// 之后由 form.* 事件增删）。字段联动（when / hidden）与校验都在客户端做（见 lib/engine/form.ts），
// 不为了联动去问内核。答完 / 跳过直接收起，不留痕（答案由模型下一条消息体现）。
//
// 交互口径（FORM-PLAN.md §6）：
//   - 有 options 的 string → 单选列表（custom 时末位加「自己填…」）；multiselect → 多选；
//     boolean → 是 / 否；number / integer → 数字框；external → 只给「打开链接」，不做 iframe。
//   - 隐藏字段既不校验也不提交；不合法时字段标红并禁用提交。
//   - AlreadySettled / NotFound（别的窗口已答 / 已失效）→ 卡片收起并轻提示；
//     InvalidAnswer 等 → 保留卡片、红字提示。

import { useState } from 'react'
import { MessageCircleQuestion, Send, SkipForward, ExternalLink } from 'lucide-react'
import { useChatStore } from '@/stores/chatStore'
import { useUIStore } from '@/stores/uiStore'
import Button from '@/components/ui/Button'
import {
  buildFormAnswer,
  isAllowedFormUrl,
  resolveVisibleFields,
  validateFormAnswer,
  type FormValues,
} from '@/lib/engine/form'
import type { FormField, FormInfo, FormValue } from '@/lib/xiakeTypes'

const INPUT_CLASS =
  'w-full rounded-lg border border-mc-separator bg-mc-fill px-2.5 py-1.5 text-xs text-mc-text placeholder:text-mc-text-muted focus:outline-none focus:border-mc-accent'

export default function FormPanel() {
  const sessionID = useChatStore((s) => s.currentSessionID)
  const forms = useChatStore((s) => (s.currentSessionID ? s.sessionForms[s.currentSessionID] : undefined))
  if (!sessionID || !forms || forms.length === 0) return null
  return (
    <div className="mb-2 flex flex-col gap-2 max-h-[45vh] overflow-y-auto">
      {forms.map((form) => (
        <FormCard key={form.id} sessionID={sessionID} form={form} />
      ))}
    </div>
  )
}

function initialValues(form: FormInfo): FormValues {
  const out: FormValues = {}
  for (const f of form.fields) {
    if (f.default !== undefined) out[f.key] = f.default
  }
  return out
}

function FormCard({ sessionID, form }: { sessionID: string; form: FormInfo }) {
  const replyForm = useChatStore((s) => s.replyForm)
  const cancelForm = useChatStore((s) => s.cancelForm)
  const addToast = useUIStore((s) => s.addToast)
  const [values, setValues] = useState<FormValues>(() => initialValues(form))
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const { visible: visibleFields } = resolveVisibleFields(form, values)
  const errors = validateFormAnswer(form, values)
  const hasErrors = Object.keys(errors).length > 0

  const setValue = (key: string, v: FormValue | undefined) => {
    setValues((prev) => {
      const next = { ...prev }
      if (v === undefined) delete next[key]
      else next[key] = v
      return next
    })
    setSubmitError(null)
  }

  // 提交 / 跳过的共同结果分流：成功或表单已结束 → 卡片已由 store 收起（本组件随即卸载）；
  // 其它失败 → 保留卡片，红字给出原因
  const handleResult = (res: { ok: boolean; error?: string; code?: string }, fallback: string) => {
    if (res.ok) return
    if (res.code === 'already_settled' || res.code === 'not_found') {
      addToast(res.error || '这张表单已结束', 'info')
      return
    }
    setSubmitError(res.error || fallback)
    setBusy(false)
  }

  const onSubmit = async () => {
    if (busy || hasErrors) return
    setBusy(true)
    setSubmitError(null)
    const res = await replyForm(sessionID, form.id, buildFormAnswer(form, values))
    handleResult(res, '提交失败')
  }

  const onSkip = async () => {
    if (busy) return
    setBusy(true)
    setSubmitError(null)
    const res = await cancelForm(sessionID, form.id)
    handleResult(res, '跳过失败')
  }

  return (
    <div className="rounded-xl border border-mc-border/70 bg-mc-elevated/50 px-2.5 py-2">
      <div className="flex items-start gap-2 px-1 pb-2">
        <span className="mt-0.5 w-5 h-5 rounded-md bg-mc-accent/10 text-mc-accent flex items-center justify-center shrink-0">
          <MessageCircleQuestion size={13} strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-mc-text leading-snug">{form.title}</div>
          <div className="text-2xs text-mc-text-muted">Agent 在等你回答 · 回答后继续</div>
        </div>
      </div>

      {visibleFields.length === 0 ? (
        <p className="px-1 pb-2 text-2xs text-mc-text-muted">这张表单没有可显示的字段，可以直接跳过。</p>
      ) : (
        <div className="flex flex-col gap-2.5 px-1 pb-2">
          {visibleFields.map((field) => (
            <div key={field.key} className="min-w-0">
              <div className="mb-1 flex items-baseline gap-1">
                <span className="text-xs font-medium text-mc-text">{field.title}</span>
                {field.required && <span className="text-2xs text-mc-error">*</span>}
              </div>
              {field.description && (
                <p className="mb-1.5 text-2xs leading-relaxed text-mc-text-muted whitespace-pre-wrap">
                  {field.description}
                </p>
              )}
              <FieldControl field={field} value={values[field.key]} onChange={(v) => setValue(field.key, v)} />
              {errors[field.key] && <p className="mt-1 text-2xs text-mc-error">{errors[field.key]}</p>}
            </div>
          ))}
        </div>
      )}

      {submitError && <div className="px-1 pb-1.5 text-2xs text-mc-error">{submitError}</div>}

      <div className="flex items-center justify-end gap-1.5 px-1">
        <Button variant="ghost" size="sm" onClick={onSkip} disabled={busy} icon={<SkipForward size={11} />}>
          跳过
        </Button>
        <Button variant="brand" size="sm" onClick={onSubmit} disabled={busy || hasErrors} icon={<Send size={11} />}>
          提交
        </Button>
      </div>
    </div>
  )
}

function FieldControl({
  field,
  value,
  onChange,
}: {
  field: FormField
  value: FormValue | undefined
  onChange: (v: FormValue | undefined) => void
}) {
  if (field.type === 'boolean') {
    return (
      <div className="flex items-center gap-1.5">
        <ChoiceChip active={value === true} onClick={() => onChange(true)}>
          是
        </ChoiceChip>
        <ChoiceChip active={value === false} onClick={() => onChange(false)}>
          否
        </ChoiceChip>
      </div>
    )
  }

  if (field.type === 'number' || field.type === 'integer') {
    return <NumberField field={field} value={value} onChange={onChange} />
  }

  if (field.type === 'external') {
    if (!isAllowedFormUrl(field.url)) return null
    let hostLabel = field.url
    try {
      const parsed = new URL(field.url)
      hostLabel = `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`
    } catch {}
    return (
      <a
        href={field.url}
        target="_blank"
        rel="noopener noreferrer"
        title={field.url}
        className="mc-press inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs text-mc-accent hover:bg-mc-hover max-w-full"
      >
        <ExternalLink size={11} strokeWidth={2} className="shrink-0" />
        <span className="truncate">打开链接（{hostLabel}）</span>
      </a>
    )
  }

  if (field.type === 'multiselect') {
    return <MultiSelect field={field} value={value} onChange={onChange} />
  }

  // string：有 options → 单选列表；没有 → 文本框（按 format 选 input type）
  if (field.options && field.options.length > 0) {
    return <SingleSelect field={field} value={value} onChange={onChange} />
  }
  const inputType =
    field.format === 'email'
      ? 'email'
      : field.format === 'uri'
        ? 'url'
        : field.format === 'date'
          ? 'date'
          : field.format === 'date-time'
            ? 'datetime-local'
            : 'text'
  return (
    <input
      type={inputType}
      value={typeof value === 'string' ? value : ''}
      onChange={(e) => onChange(e.target.value)}
      placeholder={field.placeholder ?? '输入你的回答'}
      className={INPUT_CLASS}
    />
  )
}

function NumberField({
  field,
  value,
  onChange,
}: {
  field: FormField
  value: FormValue | undefined
  onChange: (v: FormValue | undefined) => void
}) {
  // 用独立字符串草稿维护输入，避免输入 1.05 途经 1.0 时被 String(Number(raw)) 立刻归一化吃掉尾零
  const [draft, setDraft] = useState(() =>
    typeof value === 'number' && Number.isFinite(value) ? String(value) : '',
  )
  return (
    <input
      type="number"
      value={draft}
      onChange={(e) => {
        const raw = e.target.value
        setDraft(raw)
        if (raw.trim() === '') {
          onChange(undefined)
          return
        }
        const num = Number(raw)
        onChange(Number.isFinite(num) ? num : undefined)
      }}
      min={field.minimum}
      max={field.maximum}
      step={field.type === 'integer' ? 1 : 'any'}
      placeholder={field.type === 'integer' ? '整数' : '数字'}
      className={INPUT_CLASS}
    />
  )
}

function ChoiceChip({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`mc-press rounded-lg px-3 py-1 text-xs cursor-pointer border ${
        active
          ? 'border-mc-accent/50 bg-mc-accent/10 text-mc-text'
          : 'border-mc-separator text-mc-text-secondary hover:bg-mc-hover'
      }`}
    >
      {children}
    </button>
  )
}

function OptionRow({
  selected,
  multi,
  onClick,
  label,
  description,
}: {
  selected: boolean
  multi?: boolean
  onClick: () => void
  label: string
  description?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`mc-press flex items-start gap-2 rounded-lg px-2 py-1.5 text-left cursor-pointer border ${
        selected ? 'border-mc-accent/50 bg-mc-accent/10' : 'border-transparent hover:bg-mc-hover'
      }`}
    >
      <span
        className={`mt-0.5 w-3 h-3 shrink-0 border flex items-center justify-center ${
          multi ? 'rounded-[3px]' : 'rounded-full'
        } ${selected ? 'border-mc-accent' : 'border-mc-border'}`}
      >
        {selected && <span className={`w-1.5 h-1.5 bg-mc-accent ${multi ? 'rounded-[1px]' : 'rounded-full'}`} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs text-mc-text">{label}</span>
        {description && <span className="block text-2xs leading-relaxed text-mc-text-muted">{description}</span>}
      </span>
    </button>
  )
}

function SingleSelect({
  field,
  value,
  onChange,
}: {
  field: FormField
  value: FormValue | undefined
  onChange: (v: FormValue | undefined) => void
}) {
  const options = field.options ?? []
  const [customOpen, setCustomOpen] = useState(false)
  // 当前值不在选项里（且不是空）→ 视为「自己填」模式
  const isCustomValue = typeof value === 'string' && value !== '' && !options.some((o) => o.value === value)
  const showCustomInput = field.custom && (customOpen || isCustomValue)

  const pickOption = (val: string) => {
    setCustomOpen(false)
    onChange(val)
  }
  const pickCustom = () => {
    setCustomOpen(true)
    if (!isCustomValue) onChange('')
  }

  return (
    <div className="flex flex-col gap-1">
      {options.map((opt) => (
        <OptionRow
          key={opt.value}
          selected={!showCustomInput && value === opt.value}
          onClick={() => pickOption(opt.value)}
          label={opt.label}
          description={opt.description}
        />
      ))}
      {field.custom && <OptionRow selected={showCustomInput} onClick={pickCustom} label="自己填…" />}
      {showCustomInput && (
        <input
          type="text"
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.placeholder ?? '输入你的回答'}
          className={INPUT_CLASS}
        />
      )}
    </div>
  )
}

function MultiSelect({
  field,
  value,
  onChange,
}: {
  field: FormField
  value: FormValue | undefined
  onChange: (v: FormValue | undefined) => void
}) {
  const options = field.options ?? []
  const optionValues = new Set(options.map((o) => o.value))
  // 将预设勾选项与自定义输入彻底正交维护：不再从去重后的扁平数组反向推断，
  // 避免自定义输入途经已有预设项名时误清预设勾选、或预设项点不中、或丢失多条默认自定义项
  const [pickedOptions, setPickedOptions] = useState<string[]>(() => {
    const initial = Array.isArray(value) ? value : []
    return initial.filter((v) => optionValues.has(v))
  })
  const [extraCustom] = useState<string[]>(() => {
    const initial = Array.isArray(value) ? value : []
    return initial.filter((v) => !optionValues.has(v)).slice(1)
  })
  const [customOpen, setCustomOpen] = useState(() => {
    const initial = Array.isArray(value) ? value : []
    return initial.some((v) => !optionValues.has(v))
  })
  const [customText, setCustomText] = useState(() => {
    const initial = Array.isArray(value) ? value : []
    return initial.find((v) => !optionValues.has(v)) ?? ''
  })

  const commit = (nextPicked: string[], nextCustom: string, nextCustomOpen: boolean) => {
    const merged = [...nextPicked]
    for (const extra of extraCustom) {
      if (!merged.includes(extra)) merged.push(extra)
    }
    const trimmed = nextCustom.trim()
    if (nextCustomOpen && trimmed && !merged.includes(trimmed)) {
      merged.push(trimmed)
    }
    onChange(merged)
  }

  const toggle = (val: string) => {
    const next = pickedOptions.includes(val)
      ? pickedOptions.filter((v) => v !== val)
      : [...pickedOptions, val]
    setPickedOptions(next)
    commit(next, customText, customOpen)
  }
  const setCustom = (text: string) => {
    setCustomText(text)
    commit(pickedOptions, text, true)
  }
  const toggleCustom = () => {
    if (customOpen) {
      setCustomOpen(false)
      setCustomText('')
      commit(pickedOptions, '', false)
    } else {
      setCustomOpen(true)
    }
  }

  return (
    <div className="flex flex-col gap-1">
      {options.map((opt) => (
        <OptionRow
          key={opt.value}
          multi
          selected={pickedOptions.includes(opt.value)}
          onClick={() => toggle(opt.value)}
          label={opt.label}
          description={opt.description}
        />
      ))}
      {field.custom && <OptionRow multi selected={customOpen} onClick={toggleCustom} label="其它（自己填）" />}
      {field.custom && customOpen && (
        <input
          type="text"
          value={customText}
          onChange={(e) => setCustom(e.target.value)}
          placeholder={field.placeholder ?? '输入你的回答'}
          className={INPUT_CLASS}
        />
      )}
    </div>
  )
}
