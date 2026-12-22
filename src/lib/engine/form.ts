// 内核提问表单（session.form / question 工具）的归一化、联动求值与答案校验
//
// 内核字段是六种类型的联合（string / number / integer / boolean / multiselect / external），
// 还带 hidden 与 when 条件联动。界面侧收成单一 FormField；未知类型在归一化时丢弃，
// 免得把内核新增的字段类型渲染成空白控件。
//
// 可见性 / 校验与内核 validateAnswer 同口径（eq / neq、required、长度、pattern、
// minimum / maximum、minItems / maxItems），另加两条界面侧口径：
//   - hidden 与 when 不满足的字段既不校验也不提交（用户看不见就没法填）；
//   - external 字段不给输入框，提交时按内核校验要求带 true（「已确认」）。

import type {
  FormAnswer,
  FormDetail,
  FormErrorCode,
  FormField,
  FormInfo,
  FormOption,
  FormState,
  FormValue,
  FormWhen,
} from '../xiakeTypes'

/** 「跳过」时带给内核的 message：模型据此区分「用户跳过」与「工具失败」 */
export const SKIP_FORM_MESSAGE = '用户跳过了这个问题'

/** 界面里正在编辑的取值表：字段可能还没填（undefined） */
export type FormValues = Record<string, FormValue | undefined>

const FIELD_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'multiselect', 'external'])
const STRING_FORMATS = new Set(['email', 'uri', 'date', 'date-time'])
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:'])

/** 校验 external 字段的外链协议：仅允许 http / https，阻止 file:// / SMB / 危险自定义协议 */
export function isAllowedFormUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw.trim()) return false
  try {
    return ALLOWED_EXTERNAL_PROTOCOLS.has(new URL(raw.trim()).protocol)
  } catch {
    return false
  }
}

function isRecord(v: unknown): v is Record<string, any> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

function finiteNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

function normalizeWhen(raw: unknown): FormWhen[] {
  if (!Array.isArray(raw)) return []
  const out: FormWhen[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const key = str(item.key)
    const op = item.op
    const value = item.value
    if (!key || (op !== 'eq' && op !== 'neq')) continue
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue
    out.push({ key, op, value })
  }
  return out
}

function normalizeOptions(raw: unknown): FormOption[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: FormOption[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const value = str(item.value)
    if (value === undefined) continue
    const label = str(item.label) ?? value
    const description = str(item.description)
    out.push(description ? { value, label, description } : { value, label })
  }
  return out
}

/** 单个字段归一化：缺 key 或缺合法 type 的丢弃（返回 null） */
export function normalizeFormField(raw: unknown): FormField | null {
  if (!isRecord(raw)) return null
  const key = str(raw.key)
  const type = str(raw.type)
  if (!key || !type || !FIELD_TYPES.has(type)) return null

  const field: FormField = {
    key,
    type: type as FormField['type'],
    title: str(raw.title) || key,
    required: raw.required === true,
    hidden: raw.hidden === true,
    when: normalizeWhen(raw.when),
    custom: raw.custom === true,
  }
  const description = str(raw.description)
  if (description) field.description = description

  if (type === 'string') {
    const format = str(raw.format)
    if (format && STRING_FORMATS.has(format)) field.format = format as FormField['format']
    const minLength = finiteNum(raw.minLength)
    if (minLength !== undefined) field.minLength = minLength
    const maxLength = finiteNum(raw.maxLength)
    if (maxLength !== undefined) field.maxLength = maxLength
    const pattern = str(raw.pattern)
    if (pattern !== undefined) field.pattern = pattern
    const placeholder = str(raw.placeholder)
    if (placeholder !== undefined) field.placeholder = placeholder
    const dflt = str(raw.default)
    if (dflt !== undefined) field.default = dflt
    const options = normalizeOptions(raw.options)
    if (options) field.options = options
  } else if (type === 'number' || type === 'integer') {
    const minimum = finiteNum(raw.minimum)
    if (minimum !== undefined) field.minimum = minimum
    const maximum = finiteNum(raw.maximum)
    if (maximum !== undefined) field.maximum = maximum
    const dflt = finiteNum(raw.default)
    if (dflt !== undefined) field.default = dflt
  } else if (type === 'boolean') {
    if (typeof raw.default === 'boolean') field.default = raw.default
  } else if (type === 'multiselect') {
    field.options = normalizeOptions(raw.options) ?? []
    const minItems = finiteNum(raw.minItems)
    if (minItems !== undefined) field.minItems = minItems
    const maxItems = finiteNum(raw.maxItems)
    if (maxItems !== undefined) field.maxItems = maxItems
    if (Array.isArray(raw.default)) {
      field.default = raw.default.filter((x: unknown): x is string => typeof x === 'string')
    }
  } else if (type === 'external') {
    const url = str(raw.url)
    if (isAllowedFormUrl(url)) field.url = url.trim()
  }
  return field
}

