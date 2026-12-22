// 提问表单（session.form）归一化 / 联动求值 / 答案校验 / 提交答案构建
import { describe, it, expect } from 'vitest'
import {
  SKIP_FORM_MESSAGE,
  classifyFormError,
  buildFormAnswer,
  isFieldVisible,
  normalizeFormDetail,
  normalizeFormField,
  normalizeFormInfo,
  normalizeFormList,
  validateField,
  validateFormAnswer,
} from './form'
import type { FormField, FormInfo } from '../xiakeTypes'

function field(over: Partial<FormField> = {}): FormField {
  return {
    key: 'q0',
    type: 'string',
    title: '问题',
    required: false,
    hidden: false,
    when: [],
    custom: false,
    ...over,
  }
}

function form(fields: FormField[]): FormInfo {
  return { id: 'f1', sessionID: 's1', title: 'Questions', fields }
}

describe('normalizeFormField', () => {
  it('归一化 question 工具产出的单选字段（options 取 label，custom=true）', () => {
    const f = normalizeFormField({
      key: 'q0',
      title: '选一个',
      description: '请选择',
      type: 'string',
      options: [
        { value: 'A', label: 'A', description: '第一个' },
        { value: 'B', label: 'B' },
      ],
      custom: true,
    })
    expect(f).toMatchObject({ key: 'q0', type: 'string', title: '选一个', description: '请选择', custom: true })
    expect(f?.options).toEqual([
      { value: 'A', label: 'A', description: '第一个' },
      { value: 'B', label: 'B' },
    ])
  })

  it('未知 type / 缺 key 的字段返回 null（渲染层丢弃）', () => {
    expect(normalizeFormField({ key: 'q0', type: 'color' })).toBeNull()
    expect(normalizeFormField({ type: 'string' })).toBeNull()
    expect(normalizeFormField(null)).toBeNull()
  })

  it('number / integer 带 minimum / maximum / default', () => {
    const f = normalizeFormField({ key: 'n', type: 'integer', minimum: 1, maximum: 10, default: 3, required: true })
    expect(f).toMatchObject({ type: 'integer', minimum: 1, maximum: 10, default: 3, required: true })
  })

  it('非有限数字（Infinity / NaN）不当作边界', () => {
    const f = normalizeFormField({ key: 'n', type: 'number', minimum: 'Infinity', maximum: NaN })
    expect(f?.minimum).toBeUndefined()
    expect(f?.maximum).toBeUndefined()
  })

  it('multiselect 缺 options 时兜底 []，default 只保留字符串项', () => {
    const f = normalizeFormField({ key: 'm', type: 'multiselect', default: ['a', 1, 'b'] })
    expect(f?.options).toEqual([])
    expect(f?.default).toEqual(['a', 'b'])
  })

  it('external 保留 url，boolean 保留 default', () => {
    expect(normalizeFormField({ key: 'e', type: 'external', url: 'https://x.test' })?.url).toBe('https://x.test')
    expect(normalizeFormField({ key: 'b', type: 'boolean', default: false })?.default).toBe(false)
  })

  it('when 只保留合法条件（非法 op / 非法 value 丢掉）', () => {
    const f = normalizeFormField({
      key: 'q1',
      type: 'string',
      when: [
        { key: 'q0', op: 'eq', value: 'A' },
        { key: 'q0', op: 'lt', value: 1 },
        { key: 'q0', op: 'neq', value: { x: 1 } },
      ],
    })
    expect(f?.when).toEqual([{ key: 'q0', op: 'eq', value: 'A' }])
  })
})

describe('normalizeFormInfo / Detail / List', () => {
  const rawForm = {
    id: 'f1',
    sessionID: 's1',
    title: 'Questions',
    fields: [
      { key: 'q0', type: 'string', title: 'Q0' },
      { key: 'q1', type: 'unknown-kind' },
    ],
  }

  it('归一化表单：未知字段类型被丢弃，缺 title 时用默认标题', () => {
    const info = normalizeFormInfo(rawForm)
    expect(info?.fields.map((f) => f.key)).toEqual(['q0'])
    expect(normalizeFormInfo({ id: 'f2', sessionID: 's1', fields: [] })?.title).toBe('需要你的回答')
  })

  it('缺 id / sessionID 的表单丢弃', () => {
    expect(normalizeFormInfo({ sessionID: 's1', fields: [] })).toBeNull()
    expect(normalizeFormInfo({ id: 'f1', fields: [] })).toBeNull()
  })

  it('normalizeFormList 过滤非法条目', () => {
    expect(normalizeFormList([rawForm, { id: 'x' }, null]).map((f) => f.id)).toEqual(['f1'])
    expect(normalizeFormList('nope')).toEqual([])
  })

  it('Detail 映射结算状态；缺省按 pending', () => {
    expect(normalizeFormDetail({ ...rawForm, state: { status: 'answered', answer: {} } })?.state).toBe('answered')
    expect(normalizeFormDetail({ ...rawForm, state: { status: 'cancelled' } })?.state).toBe('cancelled')
    expect(normalizeFormDetail(rawForm)?.state).toBe('pending')
  })
})

describe('isFieldVisible（hidden / when 联动）', () => {
  it('hidden 字段始终不可见', () => {
    expect(isFieldVisible(field({ hidden: true }), { q0: 'x' })).toBe(false)
  })

  it('when eq：值匹配（字符串 / 布尔 / 数字）才可见；未填源字段时不可见', () => {
    const f = field({ key: 'q1', when: [{ key: 'q0', op: 'eq', value: 'A' }] })
    expect(isFieldVisible(f, { q0: 'A' })).toBe(true)
    expect(isFieldVisible(f, { q0: 'B' })).toBe(false)
    expect(isFieldVisible(f, {})).toBe(false)
  })

  it('when neq：不等于才可见；源字段未填时不可见（与内核 matches 同口径）', () => {
    const f = field({ key: 'q1', when: [{ key: 'q0', op: 'neq', value: 'A' }] })
    expect(isFieldVisible(f, { q0: 'B' })).toBe(true)
    expect(isFieldVisible(f, { q0: 'A' })).toBe(false)
    expect(isFieldVisible(f, {})).toBe(false)
  })

  it('multiselect 源值：数组里包含 when.value 即命中（eq）', () => {
    const f = field({ key: 'q1', when: [{ key: 'm', op: 'eq', value: 'x' }] })
    expect(isFieldVisible(f, { m: ['x', 'y'] })).toBe(true)
    expect(isFieldVisible(f, { m: ['y'] })).toBe(false)
    const neq = field({ key: 'q1', when: [{ key: 'm', op: 'neq', value: 'x' }] })
    expect(isFieldVisible(neq, { m: ['x', 'y'] })).toBe(false)
    expect(isFieldVisible(neq, { m: ['y'] })).toBe(true)
  })

  it('多个 when 是「与」关系', () => {
    const f = field({
      key: 'q1',
      when: [
        { key: 'a', op: 'eq', value: true },
        { key: 'b', op: 'eq', value: 2 },
      ],
    })
    expect(isFieldVisible(f, { a: true, b: 2 })).toBe(true)
    expect(isFieldVisible(f, { a: true, b: 3 })).toBe(false)
  })
})