export function normalizeFormInfo(raw: unknown): FormInfo | null {
  if (!isRecord(raw)) return null
  const id = str(raw.id)
  const sessionID = str(raw.sessionID)
  if (!id || !sessionID) return null
  const fields: FormField[] = []
  if (Array.isArray(raw.fields)) {
    for (const f of raw.fields) {
      const nf = normalizeFormField(f)
      if (nf) fields.push(nf)
    }
  }
  return { id, sessionID, title: str(raw.title) || '需要你的回答', fields }
}

export function normalizeFormDetail(raw: unknown): FormDetail | null {
  const info = normalizeFormInfo(raw)
  if (!info) return null
  const rawStatus = isRecord(raw) && isRecord(raw.state) ? raw.state.status : undefined
  const state: FormState = rawStatus === 'answered' || rawStatus === 'cancelled' ? rawStatus : 'pending'
  return { ...info, state }
}

export function normalizeFormList(raw: unknown): FormInfo[] {
  if (!Array.isArray(raw)) return []
  const out: FormInfo[] = []
  for (const item of raw) {
    const norm = normalizeFormInfo(item)
    if (norm) out.push(norm)
  }
  return out
}

// ── 可见性与校验 ──

// 把「空字符串 / 空数组」与 undefined 统一视作未填，与 buildFormAnswer 剔除口径及内核 matches(undefined) 保持一致
function normalizeConditionValue(value: FormValue | undefined): FormValue | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string' && value === '') return undefined
  if (Array.isArray(value) && value.length === 0) return undefined
  return value
}

function whenMatches(when: FormWhen, value: FormValue | undefined): boolean {
  const effective = normalizeConditionValue(value)
  if (effective === undefined) return false
  const hit = Array.isArray(effective)
    ? effective.some((item) => item === when.value)
    : effective === when.value
  return when.op === 'eq' ? hit : !hit
}

/** 按字段声明顺序计算「有效可见值表」：隐藏字段（hidden 或 when 不满足）不参与下游级联 when 求值 */
export function resolveVisibleFields(form: FormInfo, values: FormValues): { visible: FormField[]; effectiveValues: FormValues } {
  const visible: FormField[] = []
  const effectiveValues: FormValues = {}
  for (const field of form.fields) {
    if (field.hidden) continue
    const active = field.when.every((w) => whenMatches(w, effectiveValues[w.key]))
    if (!active) continue
    visible.push(field)
    const v = normalizeConditionValue(values[field.key])
    if (v !== undefined) effectiveValues[field.key] = v
  }
  return { visible, effectiveValues }
}

/** 字段当前是否可见：支持传入 form 以正确处理多级 when 级联隐藏（A → B → C） */
export function isFieldVisible(field: FormField, values: FormValues, form?: FormInfo): boolean {
  if (form) {
    return resolveVisibleFields(form, values).visible.some((f) => f.key === field.key)
  }
  if (field.hidden) return false
  return field.when.every((w) => whenMatches(w, values[w.key]))
}

function isOptionValue(field: FormField, value: string): boolean {
  return !!field.options?.some((o) => o.value === value)
}