describe('validateField / validateFormAnswer', () => {
  it('required 字符串：空 / 未填 → 必填；非 required 空通过', () => {
    expect(validateField(field({ required: true }), undefined)).toBe('必填')
    expect(validateField(field({ required: true }), '')).toBe('必填')
    expect(validateField(field(), '')).toBeNull()
    expect(validateField(field(), undefined)).toBeNull()
  })

  it('string：minLength / maxLength / pattern / format', () => {
    expect(validateField(field({ minLength: 3 }), 'ab')).toContain('至少 3')
    expect(validateField(field({ maxLength: 3 }), 'abcd')).toContain('最多 3')
    expect(validateField(field({ pattern: '^[a-z]+$' }), 'abc')).toBeNull()
    expect(validateField(field({ pattern: '^[a-z]+$' }), 'ABC')).toBe('格式不符合要求')
    expect(validateField(field({ format: 'email' }), 'a@b.co')).toBeNull()
    expect(validateField(field({ format: 'email' }), 'nope')).toContain('邮箱')
    expect(validateField(field({ format: 'date' }), '2026-12-20')).toBeNull()
    expect(validateField(field({ format: 'date' }), '2026-13-40')).toContain('日期')
    // 无效正则不在界面侧判错
    expect(validateField(field({ pattern: '(' }), 'x')).toBeNull()
  })

  it('有 options 且不允许自定义：值必须在选项里；custom=true 放开', () => {
    const opts = [
      { value: 'A', label: 'A' },
      { value: 'B', label: 'B' },
    ]
    expect(validateField(field({ options: opts }), 'A')).toBeNull()
    expect(validateField(field({ options: opts }), 'C')).toBe('请从选项中选择')
    expect(validateField(field({ options: opts, custom: true }), 'C')).toBeNull()
  })

  it('number / integer：min / max / 整数', () => {
    const n = field({ key: 'n', type: 'number', minimum: 1, maximum: 10 })
    expect(validateField(n, 5)).toBeNull()
    expect(validateField(n, 0)).toContain('不能小于 1')
    expect(validateField(n, 11)).toContain('不能大于 10')
    expect(validateField(n, NaN)).toBe('请输入数字')
    expect(validateField(field({ key: 'i', type: 'integer' }), 1.5)).toBe('请输入整数')
    expect(validateField(field({ key: 'i', type: 'integer', required: true }), undefined)).toBe('必填')
  })

  it('boolean：required 未选报错；false 是合法值', () => {
    const b = field({ key: 'b', type: 'boolean', required: true })
    expect(validateField(b, undefined)).toBe('请选择是或否')
    expect(validateField(b, false)).toBeNull()
    expect(validateField(b, true)).toBeNull()
  })

  it('multiselect：required / minItems / maxItems / 选项', () => {
    const opts = [
      { value: 'A', label: 'A' },
      { value: 'B', label: 'B' },
    ]
    const m = field({ key: 'm', type: 'multiselect', options: opts, required: true, minItems: 1, maxItems: 2 })
    expect(validateField(m, [])).toBe('请至少选择一项')
    expect(validateField(m, undefined)).toBe('请至少选择一项')
    expect(validateField(m, ['A'])).toBeNull()
    expect(validateField(m, ['A', 'B', 'C'])).toContain('最多选择 2')
    expect(validateField(m, ['C'])).toBe('请从选项中选择')
    expect(validateField({ ...m, custom: true }, ['C'])).toBeNull()
  })

  it('隐藏字段（hidden 或 when 不满足）既不校验也不出现在错误表里', () => {
    const f = form([
      field({ key: 'q0', required: true }),
      field({ key: 'q1', required: true, hidden: true }),
      field({ key: 'q2', required: true, when: [{ key: 'q0', op: 'eq', value: 'go' }] }),
    ])
    // q0 填了值；q1 hidden；q2 条件不满足 → 无错误
    expect(validateFormAnswer(f, { q0: 'x' })).toEqual({})
    // q0 = go → q2 可见且必填
    expect(validateFormAnswer(f, { q0: 'go' })).toEqual({ q2: '必填' })
    // q0 为空 → 只有 q0 报错
    expect(validateFormAnswer(f, {})).toEqual({ q0: '必填' })
  })
})

describe('buildFormAnswer（提交载荷）', () => {
  it('只带可见且有值的字段：空串 / 空数组 / undefined 省略', () => {
    const f = form([
      field({ key: 'a' }),
      field({ key: 'b' }),
      field({ key: 'm', type: 'multiselect' }),
      field({ key: 'n', type: 'number' }),
    ])
    expect(buildFormAnswer(f, { a: 'x', b: '', m: [], n: 0 })).toEqual({ a: 'x', n: 0 })
  })

  it('hidden 字段与不可见的联动字段不提交', () => {
    const f = form([
      field({ key: 'a' }),
      field({ key: 'h', hidden: true }),
      field({ key: 'w', when: [{ key: 'a', op: 'eq', value: 'show' }] }),
    ])
    expect(buildFormAnswer(f, { a: 'hide', h: 'secret', w: 'nope' })).toEqual({ a: 'hide' })
    expect(buildFormAnswer(f, { a: 'show', w: 'yes' })).toEqual({ a: 'show', w: 'yes' })
  })

  it('external 字段按内核校验要求带 true（「已确认」），即使被隐藏也带 true', () => {
    const f = form([
      field({ key: 'e', type: 'external', url: 'https://x.test' }),
      field({ key: 'e2', type: 'external', url: 'https://y.test', hidden: true }),
      field({ key: 'a' }),
    ])
    expect(buildFormAnswer(f, { a: 'x' })).toEqual({ e: true, e2: true, a: 'x' })
  })

  it('多级 when 级联（A → B → C）：A 隐藏 B 后，C 同步隐藏且不提交', () => {
    const f = form([
      field({ key: 'a' }),
      field({ key: 'b', when: [{ key: 'a', op: 'eq', value: 'x' }] }),
      field({ key: 'c', required: true, when: [{ key: 'b', op: 'eq', value: 'y' }] }),
    ])
    // 先满足，再把 A 改成 other（B/C 旧值仍在 values 里）
    expect(validateFormAnswer(f, { a: 'other', b: 'y', c: 'z' })).toEqual({})
    expect(buildFormAnswer(f, { a: 'other', b: 'y', c: 'z' })).toEqual({ a: 'other' })
  })

  it('空串 / 空数组与 neq 联动时视作未填（与内核一致）', () => {
    const f = form([
      field({ key: 'a' }),
      field({ key: 'b', when: [{ key: 'a', op: 'neq', value: 'foo' }] }),
    ])
    expect(buildFormAnswer(f, { a: '', b: 'should-not-submit' })).toEqual({})
  })

  it('非必填 multiselect 配了 minItems，用户不选时不报错', () => {
    const f = form([
      field({
        key: 'tags',
        type: 'multiselect',
        required: false,
        minItems: 2,
        options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
      }),
    ])
    expect(validateFormAnswer(f, {})).toEqual({})
    expect(validateFormAnswer(f, { tags: [] })).toEqual({})
    expect(validateFormAnswer(f, { tags: ['a'] })).toEqual({ tags: '至少选择 2 项' })
  })

  it('external 字段拒绝非 http(s) 协议（阻止 file:// / javascript:）', () => {
    const f1 = normalizeFormField({ key: 'e1', type: 'external', url: 'file:///C:/Windows/calc.exe' })
    const f2 = normalizeFormField({ key: 'e2', type: 'external', url: 'javascript:alert(1)' })
    const f3 = normalizeFormField({ key: 'e3', type: 'external', url: 'https://example.com/auth' })
    expect(f1?.url).toBeUndefined()
    expect(f2?.url).toBeUndefined()
    expect(f3?.url).toBe('https://example.com/auth')
  })
})

describe('classifyFormError', () => {
  it('按内核 TaggedError 的 _tag 归类', () => {
    expect(classifyFormError({ _tag: 'Form.AlreadySettledError', message: 'Form already settled: f1' })).toBe(
      'already_settled',
    )
    expect(classifyFormError({ _tag: 'Form.NotFoundError', message: 'Form not found: f1' })).toBe('not_found')
    expect(classifyFormError({ _tag: 'Form.InvalidAnswerError', message: 'Missing required form field: q0' })).toBe(
      'invalid_answer',
    )
  })

  it('IPC 序列化只剩 message 时按文案兜底（含 Electron IPC 前缀）', () => {
    expect(classifyFormError(new Error('Form already settled: f1'))).toBe('already_settled')
    expect(classifyFormError(new Error("Error invoking remote method 'engine:session:form:reply': Error: Form not found: f1"))).toBe('not_found')
    expect(classifyFormError(new Error('Missing required form field: q0'))).toBe('invalid_answer')
    expect(classifyFormError(new Error('内核宿主未就绪'))).toBe('error')
  })

  it('跳过文案是固定常量', () => {
    expect(SKIP_FORM_MESSAGE).toBe('用户跳过了这个问题')
  })
})