function isDateString(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const date = new Date(`${v}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === v
}

/** 单个字段的校验（只在字段可见时调用）：合法返回 null，否则返回中文提示 */
export function validateField(field: FormField, value: FormValue | undefined): string | null {
  switch (field.type) {
    case 'external':
      return null
    case 'string': {
      if (value === undefined || value === '') return field.required ? '必填' : null
      if (typeof value !== 'string') return '请输入文本'
      if (field.minLength !== undefined && value.length < field.minLength) return `至少 ${field.minLength} 个字符`
      if (field.maxLength !== undefined && value.length > field.maxLength) return `最多 ${field.maxLength} 个字符`
      if (field.pattern !== undefined) {
        try {
          if (!new RegExp(field.pattern).test(value)) return '格式不符合要求'
        } catch {
          // 内核给的正则无效时不在界面侧判错，交给内核返回真实错误
        }
      }
      if (field.format === 'email' && !EMAIL_RE.test(value)) return '请输入有效的邮箱地址'
      if (field.format === 'uri' && !URL.canParse(value)) return '请输入有效的链接'
      if (field.format === 'date' && !isDateString(value)) return '请输入有效日期（YYYY-MM-DD）'
      if (field.format === 'date-time' && Number.isNaN(new Date(value).getTime())) return '请输入有效的日期时间'
      // 与内核 validateField 同口径：有 options 且不允许自定义时，值必须是选项之一
      if (field.options && !field.custom && !isOptionValue(field, value)) return '请从选项中选择'
      return null
    }
    case 'number':
    case 'integer': {
      if (value === undefined) return field.required ? '必填' : null
      if (typeof value !== 'number' || !Number.isFinite(value)) return '请输入数字'
      if (field.type === 'integer' && !Number.isInteger(value)) return '请输入整数'
      if (field.minimum !== undefined && value < field.minimum) return `不能小于 ${field.minimum}`
      if (field.maximum !== undefined && value > field.maximum) return `不能大于 ${field.maximum}`
      return null
    }
    case 'boolean': {
      if (value === undefined) return field.required ? '请选择是或否' : null
      return typeof value === 'boolean' ? null : '请选择是或否'
    }
    case 'multiselect': {
      const arr = value === undefined ? [] : value
      if (!Array.isArray(arr) || !arr.every((x) => typeof x === 'string')) return '请选择选项'
      if (arr.length === 0) return field.required ? '请至少选择一项' : null
      if (field.minItems !== undefined && arr.length < field.minItems) return `至少选择 ${field.minItems} 项`
      if (field.maxItems !== undefined && arr.length > field.maxItems) return `最多选择 ${field.maxItems} 项`
      if (!field.custom && arr.some((item) => !isOptionValue(field, item))) return '请从选项中选择'
      return null
    }
    default:
      return null
  }
}

/** 整张表单的校验：只校验可见字段（按级联 when 解析），返回「字段 key → 错误提示」 */
export function validateFormAnswer(form: FormInfo, values: FormValues): Record<string, string> {
  const errors: Record<string, string> = {}
  const { visible } = resolveVisibleFields(form, values)
  for (const field of visible) {
    const err = validateField(field, values[field.key])
    if (err) errors[field.key] = err
  }
  return errors
}

/** 提交给内核的 answer：只带可见且有值的字段；所有 external 按内核 validateAnswer 要求无条件带 true */
export function buildFormAnswer(form: FormInfo, values: FormValues): FormAnswer {
  const out: FormAnswer = {}
  for (const field of form.fields) {
    if (field.type === 'external') out[field.key] = true
  }
  const { visible, effectiveValues } = resolveVisibleFields(form, values)
  for (const field of visible) {
    if (field.type === 'external') continue
    const v = effectiveValues[field.key]
    if (v === undefined) continue
    out[field.key] = v
  }
  return out
}

/** 把内核 / IPC 抛出的表单错误归成界面能分流的类别 */
export function classifyFormError(raw: unknown): FormErrorCode {
  const e = raw as any
  const tag = String(e?._tag ?? e?.name ?? '')
  const msg = String(e?.message ?? raw ?? '')
  if (/AlreadySettled/i.test(tag)) return 'already_settled'
  if (/NotFound/i.test(tag)) return 'not_found'
  if (/InvalidAnswer/i.test(tag)) return 'invalid_answer'
  if (/already settled/i.test(msg)) return 'already_settled'
  if (/Form not found/i.test(msg)) return 'not_found'
  if (/form field|Missing required form|Invalid option|Expected /i.test(msg)) return 'invalid_answer'
  return 'error'
}
